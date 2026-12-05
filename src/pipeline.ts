// Pipeline: resolve input -> transcribe -> pick moments -> build clips.
// Clips are built into a staging area first; the preview step (CLI) confirms
// them, and finalizeRun() exports only the confirmed ones.
// Also exposes rebuildClip() for the agent chat and runQueue() for batch jobs.
//
// RESUME: job state is persisted to <runDir>/job-state.json after every
// stage and every clip, so an interrupted render (crash, restart, closed
// terminal) can resume from the failed clip instead of starting over.
// PROJECT FOLDERS: when a run finishes, its folder is renamed from
// run-<timestamp> to a slug built from the project's clip titles, and a
// project.json is written so the project can be reopened later to change
// settings and re-export without re-processing from scratch.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isMusicVideo, pickMoments, uniformSplit } from "./analyze.js";
import { buildClip, makeThumbnail } from "./clip.js";
import { loadConfig, platformById } from "./config.js";
import { resolveInput } from "./download.js";
import { buildCropPath, cropFilterFor, detectFaces, loadFaces } from "./faces.js";
import { obtainTranscript } from "./subtitles.js";
import type {
  CaptionStyle,
  ClipAsset,
  ClipMode,
  ContentLanguage,
  FaceData,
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
  /** Caption timing shift in milliseconds (-500 to 500, default 0). */
  captionOffsetMs?: number;
  /** Speaker-focus (face tracking, v0.1.16): the 9:16 crop follows the
   * person who is speaking. Default ON (config `speakerFocus`). */
  speakerFocus?: boolean;
  /** Resume an interrupted run in this directory instead of starting fresh. */
  resumeDir?: string;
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
    const raw = JSON.parse(readFileSync(p, "utf-8")) as Partial<Transcript>;
    return {
      language: raw.language ?? "en",
      segments: raw.segments ?? [],
      // Files written before v0.1.11 have no source field; they were
      // always Whisper transcripts.
      fromWhisper: raw.fromWhisper ?? true,
      duration: raw.duration ?? 0,
      source: raw.source ?? "whisper",
      sourceDetail: raw.sourceDetail,
    };
  } catch {
    return null;
  }
}

/** Persisted job state: written after every stage and every clip, so a
 * run interrupted mid-render can resume instead of starting over. */
export interface JobState {
  version: 1;
  runId: string;
  /** Input exactly as the user typed it. */
  input: string;
  source: string;
  sourceType: "file" | "url";
  /** Local video file on disk (input itself, or the downloaded file). */
  localFile: string;
  platform: PlatformId;
  mode: ClipMode;
  length?: number;
  contentLanguage: ContentLanguage;
  captionStyle: CaptionStyle;
  duration: number;
  transcriptFromWhisper: boolean;
  /** What produced the transcript: "faster-whisper" | "whisper-cpp" |
   * "none", or the winning source ("subtitles" | "lyrics") when no
   * Whisper ran (v0.1.16 wart fix — result.json records the backend). */
  transcriber?: string;
  /** True when speaker-focus (face tracking) was on for this run. */
  speakerFocus?: boolean;
  /** True when the Whisper transcript says this video is music (spoken
   * words under 10% of the duration). Persisted so a resumed run keeps
   * the even-split decision even when the transcript on disk is the
   * aligned lyrics (whose coverage would otherwise look like speech). */
  isMusic?: boolean;
  moments: Moment[];
  clipStatus: Array<{ index: number; status: "pending" | "done" | "failed"; file: string }>;
  stage: "download" | "transcribe" | "faces" | "analyse" | "clip" | "complete" | "failed";
  updatedAt: string;
}

export function jobStatePath(runDir: string): string {
  return join(runDir, "job-state.json");
}

export function saveJobState(state: JobState, runDir: string): void {
  state.updatedAt = new Date().toISOString();
  writeFileSync(jobStatePath(runDir), JSON.stringify(state, null, 2), "utf-8");
}

