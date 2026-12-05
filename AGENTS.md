# AGENTS.md — LumiaClip

> **Read this file first.** It is the single source of truth for any AI agent
> (Claude, ChatGPT, Muse, Gemini, any other agent) working on this repository.
> Different agents think differently, so this file is written to be explicit:
> if a step, value, or rule is stated here, follow it exactly. If something in
> the code contradicts this file, the code is wrong until the file is updated
> — do not silently "fix" the file to match the code. Ask the maintainer
> (21xthSerenade) or open an issue instead.

## 1. What LumiaClip is

LumiaClip turns a long video into short vertical clips. Free and open source.
Pipeline: **download/transcribe → find the best moments → cut 9:16 clips →
burn in captions → generate title, description, SEO tags, thumbnail → export.**

Three ways to use it, plus the relay:

1. **CLI** — interactive `lumia` menu, or direct `lumia clip ...` commands.
2. **Web UI (localhost)** — v0.2.0, not built yet. Do not start it in v0.1.0.
3. **AI agent (MCP)** — the `lumiaclip-mcp` stdio server, or
   `lumiaclip-mcp-http` (v0.1.13) for a remote agent over HTTPS via a
   tunnel. The in-product AI is called **Lumia Agent**. An agent with
   its own VM clones this repo, runs `npm install`, and the MCP server
   auto-connects.
4. **Agent Relay (v0.1.12)** — free-form chat with Hoshilily (the cloud
   agent) from inside the CLI chat: the phone hosts a mailbox server, the
   VM polls it with the `lumia-relay` hook, a worker reasons and sends back
   a tool call or an answer. Opt-in per chat session (`online` /
   `offline`), 120 s timeout, offline-matcher fallback, v1 tool
   allowlist is `setCaptionStyle` only. See §11 and
   `docs/relay-design.md`. No paid API, no local LLM.

## 2. What LumiaClip is NOT (hard rules)

- **Not OpusClip.** Never copy OpusClip code, branding, name, assets, or
  marketing copy. The *idea* (transcribe → find moments → cut → caption) is
  general and is reimplemented here from scratch. All code and names are
  original.
- **No paid APIs.** Whisper runs locally (free). No OpenAI/Anthropic/Google
  API keys are needed or used for the pipeline itself.
- **No auto-posting in v0.1.0.** Never upload to TikTok/YouTube/Instagram.
  Export files only; the user posts them.
- **No virality scoring model in v0.1.0.** Clip scores are heuristic
  (hook, complete thought, pace, energy). Do not claim a "viral score".
- **Speaker-focus (face tracking) is a feature since v0.1.16** (see §8
  and `docs/speaker-focus-design.md`). The old v0.1.0 ban on
  face-tracking reframe was lifted in v0.1.16. The crop follows the
  speaking person (YuNet face detection, mouth-motion matching);
  when no faces are found it falls back to the static center-crop.
- **No copyrighted test material.** Test videos must be generated locally
  (e.g. with ffmpeg `testsrc` + tone) or be public-domain/CC0. Never download
  a random YouTube video "just to test".

## 3. Tech stack (exact)

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript 5.6, Node.js **>= 20**, ESM (`"type": "module"`) | One language for CLI + MCP + web later |
| MCP | `@modelcontextprotocol/sdk` ^1.17.0, stdio + Streamable HTTP transports | Official SDK; agents connect over stdio locally, or over HTTPS via a tunnel (v0.1.13, Bearer token) |
| Video | **ffmpeg** via subprocess (never a native binding) | Available everywhere, scriptable |
| Face detection | **OpenCV (cv2)** via `python/faces.py` (subprocess, YuNet DNN detector) | Free, local, CPU-fast; no native binding. The YuNet ONNX model (~230 KB) downloads on first use from the official OpenCV Zoo into the standard cache dir (same pattern as the Whisper model). Haar is NOT used: `CascadeClassifier` does not exist in the opencv 5.x pip builds. |
| Transcription | **faster-whisper** via `python/transcribe.py` (subprocess), **whisper.cpp** binary via `src/transcribe.ts` (subprocess) | Free, local, word-timed; no API key. Auto-select: faster-whisper → whisper.cpp → no-transcriber fallback. Override: `LUMIA_TRANSCRIBER=faster-whisper\|whisper-cpp\|none`. The faster-whisper python is resolved from candidates, in order: project venv python (`.venv/bin/python`) → `python` on PATH (uv-managed) → `python3` on PATH; the first one where `import faster_whisper` succeeds wins, and the transcript records which one ran (`sourceDetail: "faster-whisper via ..."`). When the faster-whisper model is already cached, transcription runs with `HF_HUB_OFFLINE=1` so the HuggingFace revision check never stalls on a slow proxy (proven: 1m57s → ~10s on the VM); when not cached yet, offline mode stays off so the first download works |
| Download | **yt-dlp** via subprocess | YouTube, Twitch, Kick, other streaming sites |
| Runtime deps | Only `@modelcontextprotocol/sdk` | Everything else is Node built-ins + subprocesses |
| Dev deps | `typescript`, `@types/node` | |

**Subprocess rule:** ffmpeg, whisper, and yt-dlp are always called as
external processes. Never add a native binding or a paid wrapper for them.
If a subprocess is missing, the code must fall back and say so clearly
(see §9), never crash silently and never pretend it worked.

## 4. Repository map (every file has one job)

