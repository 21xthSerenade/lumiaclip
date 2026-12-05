// Subtitle-first captions: use subtitles that already exist with the
// video before falling back to Whisper, and real song lyrics from the
// internet for music videos. Priority order (Arief, 2026-12-05):
//   1. Subtitles that already exist: YouTube captions (yt-dlp, manual
//      first, then auto-generated), embedded subtitle streams in a local
//      file (ffmpeg), or a sidecar .srt/.vtt/.ass/.lrc next to the video.
//   2. Internet: real song lyrics from lrclib (free API, no key),
//      aligned to the video by matching Whisper's timing anchors.
//   3. Whisper (local transcription), as before.
// Subtitle sources give LINE timings only, so word timings are synthesized
// by even distribution across each cue (same approach as the whisper.cpp
// converter in transcribe.ts); karaoke word highlighting therefore steps
// evenly instead of following real word timings — documented in AGENTS.md
// §8.1. Never fake a transcript: every source that yields nothing falls
// through to the next one, and the caller is told which source won.

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { isMusicVideo } from "./analyze.js";
import { venvBin } from "./config.js";
import { transcribe, type TranscriberBackend } from "./transcribe.js";
import type { Transcript, TranscriptSegment, TranscriptWord } from "./types.js";
import { commandExists, isNonSpeech, runCmd } from "./util.js";

/** One synced lyric line from lrclib: start time in the studio track. */
export interface LyricLine {
  start: number;
  text: string;
}

/** Split cue text into words spread evenly across [start, end] by
 * character length (same approach as the whisper.cpp converter). */
function wordsForCue(text: string, start: number, end: number): TranscriptWord[] {
  const words = text.split(/\s+/).map((w) => w.trim()).filter(Boolean);
  if (words.length === 0 || end <= start) return [];
  const totalChars = words.reduce((n, w) => n + w.length, 0) || 1;
  const out: TranscriptWord[] = [];
  let cursor = start;
  for (const w of words) {
    const span = ((end - start) * w.length) / totalChars;
    out.push({ word: w, start: cursor, end: cursor + span });
    cursor += span;
  }
  return out;
}

/** Turn one subtitle cue into a segment. Bracketed markers ("[Music]",
 * "[Applause]") are stripped from the text; a cue that is only markers
 * (or empty) is dropped — music must never become a caption. */
function cueToSegment(start: number, end: number, rawText: string): TranscriptSegment | null {
  const clean = rawText
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\{[^}]*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || end <= start) return null;
  const words = wordsForCue(clean, start, end);
  if (words.length === 0) return null;
  return { start, end, text: clean, words };
}

/** "HH:MM:SS,mmm --> HH:MM:SS,mmm" (comma or dot separator). */
const SRT_TS = /(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/;

/** Parse SubRip (.srt). Index lines are optional; a block without a
 * timestamp line is skipped. */
export function parseSrt(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const blocks = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const tsIdx = lines.findIndex((l) => SRT_TS.test(l));
    if (tsIdx < 0) continue;
    const m = SRT_TS.exec(lines[tsIdx])!;
    const start = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    const end = Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    const seg = cueToSegment(start, end, lines.slice(tsIdx + 1).join(" "));
    if (seg) segments.push(seg);
  }
  segments.sort((a, b) => a.start - b.start);
  return segments;
}

/** Parse a WebVTT timestamp: "HH:MM:SS.mmm" or "MM:SS.mmm". */
function parseVttTime(s: string): number {
  const parts = s.replace(",", ".").split(":");
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  return Number(parts[0]) * 60 + Number(parts[1]);
}

const VTT_TS = /((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)/;

/** Parse WebVTT (.vtt). Skips the WEBVTT header and NOTE/STYLE/REGION
 * blocks; cue identifiers (a line before the timestamp) are ignored. */
export function parseVtt(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (
      line === "" ||
      line.startsWith("WEBVTT") ||
      line.startsWith("NOTE") ||
      line === "STYLE" ||
      line === "REGION"
    ) {
      i++;
      continue;
    }
    const m = VTT_TS.exec(line);
    if (!m) {
      i++;
      continue;
    }
    const start = parseVttTime(m[1]);
    const end = parseVttTime(m[2]);
    const textLines: string[] = [];
    i++;
    while (i < lines.length && lines[i].trim() !== "") {
      textLines.push(lines[i].trim());
      i++;
    }
    const seg = cueToSegment(start, end, textLines.join(" "));
    if (seg) segments.push(seg);
  }
  segments.sort((a, b) => a.start - b.start);
  return segments;
}

