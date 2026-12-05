// Results screen: after a job finishes, show a table of the clips, let the
// user preview any clip in the BROWSER (tiny local preview server), then
// Download (checkbox list, default unchecked) / Create again / Back to menu.

import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { defaultClipsDir } from "./config.js";
import { t } from "./i18n.js";
import { openInBrowser } from "./preview.js";
import { startPreviewServer } from "./preview-server.js";
import { dim, fail, ok, panel, breadcrumb, clearScreen, termWidth } from "./style.js";
import type { LumiaConfig, ProgramLanguage, RunResult } from "./types.js";
import { formatSeconds } from "./util.js";

export type ResultsAction = "menu" | "again";

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** Render the results table: title, description, duration, timestamp, size, hook score.
 *  Wide terminals get the full table; narrow ones (a phone is ~50-60 cols)
 *  get one stacked block per clip instead, so nothing wraps into a mess. */
export function resultsTable(result: RunResult): string {
  if (termWidth() < 100) {
    const blocks: string[] = [];
    for (const c of result.clips) {
      const stamp = `${formatSeconds(c.start)}–${formatSeconds(c.end)}`;
      const hook = `${c.hookScore ?? "?"} ${c.hookLabel ?? ""}`.trim();
      const exported = c.exported ? "" : " (not exported)";
      blocks.push(
        `#${c.index}  ${truncate(c.title, Math.max(10, termWidth() - 6))}${exported}\n` +
          `     ${formatSeconds(c.duration)}  ${stamp}  ${formatSize(fileSize(c.file))}  hook ${hook}\n` +
          `     ${truncate(c.description, Math.max(10, termWidth() - 6))}`,
      );
    }
    return blocks.join("\n");
  }
  const rows: string[] = [];
  const header = `#   ${"Title".padEnd(30)} ${"Duration".padEnd(9)} ${"Timestamp".padEnd(13)} ${"Size".padEnd(9)} ${"Hook".padEnd(10)} Description`;
  rows.push(header);
  rows.push("─".repeat(118));
  for (const c of result.clips) {
    const stamp = `${formatSeconds(c.start)}–${formatSeconds(c.end)}`;
    const size = formatSize(fileSize(c.file));
    const hook = `${c.hookScore ?? "?"} ${c.hookLabel ?? ""}`.trim();
    const exported = c.exported ? "" : " (not exported)";
    rows.push(
      `${String(c.index).padEnd(4)}${truncate(c.title, 29).padEnd(30)} ${formatSeconds(c.duration).padEnd(9)} ${stamp.padEnd(13)} ${size.padEnd(9)} ${hook.padEnd(10)} ${truncate(c.description, 36)}${exported}`,
    );
  }
  return rows.join("\n");
}

type RL = { question: (q: string) => Promise<string> };

async function ask(rl: RL, q: string): Promise<string> {
  return (await rl.question(q)).trim();
}

/** Preview one clip in the browser via the local preview server. */
async function previewClipInBrowser(rl: RL, result: RunResult, clipIndex: number, lang: ProgramLanguage): Promise<void> {
  const clip = result.clips.find((c) => c.index === clipIndex);
  if (!clip) {
    console.log(fail(`Clip ${clipIndex} does not exist.`));
    return;
  }
  let server;
  try {
    server = await startPreviewServer(result);
  } catch (e) {
    console.log(fail(`Could not start the preview server: ${e instanceof Error ? e.message : String(e)}`));
    return;
  }
  const url = `${server.url}/clip/${clipIndex}`;
  const opened = await openInBrowser(url);
  clearScreen();
  console.log(`${breadcrumb("Results › Preview")}\n`);
  console.log(`${panel("Browser preview", [
    `Clip #${clipIndex}: ${clip.title}`,
    `Preview URL: ${url}`,
    opened ? "Opened in your browser." : "Your browser did not open automatically — paste the URL above into a browser.",
    "The preview server runs only on this machine (127.0.0.1) and stops",
    "when you press Enter.",
  ])}`);
  await ask(rl, `\n${t(lang, "pressEnter")} to stop the preview server... `);
  server.close();
  console.log(dim("Preview server stopped."));
}

/** Download action: checkbox list, default UNCHECKED, plus Select All. */
async function downloadFlow(rl: RL, result: RunResult): Promise<void> {
  const downloadable = result.clips.filter((c) => c.exported);
  if (downloadable.length === 0) {
    console.log(fail("No exported clips to download. Confirm clips in the preview step first."));
    return;
  }
  const checked = new Set<number>();
  for (;;) {
    clearScreen();
    console.log(`${breadcrumb("Results › Download")}\n`);
    console.log(`${panel("Download", [
      "Pick clips to download. Default: none checked.",
      ...downloadable.map((c) => `  [${checked.has(c.index) ? "x" : " "}] ${c.index}. ${c.title} (${formatSeconds(c.duration)}, ${formatSize(fileSize(c.file))})`),
      "",
      'Type numbers to toggle (e.g. "1 3"), "all" for Select All,',
      '"none" to clear, "done" to download the checked clips.',
    ])}`);
    const raw = (await ask(rl, "download › ")).toLowerCase();
    if (raw === "done") break;
    if (raw === "all") {
      downloadable.forEach((c) => checked.add(c.index));
      continue;
    }
    if (raw === "none") {
      checked.clear();
      continue;
    }
    let changed = false;
    for (const tok of raw.split(/[\s,]+/)) {
      const n = parseInt(tok, 10);
      if (Number.isFinite(n) && downloadable.some((c) => c.index === n)) {
        if (checked.has(n)) checked.delete(n);
        else checked.add(n);
        changed = true;
      }
    }
    if (!changed && raw !== "") console.log(fail("Nothing matched. Type clip numbers, 'all', 'none', or 'done'."));
  }
  if (checked.size === 0) {
    console.log(dim("Nothing checked — nothing downloaded."));
    return;
  }
  const dest = (await ask(rl, `Download folder [${defaultClipsDir()}]: `)) ||
    defaultClipsDir();
  mkdirSync(dest, { recursive: true });
  const copied: string[] = [];
  for (const clip of downloadable) {
    if (!checked.has(clip.index)) continue;
    const target = join(dest, basename(clip.file));
    copyFileSync(clip.file, target);
    copied.push(target);
  }
  console.log(`\n${ok(`Downloaded ${copied.length} clip${copied.length > 1 ? "s" : ""} to ${dest}:`)}`);
  copied.forEach((p) => console.log(`  - ${p}`));
}

export async function resultsScreen(rl: RL, result: RunResult, cfg: LumiaConfig): Promise<ResultsAction> {
  const lang = cfg.programLanguage;
  for (;;) {
    clearScreen();
    console.log(`${breadcrumb("Results")}\n`);
    console.log(`${panel("Results", [
      `Source: ${result.source} (${formatSeconds(result.duration)}) — ${result.clips.length} clips`,
      "",
      resultsTable(result),
      "",
      "Pick a clip number + Enter to preview it in the browser, or:",
      "  [d] Download   [a] Create again   [m] Back to menu",
    ])}`);
    const raw = (await ask(rl, "results › ")).toLowerCase();
    if (raw === "d" || raw === "download") {
      await downloadFlow(rl, result);
      continue;
    }
    if (raw === "a" || raw === "again" || raw === "create again") return "again";
    if (raw === "m" || raw === "menu" || raw === "") return "menu";
    const n = parseInt(raw, 10);
    if (Number.isFinite(n)) {
      await previewClipInBrowser(rl, result, n, lang);
      continue;
    }
    console.log(fail("Type a clip number, d, a, or m."));
  }
}