```
lumiaclip/
├── AGENTS.md            # THIS FILE — how agents work on this repo
├── SKILL.md             # How an AI agent USES LumiaClip (install, CLI, MCP)
├── README.md            # User-facing docs: install, quickstart, MCP setup
├── CHANGELOG.md         # One entry per release (see §13)
├── LICENSE              # MIT
├── package.json         # bins: lumia, lumiaclip, lumiaclip-mcp, lumiaclip-mcp-http; scripts below
├── tsconfig.json
├── bin/
│   ├── lumia.mjs        # CLI entry: `lumia` / `lumiaclip`
│   ├── lumiaclip-mcp.mjs # MCP server entry: `lumiaclip-mcp`
│   └── lumiaclip-mcp-http.mjs # MCP server entry (HTTP): `lumiaclip-mcp-http`
├── src/
│   ├── index.ts         # CLI entry point: parses `lumia` / `lumia clip ...` /
│   │                    # `--help`, runs the interactive menu or direct mode
│   ├── cli.ts           # Interactive menu, direct mode, settings, results screen
│   ├── chat.ts          # In-CLI chat with Lumia Agent (corrections, instructions)
│   ├── relay.ts         # Agent Relay v0.1.12: phone-side mailbox server +
│   │                    # client (online chat), tool-call executor, pending prompts
│   ├── doctor.ts        # `lumia doctor`: dependency checks + plain-language fixes
│   ├── mcp.ts           # MCP server + 7 tools (see §12); createMcpServer() factory
│   ├── mcp-http.ts      # MCP server over HTTP (Streamable HTTP + Bearer token, see §12)
│   ├── config.ts        # Defaults, platform presets, config file load/save
│   ├── types.ts         # Shared types (LumiaConfig, PlatformPreset, RunResult, ...)
│   ├── i18n.ts          # Program + content strings, EN default, ID available
│   ├── download.ts      # Resolve input: local path OR social link via yt-dlp
│   ├── subtitles.ts     # Subtitle-first captions: existing subtitles,
│   │                    # lrclib lyrics aligned to Whisper timing, then Whisper
│   ├── transcribe.ts    # Whisper wrapper (calls python/transcribe.py)
│   ├── faces.ts         # Speaker-focus (v0.1.16): YuNet face detection
│   │                    # + tracking, mouth-motion speaker matching,
│   │                    # animated crop path (see docs/speaker-focus-design.md)
│   ├── analyze.ts       # Moment scoring + picking, uniform split
│   ├── clip.ts          # ffmpeg cut/reframe/captions/thumbnails
│   ├── metadata.ts      # Title, description, SEO tags
│   ├── pipeline.ts      # Job orchestration: stages, queue, resume, export
│   ├── preview.ts       # Terminal preview (large frames + open-in-player)
│   ├── preview-server.ts# Tiny local server that serves clips to the browser
│   ├── results.ts       # Results table + Download checkboxes + Create again
│   ├── style.ts         # Terminal panels, colours, progress bar
│   └── util.ts          # Small shared helpers
├── python/
│   ├── transcribe.py    # faster-whisper entry point (word-timed JSON out)
│   └── faces.py         # YuNet face detection + tracking + mouth motion (v0.1.16)
├── scripts/
│   └── setup.sh         # One setup script for all platforms: toolchain + backend pick; picks the package manager by OS (pkg only in Termux, never as root; apt-get on Debian/Ubuntu; brew on macOS) with fallback to the next manager
├── test/
│   ├── mcp-smoke.mjs    # MCP smoke test (run: npm test)
│   └── pty-drive.py     # PTY driver for the interactive CLI (see §14, item 5)
└── docs/
    ├── DESIGN.md        # Web UI design direction (v0.2.0, reference only)
    ├── relay-design.md  # Agent Relay design + Phase 1 build status (as built)
    └── speaker-focus-design.md # Speaker-focus design + build notes (v0.1.16)
```

**File rules:**

- One module = one job. Do not put ffmpeg calls in `cli.ts`; do not put
  menu text in `pipeline.ts`.
- New pipeline behaviour goes in `pipeline.ts` / the stage module, never in
  the CLI layer. The CLI only asks, confirms, and displays.
- All user-facing strings should go through `i18n.ts` (`t(lang, key)`).
  Never hard-code a user-facing string in another module when a `StringKey`
  exists. Note: some existing CLI labels (settings menu, results screen,
  chat help text) are still plain English in the code — accepted tech debt,
  not a pattern to copy. Program default language is **English**; content
  languages are **en + id** (default en).

## 5. Commands (exact — verify before changing)

```bash
npm install          # install deps
npm run build        # tsc -p tsconfig.json  → dist/
npm run dev          # tsc --watch
npm start            # node dist/index.js     → interactive `lumia` menu
npm run mcp          # node dist/mcp.js       → MCP stdio server
npm run mcp-http     # node dist/mcp-http.js  → MCP server over HTTP (loopback, Bearer token)
npm test             # node test/mcp-smoke.mjs → MCP smoke test (lists tools,
                 # runs clip_video on a sample video)
```

After `npm link` (or a global install), the bins are:

- `lumia` and `lumiaclip` → `bin/lumia.mjs` (CLI)
- `lumiaclip-mcp` → `bin/lumiaclip-mcp.mjs` (MCP server)
- `lumiaclip-mcp-http` → `bin/lumiaclip-mcp-http.mjs` (MCP server over HTTP)

**Build rule:** `npm run build` must pass with zero TypeScript errors before
any commit. `npm test` must pass before any push. Never commit `dist/`
changes by hand — it is build output.

## 6. Configuration (exact defaults)

Config file: `~/.config/lumiaclip/config.json`. Created on first run.

