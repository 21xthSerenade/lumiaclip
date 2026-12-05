// Small shell / ffmpeg helpers shared by the pipeline and the MCP server.

import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { join } from "node:path";
import { lumiaError } from "./types.js";

export interface RunOptions {
  timeoutMs?: number;
  /** Called with each stdout AND stderr chunk. Progress lives on stdout
   * for yt-dlp and whisper-cli, so both streams are forwarded — callers
   * filter for the lines they care about. */
  onProgress?: (line: string) => void;
  /** Extra environment variables for the child (merged over process.env). */
  env?: NodeJS.ProcessEnv;
}

/** Children currently running, so a Ctrl+C handler can kill them. */
const runningChildren = new Set<ReturnType<typeof spawn>>();

/** SIGTERM every running child (download / transcribe / render). Used by
 * the Ctrl+C handler; the broken stdio pipes finish off any straggler. */
export function killRunningChildren(): void {
  for (const child of runningChildren) {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

/** Run a command, resolve with stdout, reject with a LumiaError on failure. */
export function runCmd(
  cmd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...opts.env },
    });
    runningChildren.add(child);
    const done = (): void => {
      runningChildren.delete(child);
    };
    let out = "";
    let err = "";
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          child.kill("SIGKILL");
          reject(lumiaError("timeout", `Command timed out: ${cmd} ${args.join(" ")}`));
        }, opts.timeoutMs)
      : undefined;
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (opts.onProgress) opts.onProgress(d.toString());
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString();
      if (opts.onProgress) opts.onProgress(d.toString());
    });
    child.on("error", (e) => {
      done();
      if (timer) clearTimeout(timer);
      reject(lumiaError("spawn", `Could not run ${cmd}: ${e.message}`));
    });
    child.on("close", (code) => {
      done();
      if (timer) clearTimeout(timer);
      if (code === 0) resolve(out);
      else
        reject(
          lumiaError(
            "command_failed",
            `Command failed (${cmd} ${args.join(" ")}), exit ${code}: ${err.trim().slice(-500)}`,
          ),
        );
    });
  });
}

export function which(cmd: string): boolean {
  // Cheap synchronous check via `command -v` through execFile.
  // Callers that need a boolean use this async wrapper instead.
  return existsSync(`/usr/bin/${cmd}`) || existsSync(`/usr/local/bin/${cmd}`);
}

export async function commandExists(cmd: string): Promise<boolean> {
  // NOTE: do not spawn `command -v` — `command` is a shell builtin, not a
  // binary, so spawn fails everywhere; and the `which` binary does not
  // exist on some systems. Scan PATH directly: works on Linux, macOS and Windows.
  if (cmd.includes("/")) {
    try {
      accessSync(cmd, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  const path = process.env.PATH ?? "";
  for (const dir of path.split(":")) {
    if (!dir) continue;
    try {
      accessSync(join(dir, cmd), constants.X_OK);
      return true;
    } catch {
      // Not here, keep looking.
    }
  }
  return false;
}

/** Duration of a media file in seconds, via ffprobe. */
export async function probeDuration(file: string): Promise<number> {
  const out = await runCmd("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "csv=p=0",
    file,
  ]);
  const n = parseFloat(out.trim());
  if (!Number.isFinite(n) || n <= 0) {
    throw lumiaError("probe", `Could not read duration of ${file}. The file may be corrupt or unsupported.`);
  }
  return n;
}

/** Video dimensions via ffprobe. */
export async function probeSize(file: string): Promise<{ width: number; height: number }> {
  const out = await runCmd("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    "-of",
    "csv=p=0",
    file,
  ]);
  const [w, h] = out.trim().split(",").map((s) => parseInt(s, 10));
  if (!w || !h) throw lumiaError("probe", `Could not read video size of ${file}.`);
  return { width: w, height: h };
}

/** True when a transcript segment is a non-speech marker Whisper emits for music, applause, silence, etc. */
export function isNonSpeech(text: string): boolean {
  return /^\[.*\]$/.test(text.trim());
}

export function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "clip";
}

/** Simple text progress bar line, e.g. [####------] 42% */
export function progressBar(done: number, total: number, width = 24): string {
  const frac = total > 0 ? Math.min(1, done / total) : 0;
  const filled = Math.round(frac * width);
  return `[${"#".repeat(filled)}${"-".repeat(width - filled)}] ${Math.round(frac * 100)}%`;
}
