# LumiaClip Changelog

All notable changes to LumiaClip are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.2] - 2026-12-05

### Added
- **whisper.cpp transcription backend** (`src/transcribe.ts`): auto-select
  order is now faster-whisper → whisper.cpp (`whisper-cli`, older builds
  `main`) → graceful no-transcriber fallback (empty transcript,
  `fromWhisper=false`, unchanged). The whisper.cpp backend runs the binary
  with word timestamps (`-ojf` full JSON) and converts the output into the
  same Transcript shape, so analyse/clip/captions work unchanged. Model is
  `tiny` (ggml), downloaded on first use from the official HuggingFace
  ggml repo into the standard cache dir; a failed download is a clear
  error + fallback, never a fake transcript. Override with
  `LUMIA_TRANSCRIBER=faster-whisper|whisper-cpp|none`.
  Why: on Kali Linux (ARM) Python 3.14 has no PyAV wheel and PyAV will not
  build from source, so faster-whisper cannot install there.
- **`lumia doctor`** (`src/doctor.ts`, menu item 8, `lumia doctor` direct
  command): checks Node.js, ffmpeg, ffprobe, yt-dlp, Python 3,
  faster-whisper, whisper-cli, the tiny model file, and the selected
  transcription backend. Prints a plain-language table (OK / MISSING /
  BROKEN) with exactly what to run for each problem. Never prints a raw
  stack trace as the only output.
- **Setup scripts** (`scripts/setup-kali.sh` for Kali Linux (ARM),
  `scripts/setup.sh` for Linux/macOS): install the toolchain, pick the
  working transcription backend automatically (Python 3.14+ goes straight
  to the whisper.cpp route instead of failing on `pip install
  faster-whisper`), build whisper.cpp from source when needed, download
  the tiny model, then run `lumia doctor` to verify.
- Prebuilt-binary finding, recorded in the README install section:
  upstream whisper.cpp publishes **no prebuilt Android/Bionic binary**
  (latest release v1.9.6 has 0 assets; nightly builds ship a glibc-only
  `whisper-bin-ubuntu-arm64.tar.gz` that cannot run on Kali Linux (ARM)),
  so the Kali Linux path builds whisper.cpp from source (cmake + clang,
  about 5 minutes).

### Fixed
- `commandExists` in `src/util.ts` spawned the shell builtin `command -v`,
  which always failed, so `lumia doctor` wrongly reported ffmpeg/ffprobe
  as MISSING. It now scans PATH directly (portable: the `which` binary
  does not exist on Kali Linux).

### Changed
- Naming: "Kali Linux" is now the single generic name for the on-device
  test environment everywhere in the repo (docs, scripts, code comments,
  help text, `lumia doctor` output). The old name appears nowhere in any
  tracked repo file. Already-pushed git history was not rewritten.
- `lumia doctor` is menu item 8; Exit moved to item 9.

### Verification (VM build checks only — NOT final acceptance)
- `npm run build` clean, `npm test` (MCP smoke, workspace sample) green:
  1 clip, score 79, `fromWhisper: true` (faster-whisper regression).
- Backend comparison on the same 70 s narrated video: faster-whisper
  6.8 s, 11 segments, 183 words; whisper.cpp 13.2 s, 11 segments,
  186 words; identical normalized text (931 chars, same first words).
- Whisper.cpp-only end-to-end clip (`LUMIA_TRANSCRIBER=whisper-cpp`):
  1 clip, score 79, hook 60 (Good), captions burned in, `.srt` + 2
  thumbnails exported.
- `scripts/setup.sh` ran end-to-end clean on the VM (14 s, all 9 doctor
  checks OK). `scripts/setup-kali.sh` syntax-checked only: its `pkg`
  branch cannot run on this VM (no `pkg`), so it is unverified until the
  Kali Linux run.
- Acceptance items below are **not** final until run on Kali Linux (see
  `AGENTS.md` §14.1): `lumia doctor` output, setup-kali.sh full run,
  whisper.cpp transcription + clip, chat render, parallel jobs = 2, yt-dlp
  live link, preview-server browser check.

## [0.1.1] - 2026-12-05

### Fixed
- Preview server no longer crashes on an out-of-range `Range` request
  (e.g. `bytes=99999999-`): it now answers `416 Range Not Satisfiable` with
  `Content-Range: bytes */<size>`. The error path also guards
  `res.headersSent` and handles read-stream errors, so a bad Range header
  can no longer kill the preview server (and the CLI process with it).

### Added
- `test/pty-drive.py`: PTY driver for the interactive CLI, with scripted
  answers and incremental logging to a file (a timeout can never lose the
  transcript). Prompt matching strips ANSI colour codes first — the v0.1.0
  driver matched raw output, so the teal `you ›` chat prompt never matched
  and the chat test waited out its deadline while the renders were fine.
  Ready-made answer files: `test/answers-chat.txt` (chat render),
  `test/answers-download.txt` (results-screen download checkboxes),
  `test/answers-settings.txt` (parallel-jobs warning).
- Workflow rule in `AGENTS.md` §14.1 (Arief, 2026-12-05): **this VM builds,
  Arief's Kali Linux tests.** VM-side checks are build verification, not final
  acceptance; after pushing, acceptance testing happens on Kali Linux and any
  failure found there comes back here as a fix.

### Changed
- README synced with the code: full Lumia Agent chat table (all 12 intents:
  caption size/style, thumbnail swap, second-best moment, length, title,
  regenerate thumbnail, preview, show clips, export, help, quit), project
  folder layout (thumbnail file names, `.srt`, `job-state.json`,
  `result.json`, `export/`), Whisper `tiny` model, resume + project folders,
  direct-mode queue stops at the first failed input (interactive queue
  continues), and a troubleshooting row for yt-dlp failing with
  `SSL: CERTIFICATE_VERIFY_FAILED` on TLS-intercepting networks.

### Verification (VM build checks only — NOT final acceptance)
- `npm run build` clean, `npm test` (MCP smoke) green.
- Preview-server HTTP checks: index/clip pages, full file, Range 0-999 and
  1000- (exact byte counts), 404s, path-traversal blocked, out-of-range
  Range now 416. Live-browser click and Kali Linux acceptance still pending.
- Acceptance items below are **not** final until run on Kali Linux (see
  `AGENTS.md` §14.1): interactive chat render end-to-end, parallel jobs
  = 2, yt-dlp live link download, preview-server browser check, full
  regression clip.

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