| Key | Default | Meaning |
|---|---|---|
| `programLanguage` | `"en"` | Language of the program UI itself (`en` or `id`) |
| `contentLanguage` | `"en"` | Language of clip content (titles, tags, captions) |
| `defaultPlatform` | `"tiktok"` | Platform preset used when none is chosen |
| `defaultMode` | `"auto"` | Clip mode: `auto`, `30`, `60`, or `mixed` |
| `outputDir` | platform clips folder (see below) | Where project folders are created |
| `autoMaxClips` | `0` (no limit) | Max clips in auto mode (0 = no limit, 1-50, set in Settings) |
| `parallelJobs` | `1` | How many clips render at once (see warning below) |
| `captionStyle` | `"highlight"` | Caption preset: `highlight`, `neon`, `pop`, `classic`, `minimal` |
| `captionOffsetMs` | `0` | Caption timing shift in ms (-500 to 500) |
| `speakerFocus` | `true` | Speaker-focus on by default (v0.1.16): the 9:16 crop follows the speaking person (YuNet face detection + mouth-motion matching). Toggle in Settings (option 10) or `--speaker-focus on\|off`. When no faces are found the clip falls back to the static center-crop and records a warning in `result.json`. |
| `relayToken` | *(none)* | Agent Relay token (v0.1.12, opt-in). Random hex, set once; the phone's mailbox server requires it as `Authorization: Bearer <token>`. Never commit it, never print it. The VM copy lives at `~/lumiaclip-relay/token` (mode 600). There is no `relayUrl` key: the phone never connects to the VM (the VM cannot receive inbound connections), so the URL is not configurable. |
| `mcpHttpPort` | `8788` | MCP-over-HTTP port (v0.1.13). The `lumiaclip-mcp-http` server listens on 127.0.0.1 only, on this port. |
| `mcpHttpToken` | *(none)* | MCP-over-HTTP bearer token (v0.1.13). Generated on first start of `lumiaclip-mcp-http` when missing (random hex); the remote client must present it as `Authorization: Bearer <token>` on every request. Never commit it, never print it. The config file itself is mode 600. |

**Parallel warning:** when the user raises `parallelJobs`, the CLI must show
a warning that it needs higher specs (CPU/RAM) and fast internet for link
downloads. Default stays `1` (safe on any machine).

**Clips folder (platform default for `outputDir`, `config.ts:
defaultClipsDir()`, created by `scripts/setup.sh` at install; the user can
change it in Settings):**

| System | Clips folder |
|---|---|
| Android (shared storage, visible in the file manager and gallery) | `~/storage/shared/LumiaClip` |
| Windows | `~/Videos/LumiaClip` |
| macOS | `~/Movies/LumiaClip` |
| Linux | `~/Videos/LumiaClip` |

Android is detected from the `TERMUX_VERSION` env var, a `$PREFIX` under
`com.termux`, or an existing `~/storage/shared` folder. If shared storage
is not set up on Android, setup asks for the storage permission
(`termux-setup-storage`) and falls back to `~/LumiaClip` until it is
granted. The Download action (results screen) also defaults to this
folder. An install from v0.1.2 or earlier that still points at
`<repo>/lumiaclip-output` gets its setting moved to the new folder by the
setup script; a user-chosen folder is never touched.

## 7. Platform presets (exact values — do not guess)

Defined in `src/config.ts` (`PLATFORMS`). All output is **9:16**.

| Platform | id | Max clip (s) | Allowed lengths (s) | Default length (s) |
|---|---|---|---|---|
| TikTok | `tiktok` | 600 | 30, 60 | 30 |
| YouTube Shorts | `shorts` | 180 | 30, 60 | 60 |
| Instagram Reels | `reels` | 540 | 30, 60, 90 | 60 |
| Custom | `custom` | 600 | 30, 60, 90 | 30 |

**Rule:** the platform filter is chosen BEFORE clipping. Clip lengths follow
the chosen platform's caps. `mixed` mode may mix 30 s and 60 s clips in one
run when the platform allows both.

## 8. Pipeline (exact stage order and rules)

Stages, in order, persisted to disk after every stage and every clip
(`pipeline.ts` — job state machine):

```
download → transcribe → faces → analyse → clip → complete
                                        ↘ failed (resume from here)
```

The `faces` stage (v0.1.16) runs after transcribe: YuNet face
detection + tracking (once per video, cached in `faces.json` in the
project folder), then speaker matching in `analyse` (mouth-motion
per speech turn). `result.json` records `speakerFocus` (on/off) and
`transcriber` (the backend that actually ran: `faster-whisper` or
`whisper-cpp` — never `None`). A run interrupted during the
**download** stage can resume: `findResumableRun()` skips runs with
an empty/missing `localFile`, and `resumePipeline()` re-runs the
download stage when `localFile` is missing instead of failing with
"the source video is gone".

**Progress is per-stage 0-100** (`progressBar()` in `src/util.ts`,
`printProgress()` in `src/pipeline.ts`): the bar always shows the
CURRENT stage's own percentage — download % comes from yt-dlp (see
stage 1), clip % from clips built / clips total. Never report a
whole-job fraction as a stage percentage.

**Ctrl+C cancels.** `cli.ts: cancelRun()` (process SIGINT handler +
every readline interface) kills running children (tracked in
`runCmd`) and exits 130. `clipFlow` closes readline before a run and
opens a fresh one afterwards: an open readline keeps the terminal in
raw mode, swallows Ctrl+C, and redraws its `"> "` prompt over the
`\r` progress line. Transcribe progress comes from whisper-cli's
segment timestamps (`createWhisperProgressReporter()` in
`transcribe.ts`); faster-whisper reports 0 then 100 only.

1. **download** — `download.ts: resolveInput()`. Input is a local file path
   (desktop drag & drop into the terminal; the CLI cannot upload files) or a
   social-media link (YouTube, Twitch, Kick, other streaming sites) downloaded
   with yt-dlp. yt-dlp's own `[download] NN%` lines are parsed
   (`createDownloadProgressReporter()`) and reported as the download
   stage's 0-100 progress, so the bar moves during the download instead of
   sitting at 0%. **yt-dlp writes progress to stdout, not stderr**
   (verified with stdout/stderr captured separately) — `runCmd` forwards
   BOTH streams to `onProgress` for exactly this reason; do not "fix" it
   back to stderr-only. Output: a local video file path.
