# SKILL.md — LumiaClip

> **Purpose of this file:** teach an AI agent how to USE LumiaClip. Read it
> before you clip anything. It is written to be explicit because different
> agents think differently: if a step is written here, do it exactly this
> way. If the repo's `AGENTS.md` and this file disagree, `AGENTS.md` wins
> for building the code; this file wins for using the tool.

## 1. What LumiaClip is (and is not)

**Is:** a free, open-source tool that turns a long video into short vertical
(9:16) clips. It gets captions subtitle-first — subtitles that already
exist with the video (YouTube captions, embedded subtitles, a sidecar
subtitle file), then real song lyrics from lrclib for music videos,
then local Whisper (free, no API key) — finds the best moments, cuts
the clips with burned-in captions, and generates a
title, description, SEO tags, and thumbnails for each clip. It has an
interactive CLI (`lumia`), a direct command mode, and an MCP server
(`lumiaclip-mcp`) with 7 tools — plus an MCP server over HTTP
(`lumiaclip-mcp-http`, v0.1.13) for a remote agent through a tunnel.
The in-product AI is called **Lumia Agent**.

**Is not:** OpusClip (original code, no OpusClip branding). It does NOT
score "virality" (scores are heuristic: hook, complete thought, pace,
energy). Since v0.1.16 it DOES do speaker-focus reframe: the 9:16 crop
follows the speaking person (YuNet face detection + mouth-motion
matching, default on, toggle in Settings or `--speaker-focus off`);
when no faces are found it falls back to the static center-crop. It does
NOT auto-post to TikTok/YouTube/Instagram — it exports files, the user
posts them. The web UI (localhost) is v0.2.0 and does not exist yet.

## 2. When to use this skill

Use it when the user wants to: clip a long video into shorts; clip from a
file or a YouTube/Twitch/Kick/streaming link; make 30 s or 60 s clips; let
the AI pick the moments; get captions, titles, descriptions, SEO tags, and
thumbnails for clips; preview clips before downloading; resume an
interrupted clip job.

Do NOT use it for: editing a video by hand (use a video editor); posting to
social media (out of scope); transcribing without clipping (use Whisper
directly); anything needing a paid API.

## 3. Quickstart (5 steps)

```bash
git clone https://github.com/21xthSerenade/lumiaclip.git
cd lumiaclip
npm install
npm run build
npm start            # opens the interactive `lumia` menu
```

Prerequisites: Node.js >= 20, ffmpeg, Python 3 + a transcription
backend, yt-dlp (for links). No API keys. No accounts. Transcription is
auto-selected: faster-whisper first, whisper.cpp second (the tiny model
downloads on first use), graceful no-transcriber fallback if neither is
available. The faster-whisper python is resolved from candidates, in
order: project venv python, then `python` on PATH (uv-managed), then
`python3` on PATH — the first one where `import faster_whisper`
succeeds wins. On Python 3.14 faster-whisper cannot install into the
venv (no PyAV wheel), so use the whisper.cpp route — unless a
uv-managed `python` on PATH already has faster-whisper, which
LumiaClip detects and uses. Run `bash scripts/setup.sh`, then
`lumia doctor` to verify (doctor also has an optional OpenCV row —
speaker-focus needs cv2; its absence never fails the doctor run,
clips just fall back to center-crop). Missing pieces fail
clearly rather than silently: no ffmpeg → the render fails
with a spawn error; no Whisper → transcription is skipped and clips fall
back to equal split; no yt-dlp → link downloads fail and the tool asks
for the file instead. Music videos (spoken words cover under 10% of the
video) are split evenly into music clips in auto mode, with timestamp
titles ("Music 0:30–1:00") — one lyric blip does not collapse a whole
song into a single clip. `lumia doctor` checks every dependency and prints
exactly what to run for each problem — run it first when something is
wrong.

First clip (interactive): `npm start` → `1. Clip a video` → type the file
path (or paste a link) → pick platform → pick mode → confirm the summary →
watch the progress bar → check the results table.

First clip (one command):
```bash
lumia clip /path/to/video.mp4 --platform tiktok --mode auto
```

