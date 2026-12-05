// Agent Relay (v0.1.12, Phase 1) — the PHONE side.
//
// The phone hosts a tiny mailbox server (Node built-ins only) while
// the Lumia Agent chat is online. The VM cannot receive inbound
// connections (proven 2026-12-05: this VM has no Tailscale interface,
// binding its tailnet IP fails EADDRNOTAVAIL, and zero proxied
// requests ever reached a receiver here), so the transport is
// inverted: the VM polls the phone, the phone never calls the VM.
// The phone is a real Tailscale node, so a server bound to its
// Tailscale IP is reachable from the tailnet; the VM reaches it
// through the runtime tunnel proxy (the proven outbound path).
//
// Flow (one turn):
//   1. Chat (online) enqueues a prompt in the local mailbox.
//   2. The VM hook polls GET /next (via proxy) every 10 s; on a
//      message it wakes the worker agent with the message + the
//      conversation so far.
//   3. The worker reasons (AGENTS.md / SKILL.md) and POSTs a reply
//      to /reply: a tool call or a final answer.
//   4. The chat loop picks the reply up from the local mailbox.
//      A tool call is executed locally (the phone is the hands, the
//      VM is the brain) and the result is enqueued for the VM to
//      fetch; a final answer is shown.
//   5. If no reply arrives within 120 s, the client says so plainly
//      and the chat falls back to the offline matcher. Default is
//      offline; online is opt-in per chat session.
//
// v1 tool allowlist: setCaptionStyle ONLY. The worker on the VM must
// never emit any other tool, and this client refuses anything else.
//
// Protocol v1 (JSON, see ~/lumiaclip-relay/README.md on the VM):
//   prompt:    {v:1, kind:"prompt", id, text, context:{lastJob, version, lang}}
//   tool-call: {v:1, kind:"tool-call", id, tool:"setCaptionStyle", args:{style?|sizeDelta?}}
//   result:    {v:1, kind:"result", id, ok, output}
//   final:     {v:1, kind:"final", id, answer}
// Every message carries v:1. Conversation state lives in the mailbox
// (phone) — the worker is stateless per wake.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { applyCaptionSizeDelta, applyCaptionStyle } from "./chat.js";
import { configDir } from "./config.js";
import type { CaptionStyle, LumiaConfig, RunResult } from "./types.js";

/** Per-reply wait before the client declares the VM unreachable. */
export const RELAY_TIMEOUT_MS = 120_000;
/** How often the chat loop checks the local mailbox for a reply. */
export const RELAY_POLL_MS = 1_000;
/** Max tool calls executed in one turn (guards against a bad loop). */
const MAX_TOOL_CALLS_PER_TURN = 5;
/** Mailbox port (same on phone and VM config). */
export const RELAY_PORT = 8787;

export interface RelayContext {
  lastJob: string;
  version: string;
  lang: "en" | "id";
}

export interface RelayPromptFile {
  v: 1;
  kind: "prompt";
  id: string;
  text: string;
  context: RelayContext;
}

export interface RelayToolCall {
  v: 1;
  kind: "tool-call";
  id: string;
  tool: "setCaptionStyle";
  args: { style?: CaptionStyle; sizeDelta?: number };
}

export interface RelayFinal {
  v: 1;
  kind: "final";
  id: string;
  answer: string;
}

export type RelayOutbox = RelayToolCall | RelayFinal;

export interface RelayResultFile {
  v: 1;
  kind: "result";
  id: string;
  ok: boolean;
  output: string;
}

/** What the VM fetches from GET /next: the next unprocessed message
 * plus the conversation so far, so the stateless worker has context. */
export interface RelayNextMessage {
  v: 1;
  id: string;
  kind: "prompt" | "result";
  text?: string;
  output?: string;
  ok?: boolean;
  context: RelayContext;
  results: RelayResultFile[];
}

export interface PendingPrompt {
  text: string;
  savedAt: string;
  /** True when the prompt reached the VM but no reply came back. */
  delivered: boolean;
}

export function relayConfigured(cfg: LumiaConfig): boolean {
  return Boolean(cfg.relayToken?.trim());
}