export function loadJobState(runDir: string): JobState | null {
  const p = jobStatePath(runDir);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf-8")) as JobState;
  } catch {
    return null;
  }
}

/**
 * Find an interrupted run for the same input (crash, restart, closed
 * terminal). Returns the project/run directory and its state, or null.
 *
 * v0.1.16 resume fix: a run whose download never finished has no
 * localFile, so it cannot resume — offering it only ends in the
 * "Cannot resume: the source video is gone ()" dead end. Such runs are
 * skipped here (the caller starts a fresh job instead, which
 * re-downloads). A failed run WITH a local file on disk is still
 * resumable (the normal clip-stage resume path).
 */
export function findResumableRun(outputDir: string, input: string): { dir: string; state: JobState } | null {
  if (!existsSync(outputDir)) return null;
  const absInput = resolve(input);
  for (const d of readdirSync(outputDir)) {
    const dir = join(outputDir, d);
    const state = loadJobState(dir);
    if (!state || state.stage === "complete") continue;
    // No local file (yet): the download never finished, so there is
    // nothing to resume from. Skip it — a fresh run re-downloads.
    if (!state.localFile) continue;
    if (state.input === input || state.localFile === absInput || state.source === input) {
      return { dir, state };
    }
  }
  return null;
}

/** A project: one folder per video job, with its result + project file. */
export interface ProjectFile {
  /** Folder slug, built from the project's clip titles. */
  name: string;
  /** First clip title (human-readable project name). */
  title: string;
  runId: string;
  input: string;
  source: string;
  platform: PlatformId;
  mode: ClipMode;
  length?: number;
  contentLanguage: ContentLanguage;
  captionStyle: CaptionStyle;
  createdAt: string;
  clipCount: number;
  transcriptFile: "transcript.json";
  momentsFile: "moments.json";
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "clips";
}

/** Project folder name: the first clip's title, plus a clip count when there is more than one clip. Joining all titles produced garbage for repetitive titles (eleven "Music m:ss–m:ss" titles truncated mid-token). */
export function projectSlugFor(clips: Array<{ title: string }>): string {
  if (clips.length === 0) return "clips";
  const first = slugify(clips[0].title);
  return clips.length > 1 ? `${first}-${clips.length}-clips` : first;
}

/** List all projects (any folder with a result.json), newest first. */
export function listProjects(outputDir: string): Array<{ dir: string; result: RunResult }> {
  if (!existsSync(outputDir)) return [];
  const out: Array<{ dir: string; result: RunResult }> = [];
  for (const d of readdirSync(outputDir)) {
    const dir = join(outputDir, d);
    const p = join(dir, "result.json");
    if (!existsSync(p)) continue;
    try {
      out.push({ dir, result: JSON.parse(readFileSync(p, "utf-8")) as RunResult });
    } catch {
      // Skip unreadable results.
    }
  }
  out.sort((a, b) => (a.result.createdAt < b.result.createdAt ? 1 : -1));
  return out;
}

/**
 * Rename a finished run folder from run-<timestamp> to its project folder
 * (slug from the clip titles) and write project.json. Rewrites the absolute
 * paths inside result.json and job-state.json to the new location.
 * Returns the new directory.
 */
