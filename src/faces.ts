// Speaker-focus (face tracking, v0.1.16): detect faces with OpenCV (Haar
// cascade, subprocess only — never a native binding), match the speaker
// to a face by mouth movement, and build an animated 9:16 crop path
// that follows whoever is talking. When no faces are found (or OpenCV
// is missing), the caller falls back to the static center-crop and says
// so — face tracking never fails a run.
//
// The detection pass runs ONCE per video (2 fps sampling) and is cached
// as faces.json in the project folder, so re-renders and rebuilds never
// re-detect. The crop path is computed per clip from the cached faces
// plus the transcript's speech turns.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cacheDir, repoRoot } from "./config.js";
import { fasterWhisperCandidates, pythonCv2Version } from "./transcribe.js";
import type {
  CropKeyframe,
  FaceData,
  FaceTrack,
  SpeakerFocusInfo,
  Transcript,
} from "./types.js";
import { runCmd } from "./util.js";

/** Sample rate of the face-detection pass (frames per second). */
export const FACE_SAMPLE_FPS = 2;
/** v0.1.16 handles 2 speakers (the common podcast case). */
export const MAX_FACE_TRACKS = 2;
/** Words are grouped into one speech turn while the gap stays under this. */
const TURN_GAP_SECONDS = 0.8;
/** A turn needs at least this many words to count (a lone word is not a turn). */
const TURN_MIN_WORDS = 3;
/** Crop-path keyframes: one every 0.5 s of clip time. */
const CROP_STEP_SECONDS = 0.5;
/** Smoothing of the target-x series: exponential moving average alpha.
 * 0.35 at 0.25 s steps gives a ~0.4 s ramp when the speaker changes. */
const CROP_SMOOTH_ALPHA = 0.35;

export function facesScriptPath(): string {
  return join(repoRoot(), "python", "faces.py");
}

/** Official YuNet face-detection model (OpenCV Zoo). YuNet is used
 * because the old Haar cascade is not available in the opencv 5.x pip
 * builds (no `CascadeClassifier` in the module) — and YuNet is far more
 * accurate anyway. The model is tiny (~230 KB) and is downloaded on
 * first use into the standard cache dir, same pattern as the Whisper
 * ggml model. */
export const YUNET_MODEL_URL =
  "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx";

export function faceModelPath(): string {
  return join(cacheDir(), "models", "face_detection_yunet_2023mar.onnx");
}

/** Make sure the YuNet model file exists, downloading it on first use
 * from the official OpenCV Zoo. Returns the path, or null when the
 * download fails (offline) — the caller then falls back to center-crop. */
export async function ensureFaceModel(): Promise<string | null> {
  const path = faceModelPath();
  if (existsSync(path)) return path;
  mkdirSync(join(cacheDir(), "models"), { recursive: true });
  try {
    await runCmd("curl", ["-fL", "--connect-timeout", "30", "-o", path, YUNET_MODEL_URL], {
      timeoutMs: 5 * 60 * 1000,
    });
  } catch {
    return null;
  }
  if (!existsSync(path)) return null;
  return path;
}

export function facesPath(runDir: string): string {
  return join(runDir, "faces.json");
}

/** Load cached faces.json from a project folder (null when absent or stale). */
export function loadFaces(runDir: string, sourceFile?: string): FaceData | null {
  const p = facesPath(runDir);
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, "utf-8")) as FaceData;
    if (!raw || !Array.isArray(raw.tracks)) return null;
    if (sourceFile && raw.source && raw.source !== sourceFile) return null;
    return raw;
  } catch {
    return null;
  }
}

export function saveFaces(runDir: string, faces: FaceData): void {
  writeFileSync(facesPath(runDir), JSON.stringify(faces, null, 2), "utf-8");
}

/** A python that has cv2 importable, with a short label for logs. */
export interface Cv2Python {
  cmd: string;
  label: string;
}

let cachedCv2Python: Cv2Python | null | undefined;

/** First candidate python with cv2 (venv → `python` (uv) → `python3`),
 * or null when none has it. Cached per process. */