export function relayId(): string {
  return `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
}

// ---- Mailbox (in-process server + store) ----

interface MailboxEntry {
  id: string;
  kind: "prompt" | "result";
  text?: string;
  output?: string;
  ok?: boolean;
  context: RelayContext;
  deliveredToVm: boolean;
}

class RelayMailbox {
  private prompts: MailboxEntry[] = [];
  private replies: RelayOutbox[] = [];
  private server: Server | null = null;
  private address = "";

  /** Start the mailbox HTTP server. Binds the phone's Tailscale IPv4
   * (first 100.x non-internal address) so the VM can reach it through
   * the tailnet; falls back to 0.0.0.0 when no Tailscale address is
   * present (e.g. the VM simulation). Throws on bind failure. */
  async start(cfg: LumiaConfig): Promise<string> {
    if (this.server) return this.address;
    const token = cfg.relayToken ?? "";
    const host = detectTailscaleIp() ?? "0.0.0.0";
    const port = RELAY_PORT;
    this.server = createServer((req, res) => {
      const send = (status: number, obj: unknown) => {
        const body = JSON.stringify(obj);
        res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
        res.end(body);
      };
      const url = new URL(req.url ?? "/", "http://relay");
      if (req.method === "GET" && url.pathname === "/health") {
        send(200, { ok: true, mode: "mailbox" });
        return;
      }
      if ((req.headers.authorization ?? "") !== `Bearer ${token}`) {
        send(401, { ok: false, error: "unauthorized" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/next") {
        // ?peek=1 is a dry-run peek: return the message WITHOUT
        // marking it delivered, so a dry-run fetch cannot consume a
        // real message (hook dry runs do not isolate server state).
        const peek = url.searchParams.get("peek") === "1";
        const next = this.takeNextForVm(peek);
        if (!next) {
          send(404, { ok: false, error: "pending" });
          return;
        }
        send(200, next);
        return;
      }
      if (req.method === "POST" && url.pathname === "/reply") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c as Buffer));
        req.on("end", () => {
          try {
            const msg = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as RelayOutbox;
            if (msg?.v !== 1 || (msg.kind !== "tool-call" && msg.kind !== "final")) {
              send(400, { ok: false, error: "bad reply" });
              return;
            }
            this.replies.push(msg);
            send(200, { ok: true, id: msg.id });
          } catch {
            send(400, { ok: false, error: "bad reply" });
          }
        });
        return;
      }
      send(404, { ok: false, error: "not found" });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, host, () => resolve());
    });
    // 0.0.0.0 is a listen wildcard, not a connectable address: report
    // loopback for local use. (On the phone, host is the Tailscale IP,
    // which is connectable as-is.)
    this.address = host === "0.0.0.0" ? `http://127.0.0.1:${port}` : `http://${host}:${port}`;
    return this.address;
  }

  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
      this.address = "";
    }
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  getAddress(): string {
    return this.address;
  }

  enqueuePrompt(id: string, text: string, context: RelayContext): void {
    this.prompts.push({ id, kind: "prompt", text, context, deliveredToVm: false });
  }

  enqueueResult(result: RelayResultFile, context: RelayContext): void {
    this.prompts.push({ id: result.id, kind: "result", output: result.output, ok: result.ok, context, deliveredToVm: false });
  }

  /** Next unprocessed message for the VM, with the conversation so
   * far. Marks it delivered so the next poll waits for the following
   * message — unless `peek` is true (dry-run peek: look, do not
   * consume). Returns null when there is nothing new. */
  takeNextForVm(peek = false): RelayNextMessage | null {
    const entry = this.prompts.find((p) => !p.deliveredToVm);
    if (!entry) return null;
    if (!peek) entry.deliveredToVm = true;
    const results = this.prompts
      .filter((p) => p.id === entry.id && p.kind === "result")
      .map((p) => ({ v: 1 as const, kind: "result" as const, id: p.id, ok: p.ok ?? false, output: p.output ?? "" }));
    return {
      v: 1,
      id: entry.id,
      kind: entry.kind,
      text: entry.text,
      output: entry.output,
      ok: entry.ok,
      context: entry.context,
      results,
    };
  }

  /** Take the reply for one conversation id (the chat loop polls
   * this). Returns null when no reply has arrived yet. */
  takeReply(id: string): RelayOutbox | null {
    const i = this.replies.findIndex((r) => r.id === id);
    if (i < 0) return null;
    return this.replies.splice(i, 1)[0];
  }
}

export const mailbox = new RelayMailbox();

/** First non-internal IPv4 in the Tailscale CGNAT range (100.64/10),
 * or null when this machine has no Tailscale address. */
export function detectTailscaleIp(): string | null {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal && a.address.startsWith("100.")) return a.address;
    }
  }
  return null;
}

