// Video cutting, caption burning and thumbnails via ffmpeg.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scoreHook } from "./analyze.js";
import type { CaptionStyle, ClipAsset, Moment, SpeakerFocusInfo, Transcript } from "./types.js";
import { formatSeconds, isNonSpeech, probeSize, runCmd } from "./util.js";
import { makeDescription, makeTags, makeTitle } from "./metadata.js";

const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

/**
 * UNIVERSAL SAFE ZONE — one conservative zone for ALL platforms
 * (TikTok, YouTube Shorts, Instagram Reels, Facebook Reels), so no
 * per-platform setup is needed. Values are fractions of the 720x1280
 * vertical frame:
 *   - left 8% / right 82%: clears the right-side action buttons
 *     (like, comment, share rail) on every platform.
 *   - top 14% / bottom 70%: clears the top UI and the bottom bar
 *     (video description, action buttons, progress bar).
 * All burned-in text (captions, thumbnail title) stays inside this band.
 */
export const SAFE_ZONE = {
  /** Fraction of width: text starts here. */
  left: 0.08,
  /** Fraction of width: text ends here. */
  right: 0.82,
  /** Fraction of height: text starts here. */
  top: 0.14,
  /** Fraction of height: text ends here. */
  bottom: 0.70,
  /** Frame size the zone is defined for. */
  width: 720,
  height: 1280,
} as const;

/** Bottom edge of the safe band in px (classic captions sit on this line). */
export const SAFE_BOTTOM_Y = Math.round(SAFE_ZONE.height * SAFE_ZONE.bottom); // 896
/** Side margins in px, so text never touches the left edge or the right rail. */
export const SAFE_MARGIN_X = Math.round(SAFE_ZONE.width * SAFE_ZONE.left); // 58

/**
 * MarginV (px from the bottom edge) for the word-by-word caption presets.
 * Puts the text in the LOWER-MIDDLE band (baseline around y = 760):
 * below the speaker's face, above the bottom UI bar. The old dead-centre
 * position (Alignment 5) covered the speaker's face, so it is gone.
 */
export const LOWER_MIDDLE_MARGIN_V = 520;

/** ASS colours are &HAABBGGRR (alpha, blue, green, red). */
const ASS_YELLOW = "&H0000FFFF";
const ASS_WHITE = "&H00FFFFFF";
const ASS_CYAN = "&H00FFFF00";
const ASS_BLACK = "&H000000FF";
const ASS_WHITE_FADED = "&H80FFFFFF"; // 50% transparent white

export interface CaptionPreset {
  id: CaptionStyle;
  label: string;
  blurb: string;
  fontSize: number;
  /** Colour a word turns into (karaoke) or the text colour. */
  primary: string;
  /** Colour of not-yet-spoken words (karaoke) / unused otherwise. */
  secondary: string;
  outline: number;
  bold: boolean;
  /** ASS alignment (2 = bottom-centre; all presets sit low, never dead-centre). */
  alignment: number;
  /** px from the bottom edge (Alignment 2). */
  marginV: number;
  /** Words per caption line. */
  chunk: number;
  /** Word-by-word karaoke highlight. */
  karaoke: boolean;
}

