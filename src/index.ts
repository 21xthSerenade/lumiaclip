#!/usr/bin/env node
// LumiaClip CLI entry point.

import { VERSION } from "./config.js";
import { interactive, parseDirectArgs, runDirect, setupCancelHandler } from "./cli.js";
import { runDoctor } from "./doctor.js";

async function main(): Promise<number> {
  setupCancelHandler();
  const argv = process.argv.slice(2);
  if (argv.length > 0 && argv[0] === "doctor") {
    return runDoctor();
  }
  if (argv.length > 0 && argv[0] === "clip") {
    const args = parseDirectArgs(argv);
    if (!args) {
      console.error("Usage: lumia clip <path-or-url> [--platform tiktok] [--mode auto|30|60|mixed] [--lang en|id]");
      return 1;
    }
    return runDirect(args);
  }
  if (argv.length > 0 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log(`LumiaClip v${VERSION} — turn long videos into short vertical clips.`);
    console.log("");
    console.log("Usage:");
    console.log("  lumia                          Interactive menu");
    console.log("  lumia doctor                   Check the setup (dependencies, backends, model)");
    console.log("  lumia clip <path-or-url> [--platform tiktok|shorts|reels|custom]");
    console.log("                             [--mode auto|30|60|mixed] [--lang en|id]");
    console.log("  lumiaclip-mcp                  Start the MCP server (stdio)");
    return 0;
  }
  await interactive();
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
