// Whisper transcription wrapper (local faster-whisper via python/transcribe.py).
// Falls back to a uniform split when no Whisper is available, and says so.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pythonTranscribeScript, venvBin } from "./config.js";
import { lumiaError, type Transcript, type TranscriptSegment } from "./types.js";
import { runCmd } from "./util.js";

function venvPython(): string {
  return venvBin("python");
}

export async function whisperAvailable(): Promise<boolean> {
  if (!existsSync(venvPython())) return false;
  try {
    await runCmd(venvPython(), ["-c", "import faster_whisper"], { timeoutMs: 30000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Transcribe a media file. Returns a Transcript.
 * When Whisper is missing or fails, returns a fallback transcript with no
 * segments (fromWhisper=false) and records the reason in `fallbackReason`,
 * so the caller can use uniform splitting instead of failing the whole run.
 */
export async function transcribe(
  mediaFile: string,
  workDir: string,
  opts: { language?: string; model?: string } = {},
): Promise<{ transcript: Transcript; fallbackReason?: string }> {
  const outPath = join(workDir, "transcript.json");
  const lang = opts.language ?? "auto";
  const model = opts.model ?? "tiny";

  if (!(await whisperAvailable())) {
    return {
      transcript: { language: lang === "auto" ? "en" : lang, segments: [], fromWhisper: false, duration: 0 },
      fallbackReason:
        "Whisper (faster-whisper) is not installed, so no transcript was made. Clips were cut by equal time split instead. Install it with: python3 -m pip install faster-whisper",
    };
  }

  try {
    await runCmd(
      venvPython(),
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
      { timeoutMs: 30 * 60 * 1000 },
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      transcript: { language: lang === "auto" ? "en" : lang, segments: [], fromWhisper: false, duration: 0 },
      fallbackReason: `Whisper transcription failed (${msg}). Clips were cut by equal time split instead.`,
    };
  }

  try {
    const raw = JSON.parse(readFileSync(outPath, "utf-8")) as {
      language: string;
      segments: TranscriptSegment[];
      error?: string;
    };
    if (raw.error) throw lumiaError("transcribe", raw.error);
    return {
      transcript: {
        language: raw.language || "en",
        segments: raw.segments ?? [],
        fromWhisper: true,
        duration: 0,
      },
    };
  } catch (e) {
    if (e instanceof Error && (e as { code?: string }).code === "transcribe") throw e;
    return {
      transcript: { language: "en", segments: [], fromWhisper: false, duration: 0 },
      fallbackReason: "Whisper output could not be read. Clips were cut by equal time split instead.",
    };
  }
}
