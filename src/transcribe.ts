// Whisper transcription wrapper (local, free, no API key).
// Two backends, auto-selected in this order:
//   1. faster-whisper (python/transcribe.py) — preferred where installed.
//      The python that runs it is resolved from candidates, in order:
//      project venv python (.venv/bin/python) → `python` on PATH (the
//      uv-managed one on machines where the system python is 3.14 and
//      has no PyAV wheel) → `python3` on PATH. The first one where
//      `import faster_whisper` succeeds wins; a normal install (venv
//      python with faster-whisper) behaves exactly as before.
//   2. whisper.cpp binary (whisper-cli) — no Python/PyAV needed. This is
//      the backend that works where Python 3.14 has no PyAV
//      wheel and building PyAV from source fails (Cython error).
//   3. No transcriber — empty transcript, fromWhisper=false, uniform split.
// Override with LUMIA_TRANSCRIBER=faster-whisper|whisper-cpp|none.
// Never produce a fake transcript: failure always falls back honestly.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  cacheDir,
  modelDownloadUrl,
  modelPath,
  pythonTranscribeScript,
  venvBin,
  whisperCppDir,
} from "./config.js";
import { lumiaError, type Transcript, type TranscriptSegment, type TranscriptWord } from "./types.js";
import { commandExists, runCmd } from "./util.js";

export type TranscriberBackend = "faster-whisper" | "whisper-cpp" | "none";

function venvPython(): string {
  return venvBin("python");
}

/** A python that can run faster-whisper, with a short label for logs. */
export interface FasterWhisperPython {
  /** Command to run: an absolute venv path, or "python" / "python3". */
  cmd: string;
  /** Short label: "project venv" | "python (uv)" | "python3". */
  label: string;
}

/** Candidate pythons for faster-whisper, in priority order. */
export function fasterWhisperCandidates(): FasterWhisperPython[] {
  return [
    { cmd: venvPython(), label: "project venv" },
    { cmd: "python", label: "python (uv)" },
    { cmd: "python3", label: "python3" },
  ];
}

const FASTER_WHISPER_PROBE_TIMEOUT_MS = 30000;