export function nameProjectFolder(result: RunResult, state: JobState | null): string {
  const oldDir = result.outputDir;
  if (!basename(oldDir).startsWith("run-")) return oldDir; // already named
  const slug = projectSlugFor(result.clips);
  const parent = join(oldDir, "..");
  let newDir = join(parent, slug);
  let n = 2;
  while (existsSync(newDir)) {
    newDir = join(parent, `${slug}-${n}`);
    n++;
  }
  renameSync(oldDir, newDir);
  const rewrite = (p: string) => (p.startsWith(oldDir) ? join(newDir, p.slice(oldDir.length + 1)) : p);
  result.outputDir = newDir;
  result.localFile = rewrite(result.localFile);
  result.projectName = basename(newDir);
  for (const clip of result.clips) {
    clip.file = rewrite(clip.file);
    clip.thumbnail = rewrite(clip.thumbnail);
    clip.thumbnailAlt = rewrite(clip.thumbnailAlt ?? "");
    clip.captionFile = rewrite(clip.captionFile);
    clip.srtFile = rewrite(clip.srtFile ?? "");
  }
  saveResult(result);
  if (state) {
    state.localFile = rewrite(state.localFile);
    for (const cs of state.clipStatus) cs.file = rewrite(cs.file);
    saveJobState(state, newDir);
  }
  const project: ProjectFile = {
    name: basename(newDir),
    title: result.clips[0]?.title ?? result.source,
    runId: result.runId,
    input: state?.input ?? result.source,
    source: result.source,
    platform: result.platform,
    mode: result.mode,
    length: state?.length,
    contentLanguage: result.language as ContentLanguage,
    captionStyle: result.captionStyle,
    createdAt: result.createdAt,
    clipCount: result.clips.length,
    transcriptFile: "transcript.json",
    momentsFile: "moments.json",
  };
  writeFileSync(join(newDir, "project.json"), JSON.stringify(project, null, 2), "utf-8");
  return newDir;
}

export async function runPipeline(opts: PipelineOptions): Promise<RunResult> {
  const platform = platformById(opts.platform);
  const progress = opts.onProgress ?? (() => {});

  // Resume path: an interrupted run for the same input.
  if (opts.resumeDir) {
    const state = loadJobState(opts.resumeDir);
    if (!state) throw new Error(`No resumable job state in ${opts.resumeDir}. Start a fresh job instead.`);
    return resumePipeline(opts, opts.resumeDir, state, platform, progress);
  }

  const id = runId();
  const runDir = join(opts.outputDir, `run-${id}`);
  mkdirSync(runDir, { recursive: true });
  const warnings: string[] = [];
  const state: JobState = {
    version: 1,
    runId: id,
    input: opts.input,
    source: opts.input,
    sourceType: "file",
    localFile: "",
    platform: platform.id,
    mode: opts.mode,
    length: opts.length,
    contentLanguage: opts.contentLanguage,
    captionStyle: opts.captionStyle ?? "highlight",
    duration: 0,
    transcriptFromWhisper: false,
    moments: [],
    clipStatus: [],
    stage: "download",
    updatedAt: "",
  };
  saveJobState(state, runDir);

  try {
    // 1. Resolve input (file or download). Progress is per-stage 0-100:
    // the bar always shows the CURRENT stage's own percentage, so the
    // download bar is yt-dlp's own percentage, not a frozen 0%.
    progress("download", 0, 100);
    const resolved = await resolveInput(opts.input, runDir, (pct) =>
      progress("download", pct, 100),
    );
    state.source = resolved.source;
    state.sourceType = resolved.sourceType;
    state.localFile = resolved.file;
    state.stage = "transcribe";
    saveJobState(state, runDir);
    progress("download", 100, 100);

    // 2. Probe duration.
    const duration = await probeDuration(resolved.file);
    state.duration = duration;
    saveJobState(state, runDir);

    // 3. Transcribe, subtitle-first: existing subtitles, then (music
    // videos) real lyrics from lrclib aligned to Whisper timing, then
    // Whisper. The obtained transcript is persisted so resume and
    // rebuildClip can reuse it (this also fixes the old gap where the
    // whisper.cpp path never wrote transcript.json).
    progress("transcribe", 0, 100);
    const { transcript, fallbackReason, backend, note, isMusic } = await obtainTranscript({
      file: resolved.file,
      sourceType: resolved.sourceType,
      source: resolved.source,
      videoTitle: resolved.videoTitle,
      language: opts.contentLanguage,
      workDir: runDir,
      duration,
      onProgress: (pct) => progress("transcribe", pct, 100),
    });
    transcript.duration = duration;
    writeFileSync(
      join(runDir, "transcript.json"),
      JSON.stringify(
        {
          language: transcript.language,
          segments: transcript.segments,
          fromWhisper: transcript.fromWhisper,
          duration,
          source: transcript.source,
          sourceDetail: transcript.sourceDetail,
        },
        null,
        2,
      ),
      "utf-8",
    );
    if (note) warnings.push(note);
    if (fallbackReason) warnings.push(fallbackReason);
    state.transcriptFromWhisper = transcript.fromWhisper;
    // Record what produced the transcript (v0.1.16 wart fix): the
    // Whisper backend when one ran, else the winning source. result.json
    // must never read as "no transcriber" when a backend actually ran.
    state.transcriber = backend ?? transcript.source;
    state.isMusic = isMusic;
    state.stage = "faces";
    saveJobState(state, runDir);
    progress("transcribe", 100, 100);

    // 3b. Speaker-focus (v0.1.16): detect faces once per video (cached
    // as faces.json). No faces / no OpenCV is NOT a failure — the run
    // falls back to the static center-crop and says so.
    const speakerFocusOn = opts.speakerFocus ?? true;
    state.speakerFocus = speakerFocusOn;
    saveJobState(state, runDir);
    let faces: FaceData | null = null;
    if (speakerFocusOn) {
      progress("faces", 0, 100);
      faces = await detectFaces(resolved.file, runDir);
      if (!faces) {
        warnings.push(
          "Speaker-focus: no faces found (or OpenCV missing) — clips use the static center-crop.",
        );
      }
      state.stage = "analyse";
      saveJobState(state, runDir);
      progress("faces", 100, 100);
    } else {
      state.stage = "analyse";
      saveJobState(state, runDir);
    }

    // 4. Pick moments.
    progress("analyse", 0, 100);
    const moments = pickMomentsFor(opts, platform, transcript, duration, warnings, isMusic);
    state.moments = moments;
    writeFileSync(join(runDir, "moments.json"), JSON.stringify(moments, null, 2), "utf-8");
    state.clipStatus = moments.map((_, i) => ({
      index: i + 1,
      status: "pending" as const,
      file: join(runDir, `clip-${String(i + 1).padStart(2, "0")}.mp4`),
    }));
    state.stage = "clip";
    saveJobState(state, runDir);
    progress("analyse", 100, 100);

    return await finishPipeline(opts, platform, runDir, state, resolved, duration, transcript, moments, warnings, progress, faces, speakerFocusOn);
  } catch (e) {
    state.stage = "failed";
    saveJobState(state, runDir);
    throw e;
  }
}

