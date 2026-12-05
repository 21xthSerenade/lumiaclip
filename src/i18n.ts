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
  | "menuDoctor"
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
  | "relayOnline"
  | "relayOffline"
  | "relayNotConfigured"
  | "relayThinking"
  | "relayUnreachable"
  | "relaySaved"
  | "relayNoPending"
  | "relayMailboxFailed"
  | "relayResent"
  | "queueTitle"
  | "noChatJob"
  | "previewOpen"
  | "previewAgain"
  | "queueStatus"
  | "parallelWarning"
  | "interfaceNote";

const STRINGS: Record<ProgramLanguage, Record<StringKey, string>> = {
  en: {
    bannerTagline: "Turn long videos into short vertical clips.",
    menuTitle: "What do you want to do?",
    menuClip: "Clip a video",
    menuResults: "View last results",
    menuChat: "Chat with Lumia Agent (fix clips)",
    menuLanguage: "Change Language",
    menuSettings: "Settings",
    menuHelp: "Help",
    menuConnect: "Connect AI Agent (MCP)",
    menuDoctor: "Check setup (doctor)",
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
    chatWelcome: "Chat with Lumia Agent about the last clip job. Type 'help' for what I can do, 'quit' to leave.",
    chatPrompt: "you",
    relayOnline: "Relay online: free prompts go to Hoshilily (about 30-60 seconds per step). Type 'offline' to go back to offline mode.",
    relayOffline: "Relay offline. Back to the built-in offline commands.",
    relayNotConfigured: "Relay is not set up yet. Add relayToken to ~/.config/lumiaclip/config.json (ask Hoshilily for the steps), then type 'online' again.",
    relayThinking: "Hoshilily is thinking…",
    relayUnreachable: "Hoshilily is unreachable (the VM may be restarting). Falling back to offline mode. Your prompt was saved — type 'resend' to try again when the VM is back.",
    relaySaved: "Prompt saved. Type 'resend' to try again later.",
    relayNoPending: "No saved prompt to resend.",
    relayMailboxFailed: "Could not start the relay mailbox on this phone (port busy or no network). Relay stays offline.",
    relayResent: "Resending your saved prompt…",
    queueTitle: "Queue",
    noChatJob: "No clip job yet. Clip a video first, then come back to chat.",
    previewOpen: "Open in video player",
    previewAgain: "Show the preview again",
    queueStatus: "Queue",
    parallelWarning: "Warning: more parallel jobs needs a stronger machine (CPU/RAM) and fast internet for link downloads. On a weak machine it will be slower, not faster.",
    interfaceNote: "Web UI arrives in v0.2.0 (not built yet). Until then the CLI is the way to use LumiaClip.",
  },
  id: {
    bannerTagline: "Ubah video panjang jadi klip vertikal pendek.",
    menuTitle: "Mau apa?",
    menuClip: "Clip video",
    menuResults: "Lihat hasil terakhir",
    menuChat: "Chat dengan Lumia Agent (perbaiki klip)",
    menuLanguage: "Ganti Bahasa",
    menuSettings: "Pengaturan",
    menuHelp: "Bantuan",
    menuConnect: "Hubungkan AI Agent (MCP)",
    menuDoctor: "Periksa setup (doctor)",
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
    chatWelcome: "Chat dengan Lumia Agent soal hasil clip terakhir. Ketik 'bantuan' untuk melihat yang aku bisa, 'keluar' untuk selesai.",
    chatPrompt: "kamu",
    relayOnline: "Relay online: prompt bebas diteruskan ke Hoshilily (sekitar 30-60 detik per langkah). Ketik 'offline' untuk kembali ke mode offline.",
    relayOffline: "Relay offline. Kembali ke perintah offline biasa.",
    relayNotConfigured: "Relay belum diatur. Tambahkan relayToken ke ~/.config/lumiaclip/config.json (tanya Hoshilily caranya), lalu ketik 'online' lagi.",
    relayThinking: "Hoshilily lagi mikir…",
    relayUnreachable: "Hoshilily tidak terjangkau (VM mungkin lagi restart). Kembali ke mode offline. Prompt kamu sudah disimpan — ketik 'resend' untuk coba lagi kalau VM sudah hidup.",
    relaySaved: "Prompt disimpan. Ketik 'resend' untuk coba lagi nanti.",
    relayNoPending: "Tidak ada prompt tersimpan untuk dikirim ulang.",
    relayMailboxFailed: "Mailbox relay tidak bisa jalan di HP ini (port sibuk atau tidak ada jaringan). Relay tetap offline.",
    relayResent: "Mengirim ulang prompt yang tersimpan…",
    queueTitle: "Antrean",
    noChatJob: "Belum ada hasil clip. Clip video dulu, baru balik ke chat.",
    previewOpen: "Buka di pemutar video",
    previewAgain: "Tampilkan preview lagi",
    queueStatus: "Antrean",
    parallelWarning: "Peringatan: klip paralel lebih banyak butuh mesin yang lebih kuat (CPU/RAM) dan internet cepat untuk download link. Di mesin yang lemah malah jadi lebih lambat.",
    interfaceNote: "Web UI hadir di v0.2.0 (belum dibuat). Sampai saat itu CLI adalah cara memakai LumiaClip.",
  },
};

export function t(lang: ProgramLanguage, key: StringKey): string {
  return STRINGS[lang][key];
}
