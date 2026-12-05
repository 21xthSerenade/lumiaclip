// Moment scoring: rank transcript segments for clip-worthiness, then merge
// them into candidate clips of the requested length. No paid models — the
// score is a transparent heuristic over the transcript text.

import type { Moment, Transcript, TranscriptSegment } from "./types.js";

const HOOK_WORDS_EN = [
  "secret", "never", "always", "best", "worst", "amazing", "incredible",
  "shocking", "why", "how", "what if", "mistake", "free", "first", "finally",
  "nobody", "everyone", "stop", "look", "imagine", "truth", "real",
];
const HOOK_WORDS_ID = [
  "rahasia", "jangan", "selalu", "terbaik", "terburuk", "luar biasa",
  "kenapa", "bagaimana", "kesalahan", "gratis", "pertama", "akhirnya",
  "bayangkan", "ternyata", "jangan sampai", "wajib", "viral",
];
const ENERGY_WORDS = [
  "!", "wow", "amazing", "luar biasa", "gila", "keren", "mantap", "haha",
];

function countMatches(text: string, words: string[]): number {
  const lower = text.toLowerCase();
  let n = 0;
  for (const w of words) if (lower.includes(w)) n++;
  return n;
}

/** Score one transcript segment (0-100). */
export function scoreSegment(seg: TranscriptSegment, lang: string): { score: number; reasons: string[] } {
  const text = seg.text.trim();
  const words = text.split(/\s+/).filter(Boolean);
  const dur = Math.max(0.1, seg.end - seg.start);
  const wpm = (words.length / dur) * 60;
  const reasons: string[] = [];
  let score = 40; // base: spoken content is usable

  // Complete thought: a segment with a reasonable word count reads as a unit.
  if (words.length >= 8 && words.length <= 45) {
    score += 15;
    reasons.push("complete thought");
  } else if (words.length < 4) {
    score -= 15;
    reasons.push("too short");
  }

  // Pace: lively but understandable speech scores higher.
  if (wpm >= 120 && wpm <= 200) {
    score += 10;
    reasons.push("lively pace");
  } else if (wpm < 70) {
    score -= 8;
    reasons.push("slow pace");
  }

  // Hook words open strong clips.
  const hooks = countMatches(text, lang.startsWith("id") ? HOOK_WORDS_ID : HOOK_WORDS_EN);
  if (hooks > 0) {
    score += Math.min(15, hooks * 7);
    reasons.push("hook words");
  }

  // Questions pull viewers in.
  if (text.includes("?")) {
    score += 8;
    reasons.push("asks a question");
  }

  // Energy markers.
  const energy = countMatches(text, ENERGY_WORDS);
  if (energy > 0) {
    score += Math.min(10, energy * 5);
    reasons.push("energetic");
  }

  // Very long segments are hard to clip cleanly.
  if (dur > 25) {
    score -= 10;
    reasons.push("long segment");
  }

  return { score: Math.max(0, Math.min(100, score)), reasons };
}

/**
 * Pick the best moments from a transcript and merge them into clips.
 * `targetLength` is the desired clip length in seconds; `maxClips` caps output.
 * Moments are non-overlapping and ranked by score.
 */
export function pickMoments(
  transcript: Transcript,
  targetLength: number,
  maxClips: number,
): Moment[] {
  const scored = transcript.segments
    .map((seg) => {
      const { score, reasons } = scoreSegment(seg, transcript.language);
      return { seg, score, reasons };
    })
    .filter((s) => s.score >= 45)
    .sort((a, b) => b.score - a.score);

  const moments: Moment[] = [];
  const used: Array<[number, number]> = [];

  for (const { seg, score, reasons } of scored) {
    if (moments.length >= maxClips) break;
    // Expand the segment into a clip window of targetLength, centred on it.
    const mid = (seg.start + seg.end) / 2;
    let start = Math.max(0, mid - targetLength / 2);
    let end = start + targetLength;
    if (end > transcript.duration && transcript.duration > 0) {
      end = transcript.duration;
      start = Math.max(0, end - targetLength);
    }
    // Skip if it overlaps an already chosen moment by more than half.
    const overlap = used.some(([s, e]) => Math.min(end, e) - Math.max(start, s) > targetLength * 0.5);
    if (overlap) continue;
    used.push([start, end]);
    moments.push({
      start,
      end,
      score,
      reasons,
      text: seg.text,
    });
  }

  moments.sort((a, b) => b.score - a.score);
  return moments;
}

/**
 * Uniform split fallback when no transcript exists: cut the video into
 * equal chunks of `targetLength`, the last one shorter (remainder).
 * E.g. 100s at 30s -> 30, 30, 30, 10.
 */
export function uniformSplit(duration: number, targetLength: number): Moment[] {
  const moments: Moment[] = [];
  let start = 0;
  let i = 0;
  while (start < duration) {
    const end = Math.min(duration, start + targetLength);
    moments.push({
      start,
      end,
      score: 50,
      reasons: ["equal split (no transcript)"],
      text: "",
    });
    start = end;
    i++;
    if (i > 200) break; // sanity cap
  }
  return moments;
}