/** Caption presets, like OpusClip's style gallery: pick a look, don't tweak ASS by hand. */
export const CAPTION_PRESETS: Record<CaptionStyle, CaptionPreset> = {
  highlight: {
    id: "highlight", label: "Highlight", blurb: "word-by-word, TikTok style (default)",
    fontSize: 44, primary: ASS_YELLOW, secondary: ASS_WHITE,
    outline: 2, bold: true, alignment: 2, marginV: LOWER_MIDDLE_MARGIN_V, chunk: 4, karaoke: true,
  },
  neon: {
    id: "neon", label: "Neon", blurb: "word-by-word, bright cyan highlight",
    fontSize: 44, primary: ASS_CYAN, secondary: ASS_WHITE,
    outline: 3, bold: true, alignment: 2, marginV: LOWER_MIDDLE_MARGIN_V, chunk: 4, karaoke: true,
  },
  pop: {
    id: "pop", label: "Pop", blurb: "one big word at a time",
    fontSize: 64, primary: ASS_YELLOW, secondary: ASS_WHITE,
    outline: 2, bold: true, alignment: 2, marginV: LOWER_MIDDLE_MARGIN_V, chunk: 1, karaoke: false,
  },
  classic: {
    id: "classic", label: "Classic", blurb: "whole-line captions at the bottom",
    fontSize: 44, primary: ASS_WHITE, secondary: ASS_BLACK,
    outline: 2, bold: true, alignment: 2, marginV: SAFE_ZONE.height - SAFE_BOTTOM_Y, chunk: 6, karaoke: false,
  },
  minimal: {
    id: "minimal", label: "Minimal", blurb: "small, subtle, bottom",
    fontSize: 30, primary: ASS_WHITE_FADED, secondary: ASS_BLACK,
    outline: 1, bold: false, alignment: 2, marginV: SAFE_ZONE.height - SAFE_BOTTOM_Y, chunk: 6, karaoke: false,
  },
};

export const CAPTION_PRESET_LIST: CaptionPreset[] = [
  CAPTION_PRESETS.highlight, CAPTION_PRESETS.neon, CAPTION_PRESETS.pop,
  CAPTION_PRESETS.classic, CAPTION_PRESETS.minimal,
];

export { isNonSpeech } from "./util.js";

/** A caption line never shows for less than this, so fast Whisper word timings cannot make a line flash by. */
const MIN_CHUNK_SECONDS = 0.8;

interface CaptionChunk {
  s: number;
  e: number;
  words: Array<{ word: string; start: number; end: number }>;
}

/**
 * Collect caption chunks for one clip: words grouped by the preset's chunk
 * size, non-speech segments dropped, times shifted to the clip plus the
 * user's offset. Short adjacent chunks are merged (up to 8 words, never
 * across a silence gap), so a line never changes faster than
 * MIN_CHUNK_SECONDS during continuous speech. An isolated rapid burst
 * still shows briefly, because the words really are that fast — merging
 * across silence would leave stale text on screen.
 */
function collectChunks(
  transcript: Transcript,
  start: number,
  end: number,
  chunkSize: number,
  offsetMs: number,
): CaptionChunk[] {
  const off = offsetMs / 1000;
  const clipLen = end - start;
  const items: Array<{ word: string; start: number; end: number }> = [];
  for (const seg of transcript.segments) {
    if (isNonSpeech(seg.text)) continue;
    if (seg.words.length > 0) {
      for (const w of seg.words) {
        if (w.end > start && w.start < end) items.push(w);
      }
    } else if (seg.end > start && seg.start < end) {
      // No word timings: the whole segment is one item.
      items.push({ word: seg.text, start: seg.start, end: seg.end });
    }
  }
  const chunks: CaptionChunk[] = [];
  // Group words into chunks, but never group across a silence gap: a new
  // chunk starts when the next word begins more than 0.5 s after the
  // previous word ended (a pause, a new sentence, a new speaker).
  const groups: Array<Array<{ word: string; start: number; end: number }>> = [];
  let group: Array<{ word: string; start: number; end: number }> = [];
  let prevEnd = -Infinity;
  for (const w of items) {
    if (group.length > 0 && (w.start - prevEnd > 0.5 || group.length >= chunkSize)) {
      groups.push(group);
      group = [];
    }
    group.push(w);
    prevEnd = w.end;
  }
  if (group.length > 0) groups.push(group);
  for (const g of groups) {
    const s = Math.min(clipLen, Math.max(0, g[0].start - start + off));
    const e = Math.min(clipLen, Math.max(0, g[g.length - 1].end - start + off));
    chunks.push({ s, e: Math.max(e, s), words: g });
  }
  // Pop shows one word at a time exactly when spoken; merging would
  // destroy the style, so it keeps its brief words by design.
  if (chunkSize <= 1) return chunks;
  const MAX_MERGED_WORDS = 8;
  const merged: CaptionChunk[] = [];
  for (const c of chunks) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.words.length + c.words.length <= MAX_MERGED_WORDS &&
      c.s - last.e < 0.5 &&
      last.e - last.s < MIN_CHUNK_SECONDS
    ) {
      last.words.push(...c.words);
      last.e = c.e;
    } else {
      merged.push({ ...c, words: [...c.words] });
    }
  }
  return merged;
}

function assTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

function escapeAss(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

/**
 * Build an .ass subtitle file from Whisper words inside [start, end].
 *
 * Captions sit in the LOWER-MIDDLE band (see LOWER_MIDDLE_MARGIN_V):
 * below the speaker's face, clear of the right rail and the bottom UI
 * bar on every platform. The old dead-centre position covered faces.
 *
 * - Non-speech segments (Whisper markers like "[MUSIC PLAYING]") are
 *   dropped: music must never become a caption.
 * - Short adjacent lines are merged, so a line never changes faster than
 *   ~0.8 s during continuous speech. An isolated rapid burst still shows
 *   briefly, because the words really are that fast.
 * - `captionOffsetMs` shifts every caption time (negative = earlier):
 *   a one-time calibration when captions feel systematically late or
 *   early. Whisper word timestamps still jitter per word; the offset
 *   only corrects a constant bias.
 */
export function buildAss(
  transcript: Transcript,
  start: number,
  end: number,
  outPath: string,
  fontSize?: number,
  captionStyle: CaptionStyle = "highlight",
  captionOffsetMs = 0,
): string {
  const preset = CAPTION_PRESETS[captionStyle] ?? CAPTION_PRESETS.highlight;
  const size = fontSize ?? preset.fontSize;
  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 720",
    "PlayResY: 1280",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,DejaVu Sans,${size},${preset.primary},${preset.secondary},&H80000000,&H80000000,${preset.bold ? 1 : 0},0,0,0,100,100,0,0,1,${preset.outline},0,${preset.alignment},${SAFE_MARGIN_X},${SAFE_MARGIN_X},${preset.marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  for (const chunk of collectChunks(transcript, start, end, preset.chunk, captionOffsetMs)) {
    if (preset.karaoke) {
      // Word-by-word highlight: each word gets a karaoke tag with its
      // duration in centiseconds; the line spans the whole chunk.
      // Words are escaped individually; the {\k} tags must NOT be escaped.
      const text = chunk.words
        .map((w) => {
          const cs = Math.max(1, Math.round((w.end - w.start) * 100));
          return `{\\k${cs}}${escapeAss(w.word.trim())}`;
        })
        .join(" ");
      lines.push(`Dialogue: 0,${assTime(chunk.s)},${assTime(chunk.e)},Default,,0,0,0,,${text}`);
    } else {
      const text = chunk.words.map((w) => w.word.trim()).join(" ");
      lines.push(`Dialogue: 0,${assTime(chunk.s)},${assTime(chunk.e)},Default,,0,0,0,,${escapeAss(text)}`);
    }
  }

  writeFileSync(outPath, lines.join("\n"), "utf-8");
  return outPath;
}

function srtTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  const p = (n: number, d = 2) => String(n).padStart(d, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
}

/**
 * Build a separate .srt subtitle file for one clip (same timings as the
 * burned-in captions), so the user can edit the captions in CapCut or any
 * other editor instead of being locked into the burned-in text.
 * Uses the same chunking, non-speech filter, offset and minimum display
 * time as the burned-in captions.
 */
export function buildSrt(
  transcript: Transcript,
  start: number,
  end: number,
  outPath: string,
  captionStyle: CaptionStyle = "highlight",
  captionOffsetMs = 0,
): string {
  const preset = CAPTION_PRESETS[captionStyle] ?? CAPTION_PRESETS.highlight;
  const cues = collectChunks(transcript, start, end, preset.chunk, captionOffsetMs)
    .map((c) => ({
      s: c.s,
      e: c.e,
      text: c.words.map((w) => w.word.trim()).join(" "),
    }));
  const body = cues
    .map((c, i) => `${i + 1}\n${srtTime(c.s)} --> ${srtTime(c.e)}\n${c.text}\n`)
    .join("\n");
  writeFileSync(outPath, body, "utf-8");
  return outPath;
}

function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function escapeDrawtext(text: string): string {
  // A literal ' cannot be escaped inside a drawtext value: ffmpeg's
  // filter parser treats \' as end-of-quote, so a title like "He's..."
  // splits the filtergraph at the next comma and kills the whole run
  // (proven: "No such filter: 'but just that he uses...'"). Use the
  // typographic apostrophe instead — it renders identically in the
  // thumbnail. Titles with apostrophes are common (Whisper lyrics
  // especially), so this is not an edge case.
  return text
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\u2019")
    .replace(/:/g, "\\:")
    .replace(/%/g, "\\%");
}

/**
 * Cut one vertical 9:16 clip with burned-in captions.
 * Source is cropped (center) to 720x1280; audio kept.
 * `cropFilter` (speaker-focus, v0.1.16) replaces the static center-crop
 * with an animated `crop=W:H:x(t):Y` filter that follows the speaker.
 */
export async function cutClip(
  sourceFile: string,
  start: number,
  duration: number,
  assFile: string | null,
  outPath: string,
  cropFilter?: string,
): Promise<void> {
  const { width, height } = await probeSize(sourceFile);
  // Crop to 9:16 around the centre, then scale to 720x1280 — unless the
  // caller passed an animated speaker-focus crop filter instead.
  const targetAspect = 9 / 16;
  const srcAspect = width / height;
  const crop =
    srcAspect > targetAspect
      ? `crop=${Math.round(height * targetAspect)}:${height}`
      : `crop=${width}:${Math.round(width / targetAspect)}`;
  let vf = `${cropFilter ?? crop},scale=720:1280`;
  if (assFile) vf += `,ass=${escapeFilterPath(assFile)}`;
  const args = [
    "-y",
    "-ss",
    String(start),
    "-t",
    String(duration),
    "-i",
    sourceFile,
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "22",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    outPath,
  ];
  await runCmd("ffmpeg", args, { timeoutMs: 20 * 60 * 1000 });
}

/** Extract a thumbnail: best frame near the middle + title text overlay.
 * The title box sits inside the universal safe zone (y 700-880, inside the
 * 179-896 safe band), clear of the right rail and the bottom UI bar. */
export async function makeThumbnail(
  sourceFile: string,
  atSeconds: number,
  title: string,
  outPath: string,
): Promise<void> {
  const short = title.length > 42 ? title.slice(0, 39) + "..." : title;
  const vf =
    `scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,` +
    `drawbox=y=700:color=black@0.55:width=720:height=180:t=fill,` +
    `drawtext=fontfile=${FONT}:text='${escapeDrawtext(short)}':fontsize=44:fontcolor=white:x=(w-text_w)/2:y=730:borderw=2:bordercolor=black`;
  await runCmd("ffmpeg", [
    "-y",
    "-ss",
    String(atSeconds),
    "-i",
    sourceFile,
    "-frames:v",
    "1",
    "-vf",
    vf,
    outPath,
  ]);
}

export interface ClipBuildOptions {
  sourceFile: string;
  transcript: Transcript;
  language: string;
  platform: string;
  workDir: string;
  clipPrefix: string;
  /** Caption font size in px (default 44). The agent chat can change this. */
  captionSize?: number;
  /** Caption style: a preset id (see CAPTION_PRESETS). */
  captionStyle?: CaptionStyle;
  /** Caption timing shift in milliseconds (-500 to 500, default 0). */
  captionOffsetMs?: number;
  /** Optional title override (used by the agent chat "change title" command). */
  titleOverride?: string;
  /** Optional description override (agent chat / relay: the agent sets
   * the description instead of the generated one). */
  descriptionOverride?: string;
  /** Optional tags override (agent chat / relay: the agent sets the SEO
   * tags instead of the generated ones). */
  tagsOverride?: string[];
  /** Animated speaker-focus crop filter (from faces.cropFilterFor), or
   * undefined for the static center-crop. */
  cropFilter?: string;
  /** Speaker-focus info for this clip (for the returned ClipAsset). */
  speakerFocusInfo?: SpeakerFocusInfo | null;
}

/** Build one clip asset (video + captions + thumbnail + metadata). */
export async function buildClip(
  moment: Moment,
  index: number,
  opts: ClipBuildOptions,
): Promise<ClipAsset> {
  const duration = Math.max(1, moment.end - moment.start);
  const name = `${opts.clipPrefix}-${String(index + 1).padStart(2, "0")}`;
  const videoFile = join(opts.workDir, `${name}.mp4`);
  const assFile = join(opts.workDir, `${name}.ass`);
  const srtFile = join(opts.workDir, `${name}.srt`);
  const thumbFile = join(opts.workDir, `${name}-thumb.jpg`);
  const thumbAltFile = join(opts.workDir, `${name}-thumb-alt.jpg`);

  const hasWords = opts.transcript.segments.length > 0;
  const style = opts.captionStyle ?? "highlight";
  const offsetMs = opts.captionOffsetMs ?? 0;
  const assPath = hasWords
    ? buildAss(opts.transcript, moment.start, moment.end, assFile, opts.captionSize, style, offsetMs)
    : null;
  // Separate .srt subtitle file, same timings as the burned-in captions.
  if (hasWords) buildSrt(opts.transcript, moment.start, moment.end, srtFile, style, offsetMs);

  await cutClip(opts.sourceFile, moment.start, duration, assPath, videoFile, opts.cropFilter);

  // Title/description/tags text: spoken words only. Non-speech markers
  // ("[MUSIC]", ...) must never become a title — a music-only clip gets
  // a timestamp title instead ("Music 0:30–1:00").
  const speechText = opts.transcript.segments
    .filter((s) => s.end > moment.start && s.start < moment.end && !isNonSpeech(s.text))
    .map((s) => s.text)
    .join(" ");
  const text = (moment.text && !isNonSpeech(moment.text) ? moment.text : "") || speechText;
  const fallbackTitle = `Clip ${index + 1} — ${opts.platform}`;
  const musicTitle = `Music ${formatSeconds(moment.start)}–${formatSeconds(moment.end)}`;
  const title = opts.titleOverride
    ?? (speechText.trim() ? makeTitle(text, opts.language, fallbackTitle) : musicTitle);
  // Description/tags: the agent (chat / relay) can override them, like
  // the title override — otherwise they are generated as before.
  const description = opts.descriptionOverride
    ?? makeDescription(text, title, opts.language);
  const tags = opts.tagsOverride ?? makeTags(text, opts.language, opts.platform);

  // TWO THUMBNAIL OPTIONS: 1 = middle frame (default), 2 = early frame
  // (25% into the clip, usually a different expression/shot).
  await makeThumbnail(opts.sourceFile, moment.start + duration / 2, title, thumbFile);
  await makeThumbnail(opts.sourceFile, moment.start + duration * 0.25, title, thumbAltFile);

  // HOOK SCORE: strength of the first 3 seconds (stay or scroll).
  const hook = scoreHook(opts.transcript, moment.start, opts.language);

  return {
    index: index + 1,
    file: videoFile,
    start: moment.start,
    end: moment.end,
    duration,
    score: moment.score,
    title,
    description,
    tags,
    thumbnail: thumbFile,
    thumbnailAlt: thumbAltFile,
    thumbnailChoice: 1,
    captionFile: assPath ?? "",
    srtFile: hasWords ? srtFile : "",
    text: text.slice(0, 500),
    exported: false,
    captionSize: opts.captionSize ?? 44,
    captionStyle: style,
    hookScore: hook.score,
    hookLabel: hook.label,
    // Speaker-focus (v0.1.16): which face the crop followed, and how
    // sure the matcher was. Absent when the clip used the static
    // center-crop (speaker-focus off, or no faces found).
    focusTrack: opts.speakerFocusInfo?.focusTrack ?? null,
    speakerConfidence: opts.speakerFocusInfo?.confidence,
    cropPath: opts.speakerFocusInfo?.cropPath,
    // Record agent overrides so a later rebuild of this clip keeps
    // them (rebuildClip carries them forward when not re-supplied).
    titleOverride: opts.titleOverride,
    descriptionOverride: opts.descriptionOverride,
    tagsOverride: opts.tagsOverride,
  };
}
