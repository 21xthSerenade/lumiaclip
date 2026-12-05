# LumiaClip Design Direction — v0.2.0 Web UI

> Status: **direction only — do not build yet.** The v0.1.0 release is CLI + MCP
> server. This document records the visual direction for the v0.2.0 localhost
> web UI so the build follows it when the time comes.

## Reference

- **"Collaborating Inside the Console"** by Jeremy Blaze
- Dribbble shot 26274598 — https://dribbble.com/shots/26274598-Collaborating-Inside-the-Console
- The shot shows a console GUI with an AI chat feature built into it.
- It is a **visual direction reference only**. Do not copy any assets, images,
  text, or code from the shot. Everything in the LumiaClip web UI is drawn
  and written originally.

## Layout — dark minimal console, three columns + terminal strip

```
+---------------------------------------------------------------+
|  AI CHAT (left)  |  CLIP LIST (middle)  |  PREVIEW (right)    |
|                  |  narrow column       |  main editor area   |
|  step-by-step    |                      |                     |
|  guided          |                      |                     |
|  conversation    |                      |                     |
|                  |                      |                     |
|  [input box]     |                      |                     |
+---------------------------------------------------------------+
|  TERMINAL / LOG STRIP (bottom)                                |
+---------------------------------------------------------------+
```

- **Left — AI chat panel.** The AI assistant lives inside the console, not in
  a popup. The user asks in plain language ("make the captions bigger",
  "use the second-best moment instead"), the AI guides step by step, and its
  work shows up in the adjacent panels as it happens. Input box pinned at
  the bottom of the panel.
- **Middle — narrow file/clip list.** The clips of the current job, ranked by
  score, with title, duration, and status (staged / confirmed / exported).
  Clicking a clip loads it into the preview panel.
- **Right — main preview / editor area.** The selected clip: video preview,
  caption preview, and editable fields (title, description, SEO tags,
  thumbnail). This is the largest panel; it is where the user judges the work.
- **Bottom — terminal / log strip.** A thin strip showing the live log of what
  LumiaClip is doing (download, transcribe, analyse, cut, export), the same
  progress the CLI prints. It keeps the "console" feeling and makes failures
  visible instead of hidden.

## Colour palette

- **Background:** very dark blue-black, `#06070B`-ish. Panels slightly lighter
  than the page background so the columns read as separate surfaces.
- **Text:** white for primary text, grey for secondary text (timestamps,
  metadata, hints).
- **Accent:** teal `#64BACE` for primary buttons and active highlights
  (selected clip, active chat state, progress). Use it sparingly — one accent
  only, no rainbow of colours.
- **Status colours:** keep them muted and few (success / warning / error),
  never loud.

## Themes — dark mode AND light mode (required)

Arief decided 2026-12-05: the v0.2.0 GUI **must have BOTH dark mode and
light mode**, not dark only.

- **Default theme: dark** (the palette above). The console-first look is the
  product's identity.
- **Light mode** is a full second theme, not a dimmed dark mode. Suggested
  palette (to be tuned when building, keep the same single-accent rule):
  - Background: near-white `#F7F8FA`; panels pure white `#FFFFFF` with a
    soft border (`#E3E6EA`) instead of a glow, so columns still read as
    separate surfaces.
  - Text: near-black `#16181D` for primary text, mid grey `#5B6470` for
    secondary text (timestamps, metadata, hints).
  - Accent: the same teal, darkened for contrast on light backgrounds —
    `#2E7D9A` for text/icons/links on light surfaces, `#64BACE` kept for
    filled buttons (white text on top). Never use the light teal as text on
    white; it fails contrast.
  - Status colours: same muted set, darkened one step for light surfaces.
- **Theme toggle (required):** a visible toggle in the UI (top bar, next to
  the settings) that switches dark/light instantly, with no reload and no
  loss of state (job, clips, chat history stay as they are). The choice
  persists between sessions (localStorage or the app settings file) and
  defaults to dark on first run.
- **Every surface must work in both themes.** No hard-coded dark-only
  colours anywhere: panel backgrounds, code/log text, the terminal strip,
  the clip list, the preview area, focus rings, and the chat bubbles all
  have a light-mode value. If a colour only has one theme value, the theme
  is incomplete.
- **Respect the OS preference on first run** (`prefers-color-scheme`) as a
  hint, but the in-app toggle always wins after the user picks once.
- **Keep the video preview readable in both themes:** the preview area
  stays black (video letterbox) in light mode too — only the surrounding
  chrome lightens.

## How it maps to LumiaClip

| Console concept      | LumiaClip web UI (v0.2.0)                          |
| -------------------- | -------------------------------------------------- |
| AI chat (left)       | Agent chat: corrections, instructions, job control |
| File list (middle)   | Clip list of the current job, ranked by score      |
| Preview/editor (right) | Clip preview + title/description/tags/thumbnail editor |
| Terminal strip (bottom) | Live pipeline log (download / transcribe / cut / export) |

## Principles

1. **The chat is the console, not an add-on.** The AI conversation and the
   work panels are one screen; nothing opens in a modal or a separate page.
2. **Show the work, don't just say it.** Every agent action is visible in the
   list, preview, or log the moment it happens.
3. **Dark, minimal, calm.** No bright backgrounds, no heavy gradients, no
   decoration that competes with the video preview.
4. **Keyboard friendly.** The web UI keeps the CLI spirit: everything reachable
   without hunting through menus.
5. **Localhost first.** The v0.2.0 UI runs on localhost (no account, no cloud
   upload); the video files never leave the user's machine.

## Settings to add in v0.2.0

- **Whisper model picker** (Arief, 2026-12-05): the transcription model is
  `tiny` today (small, fast, good enough for clips). In v0.2.0 the Settings
  screen gets a model choice (`tiny` / `base` / `small` / `medium`) so the
  user can trade speed for accuracy. Both backends (faster-whisper and
  whisper.cpp) must honour the chosen model; the model file downloads on
  first use of that size.

## Out of scope for this direction

- No mobile app (that would need Android Studio and store distribution).
- No cloud hosting of the UI in v0.2.0.
- No copying of the reference shot's artwork, copy, or layout pixel-for-pixel;
  the shot sets the mood and structure, the implementation is original.
