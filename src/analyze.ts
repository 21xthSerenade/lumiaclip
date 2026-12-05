// Moment scoring: rank transcript segments for clip-worthiness, then merge
// them into candidate clips of the requested length. No paid models — the
// score is a transparent heuristic over the transcript text.

import type { Moment, Transcript, TranscriptSegment } from "./types.js";
import { isNonSpeech } from "./util.js";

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

const QUESTION_WORDS_EN = ["why", "what", "how", "who", "when", "where", "which"];
const QUESTION_WORDS_ID = ["kenapa", "mengapa", "apa", "bagaimana", "siapa", "kapan", "dimana", "di mana"];

function countMatches(text: string, words: string[]): number {
  const lower = text.toLowerCase();
  let n = 0;
  for (const w of words) if (lower.includes(w)) n++;
  return n;
}

/**
 * HOOK SCORE (0-100): how strong the clip's FIRST 3 SECONDS are — that is
 * what decides whether a viewer stays or scrolls. Scored from the words
 * spoken in the first 3 seconds of the moment:
 *   +15 first word is a question word (why/what/how/...)
 *   +10 a question is asked in the first 3s
 *   +10 a hook word appears in the first 3s
 *   +10 the first sentence is short and punchy (<= 8 words)
 *   +5  a number appears (concrete, specific)
 *   -15 no words at all in the first 3s (silence / music-only opening)
 * Label: >= 75 Strong, >= 55 Good, otherwise Weak.
 */
export function scoreHook(transcript: Transcript, momentStart: number, lang: string): { score: number; label: string } {
  const windowEnd = momentStart + 3;
  const words: string[] = [];
  for (const seg of transcript.segments) {
    for (const w of seg.words) {
      if (w.start >= momentStart && w.start < windowEnd) words.push(w.word.trim());
    }
  }
  if (words.length === 0) {
    // No word timings in the first 3s: fall back to segment text overlap.
    for (const seg of transcript.segments) {
      if (seg.end > momentStart && seg.start < windowEnd) {
        words.push(...seg.text.split(/\s+/).filter(Boolean));
      }
    }
  }
  if (words.length === 0) return { score: 35, label: "Weak" };
  const text = words.join(" ");
  const lower = text.toLowerCase();
  const first = words[0].toLowerCase().replace(/[^a-z]/g, "");
  const qWords = lang.startsWith("id") ? QUESTION_WORDS_ID : QUESTION_WORDS_EN;
  const hookWords = lang.startsWith("id") ? HOOK_WORDS_ID : HOOK_WORDS_EN;
  let score = 50;
  if (qWords.includes(first)) score += 15;
  if (text.includes("?")) score += 10;
  if (countMatches(text, hookWords) > 0) score += 10;
  const firstSentence = text.split(/[.!?]/)[0] ?? text;
  if (firstSentence.split(/\s+/).filter(Boolean).length <= 8) score += 10;
  if (/\d/.test(text)) score += 5;
  score = Math.max(0, Math.min(100, score));
  return { score, label: score >= 75 ? "Strong" : score >= 55 ? "Good" : "Weak" };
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
 * Minimum segment score to become a moment. Plain spoken content scores
 * around 40, so 35 keeps real dialogue and drops music/silence markers
 * (which score around 15-25). Lowering this is what lets sparse-dialogue
 * videos (a film, a song) yield moments at all; the count itself is
 * capped only by `maxClips` (0 = no cap).
 */
const MIN_MOMENT_SCORE = 35;

/**
 * Pick the best moments from a transcript and merge them into clips.
 * `targetLength` is the desired clip length in seconds; `maxClips` caps
 * output (0 = no cap). Moments are non-overlapping and ranked by score.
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
    .filter((s) => s.score >= MIN_MOMENT_SCORE)
    .sort((a, b) => b.score - a.score);

  const moments: Moment[] = [];
  const used: Array<[number, number]> = [];

  for (const { seg, score, reasons } of scored) {
    if (maxClips > 0 && moments.length >= maxClips) break;
    // Expand the segment into a clip window of targetLength, centred on it.
    const mid = (seg.start + seg.end) / 2;
    let start = Math.max(0, mid - targetLength / 2);
    let end = start + targetLength;
    if (end > transcript.duration && transcript.duration > 0) {
      end = transcript.duration;
      start = Math.max(0, end - targetLength);
    }
    // NO OVERLAPPING MOMENTS: in auto mode, two clips must never come from
    // the same moment. Any overlap with an already chosen moment rejects
    // the candidate outright (no partial-overlap allowance).
    const overlap = used.some(([s, e]) => Math.min(end, e) - Math.max(start, s) > 0);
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
 * Music-video exception: a video is "music" when spoken words cover less
 * than this share of its duration. A song with one lyric passage (e.g.
 * 9 s of lyrics in a 310 s video = 3%) is music; a film with sparse
 * dialogue (e.g. ~104 s in 888 s = 12%) is not. Music videos are split
 * evenly into music clips instead of hunting for speech moments, because
 * a single lyric blip would otherwise collapse the whole video into
 * one clip.
 */
export const MUSIC_SPEECH_COVERAGE_MAX = 0.1;

/** True when the transcript's spoken words cover under MUSIC_SPEECH_COVERAGE_MAX of the video. Non-speech markers ("[MUSIC]") do not count as speech. */
export function isMusicVideo(transcript: Transcript, duration: number): boolean {
  if (!transcript.fromWhisper || duration <= 0 || transcript.segments.length === 0) return false;
  let speech = 0;
  for (const seg of transcript.segments) {
    if (isNonSpeech(seg.text)) continue;
    speech += Math.max(0, seg.end - seg.start);
  }
  return speech / duration < MUSIC_SPEECH_COVERAGE_MAX;
}

/**
 * Uniform split fallback when no transcript exists: cut the video into
 * equal chunks of `targetLength`, the last one shorter (remainder).
 * E.g. 100s at 30s -> 30, 30, 30, 10.
 */
export function uniformSplit(duration: number, targetLength: number, reason = "equal split (no transcript)"): Moment[] {
  const moments: Moment[] = [];
  let start = 0;
  let i = 0;
  while (start < duration) {
    const end = Math.min(duration, start + targetLength);
    moments.push({
      start,
      end,
      score: 50,
      reasons: [reason],
      text: "",
    });
    start = end;
    i++;
    if (i > 200) break; // sanity cap
  }
  return moments;
}
