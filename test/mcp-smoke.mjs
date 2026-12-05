// Quick MCP smoke test: connect to the LumiaClip MCP server over stdio,
// list tools, then call clip_video on the sample video.
// Usage: node --experimental-strip-types test/mcp-smoke.mjs  (Node 24)
//   or: node test/mcp-smoke.mjs   (uses the built dist files)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: [new URL("../dist/mcp.js", import.meta.url).pathname],
  stderr: "ignore",
});
const client = new Client({ name: "lumiaclip-smoke-test", version: "0.1.0" }, { capabilities: {} });
await client.connect(transport);

const tools = await client.listTools();
console.log("TOOLS:", tools.tools.map((t) => t.name).join(", "));

const sample = process.argv[2] ?? "/tmp/lumia-test/sample.mp4";
// Per-request timeout: the SDK default is 60 s, too tight for a full
// pipeline run on a loaded VM (transcribe alone can take minutes when
// the shared CPU is starved; the default is for interactive use).
const res = await client.callTool(
  {
    name: "clip_video",
    arguments: { input: sample, platform: "tiktok", mode: "auto", language: "en" },
  },
  undefined,
  { timeout: 300000 },
);
const text = res.content?.[0]?.text ?? "";
const parsed = JSON.parse(text);
console.log("RUN:", parsed.runId, "| clips:", parsed.clips.length, "| fromWhisper:", parsed.transcriptFromWhisper);
for (const c of parsed.clips) {
  console.log(`  #${c.index} score ${c.score} — ${c.title} — ${c.file}`);
}
await client.close();
console.log("MCP SMOKE TEST OK");