2. **transcribe** — `subtitles.ts: obtainTranscript()`. Subtitle-first,
   in order: (a) subtitles that already exist with the video — YouTube
   captions via yt-dlp (`fetchYouTubeSubs()`: `--write-subs` then
   `--write-auto-subs`, `--sub-format srt`, `--skip-download`; manual
   first, then auto-generated), embedded subtitle streams in a local
   file (`extractEmbeddedSubs()`, ffprobe + ffmpeg), or a sidecar
   `.srt`/`.vtt`/`.ass`/`.lrc` next to the video (`findSidecarSubs()`);
   (b) music videos only: real song lyrics from lrclib (free API, no
   key — `fetchLyricsLrclib()`), aligned to the video by matching
   Whisper's timing anchors (`alignLyricsToTranscript()`); (c) local
   Whisper. Backend auto-select, in order:
   faster-whisper (`python/transcribe.py`) → whisper.cpp binary
   (`whisper-cli`, older builds `main`, word timestamps via `-ojf` full
   JSON, converted to the same Transcript shape) → no transcriber.
   The faster-whisper python is resolved from candidates, in order:
   project venv python (`.venv/bin/python`) → `python` on PATH (the
   uv-managed one, for machines whose system python is 3.14 with no
   PyAV wheel) → `python3` on PATH; the first one where
   `import faster_whisper` succeeds wins, and the transcript records
   which one ran (`sourceDetail: "faster-whisper via ..."`).
   `lumia doctor` has an OpenCV row: OK with the cv2 version when
   present (speaker-focus needs it), MISSING as an optional
   capability when absent — its absence never fails the doctor run
   or the pipeline (clips fall back to center-crop).
   `lumia doctor` counts faster-whisper MISSING as optional (not a
   failure) when whisper.cpp is present and selected — either backend
   is enough. The whisper.cpp path writes `transcript.json` too
   (same shape as the faster-whisper file), not only
   `whisper-cpp-out.json`.
   The whisper.cpp tiny model (`ggml-tiny.bin`) downloads on first use
   from the official HuggingFace ggml repo into the standard cache dir.
   The YuNet face-detection model (`face_detection_yunet_2023mar.onnx`,
   ~230 KB) downloads on first use from the official OpenCV Zoo into
   the same cache dir (`~/.cache/lumiaclip/models/`).
   Override with `LUMIA_TRANSCRIBER=faster-whisper|whisper-cpp|none`.
   Output: word-timed transcript segments with `Transcript.source`
   (`"subtitles"` | `"lyrics"` | `"whisper"` | `"none"`) and
   `sourceDetail` (e.g. `"youtube-auto-en"`, `"lrclib: Alan Walker -
   On My Way"`). If no backend works, return an empty transcript with
   `fromWhisper=false` and a fallback note — never fake a transcript.
   A subtitle/lyrics fetch that yields nothing falls through silently
   to the next source; only the final Whisper failure produces a
   `fallbackReason`.
3. **analyse** — `analyze.ts: pickMoments()`. Score transcript segments for
   clip-worthiness: hook (first 3 s), complete thought, pace, energy. Pick
   the best **non-overlapping** moments of the target length. Also compute a
   **hook score** (first 3 seconds of each clip) shown next to the clip score.
4. **clip** — `clip.ts: buildClip()`. ffmpeg: crop to 9:16, burn in
   word-timed captions (when a transcript exists), write `.srt` alongside.
   **Speaker-focus (v0.1.16):** when on and faces were found, the crop
   is an animated expression over time (`crop=w=W:h=H:x='if(...)':y=Y`
   — named options are required, a positional `:0` after `x=` is
   rejected by ffmpeg; the expression is single-quoted so its commas
   reach the evaluator intact, do NOT backslash-escape them), following
   the speaking person's face with a smoothed path (keyframes every
   0.5 s, ~0.4 s ramp on speaker change). When speaker-focus is off
   or no faces were found, the crop is the static center-crop.
   `buildClip()` also accepts agent overrides `titleOverride` /
   `descriptionOverride` / `tagsOverride` (like the chat "change the
   title" command); overrides are recorded on the `ClipAsset` and
   carried forward by `rebuildClip()` so a later rebuild (e.g. a
   caption change) does not wipe a custom description or title.
   Clips are built into a **staging area first**; they are only exported
   after the user confirms in the preview step (interactive CLI). Direct
   mode and MCP export everything without the preview step.
5. **complete / failed** — job state is saved; a failed/interrupted job
   **resumes from the failed clip**, never from the start.

**Fixed-length split rule (uniformSplit):** when the user picks a fixed
length, the video is split into full-length clips plus one remainder clip.
Example, exact: a 1:40 (100 s) video with 30 s chosen =
**4 × 30 s + 1 × 20 s**. Never drop the remainder, never pad it.

**Auto mode:** the AI decides how many clips one video yields
(no cap by default, `autoMaxClips` 0 = no limit). Moments must not overlap.
**Music-video exception:** when spoken words cover under 10% of the
video (`isMusicVideo()` in `src/analyze.ts`, `MUSIC_SPEECH_COVERAGE_MAX
= 0.1`), the video is split evenly into music clips (titles
"Music m:ss–m:ss") instead of speech moments — one lyric blip must not
collapse a whole song into a single clip.

### 8.1 Captions and safe zone (exact)

- Caption presets (`CAPTION_PRESETS` in `src/clip.ts`, pick in Settings
  option 8 or `--caption-style`): **highlight** = word-by-word karaoke
  (yellow, default), **neon** = word-by-word karaoke (cyan), **pop** =
  one big word at a time, **classic** = whole-line bottom captions,
  **minimal** = small, subtle, bottom. All stay inside the **universal
  safe zone**.
- Universal safe zone (one zone for ALL platforms — TikTok, Shorts, IG
  Reels, FB Reels; no per-platform setup), defined as `SAFE_ZONE` in
  `src/clip.ts` on the **720×1280** frame:
  - left **8% (58 px)**, right **82% (590 px)** — clear of the right-side
    action buttons (like / comment / share rail) and the left edge;
  - top **14% (179 px)**, bottom **70% (896 px)** — clear of the top UI and
    the bottom bar (description, buttons, progress bar).
  - The word-by-word presets (highlight, neon, pop) sit in the
    LOWER-MIDDLE band (ASS Alignment 2, `MarginV = 520`,
    `LOWER_MIDDLE_MARGIN_V`, baseline around y = 760): below the
    speaker's face, above the bottom bar. Never dead-centre (the old
    Alignment 5 covered faces).
  - `classic` and `minimal` are bottom-centre (Alignment 2) raised onto the
    safe-zone bottom edge (`MarginV = 1280 − 896 = 384`).
  - The thumbnail title box sits inside the same band (drawbox y=700,
    height=180, text y=730 on the 720×1280 canvas).
  Never place text at the right edge or the bottom edge.