/** Shared moment picking (fresh runs; resume reuses the saved moments).
 * `musicOverride` carries the music determination from the Whisper
 * transcript (see obtainTranscript): a lyrics transcript's coverage
 * would otherwise look like speech and break the even-split decision. */
function pickMomentsFor(
  opts: PipelineOptions,
  platform: ReturnType<typeof platformById>,
  transcript: Transcript,
  duration: number,
  warnings: string[],
  musicOverride?: boolean,
): Moment[] {
  const targetLength = opts.mode === "mixed"
    ? platform.defaultLength
    : opts.mode === "auto"
      ? platform.defaultLength
      : (opts.length ?? platform.defaultLength);
  let moments = transcript.fromWhisper && transcript.segments.length > 0
    ? pickMoments(transcript, targetLength, opts.autoMaxClips)
    : [];
  // Music-video exception (auto mode only): when spoken words cover under
  // 10% of the video, one lyric blip must not collapse the whole video
  // into a single clip. Split evenly into music clips instead. The
  // determination comes from the Whisper transcript when available
  // (musicOverride); a lyrics transcript alone would look like speech.
  const music = opts.mode === "auto" && (musicOverride ?? isMusicVideo(transcript, duration));
  if (music) {
    warnings.push(
      "Music video detected (spoken words cover under 10% of the video); splitting evenly into music clips instead of speech moments.",
    );
    moments = [];
  }
  if (moments.length === 0) {
    if (transcript.fromWhisper && !music) {
      warnings.push("No strong moments found in the transcript; falling back to equal time split.");
    }
    const split = uniformSplit(
      duration,
      targetLength,
      music ? "music clip (even split)" : undefined,
    );
    moments = opts.autoMaxClips > 0 ? split.slice(0, opts.autoMaxClips) : split;
  }
  // Mixed mode: alternate 30s and 60s clip lengths.
  if (opts.mode === "mixed") {
    moments = moments.map((m, i) => {
      const len = i % 2 === 0 ? 30 : 60;
      const end = Math.min(duration, m.start + len);
      return { ...m, end, start: Math.max(0, end - len) };
    });
    // The remap can push windows together: enforce no overlap here too
    // (drop a moment that no longer fits after the previous one).
    moments.sort((a, b) => a.start - b.start);
    const kept: Moment[] = [];
    for (const m of moments) {
      const prev = kept[kept.length - 1];
      if (prev && m.start < prev.end) continue;
      kept.push(m);
    }
    moments = kept;
  }
  // Fixed 30/60 mode: split the whole video into chunks (auto-split remainder).
  if (opts.mode === "30" || opts.mode === "60") {
    const len = opts.mode === "30" ? 30 : 60;
    moments = uniformSplit(duration, len);
  }
  return moments;
}