/** Does this python have faster-whisper importable? */
async function pythonHasFasterWhisper(cmd: string): Promise<boolean> {
  try {
    await runCmd(cmd, ["-c", "import faster_whisper"], { timeoutMs: FASTER_WHISPER_PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

/**
 * First candidate python that can import faster_whisper, or null.
 * Exported so it can be tested with fake candidates; the production
 * path always passes fasterWhisperCandidates().
 */
export async function pickFasterWhisperPython(
  cands: FasterWhisperPython[],
): Promise<FasterWhisperPython | null> {
  for (const c of cands) {
    if (c.cmd.includes("/")) {
      if (!existsSync(c.cmd)) continue;
    } else if (!(await commandExists(c.cmd))) {
      continue;
    }
    if (await pythonHasFasterWhisper(c.cmd)) return c;
  }
  return null;
}

let cachedFasterWhisperPython: FasterWhisperPython | null | undefined;

/** Resolve the python to run faster-whisper with (cached per process). */
export async function resolveFasterWhisperPython(): Promise<FasterWhisperPython | null> {
  if (cachedFasterWhisperPython !== undefined) return cachedFasterWhisperPython;
  cachedFasterWhisperPython = await pickFasterWhisperPython(fasterWhisperCandidates());
  return cachedFasterWhisperPython;
}

export async function whisperAvailable(): Promise<boolean> {
  return (await resolveFasterWhisperPython()) !== null;
}

/**
 * OpenCV version for a python, or null when cv2 is not importable there.
 * OpenCV is an optional capability (face tracking is a future feature),
 * so callers must never treat null as a failure of the run.
 */
export async function pythonCv2Version(cmd: string): Promise<string | null> {
  try {
    const out = await runCmd(cmd, ["-c", "import cv2; print(cv2.__version__)"], {
      timeoutMs: 15000,
    });
    const v = out.trim().split("\n")[0]?.trim() ?? "";
    return v === "" ? null : v;
  } catch {
    return null;
  }
}

/** Candidate locations for the whisper.cpp binary, in priority order. */
function whisperCppCandidates(): string[] {
  const cands: string[] = [];
  if (process.env.LUMIA_WHISPER_CPP_BIN) cands.push(process.env.LUMIA_WHISPER_CPP_BIN);
  const buildBin = join(whisperCppDir(), "build", "bin");
  cands.push(join(buildBin, "whisper-cli"));
  cands.push(join(buildBin, "main"));
  cands.push("whisper-cli");
  cands.push("main");
  return cands;
}

/** First usable whisper.cpp binary, or null. */
export async function whisperCppBin(): Promise<string | null> {
  for (const c of whisperCppCandidates()) {
    if (c.includes("/")) {
      if (existsSync(c)) return c;
    } else if (await commandExists(c)) {
      return c;
    }
  }
  return null;
}

export async function whisperCppAvailable(): Promise<boolean> {
  return (await whisperCppBin()) !== null;
}

/**
 * Make sure the ggml model file exists, downloading it on first use from the
 * official HuggingFace repo. Returns the model path. Throws a plain-language
 * error when the download fails (offline) so the caller can fall back.
 */
export async function ensureModel(model: string): Promise<string> {
  const path = modelPath(model);
  if (existsSync(path)) return path;
  mkdirSync(join(cacheDir(), "models"), { recursive: true });
  const url = modelDownloadUrl(model);
  try {
    await runCmd("curl", ["-fL", "--connect-timeout", "30", "-o", path, url], {
      timeoutMs: 10 * 60 * 1000,
    });
  } catch {
    throw lumiaError(
      "model_download",
      `Could not download the Whisper model (${model}) from HuggingFace. Check your internet connection and try again, or run scripts/setup.sh to set it up.`,
    );
  }
  if (!existsSync(path)) {
    throw lumiaError("model_download", `Whisper model download did not produce ${path}.`);
  }
  return path;
}

/** Which transcription backend will be used (env override wins). */
export async function detectTranscriber(): Promise<TranscriberBackend> {
  const forced = (process.env.LUMIA_TRANSCRIBER ?? "").trim().toLowerCase();
  if (forced === "faster-whisper" || forced === "whisper-cpp" || forced === "none") {
    return forced;
  }
  if (await whisperAvailable()) return "faster-whisper";
  if (await whisperCppAvailable()) return "whisper-cpp";
  return "none";
}

interface WhisperCppJson {
  result?: { language?: string };
  transcription?: Array<{
    offsets?: { from?: number; to?: number };
    text?: string;
    tokens?: Array<{
      text?: string;
      offsets?: { from?: number; to?: number };
    }>;
  }>;
}

function msToSec(ms: number | undefined): number | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  return ms / 1000;
}

/**
 * Convert a whisper.cpp --output-json-full file into our Transcript shape.
 * Token offsets are in milliseconds; tokens without timestamps are spread
 * evenly across the segment so captions never lose a word.
 */
function whisperCppToTranscript(raw: WhisperCppJson, fallbackLang: string): Transcript {
  const segments: TranscriptSegment[] = [];
  for (const seg of raw.transcription ?? []) {
    const start = msToSec(seg.offsets?.from) ?? 0;
    const end = msToSec(seg.offsets?.to) ?? start;
    // Strip stray opening/closing quote artifacts whisper.cpp sometimes
    // emits at segment edges; the words themselves are unaffected.
    const text = (seg.text ?? "").trim().replace(/^[“”"']+|[“”"']+$/g, "").trim();
    if (end <= start && text === "") continue;
    const tokens = (seg.tokens ?? []).filter((tok) => {
      const t = (tok.text ?? "").trim();
      // Drop special tokens ([_BEG_] etc.) and punctuation-only tokens
      // (".", ",", "?") — whisper.cpp emits them as separate tokens, and
      // they would otherwise render as stray karaoke words in captions.
      // The segment text still carries the punctuation.
      return t !== "" && !/^\[.*\]$/.test(t) && /[\p{L}\p{N}]/u.test(t);
    });
    const words: TranscriptWord[] = [];
    const timed = tokens.filter((tok) => msToSec(tok.offsets?.from) !== null && msToSec(tok.offsets?.to) !== null);
    if (timed.length === tokens.length && tokens.length > 0) {
      for (const tok of tokens) {
        words.push({
          word: (tok.text ?? "").trim(),
          start: msToSec(tok.offsets?.from) as number,
          end: msToSec(tok.offsets?.to) as number,
        });
      }
    } else if (tokens.length > 0 && end > start) {
      // Some tokens lack timestamps: spread them evenly by character length.
      const totalChars = tokens.reduce((n, tok) => n + (tok.text ?? "").trim().length, 0) || 1;
      let cursor = start;
      for (const tok of tokens) {
        const w = (tok.text ?? "").trim();
        const span = ((end - start) * w.length) / totalChars;
        words.push({ word: w, start: cursor, end: cursor + span });
        cursor += span;
      }
    }
    segments.push({ start, end: Math.max(end, start), text, words });
  }
  return {
    language: raw.result?.language || fallbackLang,
    segments,
    fromWhisper: true,
    duration: 0,
    source: "whisper",
  };
}

/**
 * Turn whisper-cli's segment lines into a 0-100 progress callback.
 * With --no-prints whisper-cli prints one line per decoded segment to
 * stdout, e.g. `[00:00:07.360 --> 00:00:14.460]   "text..."`, in order as
 * the audio is processed. The end timestamp of the latest segment divided
 * by the media duration is the transcription progress. Chunks can split a
 * line in half, so buffer until a full line arrives; keep the highest
 * value seen so the bar never moves backwards.
 */
export function createWhisperProgressReporter(
  mediaDuration: number,
  onPct: (pct: number) => void,
): (chunk: string) => void {
  let bestPct = 0;
  let chunkBuf = "";
  return (chunk: string): void => {
    chunkBuf += chunk;
    const lines = chunkBuf.split("\n");
    chunkBuf = lines.pop() ?? "";
    for (const line of lines) {
      const m = /-->\s*(\d\d):(\d\d):(\d\d(?:\.\d+)?)\]/.exec(line);
      if (m && mediaDuration > 0) {
        const endSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        const pct = Math.min(100, (endSec / mediaDuration) * 100);
        if (pct > bestPct) {
          bestPct = pct;
          onPct(bestPct);
        }
      }
    }
  };
}

/** Transcribe with the whisper.cpp binary. Throws on failure. */
async function transcribeWithWhisperCpp(
  mediaFile: string,
  workDir: string,
  lang: string,
  model: string,
  mediaDuration?: number,
  onProgress?: (pct: number) => void,
): Promise<Transcript> {
  const bin = await whisperCppBin();
  if (!bin) throw lumiaError("transcriber", "whisper.cpp binary (whisper-cli) was not found.");
  const modelFile = await ensureModel(model);

  // whisper.cpp reads wav directly; extract 16 kHz mono audio first so any
  // input format works (same input handling as faster-whisper's PyAV path).
  const wavPath = join(workDir, "whisper-cpp.wav");
  await runCmd(
    "ffmpeg",
    ["-y", "-v", "error", "-i", mediaFile, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", wavPath],
    { timeoutMs: 10 * 60 * 1000 },
  );

  const prefix = join(workDir, "whisper-cpp-out");
  const cliLang = lang === "auto" ? "auto" : lang;
  const reportPct =
    mediaDuration && mediaDuration > 0 && onProgress
      ? createWhisperProgressReporter(mediaDuration, onProgress)
      : undefined;
  await runCmd(
    bin,
    ["-m", modelFile, "-l", cliLang, "-ojf", "-of", prefix, "-f", wavPath, "--no-prints"],
    { timeoutMs: 30 * 60 * 1000, onProgress: reportPct },
  );
  const raw = JSON.parse(readFileSync(`${prefix}.json`, "utf-8")) as WhisperCppJson;
  const transcript = whisperCppToTranscript(raw, lang === "auto" ? "en" : lang);
  // Write transcript.json too (v0.1.16 wart fix): the faster-whisper
  // path writes it (its python script takes --output transcript.json),
  // but this path only wrote whisper-cpp-out.json, so direct callers of
  // transcribe() (MCP transcribe_video, agent scripts) found no
  // transcript.json after a whisper.cpp run. Same shape as the
  // faster-whisper file; the pipeline overwrites it with the full
  // transcript (source/sourceDetail) afterwards.
  transcript.sourceDetail = "whisper-cpp";
  writeFileSync(
    join(workDir, "transcript.json"),
    JSON.stringify(
      {
        language: transcript.language,
        segments: transcript.segments,
        fromWhisper: true,
        duration: 0,
        source: "whisper",
        sourceDetail: "whisper-cpp",
      },
      null,
      2,
    ),
    "utf-8",
  );
  return transcript;
}

/** Is the faster-whisper model already in the HuggingFace cache?
 * When it is, transcription runs with HF_HUB_OFFLINE=1 so the library
 * never phones home to check for a new revision: through a slow or
 * intercepting proxy that check stalls for ~2 minutes (proven on the
 * VM 2026-12-05: 1m57s for a 70 s video, 8 s of it real work). When
 * the model is NOT cached yet, offline mode stays off so the first
 * download can still happen. */
function fasterWhisperModelCached(model: string): boolean {
  const hfHome = process.env.HF_HOME || join(homedir(), ".cache", "huggingface");
  return existsSync(join(hfHome, "hub", `models--Systran--faster-whisper-${model}`));
}

/** Transcribe with faster-whisper (python/transcribe.py). Throws on failure. */
async function transcribeWithFasterWhisper(
  mediaFile: string,
  workDir: string,
  lang: string,
  model: string,
): Promise<Transcript> {
  const py = await resolveFasterWhisperPython();
  if (!py) {
    throw lumiaError(
      "transcriber",
      "No python with faster-whisper was found (checked the project venv, `python`, and `python3`).",
    );
  }
  const outPath = join(workDir, "transcript.json");
  await runCmd(
    py.cmd,
    [
      pythonTranscribeScript(),
      mediaFile,
      "--model",
      model,
      "--language",
      lang,
      "--word-timestamps",
      "--output",
      outPath,
    ],
    {
      timeoutMs: 30 * 60 * 1000,
      env: fasterWhisperModelCached(model) ? { HF_HUB_OFFLINE: "1" } : undefined,
    },
  );
  const raw = JSON.parse(readFileSync(outPath, "utf-8")) as {
    language: string;
    segments: TranscriptSegment[];
    error?: string;
  };
  if (raw.error) throw lumiaError("transcribe", raw.error);
  return {
    language: raw.language || "en",
    segments: raw.segments ?? [],
    fromWhisper: true,
    duration: 0,
    source: "whisper",
    // Which python actually ran, so a run log shows it (a file path or a
    // command name is not a secret).
    sourceDetail: `faster-whisper via ${py.label}`,
  };
}

function emptyTranscript(lang: string): Transcript {
  return { language: lang, segments: [], fromWhisper: false, duration: 0, source: "none" };
}

/**
 * Transcribe a media file. Returns a Transcript plus which backend produced
 * it. When no backend works, returns a fallback transcript with no segments
 * (fromWhisper=false) and records the reason in `fallbackReason`, so the
 * caller can use uniform splitting instead of failing the whole run.
 */
export async function transcribe(
  mediaFile: string,
  workDir: string,
  opts: {
    language?: string;
    model?: string;
    /** Total media seconds; needed to turn whisper-cli's segment
     * timestamps into a 0-100 progress value. */
    mediaDuration?: number;
    /** Called with transcription progress (0-100). Only the whisper.cpp
     * backend reports it; faster-whisper stays silent until it finishes. */
    onProgress?: (pct: number) => void;
  } = {},
): Promise<{ transcript: Transcript; fallbackReason?: string; backend: TranscriberBackend }> {
  const lang = opts.language ?? "auto";
  const model = opts.model ?? "tiny";
  const langOut = lang === "auto" ? "en" : lang;
  const backend = await detectTranscriber();

  if (backend === "none") {
    return {
      transcript: emptyTranscript(langOut),
      backend,
      fallbackReason:
        "No transcription backend is installed (neither faster-whisper nor whisper.cpp), so no transcript was made. Clips were cut by equal time split instead. Run: lumia doctor",
    };
  }

  // Preferred backend first; if it fails, try the other one before giving up.
  const order: TranscriberBackend[] =
    backend === "faster-whisper" ? ["faster-whisper", "whisper-cpp"] : ["whisper-cpp", "faster-whisper"];
  const errors: string[] = [];
  for (const b of order) {
    try {
      const transcript =
        b === "faster-whisper"
          ? await transcribeWithFasterWhisper(mediaFile, workDir, lang, model)
          : await transcribeWithWhisperCpp(
              mediaFile,
              workDir,
              lang,
              model,
              opts.mediaDuration,
              opts.onProgress,
            );
      return { transcript, backend: b };
    } catch (e) {
      // Keep only the last line: subprocess failures carry a raw traceback,
      // and the user should see the reason, not the stack.
      const msg = e instanceof Error ? e.message : String(e);
      const lines = msg.split("\n").map((l) => l.trim()).filter(Boolean);
      errors.push(lines[lines.length - 1] ?? msg);
    }
  }
  return {
    transcript: emptyTranscript(langOut),
    backend: "none",
    fallbackReason: `Whisper transcription failed (${errors.join(" | ")}). Clips were cut by equal time split instead.`,
  };
}
