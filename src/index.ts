#!/usr/bin/env node
// LumiaClip CLI entry point.

import { interactive, parseDirectArgs, runDirect } from "./cli.js";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.length > 0 && argv[0] === "clip") {
    const args = parseDirectArgs(argv);
    if (!args) {
      console.error("Usage: lumia clip <path-or-url> [--platform tiktok] [--mode auto|30|60|mixed] [--lang en|id]");
      return 1;
    }
    return runDirect(args);
  }
  if (argv.length > 0 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log("LumiaClip v0.1.0 — turn long videos into short vertical clips.");
    console.log("");
    console.log("Usage:");
    console.log("  lumia                          Interactive menu");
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