/**
 * Build the clips for a run (fresh or resumed), skipping clips that are
 * already done on disk, then mark the job complete and name the project
 * folder from the clip titles.
 */
async function finishPipeline(
  opts: PipelineOptions,
  platform: ReturnType<typeof platformById>,
  runDir: string,
  state: JobState,
  resolved: { file: string; source: string; sourceType: "file" | "url" },
  duration: number,
  transcript: Transcript,
  moments: Moment[],
  warnings: string[],
  progress: (stage: string, done: number, total: number) => void,
  faces: FaceData | null = null,
  speakerFocusOn = false,
): Promise<RunResult> {
  // Seed the done set from a previous partial result (resume).
  const done = new Map<number, ClipAsset>();
  const partialPath = resultPath(runDir);
  if (existsSync(partialPath)) {
    try {
      const partial = JSON.parse(readFileSync(partialPath, "utf-8")) as RunResult;
      for (const c of partial.clips ?? []) {
        if (c && existsSync(c.file)) done.set(c.index, c);
      }
    } catch {
      // Corrupt partial result: rebuild everything.
    }
  }

  const result: RunResult = {
    runId: state.runId,
    source: resolved.source,
    sourceType: resolved.sourceType,
    localFile: resolved.file,
    platform: platform.id,
    mode: opts.mode,
    duration,
    language: transcript.language,
    transcriptFromWhisper: transcript.fromWhisper,
    transcriber: state.transcriber,
    speakerFocus: speakerFocusOn,
    clips: [],
    outputDir: runDir,
    warnings,
    createdAt: new Date().toISOString(),
    captionStyle: state.captionStyle,
    status: "incomplete",
  };
  const savePartial = () => {
    result.clips = [...done.values()].sort((a, b) => a.index - b.index);
    saveResult(result);
  };

  // 5. Build clips (staged, not yet exported). Clips are built in parallel
  // up to `parallelJobs` at a time; each ffmpeg render is CPU-heavy, so
  // raising this needs a stronger machine (see the Settings warning).
  // Already-done clips are skipped: this is what makes resume work.
  const jobs = Math.max(1, Math.min(8, opts.parallelJobs ?? 1));
  let built = done.size;
  const buildOne = async (i: number): Promise<void> => {
    if (done.has(i + 1)) {
      progress("clip", (built / moments.length) * 100, 100);
      return; // resume: clip already rendered, keep it
    }
    // Speaker-focus (v0.1.16): the crop path for this moment's window,
    // from the cached faces + the transcript's speech turns. No faces
    // (or speaker-focus off) means the static center-crop.
    let cropFilter: string | undefined;
    let speakerFocusInfo = null;
    if (speakerFocusOn && faces) {
      speakerFocusInfo = buildCropPath(faces, transcript, moments[i].start, moments[i].end);
      if (speakerFocusInfo) {
        cropFilter = cropFilterFor(speakerFocusInfo, faces.width, faces.height);
      }
    }
    const asset = await buildClip(moments[i], i, {
      sourceFile: resolved.file,
      transcript,
      language: opts.contentLanguage,
      platform: platform.id,
      workDir: runDir,
      clipPrefix: "clip",
      captionStyle: opts.captionStyle ?? state.captionStyle ?? "highlight",
      captionOffsetMs: opts.captionOffsetMs ?? 0,
      cropFilter,
      speakerFocusInfo,
    });
    done.set(asset.index, asset);
    const cs = state.clipStatus.find((s) => s.index === asset.index);
    if (cs) {
      cs.status = "done";
      cs.file = asset.file;
    }
    built++;
    saveJobState(state, runDir);
    savePartial();
    progress("clip", (built / moments.length) * 100, 100);
  };
  try {
    for (let start = 0; start < moments.length; start += jobs) {
      await Promise.all(moments.slice(start, start + jobs).map((_, k) => buildOne(start + k)));
    }
  } catch (e) {
    state.stage = "failed";
    saveJobState(state, runDir);
    savePartial();
    throw e;
  }
  progress("clip", 100, 100);

  result.clips = [...done.values()].sort((a, b) => a.index - b.index);
  result.status = "complete";
  state.stage = "complete";
  saveJobState(state, runDir);
  saveResult(result);

  // 6. Name the project folder from the clip titles.
  nameProjectFolder(result, state);
  return result;
}