/** Quick check that the local mailbox server answers. */
export async function relayHealth(timeoutMs = 5_000): Promise<boolean> {
  if (!mailbox.isRunning()) return false;
  try {
    const res = await fetch(`${mailbox.getAddress()}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function sendRelayPrompt(
  cfg: LumiaConfig,
  text: string,
  context: RelayContext,
): Promise<string> {
  void cfg;
  const id = relayId();
  mailbox.enqueuePrompt(id, text, context);
  return id;
}

export async function postRelayResult(
  cfg: LumiaConfig,
  result: RelayResultFile,
  context: RelayContext,
): Promise<void> {
  void cfg;
  mailbox.enqueueResult(result, context);
}

/** Poll the local mailbox for the reply to one conversation id.
 * Returns the reply, or null on timeout. */
export async function pollRelayReply(
  cfg: LumiaConfig,
  id: string,
  timeoutMs = RELAY_TIMEOUT_MS,
  pollMs = RELAY_POLL_MS,
): Promise<RelayOutbox | null> {
  void cfg;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reply = mailbox.takeReply(id);
    if (reply) return reply;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, deadline - Date.now())));
  }
}

const CAPTION_STYLES: CaptionStyle[] = ["highlight", "classic", "pop", "neon", "minimal"];

/** Execute one tool call from the VM. v1 allowlist: setCaptionStyle
 * ONLY. Anything else is refused, never executed. Uses the exact same
 * helpers as the offline chat matcher, so both paths behave identically. */
export async function executeRelayTool(
  call: RelayToolCall,
  result: RunResult,
  lang: "en" | "id",
): Promise<{ ok: boolean; output: string }> {
  const id = lang === "id";
  if (call.tool !== "setCaptionStyle") {
    return { ok: false, output: `Unknown tool: ${String(call.tool)} (refused).` };
  }
  const args = call.args ?? {};
  if (args.style !== undefined) {
    if (!CAPTION_STYLES.includes(args.style)) {
      return { ok: false, output: id ? `Gaya caption tidak dikenal: ${args.style}.` : `Unknown caption style: ${args.style}.` };
    }
    await applyCaptionStyle(result, args.style);
    return {
      ok: true,
      output: id
        ? `Gaya caption diganti ke ${args.style} dan semua klip di-render ulang.`
        : `Caption style switched to ${args.style} and all clips re-rendered.`,
    };
  }
  if (args.sizeDelta !== undefined) {
    if (typeof args.sizeDelta !== "number" || !Number.isFinite(args.sizeDelta) || Math.abs(args.sizeDelta) > 64) {
      return { ok: false, output: id ? "sizeDelta harus angka -64..64." : "sizeDelta must be a number between -64 and 64." };
    }
    await applyCaptionSizeDelta(result, args.sizeDelta);
    const dir = args.sizeDelta > 0 ? (id ? "diperbesar" : "made bigger") : (id ? "diperkecil" : "made smaller");
    return {
      ok: true,
      output: id
        ? `Caption ${dir} (${args.sizeDelta > 0 ? "+" : ""}${args.sizeDelta}) dan semua klip di-render ulang.`
        : `Captions ${dir} (${args.sizeDelta > 0 ? "+" : ""}${args.sizeDelta}) and all clips re-rendered.`,
    };
  }
  return { ok: false, output: id ? "Tool call tanpa args." : "Tool call without args." };
}

export interface RelayTurnResult {
  /** True when the turn finished with a final answer from the VM. */
  ok: boolean;
  /** The final answer text, when ok. */
  answer?: string;
  /** True when a tool call changed the clips (reload the run). */
  changed?: boolean;
  /** "unreachable" (no reply in the timeout) or "too-many-steps". */
  reason?: "unreachable" | "too-many-steps";
}

/** One full relay turn: enqueue the prompt, run the tool-call loop,
 * return the final answer. On failure the prompt is saved for manual
 * resend (Phase 1: no auto-retry). `timeoutMs` is per reply wait
 * (default 120 s); tests may pass a shorter value. */
export async function runRelayTurn(
  cfg: LumiaConfig,
  text: string,
  result: RunResult,
  lang: "en" | "id",
  context: RelayContext,
  timeoutMs = RELAY_TIMEOUT_MS,
): Promise<RelayTurnResult> {
  const id = await sendRelayPrompt(cfg, text, context);
  let changed = false;
  for (let step = 0; step < MAX_TOOL_CALLS_PER_TURN; step++) {
    const reply = await pollRelayReply(cfg, id, timeoutMs);
    if (!reply) {
      savePendingPrompt(text, true);
      return { ok: false, reason: "unreachable", changed };
    }
    if (reply.kind === "final") {
      return { ok: true, answer: reply.answer, changed };
    }
    // Tool call: execute locally, enqueue the result, wait for the next step.
    const exec = await executeRelayTool(reply, result, lang);
    changed = changed || exec.ok;
    await postRelayResult(cfg, { v: 1, kind: "result", id, ok: exec.ok, output: exec.output }, context);
  }
  savePendingPrompt(text, true);
  return { ok: false, reason: "too-many-steps", changed };
}

// ---- Pending prompts (failed prompts are saved, manually resent) ----

function pendingRelayPath(): string {
  return join(configDir(), "relay-pending.json");
}

export function loadPendingPrompts(): PendingPrompt[] {
  try {
    if (!existsSync(pendingRelayPath())) return [];
    const raw = JSON.parse(readFileSync(pendingRelayPath(), "utf-8")) as PendingPrompt[];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function savePendingPrompt(text: string, delivered: boolean): void {
  try {
    mkdirSync(configDir(), { recursive: true });
    const list = loadPendingPrompts();
    list.push({ text, savedAt: new Date().toISOString(), delivered });
    writeFileSync(pendingRelayPath(), JSON.stringify(list, null, 2), "utf-8");
  } catch {
    // Saving a pending prompt must never crash the chat.
  }
}

/** Take the most recent saved prompt for manual resend. Returns null
 * when there is nothing saved. */
export function takePendingPrompt(): PendingPrompt | null {
  const list = loadPendingPrompts();
  const last = list.pop();
  if (!last) return null;
  try {
    writeFileSync(pendingRelayPath(), JSON.stringify(list, null, 2), "utf-8");
  } catch {
    // Best effort; the prompt was already taken.
  }
  return last;
}