/** Parse LRC (.lrc): "[mm:ss.xx] text" lines. A line ends where the next
 * line starts (last line +4 s). Metadata tags ([ti:], [ar:], [offset:]...)
 * are not timestamps and are skipped. */
export function parseLrc(text: string): TranscriptSegment[] {
  const raw: Array<{ start: number; text: string }> = [];
  const tagRe = /^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = tagRe.exec(line.trim());
    if (!m) continue;
    raw.push({ start: Number(m[1]) * 60 + Number(m[2]), text: m[3] ?? "" });
  }
  raw.sort((a, b) => a.start - b.start);
  const segments: TranscriptSegment[] = [];
  for (let i = 0; i < raw.length; i++) {
    const end = i + 1 < raw.length ? raw[i + 1].start : raw[i].start + 4;
    const seg = cueToSegment(raw[i].start, end, raw[i].text);
    if (seg) segments.push(seg);
  }
  return segments;
}

/** Split a string on commas into at most maxParts parts (the last part
 * keeps its commas) — needed for ASS Dialogue lines, whose Text field
 * may contain commas. */
function splitLimited(s: string, maxParts: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (ch === "," && out.length < maxParts - 1) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/** Parse SubStation Alpha (.ass) Dialogue lines from the [Events]
 * section. Start/End are "H:MM:SS.cc". {\...} overrides and \N breaks
 * are stripped. */
export function parseAss(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let inEvents = false;
  let format: string[] = [];
  const timeRe = /^(\d+):(\d+):(\d+)[.,](\d+)$/;
  const parseAssTime = (s: string): number | null => {
    const m = timeRe.exec(s.trim());
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 100;
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "[Events]") {
      inEvents = true;
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      inEvents = false;
      continue;
    }
    if (!inEvents) continue;
    if (line.startsWith("Format:")) {
      format = line.slice("Format:".length).split(",").map((s) => s.trim());
      continue;
    }
    if (!line.startsWith("Dialogue:")) continue;
    const fields = format.length > 0 ? format : ["Layer", "Start", "End", "Style", "Name", "MarginL", "MarginR", "MarginV", "Effect", "Text"];
    const parts = splitLimited(line.slice("Dialogue:".length), fields.length);
    const startIdx = fields.indexOf("Start");
    const endIdx = fields.indexOf("End");
    const textIdx = fields.indexOf("Text");
    if (startIdx < 0 || endIdx < 0 || textIdx < 0) continue;
    const start = parseAssTime(parts[startIdx] ?? "");
    const end = parseAssTime(parts[endIdx] ?? "");
    if (start === null || end === null) continue;
    const cueText = (parts[textIdx] ?? "").replace(/\\N/g, " ").replace(/\\n/g, " ");
    const seg = cueToSegment(start, end, cueText);
    if (seg) segments.push(seg);
  }
  segments.sort((a, b) => a.start - b.start);
  return segments;
}

/** Parse a subtitle file by extension. Unknown extensions yield []. */
export function segmentsFromSubFile(path: string): TranscriptSegment[] {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  switch (extname(path).toLowerCase()) {
    case ".srt":
      return parseSrt(raw);
    case ".vtt":
      return parseVtt(raw);
    case ".lrc":
      return parseLrc(raw);
    case ".ass":
      return parseAss(raw);
    default:
      return [];
  }
}

/** True when at least one segment carries real words. */
function hasRealWords(segments: TranscriptSegment[]): boolean {
  return segments.some((s) => s.words.length > 0);
}

async function findYtDlp(): Promise<string | null> {
  for (const c of [venvBin("yt-dlp"), "yt-dlp"]) {
    if (c.includes("/")) {
      if (existsSync(c)) return c;
    } else if (await commandExists(c)) {
      return c;
    }
  }
  return null;
}

/**
 * Download a video's YouTube subtitles with yt-dlp (manual first, then
 * auto-generated, each to its own file so they never overwrite each
 * other). Returns the paths that actually exist. A yt-dlp failure
 * (rate limit, blocked) yields {} — the caller falls through to the
 * next source. No --no-check-certificates here: the VM TLS limit is
 * documented in AGENTS.md §14.1 and must not be worked around in the
 * product; on a normal network this just works.
 */
