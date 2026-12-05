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
  /** Speaker-focus (face tracking, v0.1.16): the 9:16 crop follows the
   * person who is speaking. Default ON (a clipper-world must-have);
   * toggle in Settings. When off, clips use the static center-crop. */
  speakerFocus?: boolean;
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

/** One detected face track (speaker-focus, v0.1.16). Coordinates are in
 * source-video pixels; `samples` is one entry per sampled frame (2 fps). */
export interface FaceTrack {
  /** Stable track id within one video (0 = left-most face). */
  id: number;
  samples: Array<{ t: number; x: number; y: number; w: number; h: number }>;
  /** Seconds the face was seen, first to last. */
  firstSeen: number;
  lastSeen: number;
  /** Average face-centre x (px) — used to tell "left" from "right". */
  avgX: number;
}

/** Face detection result for one video (cached as faces.json in the
 * project folder). `mouthMotion` is one entry per sampled frame per
 * track: mean absolute frame difference in the mouth region, i.e. how
 * much that mouth moved since the previous sample. */
export interface FaceData {
  source: string;
  width: number;
  height: number;
  /** Sample rate of the detection pass (frames per second). */
  sampleFps: number;
  tracks: FaceTrack[];
  mouthMotion: Array<{ t: number; track: number; motion: number }>;
}

/** One point of the animated crop path: at clip-time `t` (seconds), the
 * 9:16 crop window's left edge is at source-pixel `x`. */
export interface CropKeyframe {
  t: number;
  x: number;
}

/** Speaker-focus result for one clip. */
export interface SpeakerFocusInfo {
  /** Which face track the crop follows (null = no faces / fallback). */
  focusTrack: number | null;
  /** 0-1: share of the clip's speech turns the focus track won. Low
   * confidence means the matcher was unsure — the user can override. */
  confidence: number;
  /** Animated crop path (clip-time seconds → crop left edge in px). */
  cropPath: CropKeyframe[];
  /** Fixed crop top edge in source px (faces stay above the captions). */
  cropY: number;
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
  /** Speaker-focus (v0.1.16): which face track the crop follows, or
   * null when the clip fell back to the static center-crop. */
  focusTrack?: number | null;
  /** Speaker-focus confidence 0-1 (share of speech turns the focus
   * track won); absent when speaker-focus was off or no faces found. */
  speakerConfidence?: number;
  /** Speaker-focus crop path (clip-time seconds → crop left edge px);
   * absent when the clip used the static center-crop. */
  cropPath?: CropKeyframe[];
  /** Agent overrides (v0.1.16): a title/description/tags set by the
   * agent (chat / relay / MCP) is recorded here so the next rebuild of
   * this clip keeps it instead of regenerating from the transcript. */
  titleOverride?: string;
  descriptionOverride?: string;
  tagsOverride?: string[];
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
  /** What produced the transcript: "faster-whisper" | "whisper-cpp" |
   * "none" when Whisper ran (or failed), else the winning source
   * ("subtitles" | "lyrics"). Recorded so result.json never reads as
   * "no transcriber" when a backend actually ran (v0.1.16 wart fix). */
  transcriber?: string;
  /** True when speaker-focus (face tracking) was on for this run. */
  speakerFocus?: boolean;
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
