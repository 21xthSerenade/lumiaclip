#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// NOTE: do not chdir here. The user's working directory must stay intact
// so relative video paths and the output directory resolve as expected.
await import(join(root, "dist", "mcp-http.js"));
