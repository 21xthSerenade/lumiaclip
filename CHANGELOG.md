# LumiaClip Changelog

All notable changes to LumiaClip are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-12-05

### Added
- Project scaffold: TypeScript + Node.js, MIT license.
- `lumia` CLI: interactive menu (Clip a video, View last results, Chat with
  Lumia Agent, Change Language, Settings, Help, Connect AI Agent, Exit) and
  direct mode (`lumia clip <path-or-url> --platform tiktok --mode auto`,
  multiple inputs for a queue).
- Input: local video file by path, or social media links (YouTube, Twitch,
  Kick, other streaming sites) via yt-dlp, with fallback + clear error
  notifications on every failure.
- Platform filter first: TikTok / YouTube Shorts / Instagram Reels / Custom
  presets; mixed 30s + 60s output.
- Clip length: 30s, 60s, or AUTO mode (AI decides how many clips); remainder
  auto-split (e.g. 1:40 video at 30s = 4x30s + 1x20s).
- AI analysis: local Whisper transcription (faster-whisper, free, no API keys),
  transcript segment scoring for clip-worthiness (hook, complete thought, energy).
- Output per clip: vertical 9:16 video, burned-in word-timed captions,
  generated title, description, SEO tags, and thumbnail (best frame + title
  overlay). Clips ranked by score.
- Preview before export: large terminal frame preview of every staged clip
  (view as many times as wanted, open in the system video player with one
  key), then confirm or reject each clip before export.
- Queue / batch: clip several videos in one run; the queue is always visible
  (pending / running / done per video).
- Progress bars with percentage on every job.
- Lumia Agent chat in the CLI: plain-language corrections ("make the captions
  bigger", "use the second-best moment for clip 2", "make clip 2 60 seconds",
  "change the title of clip 1 to ...", "preview clip 1", "export").
- Saved settings: interface (CLI now, web UI in v0.2.0), default platform,
  clip mode, content language, output folder, max clips, and parallel jobs.
- Parallel jobs setting: build several clips at once to speed the queue, with
  a warning that it needs a stronger machine (CPU/RAM) and fast internet for
  link downloads.
- MCP server (stdio, TypeScript MCP SDK) covering the whole job: download,
  transcribe, analyse, cut, caption, title, tags, thumbnail, list results.
  `Connect AI Agent` menu prints the exact MCP config for Claude/Cursor/etc.
- Content languages: English + Indonesian, program default English.
- README with install, quickstart, CLI usage, MCP setup, platform presets,
  troubleshooting and fallbacks.
- `docs/DESIGN.md`: design direction for the v0.2.0 localhost web UI, following
  Arief's reference "Collaborating Inside the Console" (Jeremy Blaze):
  dark minimal console, AI chat panel left, clip list middle, preview/editor
  right, terminal strip bottom; very dark blue-black background, white/grey
  text, teal accent #64BACE. Direction only, the web UI is not built yet.
