// Interactive `lumia` CLI: clean numbered menu, summary before running,
// progress bar while working, clip list with scores when done.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { PLATFORMS, VERSION, loadConfig, platformById, repoRoot, saveConfig } from "./config.js";
import { t } from "./i18n.js";
import { printProgress, runPipeline } from "./pipeline.js";
import type { ClipMode, ContentLanguage, LumiaConfig, PlatformId, ProgramLanguage, RunResult } from "./types.js";
import { formatSeconds } from "./util.js";

const BANNER = `
  _                    _       _____ _ _
 | |                  (_)     / ____| (_)
 | |    _   _ _ __ ___ _  __ _| |    | |_ _ __
 | |   | | | | '_ \` _ \\ |/ _\` | |    | | | '_ \\
 | |___| |_| | | | | | | (_| | |____| | | |_) |
 |______\\__,_|_| |_| |_|\\__,_|\\_____|_|_| .__/
                                        | |
                                        |_|  v${VERSION}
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
    {
      mcpServers: {
        lumiaclip: {
          command: cfg.command,
          args: cfg.args,
        },
      },
    },
    null,
    2,
  );
  console.log(`\n=== ${t(lang, "connectTitle")} ===\n`);
  console.log("Add this to your MCP client config (Claude, Cursor, VS Code, etc.):\n");
  console.log(json);
  console.log(`\n${cfg.note}`);
  console.log("\nFor an AI agent with its own VM (like Hoshilily):");
  console.log("  1. Send the agent the repo URL above.");
  console.log("  2. The agent clones it, runs npm install && npm run build.");
  console.log("  3. The agent starts the MCP server with the config above;");
  console.log("     it auto-connects. Tools: download_video, transcribe_video,");
  console.log("     analyse_moments, cut_clips, clip_assets, list_results, clip_video.");
  console.log("\nThe agent can then: analyse which parts are good to clip, cut");
  console.log("clips, write captions, titles, descriptions, SEO tags and thumbnails.");
}

function printResults(result: RunResult, cfg: LumiaConfig): void {
  const lang = cfg.programLanguage;
  console.log(`\n=== ${result.clips.length} ${t(lang, "clipsFound")} ===`);
  console.log(`Source: ${result.source} (${formatSeconds(result.duration)})`);
  console.log(`Platform: ${result.platform} | Mode: ${result.mode} | Language: ${result.language}`);
  if (!result.transcriptFromWhisper) {
    console.log("Note: no transcript (Whisper unavailable); clips cut by equal split.");
  }
  for (const w of result.warnings) console.log(`Warning: ${w}`);
  for (const c of result.clips) {
    console.log(`\n#${c.index}  score ${c.score}  ${formatSeconds(c.start)}-${formatSeconds(c.end)}`);
    console.log(`  Title: ${c.title}`);
    console.log(`  File:  ${c.file}`);
    console.log(`  Thumb: ${c.thumbnail}`);
    console.log(`  Tags:  ${c.tags.join(", ")}`);
  }
  console.log(`\nAll files: ${result.outputDir}`);
}

function latestResult(cfg: LumiaConfig): RunResult | null {
  const dir = cfg.outputDir;
  if (!existsSync(dir)) return null;
  const runs = readdirSync(dir)
    .filter((d) => d.startsWith("run-") && existsSync(join(dir, d, "result.json")))
    .sort()
    .reverse();
  if (runs.length === 0) return null;
  try {
    return JSON.parse(readFileSync(join(dir, runs[0], "result.json"), "utf-8")) as RunResult;
  } catch {
    return null;
  }
}

async function ask(rl: ReturnType<typeof createInterface>, q: string): Promise<string> {
  return (await rl.question(q)).trim();
}

async function pickNumber(
  rl: ReturnType<typeof createInterface>,
  prompt: string,
  options: string[],
): Promise<number> {
  options.forEach((o, i) => console.log(`  ${i + 1}. ${o}`));
  const raw = await ask(rl, `${prompt} [1-${options.length}]: `);
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > options.length) return -1;
  return n;
}

