// AI agent chat inside the CLI: the user talks in plain language and the
// agent applies corrections to the current/last clip job.
//
// This is a local, offline intent parser (no LLM, no API keys): it matches
// command-style instructions in English and Indonesian. Full free-form
// conversation is what the MCP server is for — connect a real AI agent
// (Claude, Cursor, ...) and it drives the same tools with a real model.
//
// Since v0.1.12 there is a second free-form path: the Agent Relay
// (`src/relay.ts`). When the chat is online, a free prompt is forwarded to
// Hoshilily on the VM, who reasons and sends back a tool call; the phone
// executes it. The relay allowlist is setCaptionStyle only in v1.
//
// Understood instructions (EN / ID):
//   "make the captions bigger/smaller"  / "caption lebih besar/kecil"
//   "use the second-best moment (for clip N)" / "pakai momen terbaik kedua"
//   "make clip N 60 seconds" / "klip 2 jadi 60 detik"
//   "change the title of clip N to ..." / "ganti judul klip 2 jadi ..."
//   "change the description of clip N to ..." / "ganti deskripsi klip 2 jadi ..."
//   "change the tags of clip N to a, b, c" / "ganti tag klip 2 jadi ..."
//   "focus on the left/right person (for clip N)" / "fokus ke orang kiri/kanan"
//   "turn speaker-focus on/off for clip N" / "nyalain/matiin speaker-focus buat klip N"
//   "regenerate the thumbnail (of clip N)" / "buat ulang thumbnail"
//   "show clips" / "lihat klip"
//   "export" / "export semua"  -> confirm all remaining clips
//   "help" / "bantuan"         -> list what the chat understands
//   "quit" / "keluar"          -> leave the chat

import { pickMoments } from "./analyze.js";
import { CAPTION_PRESETS } from "./clip.js";
import { loadFaces } from "./faces.js";
import { loadTranscript, rebuildClip, saveResult, swapThumbnail } from "./pipeline.js";
import type { CaptionStyle, RunResult } from "./types.js";

export interface ChatReply {
  text: string;
  quit?: boolean;
  changed?: boolean;
  /** Show a large frame preview of this clip (handled by the CLI). */
  previewClip?: number;
}

const HELP_EN = [
  "Lumia Agent can fix the last clip job. Try:",
  '  "make the captions bigger" / "make the captions smaller"',
  '  "use highlight captions" / "use classic captions"',
  '  "use thumbnail 2" / "use the other thumbnail"',
  '  "use the second-best moment for clip 2"',
  '  "make clip 2 60 seconds"',
  '  "change the title of clip 1 to My New Title"',
  '  "change the description of clip 1 to ..."',
  '  "change the tags of clip 1 to a, b, c"',
  '  "focus on the left person" / "focus on the right person (for clip 2)"',
  '  "turn speaker-focus off for clip 2" / "turn speaker-focus on for clip 2"',
  '  "regenerate the thumbnail of clip 2"',
  '  "preview clip 1"',
  '  "show clips"',
  '  "export" (confirm all clips)  •  "quit" to leave',
  '  "online" (ask Hoshilily on the VM, free prompt)  •  "offline" to go back',
].join("\n");

const HELP_ID = [
  "Lumia Agent bisa memperbaiki hasil clip terakhir. Coba:",
  '  "caption lebih besar" / "caption lebih kecil"',
  '  "pakai caption highlight" / "pakai caption klasik"',
  '  "pakai thumbnail 2" / "pakai thumbnail satunya"',
  '  "pakai momen terbaik kedua untuk klip 2"',
  '  "klip 2 jadi 60 detik"',
  '  "ganti judul klip 1 jadi Judul Baru"',
  '  "ganti deskripsi klip 1 jadi ..."',
  '  "ganti tag klip 1 jadi a, b, c"',
  '  "fokus ke orang kiri" / "fokus ke orang kanan (untuk klip 2)"',
  '  "matiin speaker-focus buat klip 2" / "nyalain speaker-focus buat klip 2"',
  '  "buat ulang thumbnail klip 2"',
  '  "preview klip 1"',
  '  "lihat klip"',
  '  "export" (konfirmasi semua klip)  •  "keluar" untuk selesai',
  '  "online" (tanya Hoshilily di VM, prompt bebas)  •  "offline" untuk kembali',
].join("\n");

