// UI strings. Program default language is English; Indonesian is available
// from the "Change Language" menu item. Content languages (transcription,
// captions, titles) are English + Indonesian, default English.

import type { ProgramLanguage } from "./types.js";

export type StringKey =
  | "bannerTagline"
  | "menuTitle"
  | "menuClip"
  | "menuResults"
  | "menuChat"
  | "menuLanguage"
  | "menuSettings"
  | "menuHelp"
  | "menuConnect"
  | "menuExit"
  | "promptChoice"
  | "promptSource"
  | "promptPlatform"
  | "promptMode"
  | "promptContentLang"
  | "summaryTitle"
  | "working"
  | "done"
  | "clipsFound"
  | "noResults"
  | "goodbye"
  | "invalidChoice"
  | "pressEnter"
  | "helpText"
  | "connectTitle"
  | "settingsTitle"
  | "previewTitle"
  | "confirmClip"
  | "confirmAll"
  | "exportedTo"
  | "rejectedClip"
  | "chatWelcome"
  | "chatPrompt"
  | "queueTitle"
  | "noChatJob";

const STRINGS: Record<ProgramLanguage, Record<StringKey, string>> = {
  en: {
    bannerTagline: "Turn long videos into short vertical clips.",
    menuTitle: "What do you want to do?",
    menuClip: "Clip a video",
    menuResults: "View last results",
    menuChat: "Chat with Agent (fix clips)",
    menuLanguage: "Change Language",
    menuSettings: "Settings",
    menuHelp: "Help",
    menuConnect: "Connect AI Agent (MCP)",
    menuExit: "Exit",
    promptChoice: "Choose an option",
    promptSource: "Video file path (drag & drop) or social media link",
    promptPlatform: "Target platform",
    promptMode: "Clip mode",
    promptContentLang: "Content language",
    summaryTitle: "Summary — check before running",
    working: "Working",
    done: "Done",
    clipsFound: "clips produced",
    noResults: "No results yet. Clip a video first.",
    goodbye: "Goodbye!",
    invalidChoice: "Invalid choice, please try again.",
    pressEnter: "Press Enter to go back",
    helpText: [
      "LumiaClip turns a long video into short vertical clips (9:16) for",
      "TikTok, YouTube Shorts and Instagram Reels.",
      "",
      "1. Pick 'Clip a video', give a file path or a link (YouTube,",
      "   Twitch, Kick, other streaming sites).",
      "2. Pick the target platform first, then the clip length",
      "   (30s, 60s, or AUTO and the AI decides how many clips).",
      "3. LumiaClip transcribes the video locally with Whisper, finds",
      "   the best moments, cuts the clips, burns in captions, and",
      "   writes a title, description, SEO tags and a thumbnail.",
      "",
      "If a link cannot be downloaded, LumiaClip tells you exactly",
      "what failed and asks for the video file instead. Nothing is",
      "uploaded anywhere; everything runs on your own machine.",
      "",
      "Direct mode: lumia clip <path-or-url> --platform tiktok --mode auto",
      "MCP: pick 'Connect AI Agent' in the menu for the config.",
    ].join("\n"),
    connectTitle: "Connect an AI agent (MCP)",
    settingsTitle: "Settings (saved, used as defaults)",
    previewTitle: "Preview — confirm each clip before export",
    confirmClip: "Keep this clip?",
    confirmAll: "Keep all clips?",
    exportedTo: "Exported to",
    rejectedClip: "Rejected, kept in staging",
    chatWelcome: "Chat with the agent about the last clip job. Type 'help' for what I can do, 'quit' to leave.",
    chatPrompt: "you",
    queueTitle: "Queue",
    noChatJob: "No clip job yet. Clip a video first, then come back to chat.",
  },
  id: {
    bannerTagline: "Ubah video panjang jadi klip vertikal pendek.",
    menuTitle: "Mau apa?",
    menuClip: "Clip video",
    menuResults: "Lihat hasil terakhir",
    menuChat: "Chat dengan Agent (perbaiki klip)",
    menuLanguage: "Ganti Bahasa",
    menuSettings: "Pengaturan",
    menuHelp: "Bantuan",
    menuConnect: "Hubungkan AI Agent (MCP)",
    menuExit: "Keluar",
    promptChoice: "Pilih opsi",
    promptSource: "Path file video (drag & drop) atau link media sosial",
    promptPlatform: "Platform tujuan",
    promptMode: "Mode klip",
    promptContentLang: "Bahasa konten",
    summaryTitle: "Ringkasan, cek sebelum jalan",
    working: "Sedang bekerja",
    done: "Selesai",
    clipsFound: "klip dihasilkan",
    noResults: "Belum ada hasil. Clip video dulu.",
    goodbye: "Sampai jumpa!",
    invalidChoice: "Pilihan tidak valid, coba lagi.",
    pressEnter: "Tekan Enter untuk kembali",
    helpText: [
      "LumiaClip mengubah video panjang menjadi klip vertikal pendek",
      "(9:16) untuk TikTok, YouTube Shorts dan Instagram Reels.",
      "",
      "1. Pilih 'Clip video', beri path file atau link (YouTube,",
      "   Twitch, Kick, situs streaming lain).",
      "2. Pilih platform tujuan dulu, lalu panjang klip",
      "   (30 detik, 60 detik, atau OTOMATIS dan AI yang memutuskan",
      "   berapa klip yang dihasilkan).",
      "3. LumiaClip mentranskrip video secara lokal dengan Whisper,",
      "   mencari momen terbaik, memotong klip, membakar caption,",
      "   lalu menulis judul, deskripsi, tag SEO dan thumbnail.",
      "",
      "Kalau link tidak bisa diunduh, LumiaClip memberi tahu persis",
      "apa yang gagal dan meminta file videonya. Tidak ada yang",
      "diunggah ke mana pun; semua jalan di komputermu sendiri.",
      "",
      "Mode langsung: lumia clip <path-atau-url> --platform tiktok --mode auto",
      "MCP: pilih 'Hubungkan AI Agent' di menu untuk konfigurasinya.",
    ].join("\n"),
    connectTitle: "Hubungkan AI agent (MCP)",
    settingsTitle: "Pengaturan (disimpan, dipakai sebagai default)",
    previewTitle: "Preview — konfirmasi tiap klip sebelum export",
    confirmClip: "Simpan klip ini?",
    confirmAll: "Simpan semua klip?",
    exportedTo: "Diekspor ke",
    rejectedClip: "Ditolak, tetap di staging",
    chatWelcome: "Chat dengan agent soal hasil clip terakhir. Ketik 'bantuan' untuk melihat yang aku bisa, 'keluar' untuk selesai.",
    chatPrompt: "kamu",
    queueTitle: "Antrean",
    noChatJob: "Belum ada hasil clip. Clip video dulu, baru balik ke chat.",
  },
};

export function t(lang: ProgramLanguage, key: StringKey): string {
  return STRINGS[lang][key];
}
