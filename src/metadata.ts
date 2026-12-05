// Title, description and SEO tag generation from transcript text.
// Template + keyword based: no paid LLM, fully offline and deterministic.

import { slugify } from "./util.js";

const STOP_EN = new Set(
  "the a an and or of to in on for with is are was were be been it this that you your we our they he she his her its as at by from not no so do does did will would can could should have has had i me my me".split(" "),
);
const STOP_ID = new Set(
  "yang dan di ke dari untuk dengan adalah ini itu kamu saya kita mereka dia yang ada tidak juga sudah akan bisa pada dalam oleh sebagai atau tapi kalau jika".split(" "),
);

function keywords(text: string, lang: string, limit = 6): string[] {
  const stop = lang.startsWith("id") ? STOP_ID : STOP_EN;
  const counts = new Map<string, number>();
  for (const raw of text.toLowerCase().replace(/[^a-zà-ÿ0-9\s]/g, " ").split(/\s+/)) {
    const w = raw.trim();
    if (w.length < 3 || stop.has(w)) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([w]) => w);
}

function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const m = clean.match(/^[^.?!]{10,120}[.?!]/);
  return m ? m[0].trim() : clean.slice(0, 120).trim();
}

/** Build a title from the clip's transcript text. Non-speech markers are stripped first: a text that is only "[MUSIC]" etc. falls back instead of becoming a "[MUSIC] [MUSIC]..." title. */
export function makeTitle(text: string, lang: string, fallback: string): string {
  const speech = text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  const sentence = firstSentence(speech);
  if (!sentence) return fallback;
  // Prefer a question or a strong statement as the title.
  let title = sentence.replace(/[.!?]+$/, "").replace(/[,;:]+$/, "");
  if (title.length > 80) {
    const kws = keywords(text, lang, 3);
    title = kws.length ? titleCase(kws.join(" ")) : title.slice(0, 77) + "...";
  } else {
    title = title.charAt(0).toUpperCase() + title.slice(1);
  }
  return title;
}

/** Build a short description. */
export function makeDescription(text: string, title: string, lang: string): string {
  const sentence = firstSentence(text);
  const id = lang.startsWith("id");
  const body = sentence || title;
  const tail = id
    ? "Dipotong otomatis dengan LumiaClip. Tonton video lengkapnya di channel ini."
    : "Clipped automatically with LumiaClip. Watch the full video on this channel.";
  return `${body}\n\n${tail}`;
}

/** Build SEO tags: keywords + generic clip tags. */
export function makeTags(text: string, lang: string, platform: string): string[] {
  const kws = keywords(text, lang, 8);
  const generic =
    platform === "shorts"
      ? ["shorts", "shortvideo"]
      : platform === "reels"
        ? ["reels", "instagramreels"]
        : ["tiktok", "fyp", "viral"];
  const tags = [...new Set([...kws, ...generic])].map((t) => slugify(t)).filter(Boolean);
  return tags.slice(0, 12);
}
