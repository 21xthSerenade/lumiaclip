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
 * Resolve user input to a local video file.
 * - Local path: verified to exist and look like a video.
 * - URL: downloaded with yt-dlp into workDir.
 * Throws LumiaError with a fallback message on every failure path.
 */
export async function resolveInput(input: string, workDir: string): Promise<ResolvedInput> {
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
    ], { timeoutMs: 15 * 60 * 1000 });
  } catch (e) {
    const err = e as LumiaError;
    throw lumiaError(
      "download_failed",
      `Could not download the link: ${trimmed}. ${err.message}`,
      "The site may block downloads. Download the video yourself (e.g. from the platform app) and give LumiaClip the file path instead.",
    );
  }

  // Find the downloaded file.
  for (const ext of ["mp4", "mkv", "webm", "mov"]) {
    const p = join(workDir, `source.${ext}`);
    if (existsSync(p)) return { file: p, sourceType: "url", source: trimmed };
  }
  throw lumiaError(
    "download_failed",
    `Download finished but no video file was produced for: ${trimmed}`,
    "Download the video yourself and give LumiaClip the file path instead.",
  );
}

export function sourceLabel(input: string): string {
  return isUrl(input) ? input : basename(input);
}