async function clipFlow(rl: ReturnType<typeof createInterface>, cfg: LumiaConfig): Promise<void> {
  const lang = cfg.programLanguage;
  const source = await ask(rl, `\n${t(lang, "promptSource")}: `);
  if (!source) return;

  const platformIds = Object.keys(PLATFORMS) as PlatformId[];
  const p = await pickNumber(rl, t(lang, "promptPlatform"), platformIds.map((id) => PLATFORMS[id].name));
  if (p === -1) {
    console.log(t(lang, "invalidChoice"));
    return;
  }
  const platform = platformIds[p - 1];
  const preset = platformById(platform);

  const modeOptions = ["AUTO (AI decides)", "30 seconds", "60 seconds", "Mixed 30s + 60s"];
  const m = await pickNumber(rl, t(lang, "promptMode"), modeOptions);
  if (m === -1) {
    console.log(t(lang, "invalidChoice"));
    return;
  }
  const mode: ClipMode = m === 1 ? "auto" : m === 2 ? "30" : m === 3 ? "60" : "mixed";

  const langOptions = ["English", "Bahasa Indonesia"];
  const l = await pickNumber(rl, t(lang, "promptContentLang"), langOptions);
  if (l === -1) {
    console.log(t(lang, "invalidChoice"));
    return;
  }
  const contentLanguage: ContentLanguage = l === 1 ? "en" : "id";

  const length = mode === "30" ? 30 : mode === "60" ? 60 : undefined;

  // Summary before running.
  console.log(`\n--- ${t(lang, "summaryTitle")} ---`);
  console.log(`  Source:   ${source}`);
  console.log(`  Platform: ${preset.name} (max ${preset.maxClipSeconds}s per clip)`);
  console.log(`  Mode:     ${mode}${length ? ` (${length}s)` : ""}`);
  console.log(`  Language: ${contentLanguage}`);
  console.log(`  Output:   ${cfg.outputDir}`);
  const ok = await ask(rl, "Run? [Y/n]: ");
  if (ok.toLowerCase() === "n") return;

  try {
    const result = await runPipeline({
      input: source,
      platform,
      mode,
      length,
      contentLanguage,
      outputDir: cfg.outputDir,
      autoMaxClips: cfg.autoMaxClips,
      onProgress: (stage, done, total) => printProgress(stage, done, total),
    });
    printResults(result, cfg);
  } catch (e) {
    const err = e as Error & { fallback?: string };
    console.log(`\nError: ${err.message}`);
    if (err.fallback) console.log(`Fallback: ${err.fallback}`);
  }
}

async function changeLanguage(rl: ReturnType<typeof createInterface>, cfg: LumiaConfig): Promise<LumiaConfig> {
  const n = await pickNumber(rl, "Language / Bahasa", ["English", "Bahasa Indonesia"]);
  if (n === -1) {
    console.log(t(cfg.programLanguage, "invalidChoice"));
    return cfg;
  }
  const next: LumiaConfig = { ...cfg, programLanguage: n === 1 ? "en" : "id" };
  saveConfig(next);
  console.log(`Language set to ${next.programLanguage === "en" ? "English" : "Bahasa Indonesia"}.`);
  return next;
}

export async function interactive(): Promise<void> {
  let cfg = loadConfig();
  const rl = createInterface({ input, output });
  console.log(BANNER);
  console.log(`  ${t(cfg.programLanguage, "bannerTagline")}\n`);

  for (;;) {
    const lang = cfg.programLanguage;
    console.log(`--- ${t(lang, "menuTitle")} ---`);
    const items = [
      t(lang, "menuClip"),
      t(lang, "menuResults"),
      t(lang, "menuLanguage"),
      t(lang, "menuHelp"),
      t(lang, "menuConnect"),
      t(lang, "menuExit"),
    ];
    items.forEach((it, i) => console.log(`  ${i + 1}. ${it}`));
    const raw = await ask(rl, `\n${t(lang, "promptChoice")} [1-6]: `);
    const choice = parseInt(raw, 10);
    switch (choice) {
      case 1:
        await clipFlow(rl, cfg);
        break;
      case 2: {
        const last = latestResult(cfg);
        if (!last) console.log(`\n${t(lang, "noResults")}`);
        else printResults(last, cfg);
        break;
      }
      case 3:
        cfg = await changeLanguage(rl, cfg);
        break;
      case 4:
        console.log(`\n${t(lang, "helpText")}\n`);
        break;
      case 5:
        printConnectInfo(lang);
        break;
      case 6:
        console.log(`\n${t(lang, "goodbye")}`);
        rl.close();
        return;
      default:
        console.log(t(lang, "invalidChoice"));
    }
    await ask(rl, `\n${t(lang, "pressEnter")}... `);
  }
}

export interface DirectArgs {
  input?: string;
  platform: PlatformId;
  mode: ClipMode;
  length?: number;
  lang: ContentLanguage;
}

export function parseDirectArgs(argv: string[]): DirectArgs | null {
  // lumia clip <input> [--platform tiktok] [--mode auto|30|60|mixed] [--lang en|id]
  if (argv[0] !== "clip" || !argv[1]) return null;
  const out: DirectArgs = { input: argv[1], platform: "tiktok", mode: "auto", lang: "en" };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--platform" && argv[i + 1]) out.platform = argv[++i] as PlatformId;
    else if (a === "--mode" && argv[i + 1]) out.mode = argv[++i] as ClipMode;
    else if (a === "--lang" && argv[i + 1]) out.lang = argv[++i] as ContentLanguage;
    else if (a === "--length" && argv[i + 1]) out.length = parseInt(argv[++i], 10);
  }
  return out;
}

export async function runDirect(args: DirectArgs): Promise<number> {
  const cfg = loadConfig();
  if (!args.input) {
    console.error("Usage: lumia clip <path-or-url> [--platform tiktok] [--mode auto|30|60|mixed] [--lang en|id]");
    return 1;
  }
  try {
    const result = await runPipeline({
      input: args.input,
      platform: args.platform,
      mode: args.mode,
      length: args.length,
      contentLanguage: args.lang,
      outputDir: cfg.outputDir,
      autoMaxClips: cfg.autoMaxClips,
      onProgress: (stage, done, total) => printProgress(stage, done, total),
    });
    printResults(result, cfg);
    return 0;
  } catch (e) {
    const err = e as Error & { fallback?: string };
    console.error(`Error: ${err.message}`);
    if (err.fallback) console.error(`Fallback: ${err.fallback}`);
    return 1;
  }
}