- Non-speech segments (Whisper markers like "[MUSIC PLAYING]") are
  dropped from captions and the .srt (`isNonSpeech` in `src/util.ts`,
  re-exported from `src/clip.ts`): music must never become a caption.
  They are also dropped from the title/description/tags text
  (`buildClip()` in `src/clip.ts`): a clip whose window has no spoken
  words gets a timestamp title ("Music 0:30–1:00") instead of a
  "[MUSIC] [MUSIC]..." title, and `makeTitle()` strips bracketed
  markers defensively and falls back. (Known behaviour: the two
  transcription backends hear music differently on the same file —
  faster-whisper heard sung lyrics where whisper.cpp heard only music —
  so a music video yields a different clip count per backend; the
  title rule holds on both.)
- Short adjacent caption lines are merged (up to 8 words, never across
  a silence gap), so a line never changes faster than ~0.8 s during
  continuous speech (`MIN_CHUNK_SECONDS` in `src/clip.ts`). An isolated
  rapid burst still shows briefly, because the words really are that
  fast. Pop is exempt by design (one word at a time).
- Caption timing shift: `captionOffsetMs` in config (Settings option 9,
  -500 to 500 ms, default 0) shifts every caption time; it corrects a
  constant late/early bias only, not per-word Whisper jitter.
- Subtitle-derived transcripts carry LINE timings only, so their word
  timings are synthesized by even distribution across each cue
  (`wordsForCue()` in `src/subtitles.ts`): word-by-word karaoke steps
  evenly through the line instead of following real word timings.
  Whisper transcripts keep real per-word timings.
- Every clip also exports a **.srt** subtitle file (same name as the clip)
  so the user can edit captions in CapCut or similar.
- Caption size: default **44 px**, adjustable in chat in steps of 8 px
  (min 28, max 64) — see §11.

**Scoring formulas (exact, `src/analyze.ts`):**

- **Clip score (0–100), `scoreSegment()`:** base 40; complete thought
  (8–45 words) +15; lively pace (120–200 wpm) +10; hook words +7 each
  (max +15); asks a question +8; energetic markers +5 each (max +10);
  too short (< 4 words) −15; slow pace (< 70 wpm) −8; very long segment
  (> 25 s) −10. Segments scoring **≥ 45** are moment candidates.
- **Hook score (0–100), `scoreHook()`:** strength of the clip's **first
  3 seconds** (stay vs scroll). Base 50; first word is a question word
  (why/what/how/who/when/where/which, or kenapa/apa/bagaimana/siapa/kapan/
  di mana) +15; a question is asked in the first 3 s +10; a hook word
  appears +10; the first sentence is short (≤ 8 words) +10; a number
  appears +5; no words at all in the first 3 s −15 (silence / music-only
  opening scores 35, "Weak"). Labels: ≥ 75 **Strong**, ≥ 55 **Good**,
  otherwise **Weak**. Shown next to the clip score everywhere
  (`ClipAsset.hookScore` / `hookLabel`).

### 8.2 Metadata and thumbnails (exact)

- `metadata.ts`: `makeTitle()` (from clip transcript text; non-speech
  markers stripped, falls back when nothing spoken remains),
  `makeDescription()`, `makeTags()` (SEO tags, language-aware en/id,
  platform-aware). A music-only clip's title is "Music m:ss–m:ss".
- Thumbnails: `clip.ts: makeThumbnail()` — best frame with the title
  overlaid, inside the safe zone. **Two thumbnail options per clip**
  (1 = middle frame, 2 = early frame at 25% into the clip); the user picks
  one in the CLI preview step or in chat (`use thumbnail 2`, a path swap,
  no re-render). MCP returns both thumbnails in the `ClipAsset`
  (`thumbnail` = chosen, `thumbnailAlt` = the other) and the caller picks.

### 8.3 Project folders (exact)

Every video job gets its own project folder under `outputDir`, named from
the first clip's title plus a clip count when there is more than one clip
(e.g. `music-0-00-0-30-11-clips`). A project can be reopened later
(`View last results` / `list_results`) to change settings and re-export
without re-processing from scratch. Never write loose clips into the repo
root or the user's home directory.