export async function resolveCv2Python(): Promise<Cv2Python | null> {
  if (cachedCv2Python !== undefined) return cachedCv2Python;
  cachedCv2Python = null;
  for (const cand of fasterWhisperCandidates()) {
    const version = await pythonCv2Version(cand.cmd);
    if (version) {
      cachedCv2Python = { cmd: cand.cmd, label: cand.label };
      break;
    }
  }
  return cachedCv2Python;
}

/**
 * Detect faces in a video (once; cached as faces.json in `workDir`).
 * Returns the face data, or null when OpenCV is missing / detection
 * failed / the video has no faces. Null is NOT an error: the caller
 * falls back to the static center-crop and warns the user.
 */
export async function detectFaces(
  videoFile: string,
  workDir: string,
): Promise<FaceData | null> {
  const cached = loadFaces(workDir, videoFile);
  if (cached) return cached;
  const py = await resolveCv2Python();
  if (!py) return null;
  const model = await ensureFaceModel();
  if (!model) return null;
  const outPath = facesPath(workDir);
  try {
    await runCmd(
      py.cmd,
      [
        facesScriptPath(),
        videoFile,
        "--fps",
        String(FACE_SAMPLE_FPS),
        "--max-tracks",
        String(MAX_FACE_TRACKS),
        "--model",
        model,
        "--output",
        outPath,
      ],
      { timeoutMs: 30 * 60 * 1000 },
    );
  } catch {
    return null;
  }
  const faces = loadFaces(workDir, videoFile);
  if (!faces || faces.tracks.length === 0) return null;
  return faces;
}

/** One speech turn: [start, end] in absolute video seconds. */
export interface SpeechTurn {
  start: number;
  end: number;
}

/** Group transcript words into speech turns: words belong to one turn
 * while the gap between them stays under TURN_GAP_SECONDS. Turns are
 * clipped to the clip window; turns with fewer than TURN_MIN_WORDS
 * words are dropped. */
export function speechTurns(
  transcript: Transcript,
  clipStart: number,
  clipEnd: number,
): SpeechTurn[] {
  const words: Array<{ start: number; end: number }> = [];
  for (const seg of transcript.segments) {
    for (const w of seg.words ?? []) {
      if (w.end > clipStart && w.start < clipEnd) words.push(w);
    }
  }
  words.sort((a, b) => a.start - b.start);
  const turns: SpeechTurn[] = [];
  let cur: SpeechTurn | null = null;
  let count = 0;
  for (const w of words) {
    if (!cur || w.start - cur.end > TURN_GAP_SECONDS) {
      if (cur && count >= TURN_MIN_WORDS) turns.push(cur);
      cur = { start: Math.max(clipStart, w.start), end: Math.min(clipEnd, w.end) };
      count = 1;
    } else {
      cur.end = Math.min(clipEnd, w.end);
      count++;
    }
  }
  if (cur && count >= TURN_MIN_WORDS) turns.push(cur);
  return turns;
}

/** Mouth motion of one track inside [start, end] (sum of the sampled
 * motion values). Zero when the track has no motion samples there. */
function motionInWindow(faces: FaceData, track: number, start: number, end: number): number {
  let sum = 0;
  for (const m of faces.mouthMotion) {
    if (m.track === track && m.t >= start && m.t <= end) sum += m.motion;
  }
  return sum;
}

/** Face samples of one track inside [start, end] (for "who is on screen"). */
function samplesInWindow(track: FaceTrack, start: number, end: number): number {
  return track.samples.filter((s) => s.t >= start && s.t <= end).length;
}

/** Which track is speaking in each turn, by mouth movement. A turn with
 * no motion data keeps the previous turn's track (the speaker probably
 * did not change mid-pause). Returns the turns with their track, plus
 * the clip-level focus track and confidence. */
