// Large still-frame preview in the terminal.
//
// A terminal cannot play smooth video like a GUI, so the CLI preview is a
// LARGE still frame: the clip's middle frame rendered as ANSI half-block
// art (one character = two pixels, 24-bit colour), plus clip info, plus a
// one-key open in the system video player. The v0.2.0 web UI plays the
// video directly; the CLI preview is the honest terminal equivalent.

import { spawn } from "node:child_process";

const ESC = "\x1b[";

/** Extract the middle frame of a video as raw RGB24 pixels. */
function extractFrame(file: string, atSeconds: number, width: number, height: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", [
      "-v", "error",
      "-ss", String(atSeconds),
      "-i", file,
      "-frames:v", "1",
      "-vf", `scale=${width}:${height}`,
      "-f", "rawvideo",
      "-pix_fmt", "rgb24",
      "-",
    ]);
    const chunks: Buffer[] = [];
    let err = "";
    ff.stdout.on("data", (d: Buffer) => chunks.push(d));
    ff.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    ff.on("error", (e) => reject(new Error(`ffmpeg not available: ${e.message}`)));
    ff.on("close", (code) => {
      if (code !== 0) reject(new Error(`Could not extract preview frame: ${err.trim().slice(-200)}`));
      else resolve(Buffer.concat(chunks));
    });
  });
}

function rgb(r: number, g: number, b: number, bg: boolean): string {
  return `${ESC}${bg ? 48 : 38};2;${r};${g};${b}m`;
}

/**
 * Render a video frame as ANSI art.
 * `cols` characters wide; each character is two pixels tall (upper half-block).
 * Returns the art as a string, or a fallback message when it cannot be drawn.
 */
export async function renderFramePreview(
  file: string,
  atSeconds: number,
  cols = 72,
): Promise<string> {
  const rows = Math.floor(cols / 2);
  try {
    const px = await extractFrame(file, atSeconds, cols, rows * 2);
    const lines: string[] = [];
    for (let y = 0; y < rows; y++) {
      let line = "";
      for (let x = 0; x < cols; x++) {
        const top = (y * 2 * cols + x) * 3;
        const bot = ((y * 2 + 1) * cols + x) * 3;
        const tr = px[top] ?? 0, tg = px[top + 1] ?? 0, tb = px[top + 2] ?? 0;
        const br = px[bot] ?? 0, bg = px[bot + 1] ?? 0, bb = px[bot + 2] ?? 0;
        line += `${rgb(tr, tg, tb, false)}${rgb(br, bg, bb, true)}▀`;
      }
      lines.push(line + `${ESC}0m`);
    }
    return lines.join("\n");
  } catch (e) {
    return `(preview unavailable: ${e instanceof Error ? e.message : String(e)})`;
  }
}

/** Open a file or URL in the system default app (video player / browser). */
export function openInPlayer(target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
    const child = spawn(cmd, [target], { stdio: "ignore", detached: true });
    child.on("error", (e) => reject(new Error(`Could not open ${target}: ${e.message}`)));
    child.unref();
    resolve();
  });
}

/** Open a URL in the system browser. Falls back to printing the URL. */
export async function openInBrowser(url: string): Promise<boolean> {
  try {
    await openInPlayer(url);
    return true;
  } catch {
    return false;
  }
}