## 9. Error handling (exact — this is a core feature, not an afterthought)

Every failure has a **fallback + a clear notification** stating exactly
what failed. Rules:

- Never crash with a bare stack trace as the only output. Print
  `Error: <what failed>` and, when a fallback exists, `Fallback: <what to
  do instead>`.
- Download blocked (yt-dlp fails, site blocks downloads): tell the user the
  link could not be downloaded and to provide the file directly instead.
  The link input is kept because it is sometimes useful — do not remove it.
- Whisper missing: transcribe returns an empty transcript with
  `fromWhisper=false`; clipping still works on uniform split (fixed-length
  mode), and the user is told transcription was skipped.
- whisper.cpp binary missing: the backend falls back (faster-whisper if
  present, else no-transcriber fallback). `lumia doctor` reports it as
  BROKEN with the fix: `scripts/setup.sh` — it builds whisper.cpp from source.
- Whisper model download failed (offline): clear error + fallback, never a
  fake transcript. `lumia doctor` reports the model row as MISSING with
  the fix: check the connection and re-run the setup script (or let the
  first transcription download it).
- Whisper failing with `MaxRetryError ... huggingface.co ... SSLError`
  even though the model is cached: transient proxy/network flake.
  faster-whisper still contacts the HuggingFace API for a revision check
  even with a cached model (`~/.cache/huggingface/hub/models--Systran--
  faster-whisper-tiny`). Just re-run — the next attempt usually succeeds.
  The job is not lost: the fallback cuts equal-split clips and records the
  warning in `result.json`. Do not "fix" this by deleting the cache.
- ffmpeg missing: hard error — the spawn fails with
  `Could not run ffmpeg: spawn ffmpeg ENOENT` (from `runCmd()` in
  `src/util.ts`); nothing can render. There is no dedicated "install
  ffmpeg" message in v0.1.0; install ffmpeg and run again.
- A failed clip in the **interactive** queue does not kill the queue:
  mark it failed, continue with the rest, report it at the end. (Direct
  mode is different: `runQueue()` has no per-input catch, so the first
  failed input aborts the run and direct mode exits 1 — see §10.)
- Direct mode (`lumia clip ...`) exits `0` on success, `1` on error, and
  prints `Error:` + `Fallback:` to stderr.

## 10. CLI (exact)

Interactive menu (`lumia`, no args). Menu items, in order:

1. **Clip a video** — pick input (file path or link) → platform → mode
   (auto / 30 / 60 / mixed) → language → **summary of all choices shown
   before running** → progress bar **with percentage** → results screen.
2. **View last results** — reopen a project (see §8.3).
3. **Chat with Lumia Agent** — in-CLI chat (see §11).
4. **Change Language** — program language, English default.
5. **Settings** — defaults, output folder, parallel jobs (with warning),
   caption style, **speaker-focus on/off (option 10, v0.1.16)**.
6. **Help** — what LumiaClip does, each menu item, direct-mode examples.
7. **Connect AI Agent** — prints the exact MCP config for Claude/Cursor/
   other agents plus the VM install steps (clone repo → `npm install` →
   MCP auto-connects). Text is in `cli.ts: printConnectInfo()`.
8. **Doctor** — runs `lumia doctor`: dependency table (OK / MISSING /
   BROKEN) with plain-language fixes (see §9).
9. **Exit**.

**Direct mode (exact syntax):**

```
lumia clip <input...> [--platform tiktok|shorts|reels|custom]
                      [--mode auto|30|60|mixed]
                      [--lang en|id]
                      [--length N]
                      [--caption-style highlight|classic|pop|neon|minimal]
                      [--speaker-focus on|off]
```

Multiple inputs = queue (processed in order). Direct mode is
non-interactive: it exports everything, no preview step. Exit code `0`/`1`.

**Results screen (exact flow, `results.ts`):**

1. Table of clips, one row per clip: **title, description, duration,
   timestamp, file size, hook score + label**. Rejected clips are marked
   "(not exported)". On a narrow terminal (under 100 columns) the table
   switches to one stacked block per clip so nothing wraps into a mess.
   Every screen clears the terminal when it opens — visible screen AND
   scrollback (`[2J[3J[H`, see `style.ts: clearScreen()`) — and shows a
   breadcrumb (`LumiaClip › Results`, `LumiaClip › Menu`, ...) so the user
   always knows where they are and can get back (`m` or Enter = Back to
   menu). The queue panel and the clip preview step also re-render on a
   clean screen instead of stacking panels.
2. User picks a clip and presses Enter → preview opens in the **browser**
   (served by the tiny local `preview-server.ts`). Preview is LARGE, never
   a tiny thumbnail. CLI preview itself is large still frames + clip info,
   with one-key open in the system video player — a terminal cannot play
   smooth video like a GUI; say so in the README, do not pretend otherwise.
3. After checking, the user chooses: **Download** / **Create again** /
   **Back to menu**.
4. Download opens a **checkbox list, default UNCHECKED for every clip**,
   plus a **Select All** option. Only checked clips are downloaded on
   confirm.
5. The queue is always visible (pending / running / done).

**Local vs VM (exact):** clips live wherever LumiaClip runs. Local run =
files on the user's own device, browser preview opens local files. Agent/VM
run = files on the VM; the agent shares preview/download access from there.
Document both paths; never assume one.

## 11. In-CLI chat with Lumia Agent (exact commands)

`chat.ts` — the user talks to Lumia Agent inside the CLI to correct and
instruct. Supported intents (English and Indonesian):

- `"use thumbnail 2"` / `"use the other thumbnail"` / `"pakai thumbnail 2"`
  → switch that clip's thumbnail (`swapThumbnail()`).