export function matchSpeakers(
  transcript: Transcript,
  faces: FaceData,
  clipStart: number,
  clipEnd: number,
): { turns: Array<SpeechTurn & { track: number }>; focusTrack: number | null; confidence: number } {
  const turns = speechTurns(transcript, clipStart, clipEnd);
  const trackIds = faces.tracks.map((t) => t.id);
  if (trackIds.length === 0) return { turns: [], focusTrack: null, confidence: 0 };
  if (trackIds.length === 1) {
    return {
      turns: turns.map((t) => ({ ...t, track: trackIds[0] })),
      focusTrack: trackIds[0],
      confidence: 1,
    };
  }
  // No speech turns: follow whoever is on screen most; confidence is low.
  if (turns.length === 0) {
    let best = trackIds[0];
    let bestN = -1;
    for (const id of trackIds) {
      const track = faces.tracks.find((t) => t.id === id)!;
      const n = samplesInWindow(track, clipStart, clipEnd);
      if (n > bestN) {
        bestN = n;
        best = id;
      }
    }
    return { turns: [], focusTrack: best, confidence: 0.5 };
  }
  const winTime = new Map<number, number>();
  let totalTime = 0;
  let prevTrack: number | null = null;
  const assigned: Array<SpeechTurn & { track: number }> = [];
  for (const turn of turns) {
    const dur = Math.max(0, turn.end - turn.start);
    totalTime += dur;
    let best: number | null = null;
    let bestMotion = 0;
    for (const id of trackIds) {
      const motion = motionInWindow(faces, id, turn.start, turn.end);
      if (motion > bestMotion) {
        bestMotion = motion;
        best = id;
      }
    }
    const track: number = best ?? prevTrack ?? trackIds[0];
    assigned.push({ ...turn, track });
    winTime.set(track, (winTime.get(track) ?? 0) + dur);
    prevTrack = track;
  }
  let focusTrack = trackIds[0];
  let focusTime = 0;
  for (const [id, t] of winTime) {
    if (t > focusTime) {
      focusTime = t;
      focusTrack = id;
    }
  }
  const confidence = totalTime > 0 ? focusTime / totalTime : 0.5;
  return { turns: assigned, focusTrack, confidence };
}

/** Face centre of one track at time `t` (linear interpolation between
 * the nearest samples; clamped to the first/last sample). */
export function faceCenterAt(track: FaceTrack, t: number): { cx: number; cy: number; w: number } {
  const s = track.samples;
  if (s.length === 0) return { cx: 0, cy: 0, w: 0 };
  if (t <= s[0].t) return { cx: s[0].x + s[0].w / 2, cy: s[0].y + s[0].h / 2, w: s[0].w };
  const last = s[s.length - 1];
  if (t >= last.t) return { cx: last.x + last.w / 2, cy: last.y + last.h / 2, w: last.w };
  for (let i = 1; i < s.length; i++) {
    if (s[i].t >= t) {
      const a = s[i - 1];
      const b = s[i];
      const f = (t - a.t) / Math.max(0.001, b.t - a.t);
      return {
        cx: a.x + a.w / 2 + (b.x + b.w / 2 - (a.x + a.w / 2)) * f,
        cy: a.y + a.h / 2 + (b.y + b.h / 2 - (a.y + a.h / 2)) * f,
        w: a.w + (b.w - a.w) * f,
      };
    }
  }
  return { cx: last.x + last.w / 2, cy: last.y + last.h / 2, w: last.w };
}

/** 9:16 crop window for a source frame (same geometry as the static
 * center-crop in clip.ts: crop the long side, keep the short side). */
