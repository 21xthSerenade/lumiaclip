// Video cutting, caption burning and thumbnails via ffmpeg.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scoreHook } from "./analyze.js";
import type { CaptionStyle, ClipAsset, Moment, Transcript } from "./types.js";
import { probeSize, runCmd } from "./util.js";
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
 * Styles:
 * - "classic": whole-line captions, bottom-centre, raised so the text sits
 *   on the safe-zone bottom edge (MarginV = 1280 - 896 = 384), clear of the
 *   bottom UI bar on every platform.
 * - "highlight" (default, TikTok style): word-by-word karaoke — the word
 *   being spoken turns yellow while the rest stays white — centred in the
 *   middle band (Alignment 5), so it never collides with the right rail
 *   or the bottom bar. Chunks of up to 4 words at a time.
 */
export function buildAss(
  transcript: Transcript,
  start: number,
  end: number,
  outPath: string,
  fontSize = 44,
  captionStyle: CaptionStyle = "highlight",
): string {
  const isHighlight = captionStyle === "highlight";
  // Alignment: 2 = bottom-centre (classic), 5 = middle-centre (highlight).
  // MarginV for classic lifts the text to the safe-zone bottom edge.
  const alignment = isHighlight ? 5 : 2;
  const marginV = isHighlight ? 0 : SAFE_ZONE.height - SAFE_BOTTOM_Y; // 384
  // Karaoke: words start white (SecondaryColour) and turn yellow
  // (PrimaryColour) as they are spoken.
  const primary = isHighlight ? "&H0000FFFF" : "&H00FFFFFF";
  const secondary = isHighlight ? "&H00FFFFFF" : "&H000000FF";
  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 720",
    "PlayResY: 1280",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,DejaVu Sans,${fontSize},${primary},${secondary},&H80000000,&H80000000,1,0,0,0,100,100,0,0,1,2,0,${alignment},${SAFE_MARGIN_X},${SAFE_MARGIN_X},${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  // Group words into caption chunks of up to 6 words, timed to the clip.
  const words: Array<{ word: string; start: number; end: number }> = [];
  for (const seg of transcript.segments) {
    for (const w of seg.words) {
      if (w.end > start && w.start < end) words.push(w);
    }
  }
  if (words.length === 0) {
    // No word timings: fall back to segment-level captions.
    for (const seg of transcript.segments) {
      if (seg.end <= start || seg.start >= end) continue;
      const s = Math.max(0, seg.start - start);
      const e = Math.min(end - start, seg.end - start);
      lines.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Default,,0,0,0,,${escapeAss(seg.text)}`);
    }
  } else if (isHighlight) {
    // Word-by-word highlight: each word gets a karaoke tag with its
    // duration in centiseconds; the line spans the whole chunk.
    const CHUNK = 4;
    for (let i = 0; i < words.length; i += CHUNK) {
      const chunk = words.slice(i, i + CHUNK);
      const s = Math.max(0, chunk[0].start - start);
      const e = Math.min(end - start, chunk[chunk.length - 1].end - start);
      const text = chunk
        .map((w) => {
          const cs = Math.max(1, Math.round((w.end - w.start) * 100));
          return `{\\k${cs}}${escapeAss(w.word.trim())}`;
        })
        .join(" ");
      lines.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Default,,0,0,0,,${text}`);
    }
  } else {
    const CHUNK = 6;
    for (let i = 0; i < words.length; i += CHUNK) {
      const chunk = words.slice(i, i + CHUNK);
      const s = Math.max(0, chunk[0].start - start);
      const e = Math.min(end - start, chunk[chunk.length - 1].end - start);
      const text = chunk.map((w) => w.word.trim()).join(" ");
      lines.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Default,,0,0,0,,${escapeAss(text)}`);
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
 */
export function buildSrt(
  transcript: Transcript,
  start: number,
  end: number,
  outPath: string,
): string {
  const cues: Array<{ s: number; e: number; text: string }> = [];
  const words: Array<{ word: string; start: number; end: number }> = [];
  for (const seg of transcript.segments) {
    for (const w of seg.words) {
      if (w.end > start && w.start < end) words.push(w);
    }
  }
  if (words.length === 0) {
    for (const seg of transcript.segments) {
      if (seg.end <= start || seg.start >= end) continue;
      cues.push({
        s: Math.max(0, seg.start - start),
        e: Math.min(end - start, seg.end - start),
        text: seg.text,
      });
    }
  } else {
    const CHUNK = 6;
    for (let i = 0; i < words.length; i += CHUNK) {
      const chunk = words.slice(i, i + CHUNK);
      cues.push({
        s: Math.max(0, chunk[0].start - start),
        e: Math.min(end - start, chunk[chunk.length - 1].end - start),
        text: chunk.map((w) => w.word.trim()).join(" "),
      });
    }
  }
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
  return text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/:/g, "\\:").replace(/%/g, "\\%");
}

/**
 * Cut one vertical 9:16 clip with burned-in captions.
 * Source is cropped (center) to 720x1280; audio kept.
 */
export async function cutClip(
  sourceFile: string,
  start: number,
  duration: number,
  assFile: string | null,
  outPath: string,
): Promise<void> {
  const { width, height } = await probeSize(sourceFile);
  // Crop to 9:16 around the centre, then scale to 720x1280.
  const targetAspect = 9 / 16;
  const srcAspect = width / height;
  const crop =
    srcAspect > targetAspect
      ? `crop=${Math.round(height * targetAspect)}:${height}`
      : `crop=${width}:${Math.round(width / targetAspect)}`;
  let vf = `${crop},scale=720:1280`;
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
  /** Caption style: "highlight" (word-by-word, TikTok style) or "classic". */
  captionStyle?: CaptionStyle;
  /** Optional title override (used by the agent chat "change title" command). */
  titleOverride?: string;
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
  const assPath = hasWords
    ? buildAss(opts.transcript, moment.start, moment.end, assFile, opts.captionSize ?? 44, style)
    : null;
  // Separate .srt subtitle file, same timings as the burned-in captions.
  if (hasWords) buildSrt(opts.transcript, moment.start, moment.end, srtFile);

  await cutClip(opts.sourceFile, moment.start, duration, assPath, videoFile);

  const text = moment.text || opts.transcript.segments
    .filter((s) => s.end > moment.start && s.start < moment.end)
    .map((s) => s.text)
    .join(" ");
  const fallbackTitle = `Clip ${index + 1} — ${opts.platform}`;
  const title = opts.titleOverride ?? makeTitle(text, opts.language, fallbackTitle);
  const description = makeDescription(text, title, opts.language);
  const tags = makeTags(text, opts.language, opts.platform);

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
  };
}
