// Pipeline: resolve input -> transcribe -> pick moments -> build clips.
// Clips are built into a staging area first; the preview step (CLI) confirms
// them, and finalizeRun() exports only the confirmed ones.
// Also exposes rebuildClip() for the agent chat and runQueue() for batch jobs.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pickMoments, uniformSplit } from "./analyze.js";
import { buildClip, makeThumbnail } from "./clip.js";
import { platformById } from "./config.js";
import { resolveInput } from "./download.js";
import { transcribe } from "./transcribe.js";
import type {
  CaptionStyle,
  ClipMode,
  ContentLanguage,
  Moment,
  PlatformId,
  RunResult,
  Transcript,
} from "./types.js";
import { probeDuration, progressBar } from "./util.js";

export interface PipelineOptions {
  input: string;
  platform: PlatformId;
  mode: ClipMode;
  /** Requested clip length in seconds; ignored in AUTO mode. */
  length?: number;
  contentLanguage: ContentLanguage;
  outputDir: string;
  autoMaxClips: number;
  /** How many clips are built in parallel (default 1 = sequential). */
  parallelJobs?: number;
  /** Caption style for the clips (default "highlight"). */
  captionStyle?: CaptionStyle;
  onProgress?: (stage: string, done: number, total: number) => void;
}

function runId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function resultPath(runDir: string): string {
  return join(runDir, "result.json");
}

export function loadResult(runDir: string): RunResult {
  return JSON.parse(readFileSync(resultPath(runDir), "utf-8")) as RunResult;
}

export function saveResult(result: RunResult): void {
  writeFileSync(resultPath(result.outputDir), JSON.stringify(result, null, 2), "utf-8");
}

export function loadTranscript(runDir: string): Transcript | null {
  const p = join(runDir, "transcript.json");
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, "utf-8")) as { language: string; segments: Transcript["segments"] };
    return { language: raw.language, segments: raw.segments ?? [], fromWhisper: true, duration: 0 };
  } catch {
    return null;
  }
}

export async function runPipeline(opts: PipelineOptions): Promise<RunResult> {
  const platform = platformById(opts.platform);
  const id = runId();
  const runDir = join(opts.outputDir, `run-${id}`);
  mkdirSync(runDir, { recursive: true });
  const warnings: string[] = [];
  const progress = opts.onProgress ?? (() => {});

  // 1. Resolve input (file or download).
  progress("download", 0, 5);
  const resolved = await resolveInput(opts.input, runDir);
  progress("download", 1, 5);

  // 2. Probe duration.
  const duration = await probeDuration(resolved.file);

  // 3. Transcribe (with fallback).
  progress("transcribe", 1, 5);
  const { transcript, fallbackReason } = await transcribe(resolved.file, runDir, {
    language: opts.contentLanguage,
    model: "tiny",
  });
  transcript.duration = duration;
  if (fallbackReason) warnings.push(fallbackReason);
  progress("transcribe", 2, 5);

  // 4. Pick moments.
  const targetLength = opts.mode === "mixed"
    ? platform.defaultLength
    : opts.mode === "auto"
      ? platform.defaultLength
      : (opts.length ?? platform.defaultLength);
  let moments = transcript.fromWhisper && transcript.segments.length > 0
    ? pickMoments(transcript, targetLength, opts.autoMaxClips)
    : [];
  if (moments.length === 0) {
    if (transcript.fromWhisper) {
      warnings.push("No strong moments found in the transcript; falling back to equal time split.");
    }
    moments = uniformSplit(duration, targetLength).slice(0, opts.autoMaxClips);
  }
  // Mixed mode: alternate 30s and 60s clip lengths.
  if (opts.mode === "mixed") {
    moments = moments.map((m, i) => {
      const len = i % 2 === 0 ? 30 : 60;
      const end = Math.min(duration, m.start + len);
      return { ...m, end, start: Math.max(0, end - len) };
    });
  }
  // Fixed 30/60 mode: split the whole video into chunks (auto-split remainder).
  if (opts.mode === "30" || opts.mode === "60") {
    const len = opts.mode === "30" ? 30 : 60;
    moments = uniformSplit(duration, len);
  }
  progress("analyse", 3, 5);

  // 5. Build clips (staged, not yet exported). Clips are built in parallel
  // up to `parallelJobs` at a time; each ffmpeg render is CPU-heavy, so
  // raising this needs a stronger machine (see the Settings warning).
  const jobs = Math.max(1, Math.min(8, opts.parallelJobs ?? 1));
  const clips: Awaited<ReturnType<typeof buildClip>>[] = new Array(moments.length);
  let built = 0;
  const buildOne = async (i: number): Promise<void> => {
    clips[i] = await buildClip(moments[i], i, {
      sourceFile: resolved.file,
      transcript,
      language: opts.contentLanguage,
      platform: platform.id,
      workDir: runDir,
      clipPrefix: "clip",
      captionStyle: opts.captionStyle ?? "highlight",
    });
    built++;
    progress("clip", 3 + (built / moments.length) * 2, 5);
  };
  for (let start = 0; start < moments.length; start += jobs) {
    await Promise.all(moments.slice(start, start + jobs).map((_, k) => buildOne(start + k)));
  }
  progress("clip", 5, 5);

  const result: RunResult = {
    runId: id,
    source: resolved.source,
    sourceType: resolved.sourceType,
    localFile: resolved.file,
    platform: platform.id,
    mode: opts.mode,
    duration,
    language: transcript.language,
    transcriptFromWhisper: transcript.fromWhisper,
    clips,
    outputDir: runDir,
    warnings,
    createdAt: new Date().toISOString(),
    captionStyle: opts.captionStyle ?? "highlight",
  };
  saveResult(result);
  return result;
}