/**
 * Resume an interrupted run: reuse the downloaded file, the transcript and
 * the moments from disk; rebuild only the clips that are missing or failed.
 *
 * v0.1.16 resume fix: a run whose download never finished has no
 * localFile. Instead of the "Cannot resume: the source video is gone ()"
 * dead end, re-run the download stage when the input is still available
 * (a URL re-downloads; a local file that still exists is re-used). Only
 * when the input itself is gone does resume fail — with a message that
 * says to start a fresh job.
 */
async function resumePipeline(
  opts: PipelineOptions,
  runDir: string,
  state: JobState,
  platform: ReturnType<typeof platformById>,
  progress: (stage: string, done: number, total: number) => void,
): Promise<RunResult> {
  const warnings: string[] = [];
  // No local file yet: the download never finished. Re-run the download
  // stage instead of failing — the input is what matters, not the
  // half-written state.
  if (!state.localFile || !existsSync(state.localFile)) {
    const inputGone =
      state.sourceType === "file" && !existsSync(state.input);
    if (inputGone) {
      throw new Error(
        `Cannot resume: the source video is gone (${state.localFile || state.input}). Start a fresh job with the file (or link) again.`,
      );
    }
    progress("download", 0, 100);
    const resolved = await resolveInput(state.input, runDir, (pct) =>
      progress("download", pct, 100),
    );
    state.source = resolved.source;
    state.sourceType = resolved.sourceType;
    state.localFile = resolved.file;
    state.duration = await probeDuration(resolved.file);
    state.stage = "transcribe";
    saveJobState(state, runDir);
    progress("download", 100, 100);
    warnings.push("The previous run stopped during download; the video was downloaded again.");
  }
  const resolved = { file: state.localFile, source: state.source, sourceType: state.sourceType };
  const duration = state.duration;
  let transcript = loadTranscript(runDir);
  let isMusic = state.isMusic;
  if (!transcript) {
    // Transcript lost: re-obtain it (subtitle-first; the expensive part
    // is still skipped for clips that are already rendered).
    progress("transcribe", 0, 100);
    const { transcript: t, fallbackReason, backend, note, isMusic: m } = await obtainTranscript({
      file: resolved.file,
      sourceType: resolved.sourceType,
      source: resolved.source,
      language: state.contentLanguage,
      workDir: runDir,
      duration,
      onProgress: (pct) => progress("transcribe", pct, 100),
    });
    transcript = t;
    transcript.duration = duration;
    writeFileSync(
      join(runDir, "transcript.json"),
      JSON.stringify(
        {
          language: transcript.language,
          segments: transcript.segments,
          fromWhisper: transcript.fromWhisper,
          duration,
          source: transcript.source,
          sourceDetail: transcript.sourceDetail,
        },
        null,
        2,
      ),
      "utf-8",
    );
    if (note) warnings.push(note);
    if (fallbackReason) warnings.push(fallbackReason);
    state.transcriptFromWhisper = transcript.fromWhisper;
    state.transcriber = backend ?? transcript.source;
    state.isMusic = m;
    isMusic = m;
    saveJobState(state, runDir);
    progress("transcribe", 100, 100);
  }
  transcript.duration = duration;
  // Speaker-focus (v0.1.16): if the run had it on and faces.json is
  // missing (interrupted before/while detecting), detect now — best
  // effort, never fatal.
  const speakerFocusOn = opts.speakerFocus ?? state.speakerFocus ?? true;
  state.speakerFocus = speakerFocusOn;
  let faces: FaceData | null = loadFaces(runDir, resolved.file);
  if (speakerFocusOn && !faces) {
    progress("faces", 0, 100);
    faces = await detectFaces(resolved.file, runDir);
    if (!faces) {
      warnings.push(
        "Speaker-focus: no faces found (or OpenCV missing) — clips use the static center-crop.",
      );
    }
    progress("faces", 100, 100);
  }
  saveJobState(state, runDir);
  let moments = state.moments;
  if (moments.length === 0) {
    moments = pickMomentsFor(
      { ...opts, mode: state.mode, length: state.length, autoMaxClips: opts.autoMaxClips },
      platform,
      transcript,
      duration,
      warnings,
      isMusic,
    );
    state.moments = moments;
    state.clipStatus = moments.map((_, i) => ({
      index: i + 1,
      status: "pending" as const,
      file: join(runDir, `clip-${String(i + 1).padStart(2, "0")}.mp4`),
    }));
    writeFileSync(join(runDir, "moments.json"), JSON.stringify(moments, null, 2), "utf-8");
    saveJobState(state, runDir);
  }
  state.stage = "clip";
  saveJobState(state, runDir);
  const merged: PipelineOptions = { ...opts, captionStyle: opts.captionStyle ?? state.captionStyle, speakerFocus: speakerFocusOn };
  return finishPipeline(merged, platform, runDir, state, resolved, duration, transcript, moments, warnings, progress, faces, speakerFocusOn);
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
    if (clip.thumbnailAlt && existsSync(clip.thumbnailAlt)) {
      copyFileSync(clip.thumbnailAlt, join(exportDir, `${base}-thumb-alt.jpg`));
    }
    if (clip.srtFile && existsSync(clip.srtFile)) {
      copyFileSync(clip.srtFile, join(exportDir, `${base}.srt`));
    }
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
  /** New caption style (a preset id). */
  captionStyle?: CaptionStyle;
  /** Caption timing shift in milliseconds (-500 to 500). */
  captionOffsetMs?: number;
  /** Switch the chosen thumbnail: 1 (middle frame) or 2 (early frame). */
  thumbnailChoice?: 1 | 2;
  /** New title (also regenerates the thumbnail). */
  title?: string;
  /** New description (agent chat / relay: the agent sets it). */
  description?: string;
  /** New SEO tags (agent chat / relay: the agent sets them). */
  tags?: string[];
  /** Turn speaker-focus on/off for this clip (rebuilds the crop). */
  speakerFocus?: boolean;
  /** Force the crop to follow one face track (chat "focus on the
   * left/right person", resolved to a track id by the caller). */
  focusTrack?: number;
}

