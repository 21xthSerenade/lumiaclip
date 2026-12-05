# LumiaClip Changelog

All notable changes to LumiaClip are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.16] - 2026-12-05

**First multi-feature release** (Arief, 2026-12-05 21:01 WIB: one
feature per release wastes tokens — bundle many per release from now
on). AGENTS.md §13 updated to the new rule.

### Added
- **Speaker-focus (face tracking)** (`src/faces.ts`,
  `python/faces.py`, `docs/speaker-focus-design.md`): the 9:16 crop
  follows the speaking person in 2-person videos (podcast,
  interview). New pipeline stage `faces` (runs after transcribe,
  cached in `faces.json` per project): YuNet face detection +
  tracking (2 fps sampling, greedy nearest-centre tracks, keeps the
  2 most persistent tracks) and mouth-motion matching per speech
  turn (mean frame difference in the mouth region) with a confidence
  score (winning turn-time / total turn-time). The crop is an
  animated ffmpeg expression (`crop=w=W:h=H:x='if(...)':y=Y`,
  keyframes every 0.5 s, smoothed, ~0.4 s ramp on speaker change)
  and is stored per clip as `cropPath`. **Default ON** (Arief:
  "hal wajib di dunia clipper"), with a Settings toggle (option
  10), a `--speaker-focus on|off` direct-mode flag, chat intents
  ("focus on the left/right person", "turn speaker-focus on/off for
  clip N"), and an MCP param `speakerFocus` on `cut_clips` /
  `clip_video` (**default true**). When no faces are found (or
  OpenCV is missing) the clip falls back to the static center-crop
  and records a warning in `result.json`. The AGENTS.md §2
  no-face-tracking rule is lifted in this commit.
  - **YuNet, not Haar.** The design said Haar first, but
    `cv2.CascadeClassifier` does not exist in the opencv 5.x pip
    builds (no `objdetect` module), so Haar cannot run at all.
    YuNet (`cv2.FaceDetectorYN`, ONNX model ~230 KB from the
    official OpenCV Zoo, downloaded once into
    `~/.cache/lumiaclip/models/`) is used instead — more accurate
    than Haar and still CPU-fast (measured: 7 s for a 60 s video on
    the VM). Recorded in `docs/speaker-focus-design.md` §10.
  - **Verified on the VM** (2-person test video: two CC interview
    clips side-by-side, 60 s): 2 tracks detected (left avgX 321,
    right avgX 999), mouth-motion mean 16.9 vs 10.0, the rendered
    clip's speaker face sits dead-center (x=366/367 of 720) at
    both 5 s and 25 s. **Not yet proven:** a real 2-person
    conversation where the speaker actually alternates (the test
    video's audio is one person only, so the matcher never had to
    switch) — phone acceptance on a real 2-person video is still
    needed.
- **Description/tag override for clips** (`src/clip.ts`,
  `src/pipeline.ts`, `src/chat.ts`): `buildClip()` now takes
  `descriptionOverride` + `tagsOverride` (like the existing
  `titleOverride`), and the chat gains "change the description of
  clip N to X" / "change the tags of clip N to a, b, c" (EN + ID).
  Overrides are recorded on the `ClipAsset`
  (`titleOverride`/`descriptionOverride`/`tagsOverride`) and
  carried forward by `rebuildClip()`, so a later rebuild (e.g. a
  caption change) no longer wipes a custom description or title —
  that bug was found by testing in this release.
- **Doctor + transcript warts fixed** (`src/doctor.ts`,
  `src/transcribe.ts`, `src/pipeline.ts`): (a) doctor counts
  faster-whisper MISSING as optional (not a failure) when
  whisper.cpp is present and selected; (b) the whisper.cpp path
  now writes `transcript.json` too (same shape as the
  faster-whisper file), not only `whisper-cpp-out.json`;
  (c) `result.json` records the actual backend used
  (`transcriber: "faster-whisper"` / `"whisper-cpp"`) instead of
  `None`. All three verified: doctor exits 0 with faster-whisper
  hidden, a whisper-cpp run writes `transcript.json` (11 segments)
  and `result.json` says `"whisper-cpp"`.

### Fixed
- **Resume dead-end after a download-stage interruption**
  (`src/pipeline.ts`): `findResumableRun()` now skips runs with an
  empty/missing `localFile` (they can never resume), and
  `resumePipeline()` re-runs the download stage when `localFile` is
  missing instead of failing with "Cannot resume: the source video
  is gone ()". Runs that do have a `localFile` still resume from
  the failed clip as before (verified: a run that failed at the
  clip stage resumed and completed with 1 clip).

### Fixed (found while building this release)
- **Animated crop filter rejected by ffmpeg** (`src/faces.ts`):
  `crop=405:720:x='...':0` fails ("No option name near '0'") —
  once the x value uses the `x=` form, the y value must be named
  too. Now `crop=w=405:h=720:x='...':y=0`. The expression stays
  single-quoted (commas are literal inside quotes).

## [0.1.15] - 2026-12-05

### Added
- **Detect a uv-managed `python` for faster-whisper + report OpenCV**
  (`src/transcribe.ts`, `src/doctor.ts`, `scripts/setup.sh` step 5):
  the faster-whisper python is now resolved from candidates, in
  order — project venv python (`.venv/bin/python`), then `python` on
  PATH (the uv-managed one), then `python3` on PATH. The first one
  where `import faster_whisper` succeeds wins, and the transcript
  records which one ran (`sourceDetail: "faster-whisper via ..."`);
  a normal install (venv python with faster-whisper) behaves exactly
  as before. This fixes the phone case where the venv python is 3.14
  (no PyAV wheel) but a uv-managed `python` already has
  faster-whisper + OpenCV working. `lumia doctor` reports
  faster-whisper OK naming the interpreter it found, and has a new
  **OpenCV** row (OK with the cv2 version, or MISSING as an optional
  capability — its absence never fails the doctor run). setup.sh
  skips the venv faster-whisper install when `python` already has
  it, and notes OpenCV availability when present.
- **OpenCV is detected only, not used.** No face tracking, no crop
  animation, no cv2 in the pipeline in this release — that is a
  separate feature (it lifts the AGENTS.md §2 no-face-tracking rule)
  and needs its own design + the maintainer's explicit approval.

## [0.1.14] - 2026-12-05

### Fixed
- **setup.sh picks the wrong package manager in proot Ubuntu**
  (`scripts/setup.sh` step 2): it chose `pkg` whenever the command was
  on PATH, but inside proot the Termux `pkg` wrapper is visible and
  refuses to run as root, so setup died instead of using `apt-get`.
  Now the manager is picked by OS: `pkg` only inside Termux and never
  as root, `apt-get` on Debian/Ubuntu (sudo when not root, best-effort
  `apt-get update` first), `brew` on macOS. If the chosen manager
  fails, the next one is tried automatically; only when no manager
  works does the script check which tools are missing and report
  them. Verified with 4 simulated environments (proot Ubuntu as
  root, Termux non-root, Termux as root, no manager).

## [0.1.13] - 2026-12-05

### Added
- **MCP over HTTP (Streamable HTTP + Bearer token)** (`src/mcp-http.ts`,
  `bin/lumiaclip-mcp-http.mjs`): the same 7 MCP tools, now reachable
  by a remote agent over HTTPS through a tunnel (e.g. cloudflared)
  instead of stdio only. Start: `lumiaclip-mcp-http` (or
  `npm run mcp-http`).
  - Binds **127.0.0.1 only** (hardcoded `MCP_HTTP_HOST`), port from
    config `mcpHttpPort` (default **8788**). Never 0.0.0.0; expose it
    only via a tunnel or a reverse proxy on the same machine.
  - **Bearer token required** on every `/mcp` request
    (constant-time compare); no/wrong token → 401, and the request
    never reaches the MCP transport. Token = config `mcpHttpToken`,
    generated (crypto.randomBytes, 64 hex chars) on first start when
    missing, saved to the config file, never printed. Rotate: delete
    the key from the config file and restart.
  - Sessions are stateful (one MCP server + transport per MCP
    session id, SDK `StreamableHTTPServerTransport`, cleaned up on
    close). `GET /health` is unauthenticated on purpose (up +
    version only).
  - No new tools, no renamed tools: the HTTP server is built from
    the same `createMcpServer()` factory as the stdio server
    (`src/mcp.ts` refactor), so the two transports can never drift
    apart. The stdio server's behaviour is unchanged.
- **Config file is now mode 600** (`src/config.ts`, `saveConfig`):
  the file holds tokens (`relayToken`, `mcpHttpToken`), so it is
  written private. An existing file's permissions are tightened to
  600 on the next save.

### Verified (VM only, 2026-12-05)
- `npm run build` clean; `npm test` green (stdio MCP smoke: 1 clip,
  score 79, same sunlight title — the `mcp.ts` factory refactor did
  not change stdio behaviour).
- **HTTP loop test** (`test/mcp-http-smoke.mjs`): server on
  127.0.0.1:18788 (isolated temp HOME, known test token) — no token
  → 401, wrong token → 401, SDK StreamableHTTP client with the right
  token → 7 tools (same names), `list_results` call OK. A non-loopback
  interface (198.19.0.2) → connection refused (loopback-only proven).
- **Token auto-generation**: server started with no token in config
  → generated one, saved it to the config file (mode 600), and the
  log contains no token value.

### Known behaviour / still needs phone acceptance
- The loop test ran on the VM (simulated phone). Still unproven: the
  real phone running `lumiaclip-mcp-http` in proot, reached through a
  cloudflared tunnel, with a remote MCP client (Hoshilily) calling
  the tools. The tunnel + named-tunnel + token sync steps are the
  maintainer's side.

## [0.1.12] - 2026-12-05

### Added
- **Agent Relay Phase 1** (`src/relay.ts`, `docs/relay-design.md`):
  free-form Lumia Agent chat is now possible without a paid LLM. The
  phone hosts an in-process mailbox server (Tailscale IP, port 8787,
  Bearer token); the VM polls it with the `lumia-relay` hook (10 s) and
  wakes a worker (Hoshilily) who reasons with AGENTS.md + SKILL.md and
  posts back a tool call or a final answer. The phone executes tool
  calls locally with the same helpers as the offline chat matcher.
  - Chat commands: `online` (start the mailbox, relay on),
    `offline` (stop it), `resend` (re-send the last saved prompt).
    Relay is **opt-in, default offline**.
  - Timeout **120 s** per reply; on timeout the chat says so plainly
    and falls back to the offline matcher. Failed prompts are saved
    to `~/.config/lumiaclip/relay-pending.json` for manual resend
    (no auto-retry in Phase 1).
  - v1 tool allowlist is **setCaptionStyle only** (preset switch or
    size ±8 px). The worker never emits other tools or shell commands.
  - Protocol v1 (JSON, `v: 1`): `prompt {id, text, context
    {lastJob, version, lang}}`, `tool-call {tool, args}`, `result
    {ok, output}`, `final {answer}`; a result reuses its prompt's id.
    Hook dedupes by `(kind, id)`, and dry-run polls use `?peek=1`
    so a dry run can never consume a real message.
  - New config key `relayToken` in `~/.config/lumiaclip/config.json`
    (the VM-side token lives at `~/lumiaclip-relay/token`, mode 600,
    never in the repo, chat, or logs). There is no `relayUrl`: the
    phone never connects to the VM, so the key was removed.
- **Transport inversion (proven during the build).** The original
  design had the phone POST to a receiver on the VM. That is
  impossible: the VM has no Tailscale interface (only loopback +
  host0), binding its tailnet IP fails `EADDRNOTAVAIL`, and proxied
  requests to it return empty — zero requests ever arrived. So the
  direction flipped: **the phone hosts the mailbox, the VM polls
  it.** The VM-side receiver and its systemd service were built,
  proven unreachable, and removed. `~/lumiaclip-relay/README.md`
  documents the inverted protocol for the hook worker.

### Fixed
- **Preset switch now resets the caption size to the preset's own
  size** (`src/chat.ts`, `applyCaptionStyle`): switching to pop
  used to keep the old explicit size (44), so pop rendered at 44
  instead of 64 and the switch was nearly invisible. Now a preset
  switch passes `captionSize: CAPTION_PRESETS[style].fontSize`, so
  pop really becomes 64. Same fix applies to the offline chat
  matcher (shared helper). Size ±8 still adjusts from the current
  size afterwards.
- **faster-whisper no longer stalls on the HuggingFace revision
  check** (`src/transcribe.ts`, `src/util.ts` `RunOptions.env`):
  when the model is already cached, transcription runs with
  `HF_HUB_OFFLINE=1`. Proven on the VM: a 70 s video took 1m57s
  (8 s real work, the rest network waiting through the egress
  proxy) before, ~10 s after. When the model is NOT cached yet,
  offline mode stays off so the first download can still happen.
  (This closes the candidate fix noted in v0.1.11.)
- **MCP smoke test timeout** (`test/mcp-smoke.mjs`): the
  `clip_video` call now passes `{ timeout: 300000 }` per request.
  The SDK default is 60 s and there is no client-level timeout
  option in SDK 1.32.2 (a constructor `requestTimeout` is silently
  ignored). The full pipeline legitimately takes minutes on a
  loaded VM.

### Verified (VM only, 2026-12-05)
- `npm run build` clean; `npm test` green (MCP smoke: 1 clip,
  score 79, "Sunlight looks white, but it is really a mix of many
  colors"). Note: the VM load average hit 24 during the session
  (other agents running), so transcribe alone took ~2.5 min wall
  time; the 300 s test timeout covers that.
- **End-to-end relay loop (simulated phone):** prompt "pakai
  caption pop" → hook woke the worker → worker posted a
  `setCaptionStyle` tool call → simulated phone executed it →
  clip-01 `.ass` Style line changed 44 → 64 (pop applied) →
  worker posted the final answer ("Selesai! Gaya caption diganti
  ke pop dan semua klip di-render ulang.") → phone received it.
  Turn took ~90 s. Exit 0.
- **Fallback test:** mailbox down → turn returns `unreachable`,
  prompt saved to `relay-pending.json`, offline matcher still
  handles the same prompt (switched to neon, `.ass` verified).
- **Mailbox unit check:** GET `/next` returns the prompt then
  404; POST `/reply` + poll returns the final answer; wrong token
  → 401.

### Known behaviour / still needs phone acceptance
- The loop above used a **simulated phone** (mailbox on VM
  loopback). Still unproven: the real Lumia Agent chat on Termux
  in online mode, the phone's mailbox binding its Tailscale IP
  (100.125.253.83) and being reachable from the VM via the tunnel
  proxy, and the real Tailscale path end to end.
- Timed-out smoke tests leave orphaned `whisper-cli` / python
  transcribers running (the MCP client times out but the server
  keeps working); they must be killed by hand. The 300 s timeout
  makes this rarer, but it is not fixed.

## [0.1.11] - 2026-12-05

### Added
- **Subtitle-first captions** (`src/subtitles.ts`, `obtainTranscript()`):
  captions/transcript now come from subtitles that already exist with
  the video before Whisper ever runs, in this order: (1) YouTube
  captions via yt-dlp (manual/creator-uploaded first, then
  auto-generated, `--write-subs` / `--write-auto-subs`, srt);
  embedded subtitle streams in a local file (ffmpeg extract); a
  sidecar `.srt`/`.vtt`/`.ass`/`.lrc` next to the video. (2) Music
  videos only: real song lyrics from lrclib (free API, no key),
  aligned to the video by fuzzy-matching Whisper's timing anchors
  (`alignLyricsToTranscript()`). (3) Whisper, as before. No new CLI
  flags — automatic.
- **Transcript source tracking** (`src/types.ts`, `Transcript.source` /
  `sourceDetail`): `"subtitles"` / `"lyrics"` / `"whisper"` / `"none"`,
  e.g. `youtube-auto-en` or `lrclib: Alan Walker - On My Way`. The
  video title is fetched best-effort with yt-dlp `--get-title`
  (`src/download.ts`, `ResolvedInput.videoTitle`) for the lyrics
  lookup; a missing title skips lrclib. `transcript.json` is now
  always written after the transcribe step (this also closes the old
  gap where the whisper.cpp path never wrote it).
- **Music decision survives the lyrics transcript** (`src/pipeline.ts`,
  `JobState.isMusic` + `pickMomentsFor(..., musicOverride)`): the
  even-split decision is computed from the Whisper transcript and
  persisted, so a lyrics transcript (whose coverage would otherwise
  look like speech) cannot collapse a music video back into
  lyric-moment clips.

### Fixed
- **Thumbnail crash on titles with an apostrophe** (`src/clip.ts`,
  `escapeDrawtext()`): ffmpeg's filter parser treats `\'` as
  end-of-quote, so a title like "He's burning him..." split the
  filtergraph at the next comma and killed the whole run with "No such
  filter: 'but just that he uses...'". The apostrophe is now rendered
  as the typographic ’ (U+2019), which looks identical in the
  thumbnail. Proven with a direct ffmpeg test (old escaping fails, new
  one passes). This blocked the v0.1.11 E2E on the Alan Walker video,
  whose Whisper garble title contains an apostrophe.

### Known behaviour
- The lrclib alignment honestly returns null on the Alan Walker test
  video: Whisper tiny's garble shares no content words with the real
  lyrics (the only >=2-word overlaps are stopwords — "in"+"the",
  "the"+"to" — pointing at four mutually inconsistent offsets), so the
  lyrics path falls back to Whisper there. The aligner itself is
  proven by a synthetic matching transcript (offset 158.6 s, 21
  aligned segments). Real lyric captions on this video come through
  the sidecar path instead.
- YouTube subtitle download from this VM is rate-limited by YouTube
  (HTTP 429, shared IP) and could NOT be verified here; phone
  acceptance will prove the YouTube-subs fetch. The lrclib fetch from
  the VM works (200).
- When YouTube subtitles supply the transcript, the music check runs
  on the subtitle text, so a heavily-captioned song may yield lyric
  moments instead of even split; the persisted `isMusic` flag only
  covers the Whisper/lyrics path.
- On this VM the faster-whisper backend sometimes fails to load its
  model because the HuggingFace revision check hits the egress proxy
  (`SSLError: WRONG_VERSION_NUMBER`); the built-in fallback then
  transcribes with whisper.cpp instead, so the run still succeeds but
  the transcript (and its segment boundaries) come from whisper.cpp.
  This is intermittent proxy flakiness, not an MCP bug: the same
  `transcribe_video` call used faster-whisper on other runs, and the
  CLI pipeline is unaffected in the same way. Setting
  `HF_HUB_OFFLINE=1` once the model is cached would avoid the check;
  that is a candidate fix for a later release, not this one.

## [0.1.10] - 2026-12-05

### Added
- **Music-video exception in auto mode** (`src/analyze.ts`,
  `isMusicVideo`, `MUSIC_SPEECH_COVERAGE_MAX = 0.1`; `src/pipeline.ts`,
  `pickMomentsFor`): when spoken words cover under 10% of a video's
  duration, the video is treated as music and split evenly into music
  clips (reason "music clip (even split)", titles "Music 0:30–1:00")
  instead of hunting speech moments. Without this, one lyric blip
  collapsed a whole 5:10 music video into a single clip while the same
  video on the other transcription backend (which heard only music)
  split into 11 clips. A film with sparse dialogue (~12% speech) is
  not music and keeps its speech moments.

### Known behaviour
- In a music run, the one clip covering a lyric passage still gets a
  lyric-derived title (e.g. "Just Uses Tears") because `buildClip()`
  titles from speech text whenever any exists. The real-lyrics work
  (fetching the song's actual lyrics) will replace these with real
  lyric lines.
- **Project folder name** (`src/pipeline.ts`, `projectSlugFor`): the
  folder is now the first clip's title plus a clip count ("music-0-00-
  0-30-11-clips") instead of all titles joined and truncated at 60
  characters, which produced garbage for repetitive titles (eleven
  "Music m:ss–m:ss" titles cut off mid-token).

## [0.1.9] - 2026-12-05

### Fixed
- **Music no longer becomes a title** (`src/clip.ts`, `src/metadata.ts`,
  `src/util.ts`): when a clip's window has no spoken words, its title
  was built from the raw segment text, so a music-only video produced
  titles like "[MUSIC] [MUSIC] [MUSIC]..." and even a project folder
  named "music-music-music-...". The title text is now spoken words
  only (`isNonSpeech`, moved to `util.ts`); a music-only clip gets a
  timestamp title ("Music 0:30–1:00"), and `makeTitle()` strips
  bracketed markers defensively and falls back instead of returning a
  "[MUSIC]..." title. Descriptions and tags use the same cleaned text.

### Known behaviour
- The two transcription backends hear music differently on the same
  file (verified on one 5:10 music video): faster-whisper (VM) heard
  sung lyrics in one passage (2 segments, 1 clip, score 65) while
  whisper.cpp (phone) heard only music (22 "[MUSIC]" segments, 0
  speech, uniform split into 11 clips, score 50). Same tiny model,
  different decoding behaviour. A music video therefore yields a
  different clip count per backend; the title fix above holds on both.

## [0.1.8] - 2026-12-05

### Added
- **Caption presets, like OpusClip's style gallery** (`src/clip.ts`,
  `CAPTION_PRESETS`): five looks, pick one in Settings (option 8) or
  `--caption-style`: **Highlight** (word-by-word, yellow, default),
  **Neon** (word-by-word, bright cyan), **Pop** (one big word at a
  time), **Classic** (whole-line, bottom), **Minimal** (small, subtle,
  bottom). MCP `captionStyle` accepts all five.
- **Caption offset setting** (`captionOffsetMs`, Settings option 9,
  -500 to 500 ms, default 0): a one-time calibration when captions
  feel systematically late or early. It shifts every caption time;
  it does not fix per-word Whisper timestamp jitter.

### Changed
- **Captions moved out of dead-centre** (`src/clip.ts`,
  `LOWER_MIDDLE_MARGIN_V = 520`): the word-by-word presets now sit
  in the lower-middle band (baseline around y = 760 on 720x1280),
  below the speaker's face and above the bottom UI bar. The old
  Alignment 5 dead-centre position covered faces.
- **Music no longer becomes a caption** (`src/clip.ts`,
  `isNonSpeech`): Whisper markers like "[MUSIC PLAYING]" are dropped
  from the burned-in captions and the .srt. (Free-form hallucinated
  words over music are not yet filtered; that needs per-word
  confidence, a future step.)
- **Caption lines no longer flash by** (`MIN_CHUNK_SECONDS`): short
  adjacent lines are merged (up to 8 words, never across a silence
  gap), so a line never changes faster than ~0.8 s during continuous
  speech. An isolated rapid burst still shows briefly, because the
  words really are that fast. (Pop is exempt by design: one word at a
  time, exactly when spoken.)

## [0.1.7] - 2026-12-05

### Changed
- **AUTO mode no longer caps the clip count** (`src/config.ts`,
  `src/analyze.ts`, `src/pipeline.ts`, `src/cli.ts`): `autoMaxClips`
  now defaults to **0 = no limit** (was 5), so a long video yields as
  many clips as its content supports instead of stopping at 5. The
  user can still set a cap in Settings (option 5, now 0-50, 0 = no
  limit); the resume path no longer forces a minimum of 5 either.
- **Moment score floor lowered 45 to 35** (`src/analyze.ts`,
  `MIN_MOMENT_SCORE`): plain spoken content scores around 40, so the
  old floor cut real dialogue. 35 keeps dialogue and still drops
  music/silence markers (which score around 15-25).
- Honest note: removing the cap does not manufacture clips where
  there is no dialogue. Measured on the 14m48s Sintel film (78
  segments, 53 of them music/silence): 15 segments score >= 35, but
  they cluster in 3 short dialogue scenes (50 s, 44 s, 10 s), and the
  no-overlap rule allows ~1-2 non-overlapping 30 s windows per scene,
  so that film still yields 5 clips. A dialogue-dense long video
  (podcast, talk, vlog) is where the removed cap matters: its moments
  are spread across the whole duration instead of clustered.

## [0.1.6] - 2026-12-05

### Fixed
- **Progress bars no longer disappear** — three causes, all fixed:
  - **Download bar only showed at 100%** (`src/util.ts`): yt-dlp writes
    its `[download] NN%` lines to **stdout**, but `runCmd` only forwarded
    **stderr** to the progress callback, so the bar sat at 0% until the
    download finished (the 100% call after `resolveInput` returns was the
    only update that ever arrived). `runCmd` now forwards both stdout
    and stderr chunks to `onProgress`. Verified against a real yt-dlp
    download with stdout and stderr captured separately (progress was
    2 lines on stdout, 0 on stderr).
  - **Bars wiped by readline** (`src/cli.ts`): an open readline keeps
    the terminal in raw mode, swallows Ctrl+C, and redraws its `"> "`
    prompt over the `\r` progress line. The CLI now closes readline
    before a run starts (and restores cooked mode) and opens a fresh
    one for the preview/results prompts afterwards.
  - **Transcribe bar frozen at 0%** (`src/transcribe.ts`,
    `src/pipeline.ts`): transcription had no intermediate progress, so
    a long audio looked stuck for minutes. whisper-cli now reports
    progress from its segment timestamps
    (`createWhisperProgressReporter`: latest segment end time / media
    duration), threaded through `transcribe()` into the transcribe
    stage's 0-100 bar. (faster-whisper still reports 0 then 100 only.)
- **Ctrl+C now cancels a run** (`src/cli.ts`, `src/util.ts`): previously
  the keypress was swallowed by readline and the job kept running with
  no way out. A SIGINT handler (process + every readline interface)
  kills any running child (yt-dlp / whisper / ffmpeg, tracked in
  `runCmd`) and exits with code 130. The interrupted run stays
  resumable via the normal resume prompt.

## [0.1.5] - 2026-12-05

### Added
- **Download progress bar with percent** (`src/download.ts`,
  `src/pipeline.ts`): link downloads now show yt-dlp's own `[download]
  NN%` as a moving bar (`download [####------] 47%`). Before, the bar sat
  frozen at 0% for the whole download because the pipeline only reported
  the stage start/end. The parser handles yt-dlp's `\r`-rewritten lines
  and split chunks, and keeps the highest percentage seen so the bar
  never moves backwards when yt-dlp switches from the video part to the
  audio part.

### Changed
- **Progress is now per-stage 0-100** (`src/pipeline.ts`): the bar always
  shows the CURRENT stage's own percentage (download, transcribe,
  analyse, clip), instead of one whole-job 0-5 scale where the download
  slice only ever moved 0-20%.

## [0.1.4] - 2026-12-05

### Fixed
- **Terminal is now cleaned totally** (`src/style.ts: clearScreen()`):
  the clear sequence is now `[2J[3J[H`, which wipes the scrollback too.
  A plain `[2J` left the old output above the new screen, so running
  `lumia` still showed leftovers on top. Every screen transition uses it.
- **Queue panel no longer stacks** (`src/cli.ts: printQueue()`): the queue
  is a status refresh, so it clears the screen and re-renders one current
  queue (with a `LumiaClip › Clip a video › Queue` breadcrumb) instead of
  appending a full panel on every status change. Same for the clip preview
  step: one clip on screen at a time.

## [0.1.3] - 2026-12-05

### Added
- **Platform clips folder** (`src/config.ts: defaultClipsDir()`,
  `scripts/setup.sh`): finished clips now land in a folder that fits the
  system — Android shared storage `~/storage/shared/LumiaClip` (visible in
  the file manager and gallery), Windows `~/Videos/LumiaClip`, macOS
  `~/Movies/LumiaClip`, Linux `~/Videos/LumiaClip`. The setup script
  detects the OS first, creates the folder, asks for the storage
  permission on Android when shared storage is not set up yet (falls back
  to `~/LumiaClip` until it is granted), and moves an old v0.1.2 install's
  output setting (`<repo>/lumiaclip-output`) to the new folder; a
  user-chosen folder is never touched. The Download action in the results
  screen also defaults to this folder.

### Fixed
- **CLI screens no longer pile up** (`src/style.ts: clearScreen()`,
  `breadcrumb()`): every screen (menu, results, download, preview, chat,
  settings, help, connect, doctor) clears the terminal when it opens and
  shows a breadcrumb (`LumiaClip › Results`, `LumiaClip › Menu`, ...) so
  the user always sees one screen and always knows where they are. This
  was reported from acceptance testing on a phone: the old output never
  scrolled away, so going back to the menu (`m`) looked like nothing
  happened.
- **Results table on narrow terminals** (`src/results.ts`): under 100
  columns the wide 118-column table is replaced by one stacked block per
  clip (title, duration, timestamp, size, hook score, description), and
  panels are capped at the terminal width, so nothing wraps into a mess
  on a phone screen.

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
  Why: on Python 3.14 there is no PyAV wheel and PyAV will not
  build from source, so faster-whisper cannot install there.
- **`lumia doctor`** (`src/doctor.ts`, menu item 8, `lumia doctor` direct
  command): checks Node.js, ffmpeg, ffprobe, yt-dlp, Python 3,
  faster-whisper, whisper-cli, the tiny model file, and the selected
  transcription backend. Prints a plain-language table (OK / MISSING /
  BROKEN) with exactly what to run for each problem. Never prints a raw
  stack trace as the only output.
- **Setup script** (`scripts/setup.sh`, one script for all platforms):
  installs the toolchain, picks the
  working transcription backend automatically (Python 3.14+ goes straight
  to the whisper.cpp route instead of failing on `pip install
  faster-whisper`), builds whisper.cpp from source when needed, downloads
  the tiny model, then runs `lumia doctor` to verify.
- Prebuilt-binary finding, recorded in the README install section:
  upstream whisper.cpp publishes **no prebuilt Android/Bionic binary**
  (latest release v1.9.6 has 0 assets; nightly builds ship a glibc-only
  `whisper-bin-ubuntu-arm64.tar.gz` that cannot run on Bionic libc),
  so the setup script builds whisper.cpp from source (cmake + clang,
  about 5 minutes).

### Fixed
- `commandExists` in `src/util.ts` spawned the shell builtin `command -v`,
  which always failed, so `lumia doctor` wrongly reported ffmpeg/ffprobe
  as MISSING. It now scans PATH directly (portable: the `which` binary
  does not exist everywhere).

### Changed
- Naming: no distro-specific names anywhere in the repo; one setup script
  and one set of docs for all platforms (Android, Windows, Linux, macOS).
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
  checks OK). Its `pkg` install branch is syntax-checked only: it cannot
  run on this VM (no `pkg`), so it is unverified until the first run on a
  device that has it.
- Acceptance items below are **not** final until acceptance-tested (see
  `AGENTS.md` §14.1): `lumia doctor` output, setup.sh full run,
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
  the maintainer tests on their own device.** VM-side checks are build
  verification, not final acceptance; after pushing, acceptance testing
  happens on the maintainer's device and any failure found there comes
  back here as a fix.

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
  Range now 416. Live-browser click and acceptance testing still pending.
- Acceptance items below are **not** final until acceptance-tested (see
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
