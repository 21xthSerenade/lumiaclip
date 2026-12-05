// MCP-over-HTTP smoke test: start lumiaclip-mcp-http on loopback with
// an isolated HOME + a known token, verify 401 without a token and 401
// with a wrong token, then connect with the SDK StreamableHTTP client,
// list the 7 tools, and call list_results. Also verifies the server is
// NOT reachable on a non-loopback interface (bind is loopback-only).
// Usage: node test/mcp-http-smoke.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

// Deterministic test token (never a real token).
const TOKEN = `test-token-${"0".repeat(40)}`;
const PORT = 18788;

const home = mkdtempSync(join(tmpdir(), "lumia-mcp-http-test-"));
mkdirSync(join(home, ".config", "lumiaclip"), { recursive: true });
writeFileSync(
  join(home, ".config", "lumiaclip", "config.json"),
  JSON.stringify({ mcpHttpPort: PORT, mcpHttpToken: TOKEN }, null, 2),
);

const server = spawn("node", [new URL("../dist/mcp-http.js", import.meta.url).pathname], {
  env: { ...process.env, HOME: home },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
server.stdout.on("data", (d) => {
  out += d;
});
server.stderr.on("data", (d) => {
  out += d;
});

async function waitListening(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (out.includes("listening on")) return;
    if (server.exitCode !== null) throw new Error(`server exited early (${server.exitCode}):\n${out}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not start in time:\n${out}`);
}

const url = `http://127.0.0.1:${PORT}/mcp`;
const initBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "probe", version: "0" } },
});

try {
  await waitListening();
  console.log("SERVER UP:", out.trim().split("\n")[0]);

  // 1. No token -> 401.
  const noAuth = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: initBody,
  });
  console.log("NO TOKEN:", noAuth.status);
  if (noAuth.status !== 401) throw new Error(`expected 401 without token, got ${noAuth.status}`);

  // 2. Wrong token -> 401.
  const wrong = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer wrong-token",
    },
    body: initBody,
  });
  console.log("WRONG TOKEN:", wrong.status);
  if (wrong.status !== 401) throw new Error(`expected 401 with wrong token, got ${wrong.status}`);

  // 3. SDK client with the right token: list tools + call list_results.
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  });
  const client = new Client({ name: "lumiaclip-http-smoke-test", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  const tools = await client.listTools();
  console.log("TOOLS:", tools.tools.map((t) => t.name).join(", "));
  if (tools.tools.length !== 7) throw new Error(`expected 7 tools, got ${tools.tools.length}`);
  const res = await client.callTool({ name: "list_results", arguments: { limit: 5 } }, undefined, { timeout: 60000 });
  const parsed = JSON.parse(res.content?.[0]?.text ?? "");
  console.log("LIST_RESULTS:", Array.isArray(parsed) ? `${parsed.length} projects` : typeof parsed);
  if (!Array.isArray(parsed)) throw new Error("list_results did not return an array");
  await client.close();

  // 4. Loopback-only: the server must NOT answer on a non-loopback IP.
  const external = Object.values(networkInterfaces())
    .flat()
    .find((a) => a && a.family === "IPv4" && !a.internal);
  if (external) {
    try {
      await fetch(`http://${external.address}:${PORT}/health`, { signal: AbortSignal.timeout(3000) });
      throw new Error(`server answered on non-loopback ${external.address} (must be loopback-only)`);
    } catch (e) {
      if (e instanceof Error && e.message.includes("loopback-only")) throw e;
      console.log(`NON-LOOPBACK ${external.address}: refused (loopback-only OK)`);
    }
  } else {
    console.log("NON-LOOPBACK: no external IPv4 on this machine, check skipped (bind is hardcoded 127.0.0.1)");
  }

  console.log("MCP HTTP SMOKE TEST OK");
} finally {
  server.kill("SIGTERM");
}