## 4. CLI reference (exact)

### 4.1 Interactive menu (`lumia`, no arguments)

| # | Item | What it does |
|---|---|---|
| 1 | Clip a video | Full flow: input → platform → mode → language → summary → run → results |
| 2 | View last results | Reopen a saved project, re-export without re-processing |
| 3 | Chat with Lumia Agent | Correct and instruct in plain language (see §7) |
| 4 | Change Language | Program language (default English; Indonesian available) |
| 5 | Settings | Defaults, output folder, parallel jobs, caption style |
| 6 | Help | What each menu item does + direct-mode examples |
| 7 | Connect AI Agent | Prints the exact MCP config + VM install steps |
| 8 | Doctor | Checks every dependency (OK / MISSING / BROKEN) + what to run |
| 9 | Exit | Quit |

Rules the menu follows: choices are shown as a summary before running;
every job shows a progress bar **with percentage**; the queue is always
visible (pending / running / done); settings are saved to
`~/.config/lumiaclip/config.json` so the user does not set them again.

### 4.2 Direct mode (exact syntax)

```
lumia clip <input...> [--platform tiktok|shorts|reels|custom]
                      [--mode auto|30|60|mixed]
                      [--lang en|id]
                      [--length N]
                      [--caption-style highlight|classic|pop|neon|minimal]
```

- `<input...>` — one or more inputs: a local file path (drag & drop a file
  into the terminal) or a social-media link. Multiple inputs = a queue,
  processed in order.
- `--platform` — default `tiktok`. Caps and lengths per platform: see §5.
- `--mode` — `auto` (AI picks moments, max 5 clips by default), `30`, `60`,
  or `mixed` (mix of 30 s and 60 s where the platform allows).
- `--lang` — content language, `en` (default) or `id`.
- `--length N` — fixed clip length in seconds (with `--mode 30/60`).
- `--caption-style` — caption preset: `highlight` (word-by-word, default),
  `neon` (word-by-word, cyan), `pop` (one big word at a time), `classic`
  (bottom captions), `minimal` (small, subtle, bottom).
- Direct mode is non-interactive: it exports everything, no preview step.
  Exit code `0` = success, `1` = error (prints `Error:` + `Fallback:`).

Examples:
```bash
lumia clip talk.mp4 --platform tiktok --mode auto
lumia clip talk.mp4 --platform shorts --mode 60 --lang id
lumia clip a.mp4 b.mp4 --platform reels --mode mixed
lumia clip https://www.youtube.com/watch?v=XXXX --platform tiktok --mode 30
```

## 5. Platform presets (exact — never guess)

| Platform | id | Max clip | Allowed lengths | Default length | Aspect |
|---|---|---|---|---|---|
| TikTok | `tiktok` | 600 s | 30, 60 | 30 s | 9:16 |
| YouTube Shorts | `shorts` | 180 s | 30, 60 | 60 s | 9:16 |
| Instagram Reels | `reels` | 540 s | 30, 60, 90 | 60 s | 9:16 |
| Custom | `custom` | 600 s | 30, 60, 90 | 30 s | 9:16 |

**Always pick the platform BEFORE clipping.** Clip lengths follow the
platform's caps. `mixed` mixes 30 s and 60 s clips only where the platform
allows both.

**Fixed-length split rule (exact):** a video is split into full-length clips
plus one remainder clip. Example: a 1:40 (100 s) video with 30 s chosen =
**4 × 30 s + 1 × 20 s**. Never drop the remainder.

## 6. What each clip contains (exact output)

For every finished job, the project folder contains (per clip, plus the
run manifests at the project root):

- `clip-01.mp4` — vertical 9:16 video, captions burned in, inside the
  universal safe zone (see below). Clips are numbered `clip-01`, `clip-02`, …
- `clip-01.ass` — the burned-in caption source (ASS format).
- `clip-01.srt` — separate subtitle file (edit in CapCut etc.). A clip
  with no spoken words has an empty `.srt`: music markers like
  "[MUSIC PLAYING]" are never written as captions, and a music-only
  clip gets a timestamp title ("Music 0:30–1:00") instead of a
  "[MUSIC] [MUSIC]..." title.