- `"use highlight captions"` / `"use classic captions"` / `"use pop
  captions"` / `"use neon captions"` / `"use minimal captions"` → switch
  caption preset and re-render.
- `"use the second-best moment for clip N"` / `"pakai momen terbaik kedua"`
  → replace clip N's moment with the next-best non-overlapping moment
  (`rebuildClip()`). If no transcript exists, say so; if no other good
  moment exists, say so.
- `"make clip N 60 seconds"` / `"klip N jadi 60 detik"` → rebuild clip N
  at the new length (10–300 s).
- `"change the title of clip N to X"` / `"ganti judul klip N jadi X"` →
  new title + regenerated thumbnail.
- `"change the description of clip N to X"` / `"ganti deskripsi klip N
  jadi X"` → new description (v0.1.16).
- `"change the tags of clip N to a, b, c"` / `"ganti tag klip N jadi
  a, b, c"` → new tags, comma-separated, max 12 (v0.1.16).
- `"focus on the left/right person (for clip N)"` / `"fokus ke orang
  kiri/kanan (buat klip N)"` → re-render clip N following that face
  (v0.1.16; needs 2 faces in `faces.json`).
- `"turn speaker-focus on/off (for clip N)"` / `"nyalain/matiin
  speaker-focus (buat klip N)"` → re-render with the animated crop or
  the static center-crop (v0.1.16).
- `"regenerate the thumbnail (of clip N)"` / `"buat ulang thumbnail"` →
  rebuild the clip (thumbnail regenerated).
- `"preview clip N"` / `"preview klip N"` → large frame preview of that clip.
- `"show clips"` / `"lihat klip"` → list clips with score + hook score.
- `"export"` / `"export semua"` → confirm (export) all remaining clips.
- `"help"` / `"bantuan"` → list the intents above.
- `"quit"` / `"keluar"` → leave the chat.
- Caption size up/down in steps of 8 px (min 28, max 64).
- Anything else → a plain-language reply explaining what Lumia Agent can
  do here (list the intents above). Never invent a capability.

**Agent Relay (v0.1.12, opt-in).** The same chat has an online mode:
free-form prompts go to Hoshilily on the VM instead of the offline
matcher. Commands (work in either language):

- `"online"` → start the phone's mailbox server and send prompts via
  the relay. Falls back to offline with a plain message if the VM is
  unreachable for 120 s.
- `"offline"` → stop the mailbox server, back to the offline matcher.
- `"resend"` → re-send the last prompt saved in
  `~/.config/lumiaclip/relay-pending.json` (failed prompts are saved,
  never auto-retried in Phase 1).

Relay rules (exact, do not extend without a new release): the phone
hosts the mailbox (`src/relay.ts`, Tailscale IP, port 8787, Bearer
`relayToken`); the VM polls it with the `lumia-relay` hook (10 s) and a
worker posts back a tool call or a final answer; the phone executes
tool calls locally with the same helpers as the offline matcher
(`applyCaptionStyle` / `applyCaptionSizeDelta` in `chat.ts`). v1
allowlist is **`setCaptionStyle` only** — preset switch or size ±8 px.
The worker never emits other tools or shell commands. Protocol v1
(`prompt` / `tool-call` / `result` / `final`, each file carries `v: 1`);
a result reuses its prompt's id, so the hook dedupes by `(kind, id)`.
Full design + build status: `docs/relay-design.md`.

## 12. MCP server (exact tool list)

Server name `lumiaclip`, version = `VERSION` in `config.ts` (currently
`0.1.16`), stdio transport, entry `bin/lumiaclip-mcp.mjs` (`npm run mcp`).
Seven tools, in `src/mcp.ts`:

| Tool | Purpose |
|---|---|
| `download_video` | Resolve a file path or social link (yt-dlp) → local file path. Params: `input` |
| `transcribe_video` | Subtitle-first transcript: existing subtitles, then lrclib lyrics for music, then local Whisper (faster-whisper or whisper.cpp, auto-selected) → word-timed transcript; empty + `fromWhisper=false` fallback when unavailable. Params: `file`, `language?` (`en`/`id`/`auto`, default `auto`) |
| `analyse_moments` | Score transcript segments, pick best non-overlapping moments. Params: `transcript`, `targetLength` (default 30), `maxClips` (default 5) |
| `cut_clips` | Cut vertical 9:16 clips for given moments, captions burned in. Params: `file`, `moments`, `transcript?`, `platform?` (default `tiktok`), `language?` (default `en`), `captionStyle?` (preset id), `speakerFocus?` (default `true`, v0.1.16 — animated crop follows the speaker; `false` = static center-crop) |
| `clip_assets` | Title, description, SEO tags, thumbnail for one clip. Params: `file`, `atSeconds`, `text`, `language?` (default `en`), `platform?` (default `tiktok`), `outputPath` |
| `list_results` | List saved projects/results (newest first, via `listProjects()` — includes finished projects renamed to their title slug). Params: `limit?` (default 5) |
| `clip_video` | End-to-end: input → finished clips (all stages in one call). Params: `input`, `platform?`, `mode?`, `language?`, `captionStyle?`, `speakerFocus?` (default `true`, v0.1.16) |

**MCP rules:** tools return structured data, never a bare file dump. Every
tool that can fail returns the fallback + a plain-language error, same as
§9. Do not add a tool that uploads or posts anywhere. Do not add a tool
that needs an API key.

### MCP over HTTP (v0.1.13, remote access)

Same 7 tools, same names, same behaviour — the HTTP server is built
from the same `createMcpServer()` factory as the stdio server, so the
two transports can never drift apart. Entry
`bin/lumiaclip-mcp-http.mjs` (`npm run mcp-http`), server
`src/mcp-http.ts`.

