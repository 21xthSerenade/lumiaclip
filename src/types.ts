// Shared types for LumiaClip.

export type PlatformId = "tiktok" | "shorts" | "reels" | "custom";

export interface PlatformPreset {
  id: PlatformId;
  name: string;
  /** Maximum clip length in seconds for this platform. */
  maxClipSeconds: number;
  /** Allowed clip lengths (seconds) the user can pick. */
  allowedLengths: number[];
  /** Default length used in AUTO mode. */
  defaultLength: number;
  /** Recommended aspect ratio. */
  aspect: "9:16";
}

export type ClipMode = "auto" | "30" | "60" | "mixed";

/** Caption style: "highlight" = word-by-word highlight (popular TikTok
 * style, current word highlighted as it is spoken); "classic" = whole-line
 * captions at the bottom. Both stay inside the universal safe zone. */
export type CaptionStyle = "highlight" | "classic" | "pop" | "neon" | "minimal";

export type ContentLanguage = "en" | "id";
export type ProgramLanguage = "en" | "id";

export interface LumiaConfig {
  programLanguage: ProgramLanguage;
  contentLanguage: ContentLanguage;
  defaultPlatform: PlatformId;
  defaultMode: ClipMode;
  outputDir: string;
  /** Max clips produced in AUTO mode (0 = no limit). */
  autoMaxClips: number;
  /** Interface the user prefers: CLI now; web UI arrives in v0.2.0. */
  interface: "cli" | "web";
  /** How many clips are built in parallel per run (default 1). */
  parallelJobs: number;
  /** Caption style for clips (default "highlight", the TikTok style). */
  captionStyle: CaptionStyle;
  /** Caption timing shift in milliseconds (-500 to 500, default 0). */
  captionOffsetMs: number;
  /** Agent Relay (v0.1.12): bearer token for the phone's mailbox
   * server. The VM presents it when polling/posting replies.
   * Never printed, never committed. Empty = relay not configured.
   * (No relayUrl: the phone never connects to the VM — the VM polls
   * the phone, because this VM cannot receive inbound connections.) */
  relayToken?: string;
  /** MCP over HTTP (v0.1.13): port the Streamable HTTP server
   * (`lumiaclip-mcp-http`) listens on. Localhost only, default 8788.
   * The server never binds 0.0.0.0; expose it with a tunnel
   * (e.g. cloudflared) or a reverse proxy on the same machine. */
  mcpHttpPort?: number;
  /** MCP over HTTP (v0.1.13): bearer token a remote MCP client must
   * present as `Authorization: Bearer <token>` on every request.
   * Generated on first start of `lumiaclip-mcp-http` when missing;
   * never printed, never committed. Empty = HTTP transport not
   * configured yet (the server generates one on first start). */
  mcpHttpToken?: string;
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  words: TranscriptWord[];
}

export interface Transcript {
  language: string;
  segments: TranscriptSegment[];
  /** True when this transcript came from Whisper; false when it is a fallback. */
  fromWhisper: boolean;
  duration: number;
  /** Where the words came from: "subtitles" (YouTube / embedded / sidecar),
   * "lyrics" (lrclib, aligned to Whisper timing), "whisper" (local Whisper),
   * "none" (no transcript at all). */
  source: "subtitles" | "lyrics" | "whisper" | "none";
  /** Human-readable detail, e.g. "youtube-auto-en" or "lrclib: Alan Walker - On My Way". */
  sourceDetail?: string;
}

export interface Moment {
  start: number;
  end: number;
  score: number;
  reasons: string[];
  text: string;
}

export interface ClipAsset {
  index: number;
  file: string;
  start: number;
  end: number;
  duration: number;
  score: number;
  title: string;
  description: string;
  tags: string[];
  thumbnail: string;
  captionFile: string;
  text: string;
  /** True once the user confirmed this clip in the preview step. */
  exported: boolean;
  /** Caption font size used for this clip (default 44). */
  captionSize: number;
  /** Caption style used for this clip. */
  captionStyle: CaptionStyle;
  /** HOOK SCORE (0-100): strength of the clip's first 3 seconds. */
  hookScore: number;
  /** Hook label: "Strong" (>= 75), "Good" (>= 55), "Weak". */
  hookLabel: string;
  /** Separate .srt subtitle file for this clip (editable in CapCut). */
  srtFile: string;
  /** Second thumbnail option (early frame); `thumbnail` is the chosen one. */
  thumbnailAlt: string;
  /** Which thumbnail the user chose: 1 (middle frame, default) or 2 (early frame). */
  thumbnailChoice: 1 | 2;
}

export interface RunResult {
  runId: string;
  source: string;
  sourceType: "file" | "url";
  /** Local video file on disk (the input itself, or the downloaded file). */
  localFile: string;
  platform: PlatformId;
  mode: ClipMode;
  duration: number;
  language: string;
  transcriptFromWhisper: boolean;
  clips: ClipAsset[];
  outputDir: string;
  warnings: string[];
  createdAt: string;
  /** Caption style used for this run's clips. */
  captionStyle: CaptionStyle;
  /** "incomplete" while the run is still rendering (used by resume). */
  status?: "incomplete" | "complete";
  /** Project folder name (slug from the clip titles), once named. */
  projectName?: string;
}

export interface LumiaError extends Error {
  code: string;
  fallback?: string;
}

export function lumiaError(code: string, message: string, fallback?: string): LumiaError {
  const err = new Error(message) as LumiaError;
  err.code = code;
  err.fallback = fallback;
  return err;
}