export async function fetchYouTubeSubs(
  url: string,
  lang: string,
  workDir: string,
): Promise<{ manual?: string; auto?: string }> {
  const ytdlp = await findYtDlp();
  if (!ytdlp) return {};
  const out: { manual?: string; auto?: string } = {};
  for (const kind of ["manual", "auto"] as const) {
    const base = join(workDir, kind === "manual" ? "subs-manual" : "subs-auto");
    try {
      await runCmd(
        ytdlp,
        [
          kind === "manual" ? "--write-subs" : "--write-auto-subs",
          "--sub-langs",
          lang,
          "--sub-format",
          "srt",
          "--skip-download",
          "-o",
          `${base}.%(ext)s`,
          url,
        ],
        { timeoutMs: 120000 },
      );
    } catch {
      continue;
    }
    for (const cand of [`${base}.${lang}.srt`, `${base}.srt`]) {
      if (existsSync(cand)) {
        out[kind] = cand;
        break;
      }
    }
  }
  return out;
}

/**
 * Extract embedded subtitle streams from a local file with ffmpeg
 * (each stream converted to .srt). Bitmap subtitles (e.g. PGS) cannot
 * convert and are skipped. Returns the paths that were produced.
 */
export async function extractEmbeddedSubs(file: string, workDir: string): Promise<string[]> {
  let probe: string;
  try {
    probe = await runCmd(
      "ffprobe",
      ["-v", "error", "-select_streams", "s", "-show_entries", "stream=index", "-of", "json", file],
      { timeoutMs: 60000 },
    );
  } catch {
    return [];
  }
  let streams: Array<{ index: number }> = [];
  try {
    streams = (JSON.parse(probe).streams ?? []) as Array<{ index: number }>;
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const s of streams) {
    const target = join(workDir, `embedded-${s.index}.srt`);
    try {
      await runCmd(
        "ffmpeg",
        ["-y", "-v", "error", "-i", file, "-map", `0:${s.index}`, "-c:s", "srt", target],
        { timeoutMs: 120000 },
      );
      if (existsSync(target)) out.push(target);
    } catch {
      // This stream could not be extracted; try the next one.
    }
  }
  return out;
}

/**
 * Sidecar subtitle files next to a video: same basename (plus optional
 * .en/.id language suffix) with .srt/.vtt/.ass/.lrc. SRT first — the
 * most common and easiest to parse.
 */
export function findSidecarSubs(file: string): string[] {
  const dir = dirname(file);
  const base = basename(file).replace(/\.[^.]+$/, "");
  const found: string[] = [];
  for (const ext of ["srt", "vtt", "ass", "lrc"]) {
    for (const cand of [
      join(dir, `${base}.${ext}`),
      join(dir, `${base}.en.${ext}`),
      join(dir, `${base}.id.${ext}`),
    ]) {
      if (existsSync(cand) && !found.includes(cand)) found.push(cand);
    }
  }
  return found;
}

/** Parse lrclib synced-lyrics text ("[mm:ss.xx] line") into timed lines.
 * Empty lines and bracket-only lines ("[Instrumental]") are dropped. */
export function parseSyncedLyrics(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const tagRe = /^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = tagRe.exec(line.trim());
    if (!m) continue;
    const lyric = (m[3] ?? "").trim();
    if (!lyric || /^\[.*\]$/.test(lyric)) continue;
    lines.push({ start: Number(m[1]) * 60 + Number(m[2]), text: lyric });
  }
  lines.sort((a, b) => a.start - b.start);
  return lines;
}

/**
 * Fetch real song lyrics from lrclib (free API, no key). Picks the first
 * result that has synced lyrics and is not instrumental. Returns null
 * on any failure — the caller falls through to Whisper.
 */