export function cropWindow(videoWidth: number, videoHeight: number): { w: number; h: number } {
  const targetAspect = 9 / 16;
  const srcAspect = videoWidth / videoHeight;
  if (srcAspect > targetAspect) {
    return { w: Math.round(videoHeight * targetAspect), h: videoHeight };
  }
  return { w: videoWidth, h: Math.round(videoWidth / targetAspect) };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Build the animated crop path for one clip: the 9:16 window follows
 * whoever is speaking at each moment (per-turn winner from mouth
 * movement), smoothed so a speaker change ramps over ~0.4 s instead
 * of jumping. Returns null when the video has no face tracks.
 * `focusOverride` forces one track for the whole clip (chat override
 * "focus on the left/right person").
 */
export function buildCropPath(
  faces: FaceData,
  transcript: Transcript,
  clipStart: number,
  clipEnd: number,
  focusOverride?: number,
): SpeakerFocusInfo | null {
  if (faces.tracks.length === 0) return null;
  const { turns, focusTrack, confidence } = matchSpeakers(transcript, faces, clipStart, clipEnd);
  const focus = focusOverride ?? focusTrack;
  if (focus === null || focus === undefined) return null;
  const { w: cropW, h: cropH } = cropWindow(faces.width, faces.height);
  const maxX = Math.max(0, faces.width - cropW);

  // Target x at 0.25 s steps: the active speaker's face centre, clamped
  // so the crop window stays inside the frame.
  const step = CROP_STEP_SECONDS / 2;
  const raw: Array<{ t: number; x: number }> = [];
  for (let t = clipStart; t <= clipEnd + 0.001; t += step) {
    let trackId = focus;
    if (focusOverride === undefined) {
      const turn = turns.find((u) => t >= u.start && t < u.end);
      if (turn) trackId = turn.track;
    }
    const track = faces.tracks.find((tr) => tr.id === trackId) ?? faces.tracks[0];
    const c = faceCenterAt(track, t);
    raw.push({ t: t - clipStart, x: clamp(Math.round(c.cx - cropW / 2), 0, maxX) });
  }
  if (raw.length === 0) return null;
  // Exponential moving average: ramps instead of jumps at speaker changes.
  const smooth: Array<{ t: number; x: number }> = [];
  let prev = raw[0].x;
  for (const p of raw) {
    prev = Math.round(prev + (p.x - prev) * CROP_SMOOTH_ALPHA);
    smooth.push({ t: p.t, x: clamp(prev, 0, maxX) });
  }
  // Keyframes at 0.5 s steps (clip-relative time).
  const path: CropKeyframe[] = [];
  for (let t = 0; t <= clipEnd - clipStart + 0.001; t += CROP_STEP_SECONDS) {
    const nearest = smooth.reduce((best, p) =>
      Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best,
    );
    path.push({ t: Math.round(t * 100) / 100, x: nearest.x });
  }
  if (path.length === 0) path.push({ t: 0, x: smooth[0].x });

  // Fixed crop top: keep the focus face's vertical centre in the upper
  // half, so the face stays above the lower-middle caption band.
  const focusTrackObj = faces.tracks.find((tr) => tr.id === focus) ?? faces.tracks[0];
  const inWindow = focusTrackObj.samples.filter((s) => s.t >= clipStart && s.t <= clipEnd);
  const cyAvg =
    (inWindow.length > 0 ? inWindow : focusTrackObj.samples).reduce((n, s) => n + s.y + s.h / 2, 0) /
    Math.max(1, (inWindow.length > 0 ? inWindow : focusTrackObj.samples).length);
  const cropY = clamp(Math.round(cyAvg - cropH / 2), 0, Math.max(0, faces.height - cropH));

  return { focusTrack: focus, confidence, cropPath: path, cropY };
}

/**
 * Build the ffmpeg `crop` filter for an animated speaker-focus path:
 * `crop=w=W:h=H:x(t):y=Y` where x(t) is a nested-if expression over
 * the keyframes (0.5 s steps, last keyframe holds to the end of the
 * clip). Static geometry (W/H/Y) is fixed; only x moves with time.
 *
 * Named options (w=/h=/x=/y=) are required here: once the x value
 * uses the `x=` form, a positional `:0` after it is rejected ("No
 * option name near '0'"). The expression is single-quoted inside the
 * filtergraph, so its commas are literal to the graph parser and reach
 * the expression evaluator intact — do NOT backslash-escape them (the
 * evaluator would choke on `\,`). The expression itself contains no
 * colons or quotes, so nothing else needs escaping.
 */
export function cropFilterFor(info: SpeakerFocusInfo, videoWidth: number, videoHeight: number): string {
  const { w, h } = cropWindow(videoWidth, videoHeight);
  const path = info.cropPath;
  if (path.length === 0) return `crop=w=${w}:h=${h}:x=0:y=${info.cropY}`;
  // Innermost fallback = last keyframe's x (holds past the last step).
  let expr = String(path[path.length - 1].x);
  for (let i = path.length - 1; i >= 0; i--) {
    const start = i === 0 ? 0 : path[i].t;
    const end = i + 1 < path.length ? path[i + 1].t : null;
    const cond = end === null ? `gte(t,${start})` : `between(t,${start},${end})`;
    expr = `if(${cond},${path[i].x},${expr})`;
  }
  return `crop=w=${w}:h=${h}:x='${expr}':y=${info.cropY}`;
}
