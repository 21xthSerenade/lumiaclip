// Interactive `lumia` CLI: clean numbered menu, summary before running,
// progress while working, preview + confirm before export, agent chat for
// corrections, queue/batch, and saved settings.
//
// Visual style follows the Daytona CLI UX reference (modern styled TUI:
// panels, spinners, clear status, friendly prompts) implemented with the
// local style module — stdlib only, no new dependencies.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { handleChatMessage } from "./chat.js";
import { CAPTION_PRESET_LIST } from "./clip.js";
import { runDoctor } from "./doctor.js";
import { PLATFORMS, VERSION, loadConfig, platformById, repoRoot, saveConfig } from "./config.js";
import { t } from "./i18n.js";
import { loadPendingPrompts, mailbox, relayConfigured, runRelayTurn, takePendingPrompt } from "./relay.js";
import { exportAll, finalizeRun, findResumableRun, listProjects, printProgress, runPipeline, runQueue, swapThumbnail } from "./pipeline.js";
import { openInPlayer, renderFramePreview } from "./preview.js";
import { resultsScreen } from "./results.js";
import type { CaptionStyle, ClipMode, ContentLanguage, LumiaConfig, PlatformId, ProgramLanguage, RunResult } from "./types.js";
import { bold, breadcrumb, clearScreen, dim, fail, green, ok, panel, teal, warn } from "./style.js";
import { formatSeconds, killRunningChildren } from "./util.js";

const BANNER = `
  ${teal(" _                    _       _____ _ _")}
  ${teal("| |                  (_)     / ____| (_)")}
  ${teal("| |    _   _ _ __ ___ _  __ _| |    | |_ _ __")}
  ${teal("| |   | | | | '_ ` _ \\ |/ _` | |    | | | '_ \\")}
  ${teal("| |___| |_| | | | | | | (_| | |____| | | |_) |")}
  ${teal("|______\\__,_|_| |_| |_|\\__,_|\\_____|_|_| .__/")}
  ${dim("                                        | |")}
  ${dim("                                        |_|")}  ${bold(`v${VERSION}`)}
`;

export function mcpConfigSnippet(): { command: string; args: string[]; note: string } {
  return {
    command: "node",
    args: [join(repoRoot(), "dist", "mcp.js")],
    note: "Requires: git clone https://github.com/21xthSerenade/lumiaclip.git && cd lumiaclip && npm install && npm run build",
  };
}

export function printConnectInfo(lang: ProgramLanguage): void {
  const cfg = mcpConfigSnippet();
  const json = JSON.stringify(
    { mcpServers: { lumiaclip: { command: cfg.command, args: cfg.args } } },
    null,
    2,
  );
  console.log(`\n${panel(t(lang, "connectTitle"), [
    "Add this to your MCP client config (Claude, Cursor, VS Code, etc.):",
    "",
    ...json.split("\n"),
    "",
    cfg.note,
    "",
    "For an AI agent with its own VM (like Hoshilily):",
    "  1. Send the agent the repo URL above.",
    "  2. The agent clones it, runs npm install && npm run build.",
    "  3. The agent starts the MCP server with the config above;",
    "     it auto-connects. Tools: download_video, transcribe_video,",
    "     analyse_moments, cut_clips, clip_assets, list_results, clip_video.",
    "",
    "The agent can then: analyse which parts are good to clip, cut",
    "clips, write captions, titles, descriptions, SEO tags and thumbnails.",
  ])}`);
}