function clipNum(text: string): number | null {
  const m = text.match(/clip\s*(\d+)/i) ?? text.match(/klip\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

/** Switch every clip in the run to a caption preset and re-render.
 * Shared by the offline chat matcher and the relay executor (v0.1.12)
 * so both take the exact same code path. A preset switch also resets
 * the caption size to the preset's own size: otherwise the clip's old
 * explicit size (e.g. highlight's 44) would override the new preset's
 * size (e.g. pop's 64) and the switch would be invisible. */
export async function applyCaptionStyle(result: RunResult, style: CaptionStyle): Promise<void> {
  for (const clip of result.clips) {
    await rebuildClip(result, clip.index, {
      captionStyle: style,
      captionSize: CAPTION_PRESETS[style].fontSize,
    });
  }
  result.captionStyle = style;
  saveResult(result);
}

/** Shift every clip's caption size by `delta` px (clamped 28-64) and
 * re-render. Shared by the offline chat matcher and the relay executor. */
export async function applyCaptionSizeDelta(result: RunResult, delta: number): Promise<void> {
  for (const clip of result.clips) {
    await rebuildClip(result, clip.index, {
      captionSize: Math.min(64, Math.max(28, clip.captionSize + delta)),
    });
  }
  saveResult(result);
}

export async function handleChatMessage(
  raw: string,
  result: RunResult,
  lang: "en" | "id",
): Promise<ChatReply> {
  const text = raw.trim();
  const lower = text.toLowerCase();
  const id = lang === "id";

  if (/^(quit|exit|keluar|done|selesai)\b/.test(lower)) {
    return { text: id ? "Oke, kembali ke menu." : "OK, back to the menu.", quit: true };
  }
  if (/^(help|bantuan|what can you do|apa yang bisa)/.test(lower)) {
    return { text: id ? HELP_ID : HELP_EN };
  }
  if (/^(show clips|lihat klip|list clips?|daftar klip)/.test(lower)) {
    const lines = result.clips.map(
      (c) => `#${c.index} score ${c.score} hook ${c.hookScore ?? "?"} (${c.hookLabel ?? ""}) — ${c.title} (${Math.round(c.duration)}s)${c.exported ? " [exported]" : ""}`,
    );
    return { text: lines.join("\n") };
  }
  if (/^(export|export semua|export all|confirm all)/.test(lower)) {
    return { text: "__EXPORT_ALL__", changed: true };
  }

  // Switch thumbnail: "use thumbnail 2" / "use the other thumbnail".
  // No re-render: just swap which thumbnail file is "the" thumbnail.
  const thumbMatch = lower.match(/thumbnail\s*(\d)|(other|satunya|lainnya)\s+thumbnail|thumbnail\s+(satunya|lainnya|other|kedua)/);
  if (thumbMatch) {
    const n = clipNum(lower) ?? 1;
    const choice = (thumbMatch[1] ? parseInt(thumbMatch[1], 10) : 2) as 1 | 2;
    if (choice !== 1 && choice !== 2) {
      return { text: id ? "Pilih thumbnail 1 atau 2." : "Pick thumbnail 1 or 2." };
    }
    swapThumbnail(result, n, choice);
    return {
      text: id ? `Thumbnail klip ${n} diganti ke pilihan ${choice}.` : `Clip ${n} thumbnail switched to option ${choice}.`,
      changed: true,
    };
  }

  // Caption preset: "use highlight captions" / "use pop captions" / ...
  const styleMatch = lower.match(/caption[s]?\s+(highlight|classic|pop|neon|minimal|klasik|biasa)/) ??
    lower.match(/(highlight|classic|pop|neon|minimal|klasik)\s+caption[s]?/) ??
    lower.match(/gaya caption\s+(highlight|classic|pop|neon|minimal|klasik|biasa)/);
  if (styleMatch) {
    const raw = styleMatch[1];
    const style: CaptionStyle = raw === "klasik" || raw === "biasa" ? "classic" : (raw as CaptionStyle);
    await applyCaptionStyle(result, style);
    return {
      text: id
        ? `Gaya caption diganti ke ${style} dan semua klip di-render ulang.`
        : `Caption style switched to ${style} and all clips re-rendered.`,
      changed: true,
    };
  }

  // Captions bigger / smaller (applies to every clip in the run).
  if (/caption.*(bigger|larger|besar)|caption.*(bigger|lebih besar)/.test(lower) ||
      /captions? (lebih )?besar/.test(lower)) {
    await applyCaptionSizeDelta(result, 8);
    return { text: id ? "Caption diperbesar (+8) dan semua klip di-render ulang." : "Captions made bigger (+8) and all clips re-rendered.", changed: true };
  }
  if (/caption.*(smaller|kecil)|captions? (lebih )?kecil/.test(lower)) {
    await applyCaptionSizeDelta(result, -8);
    return { text: id ? "Caption diperkecil (-8) dan semua klip di-render ulang." : "Captions made smaller (-8) and all clips re-rendered.", changed: true };
  }

  // Use the second-best / next-best moment for a clip.
  if (/second[- ]best|next[- ]best|terbaik kedua|momen (berikutnya|selanjutnya)/.test(lower)) {
    const n = clipNum(lower) ?? 1;
    const clip = result.clips.find((c) => c.index === n);
    if (!clip) return { text: id ? `Klip ${n} tidak ada.` : `Clip ${n} does not exist.` };
    const transcript = loadTranscript(result.outputDir);
    if (!transcript || transcript.segments.length === 0) {
      return { text: id ? "Tidak ada transkrip untuk memilih momen lain." : "No transcript to pick another moment from." };
    }
    transcript.duration = result.duration;
    const candidates = pickMoments(transcript, Math.round(clip.duration), result.clips.length + 3);
    const used = result.clips.filter((c) => c.index !== n).map((c) => [c.start, c.end] as [number, number]);
    const next = candidates.find((m) => !used.some(([s, e]) => Math.min(m.end, e) - Math.max(m.start, s) > 5));
    if (!next) {
      return { text: id ? "Tidak ada momen lain yang cukup bagus." : "No other good moment found." };
    }
    const rebuilt = await rebuildClip(result, n, { moment: next });
    return {
      text: id
        ? `Klip ${n} diganti ke momen ${Math.round(next.start)}s-${Math.round(next.end)}s (skor ${next.score}).`
        : `Clip ${n} switched to the moment at ${Math.round(next.start)}s-${Math.round(next.end)}s (score ${next.score}).`,
      changed: true,
    };
  }

  // Change clip length: "make clip 2 60 seconds" / "klip 2 jadi 60 detik".
  const lenMatch = lower.match(/(?:make )?(?:clip|klip)\s*(\d+)\s*(?:jadi\s*)?(\d+)\s*(?:seconds?|detik|sec|s\b)/);
  if (lenMatch) {
    const n = parseInt(lenMatch[1], 10);
    const len = parseInt(lenMatch[2], 10);
    if (![30, 60, 90].includes(len) && (len < 10 || len > 300)) {
      return { text: id ? "Panjang klip harus 10-300 detik." : "Clip length must be 10-300 seconds." };
    }
    const rebuilt = await rebuildClip(result, n, { length: len });
    return {
      text: id
        ? `Klip ${n} sekarang ${Math.round(rebuilt.duration)} detik.`
        : `Clip ${n} is now ${Math.round(rebuilt.duration)} seconds.`,
      changed: true,
    };
  }

  // Change title: "change the title of clip 1 to X" / "ganti judul klip 1 jadi X".
  const titleMatch = text.match(/(?:change the title of clip|ganti judul klip)\s*(\d+)\s*(?:to|jadi)\s*(.+)/i);
  if (titleMatch) {
    const n = parseInt(titleMatch[1], 10);
    const newTitle = titleMatch[2].trim().replace(/^["']|["']$/g, "");
    if (!newTitle) return { text: id ? "Judul barunya apa?" : "What should the new title be?" };
    const rebuilt = await rebuildClip(result, n, { title: newTitle });
    return {
      text: id ? `Judul klip ${n} diganti jadi "${rebuilt.title}".` : `Clip ${n} title changed to "${rebuilt.title}".`,
      changed: true,
    };
  }

  // Change description: "change the description of clip 1 to X" /
  // "ganti deskripsi klip 1 jadi X".
  const descMatch = text.match(/(?:change the description of clip|ganti deskripsi klip)\s*(\d+)\s*(?:to|jadi)\s*(.+)/i);
  if (descMatch) {
    const n = parseInt(descMatch[1], 10);
    const newDesc = descMatch[2].trim().replace(/^["']|["']$/g, "");
    if (!newDesc) return { text: id ? "Deskripsi barunya apa?" : "What should the new description be?" };
    const rebuilt = await rebuildClip(result, n, { description: newDesc });
    return {
      text: id ? `Deskripsi klip ${n} diganti.` : `Clip ${n} description changed.`,
      changed: true,
    };
  }

  // Change tags: "change the tags of clip 1 to a, b, c" /
  // "ganti tag klip 1 jadi a, b, c" (comma-separated).
  const tagsMatch = text.match(/(?:change the tags? of clip|ganti tag klip)\s*(\d+)\s*(?:to|jadi)\s*(.+)/i);
  if (tagsMatch) {
    const n = parseInt(tagsMatch[1], 10);
    const tags = tagsMatch[2].split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12);
    if (tags.length === 0) return { text: id ? "Tag barunya apa?" : "What should the new tags be?" };
    await rebuildClip(result, n, { tags });
    return {
      text: id ? `Tag klip ${n} diganti jadi: ${tags.join(", ")}.` : `Clip ${n} tags changed to: ${tags.join(", ")}.`,
      changed: true,
    };
  }

  // Focus on one person: "focus on the left/right person (for clip N)" /
  // "fokus ke orang kiri/kanan (untuk klip N)". Left/right is resolved
  // from the cached faces (avgX): the left-most track is "left".
  const focusMatch = lower.match(/(?:focus on the|fokus ke orang)\s*(left|right|kiri|kanan)/);
  if (focusMatch) {
    const n = clipNum(lower) ?? 1;
    const side = focusMatch[1] === "left" || focusMatch[1] === "kiri" ? "left" : "right";
    const faces = loadFaces(result.outputDir, result.localFile);
    if (!faces || faces.tracks.length < 2) {
      return {
        text: id
          ? "Tidak ada 2 orang di video ini, jadi tidak bisa pilih kiri/kanan."
          : "There are not 2 people in this video, so left/right cannot be picked.",
      };
    }
    const sorted = [...faces.tracks].sort((a, b) => a.avgX - b.avgX);
    const track = side === "left" ? sorted[0] : sorted[sorted.length - 1];
    await rebuildClip(result, n, { speakerFocus: true, focusTrack: track.id });
    return {
      text: id
        ? `Klip ${n} sekarang fokus ke orang ${side === "left" ? "kiri" : "kanan"}.`
        : `Clip ${n} now focuses on the ${side} person.`,
      changed: true,
    };
  }

  // Speaker-focus on/off for one clip: "turn speaker-focus off for clip N" /
  // "nyalain/matiin speaker-focus buat klip N".
  const sfMatch = lower.match(/(?:turn speaker-focus|speaker-focus)\s*(on|off)|(nyalain|matiin)\s+speaker-focus/);
  if (sfMatch) {
    const n = clipNum(lower) ?? 1;
    const on = sfMatch[1] === "on" || sfMatch[2] === "nyalain";
    await rebuildClip(result, n, { speakerFocus: on });
    return {
      text: id
        ? `Speaker-focus klip ${n} ${on ? "dinyalakan (crop ngikutin yang ngomong)" : "dimatikan (crop tengah biasa)"}.`
        : `Speaker-focus for clip ${n} turned ${on ? "on (the crop follows the speaker)" : "off (static center-crop)"}.`,
      changed: true,
    };
  }

  // Preview a clip: "preview clip 2" / "preview klip 2".
  const previewMatch = lower.match(/(?:preview|tampilkan|lihat)\s*(?:clip|klip)\s*(\d+)/);
  if (previewMatch) {
    const n = parseInt(previewMatch[1], 10);
    const clip = result.clips.find((c) => c.index === n);
    if (!clip) return { text: id ? `Klip ${n} tidak ada.` : `Clip ${n} does not exist.` };
    return { text: "", previewClip: n };
  }

  // Regenerate thumbnail.
  if (/regenerate.*thumbnail|buat ulang thumbnail|thumbnail (baru|lagi)/.test(lower)) {
    const n = clipNum(lower) ?? 1;
    const rebuilt = await rebuildClip(result, n, {});
    return {
      text: id ? `Thumbnail klip ${n} dibuat ulang.` : `Thumbnail for clip ${n} regenerated.`,
      changed: true,
    };
  }

  return {
    text: id
      ? "Maaf, aku belum mengerti itu. Ketik \"bantuan\" untuk melihat yang aku bisa lakukan."
      : "Sorry, I did not understand that. Type \"help\" to see what I can do.",
  };
}