- `clip-01-thumb.jpg` and `clip-01-thumb-alt.jpg` — two thumbnail options
  (1 = middle frame, 2 = early frame; best frame + title overlaid). The
  user picks one.
- `transcript.json` — the transcript (word-timed; from subtitles, lrclib
  lyrics, or Whisper — `source` field says which). Subtitle-derived
  transcripts carry line timings only, so their word timings are
  synthesized evenly across each cue.
- `moments.json` — the chosen moments.
- `job-state.json` — job state used for resume (see §9.6).
- `project.json` — project metadata (name, settings, clip count).
- `result.json` — the run manifest at the project root: all clips with
  title, description, SEO tags, scores (clip score + hook score),
  duration, timestamp in the source video, and file paths.
- `export/` — only the CONFIRMED clips, each with its `.mp4`, both
  thumbnails, and `.srt`.

**Scores:** clip score (hook, complete thought, pace, energy) and hook score
(first 3 seconds — the part that decides stay vs. scroll; ≥ 75 Strong,
≥ 55 Good, otherwise Weak). Heuristic only, never call it a virality score.

**Captions:** presets `highlight` (word-by-word, yellow), `neon`
(word-by-word, cyan), `pop` (one big word at a time), `classic`
(whole-line, bottom), `minimal` (small, subtle, bottom). Default
`highlight`. The word-by-word presets sit in the lower-middle band
(baseline around y = 760), never dead-centre; `classic`/`minimal` sit
on the safe-zone bottom edge. Non-speech markers like "[MUSIC
PLAYING]" never become captions; short adjacent lines are merged so a
line never changes faster than ~0.8 s during continuous speech (Pop
exempt by design); `captionOffsetMs` (-500 to 500 ms, Settings option
9) shifts all caption times. All stay inside the **universal safe
zone**: one zone for ALL platforms (TikTok, Shorts, IG Reels, FB Reels) —
left 8% to right 82% of the 720×1280 frame (clear of the right-side action
buttons), top 14% to bottom 70% (clear of the top UI and the bottom bar).
Never place text at the right edge or bottom edge.

**Project folders:** every video job gets its own folder under the clips
folder (Android shared storage `~/storage/shared/LumiaClip`, Windows
`~/Videos/LumiaClip`, macOS `~/Movies/LumiaClip`, Linux
`~/Videos/LumiaClip`; change it in Settings), named from a summary of that
project's clip titles. Reopen it any time to change settings and re-export
without re-processing.

## 7. Chat with Lumia Agent (exact intents)

Inside the CLI, menu 3 opens a chat. Say things in plain English or
Indonesian. Supported intents:

| Say (EN / ID) | What happens |
|---|---|
| "use thumbnail 2" / "use the other thumbnail" / "pakai thumbnail 2" | Switch that clip's thumbnail to the other option (no re-render) |
| "use highlight captions" / "use classic captions" / "use pop captions" / "use neon captions" / "use minimal captions" | Switch caption preset, re-render the clips |
| "use the second-best moment for clip 2" / "pakai momen terbaik kedua" | Replace clip 2's moment with the next-best non-overlapping moment |
| "make clip 2 60 seconds" / "klip 2 jadi 60 detik" | Rebuild clip 2 at the new length (10–300 s) |
| "change the title of clip 1 to X" / "ganti judul klip 1 jadi X" | New title + regenerated thumbnail |
| "regenerate the thumbnail of clip 2" / "buat ulang thumbnail" | Rebuild the clip (thumbnail regenerated) |
| "preview clip 1" / "preview klip 1" | Large frame preview of that clip |
| "show clips" / "lihat klip" | List clips with score + hook score |
| "export" / "export semua" | Confirm (export) all remaining clips |
| "captions bigger" / "captions smaller" | Caption size ±8 px (min 28, max 64), re-render |
| "help" / "bantuan" / "quit" / "keluar" | List intents / leave the chat |
| "online" / "offline" | **Agent Relay (v0.1.12, opt-in):** `online` starts the phone's mailbox server and sends free-form prompts to Hoshilily on the VM; `offline` stops it and returns to the offline matcher. Default is offline. |
| "resend" | Re-send the last prompt saved after a failed relay turn (saved in `~/.config/lumiaclip/relay-pending.json`, no auto-retry) |