function printResults(result: RunResult, cfg: LumiaConfig): void {
  const lang = cfg.programLanguage;
  console.log(`\n${bold(`${result.clips.length} ${t(lang, "clipsFound")}`)} — ${result.source} (${formatSeconds(result.duration)})`);
  console.log(dim(`Platform: ${result.platform} | Mode: ${result.mode} | Language: ${result.language}`));
  if (!result.transcriptFromWhisper) {
    console.log(warn("No transcript (Whisper unavailable); clips cut by equal split."));
  }
  for (const w of result.warnings) console.log(warn(w));
  for (const c of result.clips) {
    console.log(`\n  ${bold(`#${c.index}`)}  score ${c.score}  hook ${c.hookScore ?? "?"} (${c.hookLabel ?? ""})  ${formatSeconds(c.start)}-${formatSeconds(c.end)}${c.exported ? green("  [exported]") : ""}`);
    console.log(`  Title: ${c.title}`);
    console.log(`  File:  ${c.file}`);
    if (c.srtFile) console.log(`  SRT:   ${c.srtFile}`);
    console.log(`  Thumb: ${c.thumbnail}  (alt: ${c.thumbnailAlt ?? "—"})`);
    console.log(`  Tags:  ${c.tags.join(", ")}`);
  }
  console.log(`\n${dim(`All files: ${result.outputDir}`)}`);
}

function latestResult(cfg: LumiaConfig): RunResult | null {
  const projects = listProjects(cfg.outputDir);
  return projects.length > 0 ? projects[0].result : null;
}

/** Let the user pick a project from the list (newest first). */
async function pickProject(rl: RL, cfg: LumiaConfig): Promise<RunResult | null> {
  const projects = listProjects(cfg.outputDir);
  if (projects.length === 0) return null;
  if (projects.length === 1) return projects[0].result;
  console.log(`\n${panel(t(cfg.programLanguage, "menuResults"), projects.slice(0, 10).map((p, i) =>
    `  ${i + 1}. ${p.result.clips[0]?.title ?? p.result.source} (${p.result.clips.length} clips, ${p.result.platform}, ${p.result.createdAt.slice(0, 10)})`,
  ))}`);
  const raw = await ask(rl, `${t(cfg.programLanguage, "promptChoice")} [1-${Math.min(10, projects.length)}]: `);
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > Math.min(10, projects.length)) return null;
  return projects[n - 1].result;
}

type RL = ReturnType<typeof createInterface>;

/**
 * Ctrl+C cancels the run: kill any running child (yt-dlp / whisper /
 * ffmpeg) and exit. Installed on the process AND on every readline
 * interface, because an open readline swallows the keypress (raw mode)
 * and the process handler alone never fires. Idempotent: the first
 * press wins, a second press while exiting does nothing extra.
 */
let cancelling = false;
function cancelRun(): void {
  if (cancelling) return;
  cancelling = true;
  killRunningChildren();
  console.log("\nCancelled.");
  process.exit(130);
}

/** Create the CLI readline interface with the Ctrl+C handler attached. */
function newReadline(): RL {
  const rl = createInterface({ input, output });
  rl.on("SIGINT", cancelRun);
  return rl;
}

/** Install the process-level Ctrl+C handler (for runs and direct mode,
 * where no readline is open). Safe to call more than once. */
export function setupCancelHandler(): void {
  process.on("SIGINT", cancelRun);
}

async function ask(rl: RL, q: string): Promise<string> {
  return (await rl.question(q)).trim();
}

async function pickNumber(rl: RL, prompt: string, options: string[]): Promise<number> {
  options.forEach((o, i) => console.log(`  ${i + 1}. ${o}`));
  const raw = await ask(rl, `${prompt} [1-${options.length}]: `);
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > options.length) return -1;
  return n;
}

/** Preview step: show each staged clip LARGE (big terminal frame + info),
 * let the user preview it as much as they want, open it in the system
 * player, then confirm or reject it before export. */
