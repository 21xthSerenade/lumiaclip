#!/usr/bin/env node
// LumiaClip MCP server over HTTP (Streamable HTTP transport, v0.1.13).
//
// The same 7 tools as the stdio server (src/mcp.ts, built from the same
// createMcpServer() factory), reachable by a remote MCP client over
// HTTPS — e.g. through a Cloudflare Tunnel (cloudflared) on the machine
// that runs LumiaClip. The remote agent (Hoshilily) connects to the
// tunnel URL and drives the whole pipeline; the phone does the work.
//
// Security model (read before changing anything here):
//   - The server binds LOOPBACK ONLY (127.0.0.1, hardcoded). It never
//     binds 0.0.0.0. Reach it from outside only through a tunnel or a
//     reverse proxy on the same machine — never by exposing this port
//     directly.
//   - Every request to /mcp requires `Authorization: Bearer <token>`,
//     compared with timingSafeEqual. No token (or a wrong one) gets
//     401 and the request never reaches the MCP transport. The token
//     lives in the config file as `mcpHttpToken`; it is generated on
//     first start when missing and NEVER printed (not in logs, not in
//     stdout, not in docs). To rotate it, delete the key from the
//     config file and restart the server.
//   - /health is unauthenticated on purpose (it only reports that the
//     server is up + its version, no data, no token).
//
// Run: lumiaclip-mcp-http   (or: node dist/mcp-http.js)
// The remote client connects to http://127.0.0.1:<port>/mcp through
// its tunnel/proxy URL, with the Bearer token. Sessions are stateful:
// one MCP server + transport per MCP session id, cleaned up on close.

import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { configPath, loadConfig, saveConfig, VERSION } from "./config.js";
import { createMcpServer } from "./mcp.js";

/** Host is hardcoded to loopback: this server is meant to sit behind
 * a tunnel (cloudflared) or a reverse proxy on the same machine. */
export const MCP_HTTP_HOST = "127.0.0.1";
export const MCP_HTTP_DEFAULT_PORT = 8788;
/** Max JSON-RPC request body. Tool args can carry a whole transcript
 * (analyse_moments / cut_clips), so the cap is generous. */
const MAX_BODY_BYTES = 50 * 1024 * 1024;

function sendJson(res: ServerResponse, status: number, obj: unknown): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

/** Constant-time Bearer check. Returns false on a missing header, a
 * wrong scheme, or a length mismatch (timingSafeEqual throws on
 * unequal lengths, so check first). */
function bearerMatches(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const presented = Buffer.from(header.slice("Bearer ".length), "utf-8");
  const expected = Buffer.from(token, "utf-8");
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

/** Load the token from config; generate + save one on first start.
 * The value is NEVER printed: the log only says a token was generated
 * and where it lives. */
function ensureMcpHttpToken(): string {
  const cfg = loadConfig();
  if (cfg.mcpHttpToken?.trim()) return cfg.mcpHttpToken;
  const token = randomBytes(32).toString("hex");
  cfg.mcpHttpToken = token;
  saveConfig(cfg);
  console.log(
    `MCP HTTP: no token in config; generated one and saved it to ${configPath()} (key mcpHttpToken). ` +
    "The value is never printed here; copy it from the config file to the remote client.",
  );
  return token;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  if (total === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const token = ensureMcpHttpToken();
  const port = cfg.mcpHttpPort ?? MCP_HTTP_DEFAULT_PORT;
  const transports = new Map<string, StreamableHTTPServerTransport>();

  /** Build one MCP server + transport for a new session. The session
   * id is assigned by the SDK during the first (initialize) request;
   * onsessioninitialized registers the transport in the map, and
   * onsessionclosed / onclose remove it again. */
  async function newSession(): Promise<StreamableHTTPServerTransport> {
    const server: McpServer = createMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        transports.set(sessionId, transport);
      },
      onsessionclosed: (sessionId) => {
        transports.delete(sessionId);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) transports.delete(transport.sessionId);
    };
    await server.connect(transport);
    return transport;
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!bearerMatches(req, token)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    let body: unknown;
    if (req.method === "POST") {
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: "invalid JSON body" });
        return;
      }
    }
    const sessionId = req.headers["mcp-session-id"];
    let transport: StreamableHTTPServerTransport | undefined =
      typeof sessionId === "string" ? transports.get(sessionId) : undefined;
    if (!transport) {
      // No session yet: only an initialize request may open one.
      if (req.method === "POST" && isInitializeRequest(body)) {
        transport = await newSession();
      } else {
        sendJson(res, 400, {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Bad Request: No valid session ID provided" },
          id: null,
        });
        return;
      }
    }
    try {
      await transport.handleRequest(req, res, body);
    } catch (e) {
      console.error(`MCP HTTP: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
    }
  }

  const http = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://mcp-http");
        if (req.method === "GET" && url.pathname === "/health") {
          sendJson(res, 200, { ok: true, server: "lumiaclip", version: VERSION, transport: "streamable-http" });
          return;
        }
        if (url.pathname === "/mcp" && (req.method === "POST" || req.method === "GET" || req.method === "DELETE")) {
          await handleMcp(req, res);
          return;
        }
        sendJson(res, 404, { error: "not found" });
      } catch (e) {
        console.error(`MCP HTTP: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", (e) => {
      reject(new Error(`Could not listen on ${MCP_HTTP_HOST}:${port}: ${e.message}`));
    });
    http.listen(port, MCP_HTTP_HOST, () => resolve());
  });
  console.log(`LumiaClip MCP over HTTP listening on http://${MCP_HTTP_HOST}:${port}/mcp`);
  console.log(
    `Bearer token required (mcpHttpToken in ${configPath()}). ` +
    "Bind is loopback-only; expose it with a tunnel (e.g. cloudflared) or a reverse proxy on this machine.",
  );

  const shutdown = async (): Promise<void> => {
    for (const t of [...transports.values()]) {
      try {
        await t.close();
      } catch {
        // Best effort on shutdown.
      }
    }
    http.close(() => process.exit(0));
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
