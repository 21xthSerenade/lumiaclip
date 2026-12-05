// Pipeline: resolve input -> transcribe -> pick moments -> build clips.
// Reports progress through a callback; every step has a fallback.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pickMoments, uniformSplit } from "./analyze.js";
import { buildClip } from "./clip.js";
import { platformById } from "./config.js";
import { resolveInput } from "./download.js";
import { transcribe } from "./transcribe.js";
import type {
  ClipMode,
  ContentLanguage,
  PlatformId,
  RunResult,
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
  onProgress?: (stage: string, done: number, total: number) => void;
}

function runId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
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
  const lengths = opts.mode === "mixed" ? [30, 60] : opts.mode === "auto" ? [platform.defaultLength] : [opts.length ?? platform.defaultLength];
  const targetLength = lengths[0];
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

  // 5. Build clips.
  const clips = [];
  for (let i = 0; i < moments.length; i++) {
    progress("clip", 3 + (i / moments.length) * 2, 5);
    const asset = await buildClip(moments[i], i, {
      sourceFile: resolved.file,
      transcript,
      language: opts.contentLanguage,
      platform: platform.id,
      workDir: runDir,
      clipPrefix: "clip",
    });
    clips.push(asset);
  }
  progress("clip", 5, 5);

  const result: RunResult = {
    runId: id,
    source: resolved.source,
    sourceType: resolved.sourceType,
    platform: platform.id,
    mode: opts.mode,
    duration,
    language: transcript.language,
    transcriptFromWhisper: transcript.fromWhisper,
    clips,
    outputDir: runDir,
    warnings,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(join(runDir, "result.json"), JSON.stringify(result, null, 2), "utf-8");
  return result;
}

export function printProgress(stage: string, done: number, total: number): void {
  process.stdout.write(`\r${stage} ${progressBar(done, total)}`);
  if (done >= total) process.stdout.write("\n");
}
