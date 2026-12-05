#!/usr/bin/env node
// LumiaClip MCP server (stdio). The core of LumiaClip: every step of the
// clipping job is a tool, so Lumia Agent (or any MCP-capable AI agent) can
// drive the whole pipeline.
//
// Tools:
//   download_video    Resolve a file path or download a social media link
//   transcribe_video  Transcribe with local Whisper (faster-whisper)
//   analyse_moments   Score transcript segments, pick the best moments
//   cut_clips         Cut vertical 9:16 clips with burned-in captions
//   clip_assets       Title, description, SEO tags, thumbnail for a clip
//   list_results      List past runs and their clips
//   clip_video        Full pipeline in one call
//
// Run: lumiaclip-mcp   (or: node dist/mcp.js)
// MCP config: { "mcpServers": { "lumiaclip": {
//   "command": "node", "args": ["<repo>/dist/mcp.js"] } } }
//
// The tool definitions live in createMcpServer() (below) so the stdio
// transport (this file's main) and the HTTP transport (mcp-http.ts)
// build their server from the same factory — the two transports can
// never offer different tools.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { pickMoments, uniformSplit } from "./analyze.js";
import { buildClip } from "./clip.js";
import { loadConfig, platformById, VERSION } from "./config.js";
import { resolveInput } from "./download.js";
import { buildCropPath, cropFilterFor, detectFaces } from "./faces.js";
import { listProjects, runPipeline } from "./pipeline.js";
import { obtainTranscript } from "./subtitles.js";
import type { ClipAsset, FaceData, Moment, RunResult, Transcript } from "./types.js";
import { probeDuration } from "./util.js";
import { makeDescription, makeTags, makeTitle } from "./metadata.js";
import { makeThumbnail } from "./clip.js";

function text(s: string) {
  return { content: [{ type: "text" as const, text: s }] };
}

function errText(e: unknown): ReturnType<typeof text> {
  const err = e as Error & { fallback?: string };
  return text(`Error: ${err.message}${err.fallback ? `\nFallback: ${err.fallback}` : ""}`);
}

/** Create a fresh MCP server with all 7 tools registered. Call it once
 * per transport (stdio main, or once per HTTP session in mcp-http.ts).
 * Tool handlers read the config fresh on every call, so a server built
 * from this factory is safe to create per session. */