export async function fetchLyricsLrclib(
  artist: string,
  title: string,
): Promise<{ artist: string; title: string; lines: LyricLine[] } | null> {
  const url = `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`;
  let res: Response;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    try {
      res = await fetch(url, {
        headers: { "User-Agent": "LumiaClip/0.1.11 (https://github.com/21xthSerenade/lumiaclip)" },
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  for (const r of data) {
    const rec = r as { syncedLyrics?: unknown; instrumental?: unknown; trackName?: unknown; artistName?: unknown };
    if (rec.instrumental === true) continue;
    if (typeof rec.syncedLyrics !== "string" || !rec.syncedLyrics.trim()) continue;
    const lines = parseSyncedLyrics(rec.syncedLyrics);
    if (lines.length === 0) continue;
    return {
      artist: typeof rec.artistName === "string" ? rec.artistName : artist,
      title: typeof rec.trackName === "string" ? rec.trackName : title,
      lines,
    };
  }
  return null;
}

/** Words that carry no lyric identity (articles, prepositions, pronouns,
 * auxiliaries, Whisper fillers). A match made only of these is not a
 * match: on the Alan Walker video the only >=2-word overlaps between
 * Whisper's garble and the real lyrics were "in"+"the" and "the"+"to",
 * pointing at four mutually inconsistent offsets. */
const STOPWORDS = new Set(
  "the a an and or of to in on for with is are was were be been it this that you your we our they he she his her its as at by from not no so do does did will would can could should have has had i me my we're gonna i'm im dont don't cant can't".split(
    " ",
  ),
);

/** Content words of a text: lowercased, punctuation stripped, stopwords out. */
function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w !== "" && !STOPWORDS.has(w));
}

/**
 * Align lrclib synced lyrics to a video using Whisper's timing anchors:
 * each Whisper speech segment is fuzzy-matched to a lyric line (shared
 * content words >= 2, or >= 50% of the segment's content words); each
 * good match votes an offset (whisper.start - lyric.start). The offset is
 * the median vote, and the shifted lyric lines become the transcript
 * (words evenly distributed per line). Returns null when there are fewer
 * than 2 good matches, or when the votes disagree by more than 5 s —
 * a coincidental match must never produce confidently-wrong captions.
 * Studio synced timestamps are NOT trusted blindly: a live version or a
 * mashup runs on a different timeline, so the offset is always computed
 * from the Whisper anchors.
 */
export function alignLyricsToTranscript(
  lyricLines: LyricLine[],
  whisper: Transcript,
): TranscriptSegment[] | null {
  const speech = whisper.segments.filter((s) => !isNonSpeech(s.text));
  if (speech.length === 0 || lyricLines.length === 0) return null;
  const offsets: number[] = [];
  for (const seg of speech) {
    const segWords = new Set(contentWords(seg.text));
    if (segWords.size === 0) continue;
    let best: { shared: number; start: number } | null = null;
    for (const line of lyricLines) {
      const lineWords = new Set(contentWords(line.text));
      let shared = 0;
      for (const w of segWords) if (lineWords.has(w)) shared++;
      const frac = shared / segWords.size;
      if (shared >= 2 || frac >= 0.5) {
        if (!best || shared > best.shared) best = { shared, start: line.start };
      }
    }
    if (best) offsets.push(seg.start - best.start);
  }
  if (offsets.length < 2) return null;
  const sorted = [...offsets].sort((a, b) => a - b);
  if (sorted[sorted.length - 1] - sorted[0] > 5) return null;
  const offset = sorted[Math.floor(sorted.length / 2)];
  const segments: TranscriptSegment[] = [];
  for (let i = 0; i < lyricLines.length; i++) {
    const line = lyricLines[i];
    const start = line.start + offset;
    const end = i + 1 < lyricLines.length ? lyricLines[i + 1].start + offset : start + 4;
    if (end <= start) continue;
    const words = wordsForCue(line.text, start, end);
    if (words.length === 0) continue;
    segments.push({ start, end, text: line.text, words });
  }
  return segments.length > 0 ? segments : null;
}

/**
 * Split a "Artist - Title (Live ...)" video title into artist + song.
 * Parenthetical/bracketed tags are stripped. Live mashups ("On My Way &
 * Live Fast") keep the full title; the lrclib lookup retries the part
 * before " & " / " / " / " feat. " when the full title finds nothing.
 * Returns null when the title has no " - " separator.
 */
export function parseVideoTitle(title: string | undefined): { artist: string; title: string } | null {
  if (!title) return null;
  const dash = title.indexOf(" - ");
  if (dash <= 0) return null;
  const artist = title.slice(0, dash).trim();
  let song = title
    .slice(dash + 3)
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!artist || !song) return null;
  return { artist, title: song };
}

/** Title variants to try against lrclib, most specific first. */
function lyricsTitleCandidates(title: string): string[] {
  const out: string[] = [title];
  for (const sep of [" & ", " / ", " feat. ", " feat ", " ft. ", " ft "]) {
    const idx = title.toLowerCase().indexOf(sep);
    if (idx > 0) {
      const first = title.slice(0, idx).trim();
      if (first && !out.includes(first)) out.push(first);
    }
  }
  return out;
}