- Binds **127.0.0.1 only** (hardcoded `MCP_HTTP_HOST`), port from
  config `mcpHttpPort` (default **8788**). Never 0.0.0.0. Expose it
  from outside only through a tunnel (e.g. cloudflared) or a reverse
  proxy on the same machine.
- **Bearer token required** on every request to `/mcp`
  (`Authorization: Bearer <token>`, constant-time compare). No token
  or a wrong token gets **401** and never reaches the MCP transport.
  Token = config `mcpHttpToken`; generated (crypto.randomBytes, 64
  hex chars) on first start when missing, saved to the config file
  (mode 600), never printed anywhere. Rotate: delete the key from
  the config file and restart.
- Sessions are stateful: one MCP server + transport per MCP session
  id (SDK `StreamableHTTPServerTransport`), cleaned up on close.
- `GET /health` is unauthenticated on purpose (up + version only).
- Remote client (SDK pattern — the tunnel URL + the same token):
  `new StreamableHTTPClientTransport(new URL("https://<tunnel-url>/mcp"),
  { requestInit: { headers: { Authorization: "Bearer <token>" } } })`.
  MCP client apps that support remote / Streamable-HTTP servers take
  the same URL + an Authorization header. The tunnel (cloudflared)
  is the remote side's job, not this repo's: the server only ever
  listens on loopback.

## 13. Releases (many features per release — Arief, 2026-12-05)

- **Bundle many features per release.** One feature per release wastes
  tokens (Arief, 2026-12-05 21:01 WIB: "Mulai sekarang langsung gas
  aja banyak fitur per rilis, boncos token kalo satu²"). v0.1.16 is
  the first multi-feature release (speaker-focus + resume fix +
  description/tag override + doctor warts). One commit + one tag per
  release. Commit messages are short and list the features
  (e.g. `v0.1.16: speaker-focus + resume fix + description/tag override
  + doctor warts`).
- Every release updates `CHANGELOG.md` with an entry for that version,
  listing ALL features in the release.
- Versioning: `0.1.0` (MVP) → `0.2.0` (web UI) → `1.0.0` when the CLI +
  MCP + web UI are all stable. Patch bumps for fixes only.
- Before a release: `npm run build` clean, `npm test` green, and an
  end-to-end test on a locally generated video (see §14).

## 14. Verification (do this before claiming anything works)

1. `npm run build` — zero errors.
2. `npm test` — green.
3. End-to-end: generate a test video locally **with a voice track** (a
   tone-only video has no speech, so Whisper finds nothing and the run
   falls back to equal split with no captions — that exercises the
   fallback, not the caption path). E.g. `testsrc2` video + a narrated
   audio track, then run
   `lumia clip <file> --platform tiktok --mode auto`, confirm: clips exist
   in the project folder (named from the clip titles), 9:16, captions
   burned in, `.srt` present, title/ description/tags present, 2
   thumbnails per clip, `result.json` present, hook score shown.
4. Interruption test: kill a run mid-clip, re-run, confirm it resumes from
   the failed clip.
5. Interactive tests (the CLI is a PTY program — drive it, do not eyeball
   it): `test/pty-drive.py` feeds scripted answers through a pty and logs
   everything incrementally to a file, so a timeout can never lose the
   transcript. Prompt matching strips ANSI colour codes first (the v0.1.0
   driver matched raw output, so the teal `you ›` chat prompt never
   matched and the test waited out its deadline while the renders were
   fine). Ready-made answer files:
   - `test/answers-chat.txt` — chat render ("make the captions bigger",
     "show clips", "preview clip 1", quit).
   - `test/answers-download.txt` — results screen: download flow with
     checkboxes (checks only clip 1, confirms only it lands in Downloads).
   - `test/answers-settings.txt` — Settings: raise parallel jobs to 2 and
     confirm the stronger-machine / fast-internet warning shows.
   Example: `python3 test/pty-drive.py test/answers-chat.txt /tmp/chat.log lumia`
6. Report honestly: what passed, what failed, what is not done. Never claim
   a feature works if it was not run.

### 14.1 Workflow: build here, acceptance on the maintainer's device

**Rule (Arief, 2026-12-05): this VM is for building. Acceptance testing
happens on the maintainer's own device.** If something fails in acceptance
testing, the fix is made here on the VM, then the maintainer tests again.

What this means in practice:

- VM-side checks (build green, `npm test`, README sync, preview-server
  HTTP checks, PTY drives, yt-dlp checks) are **build verification, not
  final acceptance**. A feature is not "done" until it passes acceptance
  testing.
- Never treat a VM-only green run as a release gate by itself. After
  pushing, acceptance testing happens on the maintainer's device; any
  failure found there comes back here as a fix (new commit, new push,
  re-test).
- Known VM-only limits (do not "fix" these by weakening the product):
  the VM's egress proxy intercepts TLS, so yt-dlp fails there with
  `SSL: CERTIFICATE_VERIFY_FAILED` (certifi bundle, ignores
  `SSL_CERT_FILE`); the pipeline correctly returns `download_failed` +
  fallback. On a normal network the same link downloads fine.

## 15. DO / DO NOT

**Do:** small commits; update CHANGELOG.md per release; put new strings in
`i18n.ts`; keep the universal safe zone; keep fallbacks + clear errors;
keep the CLI clean (panels, progress %, visible queue); keep AGENTS.md and
SKILL.md in sync with the code — when behaviour changes, update both files
in the same commit.

**Do not:** copy OpusClip anything; add paid APIs; add auto-posting;
change platform preset values without a reason in the commit message;
rename MCP tools (agents depend on them); rename CLI flags; commit `dist/`
by hand; commit `node_modules/`; leave a section of AGENTS.md or SKILL.md
as a stub or "TODO".
