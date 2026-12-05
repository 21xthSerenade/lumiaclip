// Input handling: local file by path, or a social media link downloaded
// with yt-dlp. Every failure carries a fallback and a clear message.

import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { venvBin } from "./config.js";
import { lumiaError, type LumiaError } from "./types.js";
import { commandExists, runCmd } from "./util.js";

const VIDEO_EXTS = new Set([
  ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".mpg", ".mpeg", ".flv", ".wmv",
]);

export function isUrl(input: string): boolean {
  return /^https?:\/\//i.test(input.trim());
}

export function isVideoFile(path: string): boolean {
  return existsSync(path) && VIDEO_EXTS.has(extname(path).toLowerCase());
}

export interface ResolvedInput {
  file: string;
  sourceType: "file" | "url";
  source: string;
  /** Video title from yt-dlp (URL inputs only, best effort). Used to look
   * up real song lyrics; undefined when yt-dlp could not provide it. */
  videoTitle?: string;
}

function ytDlpCandidates(): string[] {
  const cands = [venvBin("yt-dlp"), "yt-dlp"];
  return cands;
}

async function findYtDlp(): Promise<string | null> {
  for (const c of ytDlpCandidates()) {
    if (c.includes("/")) {
      if (existsSync(c)) return c;
    } else if (await commandExists(c)) {
      return c;
    }
  }
  return null;
}

/**
 * Turn yt-dlp's stderr chunks into a 0-100 progress callback. yt-dlp prints
 * `[download]  45.2% of 10.00MiB ...` lines, rewriting them with \r, and
 * chunks can split a line in half — so buffer and split on \r / \n. The
 * video and audio parts are downloaded separately, so the percentage can
 * reset between parts; the highest value seen is kept so the bar never
 * moves backwards.
 */
export function createDownloadProgressReporter(
  onPct: (pct: number) => void,
): (chunk: string) => void {
  let bestPct = 0;
  let chunkBuf = "";
  return (chunk: string): void => {
    chunkBuf += chunk;
    const parts = chunkBuf.split(/[\r\n]/);
    chunkBuf = parts.pop() ?? "";
    for (const part of parts) {
      const m = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(part);
      if (m) {
        const pct = Math.min(100, parseFloat(m[1]));
        if (pct > bestPct) {
          bestPct = pct;
          onPct(bestPct);
        }
      }
    }
  };
}

/**
 * Resolve user input to a local video file.
 * - Local path: verified to exist and look like a video.
 * - URL: downloaded with yt-dlp into workDir.
 * `onDownloadProgress` (0-100) is called as yt-dlp reports its own
 * `[download] NN%` lines, so the download stage shows a moving bar instead
 * of sitting at 0% for the whole download.
 * Throws LumiaError with a fallback message on every failure path.
 */
export async function resolveInput(
  input: string,
  workDir: string,
  onDownloadProgress?: (pct: number) => void,
): Promise<ResolvedInput> {
  const trimmed = input.trim().replace(/^["']|["']$/g, ""); // strip quotes from drag & drop
  if (!trimmed) {
    throw lumiaError(
      "input_empty",
      "No input given. Provide a video file path or a social media link.",
      "Drag & drop a video file into the terminal, or paste a YouTube / Twitch / Kick link.",
    );
  }

  if (!isUrl(trimmed)) {
    if (!existsSync(trimmed)) {
      throw lumiaError(
        "file_not_found",
        `File not found: ${trimmed}`,
        "Check the path, or drag & drop the video file into the terminal so the full path is pasted.",
      );
    }
    if (!isVideoFile(trimmed)) {
      throw lumiaError(
        "not_a_video",
        `Not a video file: ${trimmed}`,
        "Provide an .mp4, .mkv, .webm or .mov file, or a link to the video instead.",
      );
    }
    return { file: trimmed, sourceType: "file", source: trimmed };
  }

  // URL path: download with yt-dlp.
  const ytdlp = await findYtDlp();
  if (!ytdlp) {
    throw lumiaError(
      "ytdlp_missing",
      "yt-dlp is not installed, so links cannot be downloaded.",
      "Download the video yourself and give LumiaClip the file path instead, or run: python3 -m pip install yt-dlp",
    );
  }

  const outTemplate = join(workDir, "source.%(ext)s");
  const reportPct = onDownloadProgress
    ? createDownloadProgressReporter(onDownloadProgress)
    : undefined;
  try {
    await runCmd(ytdlp, [
      "-f",
      "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best",
      "--merge-output-format",
      "mp4",
      "--no-playlist",
      "--no-warnings",
      "-o",
      outTemplate,
      trimmed,
    ], { timeoutMs: 15 * 60 * 1000, onProgress: reportPct });
  } catch (e) {
    const err = e as LumiaError;
    throw lumiaError(
      "download_failed",
      `Could not download the link: ${trimmed}. ${err.message}`,
      "The site may block downloads. Download the video yourself (e.g. from the platform app) and give LumiaClip the file path instead.",
    );
  }

  // Find the downloaded file.
  let file = "";
  for (const ext of ["mp4", "mkv", "webm", "mov"]) {
    const p = join(workDir, `source.${ext}`);
    if (existsSync(p)) {
      file = p;
      break;
    }
  }
  if (!file) {
    throw lumiaError(
      "download_failed",
      `Download finished but no video file was produced for: ${trimmed}`,
      "Download the video yourself and give LumiaClip the file path instead.",
    );
  }

  // Best-effort video title (for the lyrics lookup). A failure here is
  // not fatal: the lyrics step is simply skipped without a title.
  let videoTitle: string | undefined;
  try {
    const out = await runCmd(ytdlp, ["--get-title", "--no-playlist", "--no-warnings", trimmed], {
      timeoutMs: 60000,
    });
    const t = out.split("\n").map((l) => l.trim()).filter(Boolean)[0];
    if (t) videoTitle = t;
  } catch {
    // Title unknown; lyrics lookup is skipped.
  }
  return { file, sourceType: "url", source: trimmed, videoTitle };
}

export function sourceLabel(input: string): string {
  return isUrl(input) ? input : basename(input);
}