export interface ObtainTranscriptOpts {
  file: string;
  sourceType: "file" | "url";
  source: string;
  videoTitle?: string;
  language: string;
  workDir: string;
  duration: number;
  onProgress?: (pct: number) => void;
}

export interface ObtainTranscriptResult {
  transcript: Transcript;
  fallbackReason?: string;
  /** Whisper backend used, or null when no Whisper ran. */
  backend: TranscriberBackend | null;
  /** Human-readable note for the run warnings, e.g. which subtitle source won. */
  note?: string;
  /** True when the Whisper transcript says this video is music
   * (spoken words under 10% of the duration). Undefined when Whisper
   * never ran (a subtitle source won first) — the caller then falls
   * back to checking the obtained transcript itself. */
  isMusic?: boolean;
}

/**
 * Obtain a transcript in subtitle-first order: existing subtitles, then
 * (music videos only) real lyrics from lrclib aligned to Whisper timing,
 * then Whisper. Never throws for a missing source — each miss falls
 * through to the next step, and the final Whisper failure is reported
 * as a fallback reason like before.
 */
export async function obtainTranscript(opts: ObtainTranscriptOpts): Promise<ObtainTranscriptResult> {
  const lang = opts.language === "auto" ? "en" : opts.language;

  // 1. Subtitles that already exist with the video.
  if (opts.sourceType === "url") {
    const subs = await fetchYouTubeSubs(opts.source, lang, opts.workDir);
    for (const [kind, path] of [
      ["manual", subs.manual],
      ["auto", subs.auto],
    ] as const) {
      if (!path) continue;
      const segments = segmentsFromSubFile(path);
      if (hasRealWords(segments)) {
        return {
          transcript: {
            language: lang,
            segments,
            fromWhisper: false,
            duration: opts.duration,
            source: "subtitles",
            sourceDetail: `youtube-${kind}-${lang}`,
          },
          backend: null,
          note: `Captions from YouTube subtitles (${lang}, ${kind === "manual" ? "uploaded by the creator" : "auto-generated"}).`,
        };
      }
    }
  } else {
    for (const path of await extractEmbeddedSubs(opts.file, opts.workDir)) {
      const segments = segmentsFromSubFile(path);
      if (hasRealWords(segments)) {
        return {
          transcript: {
            language: lang,
            segments,
            fromWhisper: false,
            duration: opts.duration,
            source: "subtitles",
            sourceDetail: `embedded: ${basename(path)}`,
          },
          backend: null,
          note: `Captions from embedded subtitles (${basename(path)}).`,
        };
      }
    }
    for (const path of findSidecarSubs(opts.file)) {
      const segments = segmentsFromSubFile(path);
      if (hasRealWords(segments)) {
        return {
          transcript: {
            language: lang,
            segments,
            fromWhisper: false,
            duration: opts.duration,
            source: "subtitles",
            sourceDetail: `sidecar: ${basename(path)}`,
          },
          backend: null,
          note: `Captions from subtitle file next to the video (${basename(path)}).`,
        };
      }
    }
  }

  // 2. Whisper.
  const { transcript, fallbackReason, backend } = await transcribe(opts.file, opts.workDir, {
    language: opts.language,
    model: "tiny",
    mediaDuration: opts.duration,
    onProgress: opts.onProgress,
  });
  transcript.duration = opts.duration;
  if (fallbackReason || !transcript.fromWhisper) {
    return { transcript, fallbackReason, backend, isMusic: false };
  }
  const music = isMusicVideo(transcript, opts.duration);

  // 3. Music videos: real lyrics from the internet, aligned to Whisper timing.
  if (music) {
    const parsed = parseVideoTitle(opts.videoTitle);
    if (parsed) {
      for (const candidate of lyricsTitleCandidates(parsed.title)) {
        const lyrics = await fetchLyricsLrclib(parsed.artist, candidate);
        if (!lyrics) continue;
        const aligned = alignLyricsToTranscript(lyrics.lines, transcript);
        if (!aligned) continue;
        return {
          transcript: {
            language: lang,
            segments: aligned,
            fromWhisper: false,
            duration: opts.duration,
            source: "lyrics",
            sourceDetail: `lrclib: ${lyrics.artist} - ${lyrics.title}`,
          },
          backend,
          note: `Lyrics from lrclib (${lyrics.artist} - ${lyrics.title}), aligned to Whisper timing.`,
          isMusic: true,
        };
      }
    }
  }
  return { transcript, fallbackReason, backend, isMusic: music };
}