/**
 * Export the confirmed clips of a run into <runDir>/export/ and mark them
 * exported in result.json. Rejected clips stay staged in the run dir.
 */
export function finalizeRun(result: RunResult, confirmedIndexes: number[]): RunResult {
  const exportDir = join(result.outputDir, "export");
  mkdirSync(exportDir, { recursive: true });
  const confirmed = new Set(confirmedIndexes);
  for (const clip of result.clips) {
    if (!confirmed.has(clip.index)) continue;
    const base = `clip-${String(clip.index).padStart(2, "0")}`;
    copyFileSync(clip.file, join(exportDir, `${base}.mp4`));
    if (existsSync(clip.thumbnail)) copyFileSync(clip.thumbnail, join(exportDir, `${base}-thumb.jpg`));
    clip.exported = true;
  }
  saveResult(result);
  return result;
}

/** Export every clip of a run (used by direct mode / MCP, no preview step). */
export function exportAll(result: RunResult): RunResult {
  return finalizeRun(result, result.clips.map((c) => c.index));
}

export interface RebuildChanges {
  /** New moment window for this clip (e.g. "use the next-best moment"). */
  moment?: Moment;
  /** New clip length in seconds; re-centres the moment. */
  length?: number;
  /** New caption font size. */
  captionSize?: number;
  /** New caption style ("highlight" or "classic"). */
  captionStyle?: CaptionStyle;
  /** New title (also regenerates the thumbnail). */
  title?: string;
}

/**
 * Rebuild one clip of an existing run with the given changes (agent chat).
 * Returns the updated clip asset.
 */
export async function rebuildClip(
  result: RunResult,
  clipIndex: number,
  changes: RebuildChanges,
): Promise<RunResult["clips"][number]> {
  const clip = result.clips.find((c) => c.index === clipIndex);
  if (!clip) throw new Error(`Clip ${clipIndex} does not exist in this run.`);
  const transcript = loadTranscript(result.outputDir) ?? {
    language: result.language,
    segments: [],
    fromWhisper: false,
    duration: result.duration,
  };
  transcript.duration = result.duration;

  let moment: Moment = { start: clip.start, end: clip.end, score: clip.score, reasons: [], text: clip.text };
  if (changes.moment) moment = changes.moment;
  if (changes.length) {
    const mid = (moment.start + moment.end) / 2;
    const len = Math.min(changes.length, result.duration);
    moment = { ...moment, start: Math.max(0, mid - len / 2), end: Math.min(result.duration, mid + len / 2) };
    moment.end = moment.start + len <= result.duration ? moment.start + len : result.duration;
    moment.start = Math.max(0, moment.end - len);
  }

  const rebuilt = await buildClip(moment, clipIndex - 1, {
    sourceFile: result.localFile,
    transcript,
    language: result.language,
    platform: result.platform,
    workDir: result.outputDir,
    clipPrefix: "clip",
    captionSize: changes.captionSize ?? clip.captionSize,
    captionStyle: changes.captionStyle ?? clip.captionStyle ?? result.captionStyle ?? "highlight",
    titleOverride: changes.title,
  });
  // Keep the original score unless the moment changed.
  if (!changes.moment) rebuilt.score = clip.score;
  rebuilt.exported = false;
  result.clips[clipIndex - 1] = rebuilt;
  if (changes.title) {
    await makeThumbnail(result.localFile, rebuilt.start + rebuilt.duration / 2, rebuilt.title, rebuilt.thumbnail);
  }
  saveResult(result);
  return rebuilt;
}

/** Run several inputs one after another (queue / batch). Reports queue
 * progress (video i of n, with percentage) through onProgress. */
export async function runQueue(
  inputs: string[],
  opts: Omit<PipelineOptions, "input">,
): Promise<RunResult[]> {
  const results: RunResult[] = [];
  for (let i = 0; i < inputs.length; i++) {
    opts.onProgress?.("queue", i, inputs.length);
    results.push(await runPipeline({ ...opts, input: inputs[i] }));
    opts.onProgress?.("queue", i + 1, inputs.length);
  }
  return results;
}

export function printProgress(stage: string, done: number, total: number): void {
  process.stdout.write(`\r${stage} ${progressBar(done, total)}`);
  if (done >= total) process.stdout.write("\n");
}