async function previewAndExport(rl: RL, result: RunResult, cfg: LumiaConfig): Promise<RunResult> {
  const lang = cfg.programLanguage;
  console.log(`${breadcrumb("Clip a video › Preview")}\n`);
  console.log(`${panel(t(lang, "previewTitle"), [
    `Source: ${result.source} (${formatSeconds(result.duration)})`,
    "Review each clip as much as you want, then confirm (Y) or reject (n).",
    "Press (o) to open the clip in your video player.",
    "Rejected clips stay in the run folder but are not exported.",
  ])}`);
  const confirmed: number[] = [];
  // One clip on screen at a time: clear before every clip except the
  // first, so the intro panel above stays readable until then.
  let firstScreen = true;
  for (const clip of result.clips) {
    for (;;) {
      if (!firstScreen) {
        clearScreen();
        console.log(`${breadcrumb("Clip a video › Preview")}\n`);
      }
      firstScreen = false;
      const frame = await renderFramePreview(clip.file, clip.duration / 2);
      console.log(`\n${bold(`#${clip.index}`)}  score ${clip.score}  hook ${clip.hookScore ?? "?"} (${clip.hookLabel ?? ""})  ${formatSeconds(clip.start)}-${formatSeconds(clip.end)} (${Math.round(clip.duration)}s)`);
      console.log(frame);
      console.log(`  Title: ${clip.title}`);
      console.log(`  Thumb 1 (middle frame): ${clip.thumbnail}`);
      console.log(`  Thumb 2 (early frame):  ${clip.thumbnailAlt ?? "—"}`);
      console.log(`  Tags:  ${clip.tags.join(", ")}`);
      const answer = await ask(rl, `  ${t(lang, "confirmClip")} [Y/n/o=${t(lang, "previewOpen")}]: `);
      const a = answer.toLowerCase();
      if (a === "o") {
        try {
          await openInPlayer(clip.file);
          console.log(`  ${dim("Opened in your video player.")}`);
        } catch (e) {
          console.log(`  ${fail(e instanceof Error ? e.message : String(e))}`);
        }
        continue; // show the preview again
      }
      if (a !== "n") {
        confirmed.push(clip.index);
        // Two thumbnail options: pick which one is "the" thumbnail.
        const thumbAnswer = await ask(rl, `  Thumbnail [1] middle frame / [2] early frame (default 1): `);
        if (thumbAnswer.trim() === "2") {
          swapThumbnail(result, clip.index, 2);
          console.log(`  ${dim("Thumbnail 2 chosen.")}`);
        }
      } else console.log(`  ${dim(t(lang, "rejectedClip"))}`);
      break;
    }
  }
  const final = finalizeRun(result, confirmed);
  console.log(`\n${ok(`${t(lang, "exportedTo")}: ${join(result.outputDir, "export")} (${confirmed.length}/${result.clips.length})`)}`);
  return final;
}

/** Print the queue with per-item status: done / running / pending.
 *  This is a status refresh, so the screen is cleared first — the user
 *  sees one current queue, never the same panel stacked on every update. */
function printQueue(sources: string[], statuses: Array<"pending" | "running" | "done" | "failed">, lang: ProgramLanguage): void {
  clearScreen();
  console.log(`${breadcrumb("Clip a video › Queue")}\n`);
  const lines = sources.map((s, i) => {
    const mark = statuses[i] === "done" ? green("✓ done") : statuses[i] === "running" ? teal("▶ running") : statuses[i] === "failed" ? fail("failed") : dim("○ pending");
    return `  ${i + 1}. ${s}  ${mark}`;
  });
  console.log(`${panel(t(lang, "queueStatus"), lines)}`);
}

async function clipFlow(
  rl: RL,
  cfg: LumiaConfig,
): Promise<{ action: "menu" | "again"; rl: RL }> {
  const lang = cfg.programLanguage;
  // Queue: one input per line, or several separated by commas.
  const rawSources = await ask(rl, `\n${t(lang, "promptSource")} (comma-separated for a queue): `);
  const sources = rawSources.split(",").map((s) => s.trim()).filter(Boolean);
  if (sources.length === 0) return { action: "menu", rl };

  const platformIds = Object.keys(PLATFORMS) as PlatformId[];
  const p = await pickNumber(rl, t(lang, "promptPlatform"), platformIds.map((id) => PLATFORMS[id].name));
  if (p === -1) {
    console.log(fail(t(lang, "invalidChoice")));
    return { action: "menu", rl };
  }
  const platform = platformIds[p - 1];
  const preset = platformById(platform);

  const modeOptions = ["AUTO (AI decides)", "30 seconds", "60 seconds", "Mixed 30s + 60s"];
  const m = await pickNumber(rl, t(lang, "promptMode"), modeOptions);
  if (m === -1) {
    console.log(fail(t(lang, "invalidChoice")));
    return { action: "menu", rl };
  }
  const mode: ClipMode = m === 1 ? "auto" : m === 2 ? "30" : m === 3 ? "60" : "mixed";

  const langOptions = ["English", "Bahasa Indonesia"];
  const l = await pickNumber(rl, t(lang, "promptContentLang"), langOptions);
  if (l === -1) {
    console.log(fail(t(lang, "invalidChoice")));
    return { action: "menu", rl };
  }
  const contentLanguage: ContentLanguage = l === 1 ? "en" : "id";
  const length = mode === "30" ? 30 : mode === "60" ? 60 : undefined;

  // Summary before running.
  console.log(`\n${panel(t(lang, "summaryTitle"), [
    `  ${t(lang, "queueTitle")}: ${sources.length} video${sources.length > 1 ? "s" : ""}`,
    ...sources.map((s, i) => `    ${i + 1}. ${s}`),
    `  Platform: ${preset.name} (max ${preset.maxClipSeconds}s per clip)`,
    `  Mode:     ${mode}${length ? ` (${length}s)` : ""}`,
    `  Language: ${contentLanguage}`,
    `  Captions: ${cfg.captionStyle ?? "highlight"} (lower-middle band, clear of faces + bottom bar)`,
    `  Speaker-focus: ${(cfg.speakerFocus ?? true) ? "on (crop follows the speaker)" : "off (static center-crop)"}`,
    `  Output:   ${cfg.outputDir}`,
  ])}`);
  const go = await ask(rl, "Run? [Y/n]: ");
  if (go.toLowerCase() === "n") return { action: "menu", rl };

  const results: RunResult[] = [];
  const statuses: Array<"pending" | "running" | "done" | "failed"> = sources.map(() => "pending");
  printQueue(sources, statuses, lang);
  for (let i = 0; i < sources.length; i++) {
    statuses[i] = "running";
    printQueue(sources, statuses, lang);
    let rlClosed = false;
    try {
      // Resume: an interrupted job for this same input picks up where it
      // stopped instead of starting over.
      let resumeDir: string | undefined;
      const resumable = findResumableRun(cfg.outputDir, sources[i]);
      if (resumable) {
        const doneCount = resumable.state.clipStatus.filter((c) => c.status === "done").length;
        const total = resumable.state.clipStatus.length;
        const answer = await ask(rl, `\nInterrupted job found for ${sources[i]} (${doneCount}/${total} clips done). Resume it? [Y/n]: `);
        if (answer.toLowerCase() !== "n") resumeDir = resumable.dir;
      }
      // Suspend readline for the run: an open readline keeps the terminal
      // in raw mode, swallows Ctrl+C, and redraws its "> " prompt over the
      // progress line. Closing it hands the terminal back, so the bar stays
      // visible and Ctrl+C reaches the process handler.
      rl.close();
      rlClosed = true;
      if (input.isTTY) input.setRawMode(false);
      const run = await runPipeline({
        input: sources[i],
        platform,
        mode,
        length,
        contentLanguage,
        outputDir: cfg.outputDir,
        autoMaxClips: cfg.autoMaxClips,
        parallelJobs: cfg.parallelJobs,
        captionStyle: cfg.captionStyle ?? "highlight",
        captionOffsetMs: cfg.captionOffsetMs ?? 0,
        speakerFocus: cfg.speakerFocus ?? true,
        resumeDir,
        onProgress: (stage, done, total) => printProgress(stage, done, total),
      });
      rl = newReadline();
      rlClosed = false;
      statuses[i] = "done";
      printQueue(sources, statuses, lang);
      const final = await previewAndExport(rl, run, cfg);
      printResults(final, cfg);
      results.push(final);
      // Results screen: table, browser preview, Download / Create again / Menu.
      const action = await resultsScreen(rl, final, cfg);
      if (action === "again") return { action: "again", rl };
    } catch (e) {
      if (rlClosed) {
        rl = newReadline();
        rlClosed = false;
      }
      statuses[i] = "failed";
      printQueue(sources, statuses, lang);
      const err = e as Error & { fallback?: string };
      console.log(`\n${fail(err.message)}`);
      if (err.fallback) console.log(`Fallback: ${err.fallback}`);
      // Continue with the next queued video instead of aborting the batch.
    }
  }
  void results;
  return { action: "menu", rl };
}

async function changeLanguage(rl: RL, cfg: LumiaConfig): Promise<LumiaConfig> {
  const n = await pickNumber(rl, "Language / Bahasa", ["English", "Bahasa Indonesia"]);
  if (n === -1) {
    console.log(fail(t(cfg.programLanguage, "invalidChoice")));
    return cfg;
  }
  const next: LumiaConfig = { ...cfg, programLanguage: n === 1 ? "en" : "id" };
  saveConfig(next);
  console.log(ok(`Language set to ${next.programLanguage === "en" ? "English" : "Bahasa Indonesia"}.`));
  return next;
}

async function settingsMenu(rl: RL, cfg: LumiaConfig): Promise<LumiaConfig> {
  const lang = cfg.programLanguage;
  for (;;) {
    clearScreen();
    console.log(`${breadcrumb("Settings")}\n`);
    console.log(`${panel(t(lang, "settingsTitle"), [
      `  1. Default platform:      ${cfg.defaultPlatform}`,
      `  2. Default clip mode:     ${cfg.defaultMode}`,
      `  3. Content language:      ${cfg.contentLanguage}`,
      `  4. Output folder:         ${cfg.outputDir}`,
      `  5. Max clips (AUTO mode): ${cfg.autoMaxClips === 0 ? "no limit" : cfg.autoMaxClips}`,
      `  6. Interface:             ${cfg.interface}${cfg.interface === "web" ? ` (${t(lang, "interfaceNote")})` : ""}`,
      `  7. Parallel jobs:         ${cfg.parallelJobs} clip${cfg.parallelJobs > 1 ? "s" : ""} at a time`,
      `  8. Caption style:         ${cfg.captionStyle ?? "highlight"} (${CAPTION_PRESET_LIST.map((p) => p.id).join(", ")})`,
      `  9. Caption offset:        ${cfg.captionOffsetMs ?? 0} ms (-500 to 500, 0 = no shift)`,
      `  10. Speaker-focus:        ${(cfg.speakerFocus ?? true) ? "on (crop follows the speaker)" : "off (static center-crop)"}`,
      `  11. Back`,
    ])}`);
    const raw = await ask(rl, `${t(lang, "promptChoice")} [1-11]: `);
    const choice = parseInt(raw, 10);
    if (choice === 11 || Number.isNaN(choice)) return cfg;
    let next = { ...cfg };
    if (choice === 1) {
      const ids = Object.keys(PLATFORMS) as PlatformId[];
      const n = await pickNumber(rl, t(lang, "promptPlatform"), ids.map((id) => PLATFORMS[id].name));
      if (n !== -1) next.defaultPlatform = ids[n - 1];
    } else if (choice === 2) {
      const n = await pickNumber(rl, t(lang, "promptMode"), ["AUTO (AI decides)", "30 seconds", "60 seconds", "Mixed 30s + 60s"]);
      if (n !== -1) next.defaultMode = (["auto", "30", "60", "mixed"] as ClipMode[])[n - 1];
    } else if (choice === 3) {
      const n = await pickNumber(rl, t(lang, "promptContentLang"), ["English", "Bahasa Indonesia"]);
      if (n !== -1) next.contentLanguage = n === 1 ? "en" : "id";
    } else if (choice === 4) {
      const dir = await ask(rl, "Output folder: ");
      if (dir) next.outputDir = dir;
    } else if (choice === 5) {
      const rawMax = await ask(rl, "Max clips (0 = no limit, 1-50): ");
      const n = parseInt(rawMax, 10);
      if (Number.isFinite(n) && n >= 0 && n <= 50) next.autoMaxClips = n;
    } else if (choice === 6) {
      const n = await pickNumber(rl, "Interface", ["CLI (available now)", "Web UI (v0.2.0, not built yet)"]);
      if (n === 2) {
        console.log(warn(t(lang, "interfaceNote")));
        next.interface = "web";
      } else if (n === 1) {
        next.interface = "cli";
      }
    } else if (choice === 7) {
      const rawJobs = await ask(rl, "Parallel jobs, clips built at once (1-8): ");
      const n = parseInt(rawJobs, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 8) {
        if (n > 1) console.log(`\n${warn(t(lang, "parallelWarning"))}`);
        next.parallelJobs = n;
      }
    } else if (choice === 8) {
      const n = await pickNumber(rl, "Caption style", CAPTION_PRESET_LIST.map((p) => `${p.label} — ${p.blurb}`));
      if (n >= 1 && n <= CAPTION_PRESET_LIST.length) next.captionStyle = CAPTION_PRESET_LIST[n - 1].id;
    } else if (choice === 9) {
      const rawMs = await ask(rl, "Caption offset in ms (-500 to 500, 0 = no shift): ");
      const n = parseInt(rawMs, 10);
      if (Number.isFinite(n) && n >= -500 && n <= 500) next.captionOffsetMs = n;
    } else if (choice === 10) {
      // Speaker-focus (face tracking): on by default; off falls back to
      // the static center-crop. Saved to the config, used as the default
      // for every run (a single run can still override it with
      // --speaker-focus on|off).
      const n = await pickNumber(rl, "Speaker-focus (crop follows the speaker)", ["On (default)", "Off (static center-crop)"]);
      if (n === 1) next.speakerFocus = true;
      else if (n === 2) next.speakerFocus = false;
    } else {
      console.log(fail(t(lang, "invalidChoice")));
      continue;
    }
    cfg = next;
    saveConfig(cfg);
    console.log(ok("Settings saved."));
  }
}

async function chatSession(rl: RL, cfg: LumiaConfig): Promise<void> {
  const lang = cfg.programLanguage;
  const result = latestResult(cfg);
  if (!result) {
    console.log(`\n${t(lang, "noChatJob")}`);
    return;
  }
  clearScreen();
  console.log(`${breadcrumb("Chat with Lumia Agent")}\n`);
  console.log(`${panel("Lumia Agent", [
    t(lang, "chatWelcome"),
    `Job: ${result.source} — ${result.clips.length} clips, ${result.platform} / ${result.mode}`,
    `Relay: ${relayConfigured(cfg) ? "configured (type 'online' for free prompts)" : "not configured (offline commands only)"}`,
  ])}`);
  // Relay online mode (v0.1.12, Phase 1): opt-in per chat session,
  // default stays offline. "online" routes free prompts to Hoshilily
  // on the VM; "offline" goes back to the built-in matcher.
  let online = false;
  for (;;) {
    const msg = await ask(rl, `\n${teal(t(lang, "chatPrompt"))} › `);
    if (!msg) continue;
    const lower = msg.trim().toLowerCase();
    if (lower === "online") {
      if (!relayConfigured(cfg)) {
        console.log(`\n${t(lang, "relayNotConfigured")}`);
        continue;
      }
      // Start the mailbox server on this phone: the VM polls it, the
      // phone never calls the VM (the VM cannot receive inbound
      // connections). If the bind fails, say so and stay offline.
      try {
        const address = await mailbox.start(cfg);
        console.log(dim(`Relay mailbox: ${address} (the VM polls here)`));
      } catch {
        console.log(`\n${t(lang, "relayMailboxFailed")}`);
        continue;
      }
      online = true;
      console.log(`\n${t(lang, "relayOnline")}`);
      const pending = loadPendingPrompts();
      if (pending.length > 0) {
        console.log(dim(`${pending.length} saved prompt(s) waiting — type 'resend' to try again.`));
      }
      continue;
    }
    if (lower === "offline") {
      online = false;
      mailbox.stop();
      console.log(`\n${t(lang, "relayOffline")}`);
      continue;
    }
    if (lower === "resend") {
      if (!online) {
        console.log(`\n${t(lang, "relayOffline")}`);
        continue;
      }
      const saved = takePendingPrompt();
      if (!saved) {
        console.log(`\n${t(lang, "relayNoPending")}`);
        continue;
      }
      console.log(`\n${t(lang, "relayResent")}`);
      const turn = await runRelayTurn(cfg, saved.text, result, lang, {
        lastJob: `${result.source} — ${result.clips.length} clips, ${result.platform} / ${result.mode}`,
        version: VERSION,
        lang,
      });
      if (turn.ok) {
        console.log(`\n${turn.answer ?? ""}`);
      } else {
        online = false;
        console.log(`\n${t(lang, "relayUnreachable")}`);
      }
      if (turn.changed) {
        const fresh = latestResult(cfg);
        if (fresh) Object.assign(result, fresh);
        console.log(dim("Run updated. Type 'show clips' to review, 'export' when ready."));
      }
      continue;
    }
    if (online) {
      console.log(`\n${dim(t(lang, "relayThinking"))}`);
      const turn = await runRelayTurn(cfg, msg, result, lang, {
        lastJob: `${result.source} — ${result.clips.length} clips, ${result.platform} / ${result.mode}`,
        version: VERSION,
        lang,
      });
      if (turn.ok) {
        console.log(`\n${turn.answer ?? ""}`);
      } else {
        // VM unreachable: say so plainly, fall back to offline mode.
        online = false;
        console.log(`\n${t(lang, "relayUnreachable")}`);
        if (turn.reason === "too-many-steps") {
          console.log(dim("The relay took too many steps; your prompt was saved."));
        }
      }
      if (turn.changed) {
        const fresh = latestResult(cfg);
        if (fresh) Object.assign(result, fresh);
        console.log(dim("Run updated. Type 'show clips' to review, 'export' when ready."));
      }
      continue;
    }
    const reply = await handleChatMessage(msg, result, lang);
    if (reply.text === "__EXPORT_ALL__") {
      const final = exportAll(result);
      console.log(ok(`${t(lang, "exportedTo")}: ${join(result.outputDir, "export")} (${final.clips.length}/${final.clips.length})`));
      continue;
    }
    if (reply.previewClip) {
      const clip = result.clips.find((c) => c.index === reply.previewClip);
      if (clip) {
        const frame = await renderFramePreview(clip.file, clip.duration / 2);
        console.log(`\n${bold(`#${clip.index}`)}  score ${clip.score}  ${formatSeconds(clip.start)}-${formatSeconds(clip.end)}`);
        console.log(frame);
        console.log(`  Title: ${clip.title}`);
        console.log(`  File:  ${clip.file}`);
      }
      continue;
    }
    console.log(`\n${reply.text}`);
    if (reply.quit) {
      mailbox.stop();
      return;
    }
    if (reply.changed) {
      // Reload the (possibly rebuilt) run so the next message sees new state.
      const fresh = latestResult(cfg);
      if (fresh) Object.assign(result, fresh);
      console.log(dim("Run updated. Type 'show clips' to review, 'export' when ready."));
    }
  }
}

export async function interactive(): Promise<void> {
  let cfg = loadConfig();
  setupCancelHandler();
  let rl = newReadline();

  for (;;) {
    const lang = cfg.programLanguage;
    clearScreen();
    console.log(BANNER);
    console.log(`  ${dim(t(cfg.programLanguage, "bannerTagline"))}\n`);
    console.log(`${breadcrumb("Menu")}\n`);
    console.log(`--- ${bold(t(lang, "menuTitle"))} ---`);
    const items = [
      t(lang, "menuClip"),
      t(lang, "menuResults"),
      t(lang, "menuChat"),
      t(lang, "menuLanguage"),
      t(lang, "menuSettings"),
      t(lang, "menuHelp"),
      t(lang, "menuConnect"),
      t(lang, "menuDoctor"),
      t(lang, "menuExit"),
    ];
    items.forEach((it, i) => console.log(`  ${i + 1}. ${it}`));
    const raw = await ask(rl, `\n${t(lang, "promptChoice")} [1-9]: `);
    const choice = parseInt(raw, 10);
    switch (choice) {
      case 1: {
        let res = await clipFlow(rl, cfg);
        rl = res.rl;
        while (res.action === "again") {
          res = await clipFlow(rl, cfg);
          rl = res.rl;
        }
        break;
      }
      case 2: {
        const last = await pickProject(rl, cfg);
        if (!last) console.log(`\n${t(lang, "noResults")}`);
        else {
          printResults(last, cfg);
          const action = await resultsScreen(rl, last, cfg);
          if (action === "again") {
            let res = await clipFlow(rl, cfg);
            rl = res.rl;
            while (res.action === "again") {
              res = await clipFlow(rl, cfg);
              rl = res.rl;
            }
          }
        }
        break;
      }
      case 3:
        await chatSession(rl, cfg);
        break;
      case 4:
        cfg = await changeLanguage(rl, cfg);
        break;
      case 5:
        cfg = await settingsMenu(rl, cfg);
        break;
      case 6:
        clearScreen();
        console.log(`${breadcrumb("Help")}\n`);
        console.log(`${t(lang, "helpText")}\n`);
        break;
      case 7:
        clearScreen();
        console.log(`${breadcrumb("Connect AI Agent")}\n`);
        printConnectInfo(lang);
        break;
      case 8:
        clearScreen();
        console.log(`${breadcrumb("Check setup (doctor)")}\n`);
        await runDoctor();
        break;
      case 9:
        console.log(`\n${t(lang, "goodbye")}`);
        rl.close();
        return;
      default:
        console.log(fail(t(lang, "invalidChoice")));
    }
    await ask(rl, `\n${dim(t(lang, "pressEnter"))}... `);
  }
}

export interface DirectArgs {
  inputs: string[];
  platform: PlatformId;
  mode: ClipMode;
  length?: number;
  lang: ContentLanguage;
  captionStyle?: CaptionStyle;
  /** Speaker-focus on/off for this run (default: config setting). */
  speakerFocus?: boolean;
}

export function parseDirectArgs(argv: string[]): DirectArgs | null {
  // lumia clip <input...> [--platform tiktok] [--mode auto|30|60|mixed] [--lang en|id] [--caption-style highlight|classic] [--speaker-focus on|off]
  if (argv[0] !== "clip" || argv.length < 2) return null;
  const out: DirectArgs = { inputs: [], platform: "tiktok", mode: "auto", lang: "en" };
  let i = 1;
  while (i < argv.length && !argv[i].startsWith("--")) {
    out.inputs.push(argv[i]);
    i++;
  }
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--platform" && argv[i + 1]) out.platform = argv[++i] as PlatformId;
    else if (a === "--mode" && argv[i + 1]) out.mode = argv[++i] as ClipMode;
    else if (a === "--lang" && argv[i + 1]) out.lang = argv[++i] as ContentLanguage;
    else if (a === "--length" && argv[i + 1]) out.length = parseInt(argv[++i], 10);
    else if (a === "--speaker-focus" && argv[i + 1]) {
      const v = argv[++i].toLowerCase();
      if (v === "on" || v === "true" || v === "1") out.speakerFocus = true;
      else if (v === "off" || v === "false" || v === "0") out.speakerFocus = false;
    } else if (a === "--caption-style" && argv[i + 1]) {
      const s = argv[++i];
      if (CAPTION_PRESET_LIST.some((p) => p.id === s)) out.captionStyle = s as CaptionStyle;
    }
  }
  if (out.inputs.length === 0) return null;
  return out;
}

export async function runDirect(args: DirectArgs): Promise<number> {
  const cfg = loadConfig();
  try {
    const runs = await runQueue(args.inputs, {
      platform: args.platform,
      mode: args.mode,
      length: args.length,
      contentLanguage: args.lang,
      outputDir: cfg.outputDir,
      autoMaxClips: cfg.autoMaxClips,
      parallelJobs: cfg.parallelJobs,
      captionStyle: args.captionStyle ?? cfg.captionStyle ?? "highlight",
      captionOffsetMs: cfg.captionOffsetMs ?? 0,
      speakerFocus: args.speakerFocus ?? cfg.speakerFocus ?? true,
      onProgress: (stage, done, total) => printProgress(stage, done, total),
    });
    for (const run of runs) {
      // Direct mode is non-interactive: export everything, no preview step.
      const final = exportAll(run);
      printResults(final, cfg);
    }
    return 0;
  } catch (e) {
    const err = e as Error & { fallback?: string };
    console.error(fail(`Error: ${err.message}`));
    if (err.fallback) console.error(`Fallback: ${err.fallback}`);
    return 1;
  }
}