**Agent Relay (v0.1.12).** In online mode the chat is no longer limited
to the intents above: type anything and Hoshilily (the cloud agent)
reasons with AGENTS.md + SKILL.md and sends back a tool call or an
answer. v1 can only do one thing: **change the caption style**
(switch preset, or size ±8 px). The phone executes the tool call
locally and re-renders the clips. If the VM is unreachable for 120 s,
the chat says so plainly and falls back to the offline matcher; the
prompt is saved for manual resend. The relay needs `relayToken` in
`~/.config/lumiaclip/config.json` (never share it, never commit it).
Full design: `docs/relay-design.md`. A preset switch also resets the
caption size to that preset's own size (e.g. pop = 64 px).

If Lumia Agent cannot do something, it says so in plain language and lists
what it CAN do. Never invent a capability. If there is no transcript, it
says there is no transcript to pick another moment from. If no other good
moment exists, it says so.

## 8. MCP tools (exact — 7 tools)

Server: `lumiaclip` v0.1.15, stdio transport. Start: `npm run mcp` or the
`lumiaclip-mcp` bin. Config for Claude/Cursor/etc. (also printed by menu 7,
Connect AI Agent):

```json
{ "mcpServers": { "lumiaclip": {
    "command": "node",
    "args": ["<repo-path>/dist/mcp.js"]
} } }
```

Agent with its own VM: clone the repo → `npm install` → `npm run build` →
the MCP server auto-connects. No API key, no account.

### MCP over HTTP (v0.1.13, remote access)

Same 7 tools, same names, over Streamable HTTP instead of stdio — for a
remote agent reaching the machine through a tunnel (e.g. cloudflared).
Start: `lumiaclip-mcp-http` (or `npm run mcp-http`).

- Listens on **127.0.0.1 only**, port from config `mcpHttpPort`
  (default **8788**). Never 0.0.0.0; the tunnel/reverse proxy on the
  same machine is what exposes it.
- **Bearer token required** on every request
  (`Authorization: Bearer <token>`). No/wrong token → 401. The token
  is config `mcpHttpToken`, generated on first start when missing and
  saved to the config file (mode 600); never print it, never commit
  it. To rotate: delete the key from the config file and restart.
- Remote client (SDK pattern): connect a
  `StreamableHTTPClientTransport` to `https://<tunnel-url>/mcp` with
  `requestInit: { headers: { Authorization: "Bearer <token>" } }`.
  MCP client apps that support remote / Streamable-HTTP servers take
  the same URL + Authorization header.
- The server's session ends when the tunnel drops; the client opens a
  new session on reconnect (same URL when the tunnel is a named
  tunnel). In-flight work on the machine is not lost: LumiaClip jobs
  resume from `job-state.json` (see §9.6).

| Tool | What it does | Key params |
|---|---|---|
| `download_video` | File path or social link (yt-dlp) → local file path | `input` (path or URL) |
| `transcribe_video` | Local Whisper (faster-whisper or whisper.cpp, auto-selected) → word-timed transcript | `file`, `language?` (`en`/`id`/`auto`, default `auto`) |
| `analyse_moments` | Score segments, pick best non-overlapping moments | `transcript`, `targetLength` (default 30), `maxClips` (default 5) |
| `cut_clips` | Cut 9:16 clips for given moments, captions burned in | `file`, `moments`, `transcript?`, `platform?` (default `tiktok`), `language?` (default `en`), `captionStyle?` |
| `clip_assets` | Title, description, SEO tags, thumbnail for one clip | `file`, `atSeconds`, `text`, `language?` (default `en`), `platform?` (default `tiktok`), `outputPath` |
| `list_results` | List saved projects/results (newest first) | `limit?` (default 5) |
| `clip_video` | End-to-end: input → finished clips (all stages) | `input`, `platform?`, `mode?`, `language?`, `captionStyle?` |

