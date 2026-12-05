// Video cutting, caption burning and thumbnails via ffmpeg.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClipAsset, Moment, Transcript } from "./types.js";
import { probeSize, runCmd } from "./util.js";
import { makeDescription, makeTags, makeTitle } from "./metadata.js";

const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

function assTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

function escapeAss(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

/** Build an .ass subtitle file from Whisper words inside [start, end]. */
export function buildAss(
  transcript: Transcript,
  start: number,
  end: number,
  outPath: string,
  fontSize = 44,
): string {
  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 720",
    "PlayResY: 1280",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,DejaVu Sans,${fontSize},&H00FFFFFF,&H000000FF,&H80000000,&H80000000,1,0,0,0,100,100,0,0,1,2,0,2,20,20,120,1`,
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

/** Extract a thumbnail: best frame near the middle + title text overlay. */
export async function makeThumbnail(
  sourceFile: string,
  atSeconds: number,
  title: string,
  outPath: string,
): Promise<void> {
  const short = title.length > 42 ? title.slice(0, 39) + "..." : title;
  const vf =
    `scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,` +
    `drawbox=y=880:color=black@0.55:width=720:height=220:t=fill,` +
    `drawtext=fontfile=${FONT}:text='${escapeDrawtext(short)}':fontsize=44:fontcolor=white:x=(w-text_w)/2:y=920:borderw=2:bordercolor=black`;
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
  const thumbFile = join(opts.workDir, `${name}-thumb.jpg`);

  const hasWords = opts.transcript.segments.length > 0;
  const assPath = hasWords
    ? buildAss(opts.transcript, moment.start, moment.end, assFile, opts.captionSize ?? 44)
    : null;

  await cutClip(opts.sourceFile, moment.start, duration, assPath, videoFile);

  const text = moment.text || opts.transcript.segments
    .filter((s) => s.end > moment.start && s.start < moment.end)
    .map((s) => s.text)
    .join(" ");
  const fallbackTitle = `Clip ${index + 1} — ${opts.platform}`;
  const title = opts.titleOverride ?? makeTitle(text, opts.language, fallbackTitle);
  const description = makeDescription(text, title, opts.language);
  const tags = makeTags(text, opts.language, opts.platform);

  await makeThumbnail(opts.sourceFile, moment.start + duration / 2, title, thumbFile);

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
    captionFile: assPath ?? "",
    text: text.slice(0, 500),
    exported: false,
    captionSize: opts.captionSize ?? 44,
  };
}
