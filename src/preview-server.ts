// Tiny local preview server: serves a run's clips over HTTP on localhost so
// the user can preview a clip in their BROWSER (a real video player) from
// the CLI results screen.
//
// Why HTTP instead of file:// ? Browsers handle <video> over http://
// reliably (including seeking via Range requests); file:// playback of local
// video is blocked or flaky in several browsers. The server binds only to
// 127.0.0.1, serves only the one run directory, and stops when the user
// leaves the results screen.

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, extname, join } from "node:path";
import type { RunResult } from "./types.js";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
};

function safeJoin(dir: string, name: string): string | null {
  const clean = basename(name);
  if (clean !== name || clean.includes("..")) return null;
  const p = join(dir, clean);
  return existsSync(p) ? p : null;
}

function clipPage(result: RunResult, clipIndex: number): string {
  const clip = result.clips.find((c) => c.index === clipIndex);
  if (!clip) return "<h1>Clip not found</h1>";
  const file = basename(clip.file);
  const thumb = basename(clip.thumbnail);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(clip.title)} — LumiaClip preview</title>
<style>body{background:#06070b;color:#fff;font-family:sans-serif;max-width:480px;margin:24px auto;padding:0 16px}
video{width:100%;border-radius:12px;background:#000}h1{font-size:18px}a{color:#64bace}</style></head>
<body>
<h1>${esc(clip.title)}</h1>
<video src="/file/${file}" controls autoplay loop playsinline></video>
<p><strong>Score:</strong> ${clip.score} &nbsp; <strong>Duration:</strong> ${Math.round(clip.duration)}s</p>
<p>${esc(clip.description)}</p>
<p><strong>Tags:</strong> ${esc(clip.tags.join(", "))}</p>
<p><img src="/file/${thumb}" alt="thumbnail" style="width:100%;border-radius:12px"></p>
<p><a href="/">← All clips</a> &nbsp; <a href="/file/${file}" download>Download this clip</a></p>
</body></html>`;
}

function indexPage(result: RunResult): string {
  const rows = result.clips.map((c) => {
    const file = basename(c.file);
    return `<li><a href="/clip/${c.index}">${c.title}</a> — ${Math.round(c.duration)}s, score ${c.score}</li>`;
  }).join("\n");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>LumiaClip preview — ${result.source}</title>
<style>body{background:#06070b;color:#fff;font-family:sans-serif;max-width:640px;margin:24px auto;padding:0 16px}
a{color:#64bace}li{margin:8px 0}</style></head>
<body><h1>LumiaClip preview</h1><p>${result.source} — ${result.clips.length} clips</p><ul>${rows}</ul></body></html>`;
}

export interface PreviewServer {
  url: string;
  close: () => void;
}

/** Start the preview server for one run. Resolves with the base URL. */
export function startPreviewServer(result: RunResult): Promise<PreviewServer> {
  return new Promise((resolve, reject) => {
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname === "/") {
          res.writeHead(200, { "Content-Type": MIME[".html"] });
          res.end(indexPage(result));
          return;
        }
        const clipMatch = url.pathname.match(/^\/clip\/(\d+)$/);
        if (clipMatch) {
          res.writeHead(200, { "Content-Type": MIME[".html"] });
          res.end(clipPage(result, parseInt(clipMatch[1], 10)));
          return;
        }
        const fileMatch = url.pathname.match(/^\/file\/(.+)$/);
        if (fileMatch) {
          const file = safeJoin(result.outputDir, decodeURIComponent(fileMatch[1]));
          if (!file) {
            res.writeHead(404);
            res.end("Not found");
            return;
          }
          const size = statSync(file).size;
          const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
          const range = req.headers.range;
          if (range) {
            const m = range.match(/bytes=(\d+)-(\d*)/);
            if (m) {
              const start = parseInt(m[1], 10);
              const end = m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
              // Invalid range (starts past the end of the file, or an empty
              // window): answer 416 instead of crashing. A bad Range header
              // must never kill the preview server (and the CLI with it).
              if (start >= size || end < start) {
                res.writeHead(416, {
                  "Content-Range": `bytes */${size}`,
                  "Accept-Ranges": "bytes",
                });
                res.end();
                return;
              }
              res.writeHead(206, {
                "Content-Type": type,
                "Content-Range": `bytes ${start}-${end}/${size}`,
                "Accept-Ranges": "bytes",
                "Content-Length": end - start + 1,
              });
              const stream = createReadStream(file, { start, end });
              stream.on("error", () => {
                if (!res.headersSent) res.writeHead(500);
                res.end();
              });
              stream.pipe(res);
              return;
            }
          }
          res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
          const stream = createReadStream(file);
          stream.on("error", () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          });
          stream.pipe(res);
          return;
        }
        res.writeHead(404);
        res.end("Not found");
      } catch {
        // Headers may already be sent (e.g. a stream failed mid-response):
        // never write them twice, that crashes the server process.
        if (!res.headersSent) res.writeHead(500);
        res.end("Server error");
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => server.close(),
      });
    });
  });
}