**MCP rules:** prefer `clip_video` for a whole job; use the single-stage
tools when the user wants control (e.g. re-pick moments, re-cut one clip).
Never add a tool call that uploads or posts. Never pass an API key.

## 9. Workflows (step by step)

### 9.1 Clip from a file (interactive)
1. `lumia` → 1. Clip a video → type/paste the file path (drag & drop works).
2. Pick platform → pick mode → pick language → read the summary → confirm.
3. Watch progress (bar + %). When done, read the results table (title,
   description, duration, timestamp, file size per clip).
4. Pick a clip, press Enter → preview opens in the browser (large preview).
5. Choose: Download (checkboxes, all unchecked by default, Select All
   available, only checked clips download) / Create again / Back to menu.

### 9.2 Clip from a link
Same as 9.1, but paste a YouTube/Twitch/Kick/streaming link instead of a
path. yt-dlp downloads it first. If the download is blocked, LumiaClip says
so and asks for the file directly — the link input stays because it is
sometimes useful.

### 9.3 Auto mode
`--mode auto` (or menu → auto). The AI picks the moments (no cap by
default, `autoMaxClips` 0 = no limit, settable 0-50 in Settings).
Moments never overlap. Each clip shows its score and its
hook score (first 3 s).

### 9.4 Fixed length + remainder
`--mode 30` on a 1:40 video → 4 × 30 s + 1 × 20 s. The remainder clip is
always kept.

### 9.5 Correct a clip in chat
Menu 3 → e.g. "use thumbnail 2 for clip 1", "use classic captions",
"use the second-best moment for clip 3". Lumia Agent applies it and
re-renders only what changed.

### 9.6 Resume an interrupted job
Run the same job again with the same input. In the interactive CLI the
tool asks `Resume it? [Y/n]` and picks up from the failed clip; in direct
mode / queue it resumes automatically. Job state is saved to
`job-state.json` after every stage and every clip, so a crash, restart,
or closed terminal is safe — already-rendered clips are never rebuilt.
Reopening a project from `View last results` does NOT itself resume a
render; it opens the results screen so you can change settings and
re-export (a settings change re-renders from the saved transcript and
moments, without re-downloading or re-transcribing).

### 9.7 Reopen a project
Menu 2 (View last results) or `list_results` → pick the project folder →
change settings → re-export. No re-transcription, no re-cutting unless the
settings changed.

## 10. Preview (exact — CLI vs GUI)

- **GUI (v0.2.0, not yet):** full video player, watch the preview directly.
- **CLI (now):** the results table shows title, description, duration,
  timestamp, file size. Press Enter on a clip → a LARGE preview opens in
  the browser (served locally). Inside the terminal, preview = large still
  frames + clip info, with one key to open the clip in the system video
  player. A terminal cannot play smooth video like a GUI — that is a real
  limit, not a bug.
- **Local vs VM:** clips live wherever LumiaClip runs. Local run = files on
  the user's device, browser preview opens local files. Agent/VM run =
  files on the VM; the agent shares preview/download access from there.

## 11. Error table (cause → fallback → what to tell the user)

| Error | Cause | Fallback | Tell the user |
|---|---|---|---|
| Link download failed | Site blocks yt-dlp / video private / geo-blocked | Ask for the file directly | "The link could not be downloaded. Please provide the video file instead." |
| Whisper missing | Neither faster-whisper nor whisper.cpp is installed | Empty transcript, `fromWhisper=false`; clips fall back to equal time split (any mode) | "Transcription was skipped (Whisper not available). Clips were cut by equal split." |
| whisper.cpp binary missing | whisper-cli not built / not on PATH | Falls back to faster-whisper if present, else no-transcriber fallback | "whisper.cpp is not installed. Run scripts/setup.sh to build it." |
| Whisper model download failed | Offline / HuggingFace unreachable on first use | Clear error + fallback, never a fake transcript | "The Whisper model could not be downloaded. Check the connection and try again." |
| ffmpeg missing | ffmpeg not installed | Hard stop, nothing can render | "ffmpeg is required (spawn failed). Install it, then run again." |
| No transcript for moment swap | Transcription was skipped | Cannot pick another moment | "No transcript to pick another moment from." |
| No other good moment | All good moments already used / none left | Keep the current clip | "No other good moment found." |
| Clip failed mid-queue (interactive) | Crash, disk full, bad frame | Mark failed, continue the queue, report at end | "Clip N failed (reason). The rest finished. Re-run to resume it." |
| Input failed in direct mode | Any stage error on one input | The queue stops at the first failed input; exit 1 with `Error:` + `Fallback:` | "Input N failed (reason). Fix it and re-run; finished inputs are kept." |
| Job interrupted | Crash, restart, terminal closed | Resume from failed clip on next run | "Resuming from clip N." |