export function createMcpServer(): McpServer {
  const server = new McpServer({ name: "lumiaclip", version: VERSION });

  server.tool(
    "download_video",
    "Resolve a video input to a local file. Give a local file path, or a social media link (YouTube, Twitch, Kick, other streaming sites) which is downloaded with yt-dlp. Returns the local file path.",
    { input: z.string().describe("Local video file path or social media link") },
    async ({ input }) => {
      try {
        const workDir = join(loadConfig().outputDir, "mcp-tmp");
        mkdirSync(workDir, { recursive: true });
        const resolved = await resolveInput(input, workDir);
        return text(JSON.stringify({ file: resolved.file, sourceType: resolved.sourceType, source: resolved.source }, null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    "transcribe_video",
    "Get a word-timed transcript for a video file, subtitle-first: embedded subtitles or a sidecar subtitle file next to the video win first, then local Whisper (faster-whisper or whisper.cpp, free, no API keys). Returns word-timed transcript segments plus which source produced them. If no transcriber is available, returns an empty transcript with fromWhisper=false and a fallback note.",
    {
      file: z.string().describe("Local video file path"),
      language: z.string().optional().describe("Content language: en, id, or auto (default auto)"),
    },
    async ({ file, language }) => {
      try {
        const workDir = join(loadConfig().outputDir, "mcp-tmp");
        mkdirSync(workDir, { recursive: true });
        const duration = await probeDuration(file);
        const { transcript, fallbackReason, backend, note } = await obtainTranscript({
          file,
          sourceType: "file",
          source: file,
          language: language ?? "auto",
          workDir,
          duration,
        });
        transcript.duration = duration;
        return text(JSON.stringify({ ...transcript, backend: backend ?? transcript.source, fallbackReason: fallbackReason ?? null, note: note ?? null }, null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    "analyse_moments",
    "Score transcript segments for clip-worthiness (hook, complete thought, pace, energy) and pick the best non-overlapping moments of the target length. Returns ranked moments with scores and reasons.",
    {
      transcript: z.object({
        language: z.string(),
        duration: z.number(),
        segments: z.array(z.object({
          start: z.number(),
          end: z.number(),
          text: z.string(),
          words: z.array(z.object({ word: z.string(), start: z.number(), end: z.number() })).optional(),
        })),
      }).describe("Transcript object as returned by transcribe_video"),
      targetLength: z.number().optional().describe("Desired clip length in seconds (default 30)"),
      maxClips: z.number().optional().describe("Maximum moments to return (default 5)"),
    },
    async ({ transcript, targetLength, maxClips }) => {
      try {
        const t: Transcript = {
          language: transcript.language,
          duration: transcript.duration,
          fromWhisper: true,
          source: "whisper",
          segments: transcript.segments.map((s) => ({ ...s, words: s.words ?? [] })),
        };
        const len = targetLength ?? 30;
        let moments: Moment[] = t.segments.length > 0
          ? pickMoments(t, len, maxClips ?? 5)
          : [];
        if (moments.length === 0) {
          moments = uniformSplit(t.duration, len).slice(0, maxClips ?? 5);
        }
        return text(JSON.stringify(moments, null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    "cut_clips",
    "Cut vertical 9:16 clips from a video for the given moments, with word-timed captions burned in (when a transcript is supplied). Returns clip files with scores.",
    {
      file: z.string().describe("Local video file path"),
      moments: z.array(z.object({
        start: z.number(),
        end: z.number(),
        score: z.number().optional(),
        text: z.string().optional(),
      })).describe("Moments to cut, as returned by analyse_moments"),
      transcript: z.object({
        language: z.string(),
        duration: z.number(),
        segments: z.array(z.object({
          start: z.number(),
          end: z.number(),
          text: z.string(),
          words: z.array(z.object({ word: z.string(), start: z.number(), end: z.number() })).optional(),
        })),
      }).optional().describe("Transcript for captions (optional)"),
      platform: z.string().optional().describe("Target platform id: tiktok, shorts, reels, custom (default tiktok)"),
      language: z.string().optional().describe("Content language for titles/tags: en or id (default en)"),
      captionStyle: z.enum(["highlight", "classic", "pop", "neon", "minimal"]).optional().describe("Caption style preset: highlight = word-by-word TikTok style (default), classic = bottom captions, pop = one big word at a time, neon = cyan word-by-word, minimal = small subtle bottom"),
      speakerFocus: z.boolean().optional().describe("Speaker-focus (face tracking, v0.1.16): the 9:16 crop follows the person who is speaking instead of a static center-crop. Default true (config setting); false uses the static center-crop. Faces are detected once per video (OpenCV, cached); when no faces are found it falls back to center-crop."),
    },
    async ({ file, moments, transcript, platform, language, captionStyle, speakerFocus }) => {
      try {
        const cfg = loadConfig();
        const outDir = join(cfg.outputDir, `mcp-${Date.now()}`);
        mkdirSync(outDir, { recursive: true });
        const t: Transcript = transcript
          ? { language: transcript.language, duration: transcript.duration, fromWhisper: true, source: "whisper", segments: transcript.segments.map((s) => ({ ...s, words: s.words ?? [] })) }
          : { language: language ?? "en", duration: 0, fromWhisper: false, source: "none", segments: [] };
        // Speaker-focus (v0.1.16): detect faces once for this video
        // (cached as faces.json in the output dir) and follow the
        // speaker per clip. No faces / no OpenCV → center-crop fallback.
        const speakerFocusOn = speakerFocus ?? cfg.speakerFocus ?? true;
        let faces: FaceData | null = null;
        if (speakerFocusOn) {
          faces = await detectFaces(file, outDir);
        }
        const clips: ClipAsset[] = [];
        for (let i = 0; i < moments.length; i++) {
          const m: Moment = {
            start: moments[i].start,
            end: moments[i].end,
            score: moments[i].score ?? 50,
            reasons: [],
            text: moments[i].text ?? "",
          };
          let cropFilter: string | undefined;
          let speakerFocusInfo = null;
          if (faces) {
            speakerFocusInfo = buildCropPath(faces, t, m.start, m.end);
            if (speakerFocusInfo) {
              cropFilter = cropFilterFor(speakerFocusInfo, faces.width, faces.height);
            }
          }
          clips.push(await buildClip(m, i, {
            sourceFile: file,
            transcript: t,
            language: language ?? "en",
            platform: platform ?? "tiktok",
            workDir: outDir,
            clipPrefix: "clip",
            captionStyle: captionStyle ?? loadConfig().captionStyle ?? "highlight",
            captionOffsetMs: loadConfig().captionOffsetMs ?? 0,
            cropFilter,
            speakerFocusInfo,
          }));
        }
        return text(JSON.stringify(clips, null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    "clip_assets",
    "Generate title, description, SEO tags and a thumbnail for one clip. The thumbnail is the best frame with the title overlaid.",
    {
      file: z.string().describe("Source video file path (for the thumbnail frame)"),
      atSeconds: z.number().describe("Timestamp in the source video to grab the thumbnail frame from"),
      text: z.string().describe("Transcript text of the clip, used for title/tags"),
      language: z.string().optional().describe("Content language: en or id (default en)"),
      platform: z.string().optional().describe("Target platform id (default tiktok)"),
      outputPath: z.string().describe("Where to write the thumbnail .jpg"),
    },
    async ({ file, atSeconds, text: clipText, language, platform, outputPath }) => {
      try {
        const lang = language ?? "en";
        const title = makeTitle(clipText, lang, "Clip");
        const description = makeDescription(clipText, title, lang);
        const tags = makeTags(clipText, lang, platform ?? "tiktok");
        await makeThumbnail(file, atSeconds, title, outputPath);
        return text(JSON.stringify({ title, description, tags, thumbnail: outputPath }, null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    "list_results",
    "List past LumiaClip runs and their clips (most recent first).",
    { limit: z.number().optional().describe("Max runs to list (default 5)") },
    async ({ limit }) => {
      try {
        // listProjects() scans every folder with a result.json — including
        // finished projects renamed from run-<timestamp> to their title slug.
        const projects = listProjects(loadConfig().outputDir).slice(0, limit ?? 5);
        return text(JSON.stringify(projects.map((p) => p.result), null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.tool(
    "clip_video",
    "Full LumiaClip pipeline in one call: download/resolve input, transcribe with Whisper, analyse the best moments, cut vertical 9:16 clips with captions, and generate titles, descriptions, SEO tags and thumbnails. Returns the run result with all clips ranked by score.",
    {
      input: z.string().describe("Local video file path or social media link"),
      platform: z.string().optional().describe("Target platform: tiktok, shorts, reels, custom (default tiktok)"),
      mode: z.enum(["auto", "30", "60", "mixed"]).optional().describe("Clip mode: auto (AI decides), 30, 60, or mixed 30s+60s (default auto)"),
      language: z.string().optional().describe("Content language: en or id (default en)"),
      captionStyle: z.enum(["highlight", "classic", "pop", "neon", "minimal"]).optional().describe("Caption style preset: highlight = word-by-word TikTok style (default), classic = bottom captions, pop = one big word at a time, neon = cyan word-by-word, minimal = small subtle bottom"),
      speakerFocus: z.boolean().optional().describe("Speaker-focus (face tracking, v0.1.16): the 9:16 crop follows the person who is speaking instead of a static center-crop. Default true (config setting); false uses the static center-crop. Faces are detected once per video (OpenCV, cached); when no faces are found it falls back to center-crop."),
    },
    async ({ input, platform, mode, language, captionStyle, speakerFocus }) => {
      try {
        const cfg = loadConfig();
        const result = await runPipeline({
          input,
          platform: (platform as "tiktok" | "shorts" | "reels" | "custom") ?? cfg.defaultPlatform,
          mode: mode ?? cfg.defaultMode,
          contentLanguage: (language as "en" | "id") ?? cfg.contentLanguage,
          outputDir: cfg.outputDir,
          autoMaxClips: cfg.autoMaxClips,
          parallelJobs: cfg.parallelJobs,
          captionStyle: captionStyle ?? cfg.captionStyle ?? "highlight",
          captionOffsetMs: cfg.captionOffsetMs ?? 0,
          speakerFocus: speakerFocus ?? cfg.speakerFocus ?? true,
        });
        return text(JSON.stringify(result, null, 2));
      } catch (e) {
        return errText(e);
      }
    },
  );

  return server;
}

async function main(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