/**
 * Switch a clip's chosen thumbnail (1 = middle frame, 2 = early frame)
 * without re-rendering anything: just swap which file is "the" thumbnail.
 */
export function swapThumbnail(result: RunResult, clipIndex: number, choice: 1 | 2): RunResult["clips"][number] {
  const clip = result.clips.find((c) => c.index === clipIndex);
  if (!clip) throw new Error(`Clip ${clipIndex} does not exist in this run.`);
  if ((clip.thumbnailChoice ?? 1) !== choice) {
    const primary = clip.thumbnail;
    clip.thumbnail = clip.thumbnailAlt;
    clip.thumbnailAlt = primary;
    clip.thumbnailChoice = choice;
    saveResult(result);
  }
  return clip;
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
    source: "none",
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

  // Speaker-focus for this rebuild (v0.1.16): keep the run's setting
  // unless the caller toggled it for this clip. Pre-0.1.16 runs have no
  // setting recorded, so they stay center-crop unless toggled on.
  const speakerFocusOn = changes.speakerFocus ?? result.speakerFocus ?? false;
  let cropFilter: string | undefined;
  let speakerFocusInfo = null;
  if (speakerFocusOn) {
    let faces = loadFaces(result.outputDir, result.localFile);
    if (!faces) {
      // No cached faces (e.g. an old run, or detection never ran):
      // detect now, best effort — a miss just means center-crop.
      faces = await detectFaces(result.localFile, result.outputDir);
    }
    if (faces) {
      speakerFocusInfo = buildCropPath(faces, transcript, moment.start, moment.end, changes.focusTrack);
      if (speakerFocusInfo) {
        cropFilter = cropFilterFor(speakerFocusInfo, faces.width, faces.height);
      }
    }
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
    captionOffsetMs: changes.captionOffsetMs ?? loadConfig().captionOffsetMs ?? 0,
    // Overrides persist: a title/description/tags set by an earlier
    // rebuild survives a later rebuild that does not re-supply them
    // (otherwise changing the tags would wipe a custom description).
    titleOverride: changes.title ?? clip.titleOverride,
    descriptionOverride: changes.description ?? clip.descriptionOverride,
    tagsOverride: changes.tags ?? clip.tagsOverride,
    cropFilter,
    speakerFocusInfo,
  });
  // Keep the original score unless the moment changed.
  if (!changes.moment) rebuilt.score = clip.score;
  rebuilt.exported = false;
  // Thumbnail choice: a pure swap needs no re-render, but if we rebuilt
  // anyway, keep the user's chosen thumbnail (1 or 2).
  const choice = changes.thumbnailChoice ?? clip.thumbnailChoice ?? 1;
  rebuilt.thumbnailChoice = choice;
  if (choice === 2) {
    const primary = rebuilt.thumbnail;
    rebuilt.thumbnail = rebuilt.thumbnailAlt;
    rebuilt.thumbnailAlt = primary;
  }
  result.clips[clipIndex - 1] = rebuilt;
  if (changes.title) {
    await makeThumbnail(result.localFile, rebuilt.start + rebuilt.duration / 2, rebuilt.title, rebuilt.thumbnail);
  }
  saveResult(result);
  return rebuilt;
}

/** Run several inputs one after another (queue / batch). Reports queue
 * progress (video i of n, with percentage) through onProgress. An input
 * with an interrupted run is resumed automatically instead of restarted. */
export async function runQueue(
  inputs: string[],
  opts: Omit<PipelineOptions, "input">,
): Promise<RunResult[]> {
  const results: RunResult[] = [];
  for (let i = 0; i < inputs.length; i++) {
    opts.onProgress?.("queue", i, inputs.length);
    const resumable = findResumableRun(opts.outputDir, inputs[i]);
    if (resumable) {
      console.log(`Resuming interrupted job for ${inputs[i]} (${resumable.state.clipStatus.filter((c) => c.status === "done").length}/${resumable.state.clipStatus.length} clips done).`);
    }
    results.push(await runPipeline({ ...opts, input: inputs[i], resumeDir: resumable?.dir }));
    opts.onProgress?.("queue", i + 1, inputs.length);
  }
  return results;
}

export function printProgress(stage: string, done: number, total: number): void {
  process.stdout.write(`\r${stage} ${progressBar(done, total)}`);
  if (done >= total) process.stdout.write("\n");
}