Never show a bare stack trace as the only output. Always `Error:` +
`Fallback:` in plain language.

## 12. Limits (honest)

- Whisper runs locally with the `tiny` model, hardcoded in the pipeline
  (`model: "tiny"` in `pipeline.ts` and the `transcribe_video` tool).
  There is no model selection in v0.1.2; transcription time grows with
  video length. The backend is auto-selected (faster-whisper →
  whisper.cpp); the faster-whisper python is resolved from candidates
  (project venv → `python` on PATH (uv) → `python3`); force one backend
  with `LUMIA_TRANSCRIBER=faster-whisper|
  whisper-cpp|none`. `lumia doctor` reports which python was found, plus
  an optional OpenCV row (speaker-focus, v0.1.16: YuNet face detection;
  the model downloads on first use).
- yt-dlp downloads can be blocked by the site; some links will fail and
  that is expected — use the file fallback.
- CLI preview is frames + open-in-player, not smooth in-terminal video.
- Parallel jobs speed up the queue but need more CPU/RAM and faster
  internet; the CLI warns about this when the user raises the setting
  (default 1).
- Clip scores are heuristics, not a virality prediction.
- Reframe is center-crop when speaker-focus is off or no faces are
  found; when it is on (default) the crop follows the speaking person
  (YuNet + mouth-motion matching, v0.1.16).

## 13. Example full session (file input — real run, 2026-12-05)

Input: a locally generated test video, `sample.mp4` — 68.6 s, 1280×720,
`testsrc2` picture + a narrated "Why is the sky blue?" voice track
(233 words, generated with Piper TTS; no copyrighted material).

```
$ lumia clip sample.mp4 --platform tiktok --mode auto --lang en
Download: local file sample.mp4
Transcribe: Whisper (tiny), 27 segments, 233 words, fromWhisper=true
Analyse: 1 non-overlapping moment scoring >= 35 (the strict no-overlap
  rule rejects the lower-scoring candidates that overlap it)
Clip: 1 clip, 720x1280, 30.0 s, highlight captions, .srt, 2 thumbnails
Export: lumiaclip-output/but-wait-why-is-the-sky-not-violet/
  clip-01.mp4 (30.0 s, 12.7-42.7, score 70, hook 50 Weak, 4.65 MB)
  clip-01.ass, clip-01.srt
  clip-01-thumb.jpg (middle frame), clip-01-thumb-alt.jpg (early frame)
  transcript.json, moments.json, job-state.json, project.json, result.json
  export/ (clip-01.mp4 + both thumbnails + clip-01.srt)
```

Notes: the whole run took ~38 s on the dev VM. The clip's hook score is
50 (Weak) because the moment starts mid-sentence ("...it bumps into tiny
air molecules...") — the first 3 s contain no question word, no question,
and no hook word, so the formula gives base 50. That is the hook score
working as designed: it discriminates. An earlier run on the same video
(picked before the no-overlap rule was tightened) produced 2 clips with
scores 70 and 62; how many clips auto mode yields depends on how many
non-overlapping moments score >= 35.

## 14. Verification checklist (run before saying "it works")

1. `npm run build` — zero errors. 2. `npm test` — green. 3. Clip a locally
   generated test video end-to-end and confirm every file in §6 exists.
4. Kill a run mid-clip, re-run, confirm resume. 5. Report what passed and
   what did not — never claim an untested feature works.
