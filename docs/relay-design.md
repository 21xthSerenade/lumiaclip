# LumiaClip Agent Relay — Design (FASE 1 DIBANGUN, v0.1.12)

**Status:** Fase 1 DIBANGUN dan dirilis sebagai v0.1.12 (2026-12-05).
Desain awal (§4–§5) sudah dikoreksi ke arah yang terbukti jalan:
transport DIBALIK — HP yang jadi host mailbox, VM yang polling.
Lihat "Status implementasi" di bawah.
**Tanggal:** 2026-12-05.
**Bahasa:** dokumen ini Bahasa Indonesia karena buat direview Arief. Kalau disetujui, dokumen implementasi final ditulis Bahasa Inggris ikut konvensi repo.

## Status implementasi — Fase 1 (v0.1.12)

**Yang berubah dari desain awal (koreksi penting, terbukti pas build):**

- **Transport dibalik.** Desain awal (§4): HP POST prompt ke receiver
  di VM. Itu TIDAK BISA: VM tidak punya interface Tailscale (cuma
  loopback + host0), bind IP tailnet VM gagal `EADDRNOTAVAIL`, dan
  request lewat proxy ke VM kosong melompong — nol request pernah
  sampai (bukti: journal receiver kosong). Receiver + systemd service
  sempat dibangun, terbukti tidak terjangkau, lalu DIHAPUS. Yang jalan:
  **HP host mailbox server (in-process di CLI, bind IP Tailscale HP,
  port 8787, token Bearer), VM polling lewat hook `lumia-relay`.**
  HP tidak pernah manggil VM.
- **Tidak ada `relayUrl`.** Karena HP tidak pernah konek ke VM, config
  `relayUrl` itu config mati — ditambahkan dulu lalu DIHAPUS. Yang ada
  cuma `relayToken` di `~/.config/lumiaclip/config.json`.
- **Hook dedupe pakai `(kind, id)`, bukan id saja.** Pesan `result`
  memakai ulang id prompt-nya (protokol v1). Dedupe id saja bikin hook
  tidak pernah bangun buat result, loop macet habis tool call pertama.
- **Dry run tidak boleh makan pesan.** GET `/next` itu destruktif
  (menandai delivered). Dry run sekarang pakai `?peek=1` (lihat saja,
  jangan ambil) supaya dry run tidak menelan pesan asli. Bug ini ketemu
  pas test: dry run makan prompt, poll live sesudahnya sunyi.
- **Ganti preset reset ukuran caption.** `applyCaptionStyle` sekarang
  juga reset `captionSize` ke ukuran preset itu (pop = 64). Sebelumnya
  ukuran lama (44) menang atas preset baru, jadi ganti ke pop hampir
  tidak kelihatan.

**Yang terbukti di VM (simulasi HP, mailbox di loopback):**

- Loop end-to-end: prompt "pakai caption pop" → hook bangunin worker →
  worker kirim tool call `setCaptionStyle` → HP simulasi eksekusi →
  `.ass` clip-01 berubah 44 → 64 (pop beneran kepasang) → worker kirim
  jawaban akhir → HP terima. Total ~90 detik. Exit 0.
- Fallback: mailbox mati → turn `unreachable`, prompt tersimpan di
  `relay-pending.json`, matcher offline tetap jalanin prompt yang sama
  (ganti ke neon, `.ass` terverifikasi).
- Mailbox: GET `/next` kembalikan prompt lalu 404; POST `/reply` + poll
  kembalikan jawaban akhir; token salah → 401.
- `npm run build` bersih; `npm test` hijau (MCP smoke: 1 klip, skor 79).

**Yang masih butuh acceptance di HP (belum terbukti):** chat Lumia
Agent asli di Termux mode online; mailbox HP bind IP Tailscale
(100.125.253.83) dan terjangkau dari VM lewat tunnel proxy; jalur
Tailscale asli end-to-end.

**Jawaban Arief buat §11 (2026-12-05 16:52 WIB):** (1) timeout 120
detik; (2) relay opt-in, default tetap offline; (3) tool pertama =
ganti caption style; (4) prompt gagal disimpan + kirim ulang manual,
tanpa auto-retry di Fase 1.

## 1. Masalah (kata-kata Arief, 2026-12-05)

- LumiaClip di HP (Termux) jalan otonom, tanpa agent. Chat Lumia Agent cuma pencocok perintah offline, bukan AI bebas.
- Nyetir Lumia lewat jaringan/SSH itu "sama aja kayak aku kerjain sendiri" — bukan agent.
- Sambung ke LLM API itu "jilat ludah" — ngelanggar janji free (no paid APIs).
- Maunya: Hoshilily bisa **masuk ke Lumia di terminal, jadi agentnya** — jalanin tools, nyesuain AGENTS + skills, bebas prompt di Lumia Agent.
- Alasan ini serius: VM suka error, apalagi reset server mulu, dan agent tinggal di VM.

## 2. Prinsip (tidak bisa ditawar)

1. **Tetap free.** Tidak ada paid API, tidak ada LLM berbayar, tidak ada API key yang harus dibeli.
2. **Tidak ada model lokal di HP.** HP kentang (Moto G66y) tidak kuat jalanin LLM lokal yang cukup pintar buat ngikutin AGENTS.md/skills.
3. **Otaknya tetap Hoshilily (cloud).** Satu-satunya "otak" yang tersedia tanpa bayar adalah Hoshilily. Relay tidak menciptakan otak baru — relay memindahkan Hoshilily ke dalam terminal Lumia.
4. **Lumia tidak boleh mati kalau VM mati.** Kalau VM lagi reset, Lumia Agent fallback ke matcher offline. Relay bikin Lumia tahan reset, bukan bikin VM tidak pernah reset.
5. **Tidak ada port publik.** Semua lewat Tailscale saja. Tidak ada server yang bisa diakses internet umum.

## 3. Fakta yang dicek sebelum nulis desain ini

- **VM tidak punya SSH server.** `sshd` inactive, tidak ada yang listen di port 22. Jadi HP **tidak bisa** scp/SSH ke VM. (Dicek 2026-12-05.)
- **sshd HP sering mati.** Sudah dua kali SSH ke HP gagal karena sshd mati pas HP tidur. Jadi VM **tidak bisa diandalkan** buat SSH ke HP. Semua yang VM-initiated ke HP itu rapuh.
- **Hooks (runtime) itu nyata dan bisa dipakai.** Hook = script Bash di `~/hooks/scripts/` yang polling kondisi, lalu `wake` buat bangunin worker agent dengan prompt + payload. Poll interval minimal 5 detik. Hook baru mulai disabled, dites pakai `dry_run`, baru `enable`.
- **Tailscale dua arah sudah jalan.** VM `100.72.99.61`, HP `100.125.253.83`. Yang bisa diandalkan: **HP yang memulai koneksi ke VM** (outbound dari HP), bukan sebaliknya.
- **MCP server Lumia itu stdio** (local-only). Tidak bisa diakses lewat jaringan. Relay bukan MCP — relay itu jalur lain.

Kesimpulan dari fakta: **HP harus yang memulai semua komunikasi.** VM tidak bisa narik dari HP, dan HP tidak bisa SSH ke VM (tidak ada sshd). Awalnya desain ini menaruh receiver di VM — **ternyata VM juga tidak bisa menerima koneksi inbound sama sekali** (lihat "Status implementasi"). Jadi yang benar: **HP yang host mailbox, VM yang polling.** Receiver VM dihapus.

## 4. Arsitektur (SESUDAH DIBALIK — v0.1.12)

```
HP (Termux, 100.125.253.83)                VM (hook lumia-relay, poll 10 dtk)
┌──────────────────────────┐               ┌──────────────────────────────────┐
│ Lumia Agent chat         │               │ hook poll GET /next            │
│  - mode online (baru)    │ ◀──────────── │  → wake worker agent (Hoshilily)│
│  - mode offline (lama)   │   VM ambil    │  → worker baca AGENTS/SKILL,   │
│ mailbox server (baru)    │   pesan       │    mikir, POST balasan /        │
│  - bind IP Tailscale HP  │               │    tool call ke <phone>/reply   │
│  - port 8787 + token     │               │                                  │
│ relay client (baru)      │               │                                  │
│  - kirim prompt ke       │               │                                  │
│    mailbox lokal         │               │                                  │
│  - poll balasan lokal    │               │                                  │
│  - eksekusi tool call    │               │                                  │
└──────────────────────────┘               └──────────────────────────────────┘
```

Peran masing-masing:

- **HP = tangan + kotak surat.** Yang mengeksekusi tool (jalanin `lumia` CLI, rebuild clip, ganti caption, dsb) dan yang menampilkan jawaban, plus yang menyimpan pesan buat VM. Semua eksekusi lokal di HP, jadi tidak tergantung sshd HP.
- **VM = otak.** Hoshilily mikir, baca AGENTS.md + SKILL.md, mutusin tool apa yang jalan. Kerjaan berat (render) tetap di VM sesuai aturan render split.
- **Mailbox = kotak surat di HP.** Bukan otak, cuma tempat VM ngambil prompt dan nitip balasan. Kecil, sederhana, hidup selama chat online saja.

## 5. Komponen

### 5.1 Phone: `src/relay.ts` (baru)

- Chat mode online: kalau Arief ketik prompt bebas di Lumia Agent, prompt dikirim ke **mailbox HP sendiri** (bukan ke receiver VM — lihat koreksi di "Status implementasi"), lalu worker VM mengambilnya lewat polling.
- Mailbox server: in-process di CLI selama chat online, bind IP Tailscale HP (auto-detect dari networkInterfaces 100.x, fallback 0.0.0.0), port 8787, auth Bearer token. Endpoint: GET `/health`, GET `/next` (VM ambil pesan; `?peek=1` = lihat saja, jangan tandai delivered), POST `/reply` (VM kirim tool call / jawaban akhir).
- Poll balasan: client poll mailbox lokal tiap ~1 detik sampai balasan/tool-call datang.
- Eksekutor tool call: nerjemahin tool call dari balasan jadi fungsi LumiaClip yang sudah ada (rebuildClip, swapThumbnail, ganti caption style, dsb — yang dipakai chat.ts sekarang). Hasil eksekusi di-POST balik sebagai message berikutnya.
- Timeout + fallback: kalau tidak ada balasan dalam 120 detik (VM mati/reset), chat bilang terus terang ("Hoshilily lagi tidak terjangkau, VM mungkin reset") dan pindah ke matcher offline. Prompt yang belum terkirim disimpan buat dicoba lagi, bukan hilang.
- Config baru di `~/.config/lumiaclip/config.json`: `relayToken` (random, dibuat pas setup, tidak pernah masuk repo). TIDAK ada `relayUrl`: HP tidak pernah konek ke VM, jadi URL itu tidak dibutuhkan (sempat ditambahkan lalu dihapus).

### 5.2 VM: relay receiver — DIBANGUN LALU DIHAPUS (transport dibalik)

Desain awal receiver VM (di bawah) TIDAK JALAN dan sudah dihapus
dari repo: VM tidak bisa menerima koneksi inbound sama sekali.
Yang menggantikannya: **hook `lumia-relay` polling mailbox HP**
(lihat §5.3). Bagian ini disimpan sebagai catatan supaya tidak
ada yang mencoba membangun receiver lagi.

- Satu proses kecil (Node, ~100 baris, **hanya Node built-ins** — tidak nambah runtime dependency, ikut AGENTS.md §3): terima POST `/prompt` (simpan ke `inbox/<id>.json`), layani GET `/reply/<id>` (baca dari `outbox/<id>.json`), terima POST `/result` (hasil eksekusi tool dari HP, simpan ke `inbox/` sebagai message lanjutan).
- Bind **hanya** ke IP Tailscale VM (`100.72.99.61`), port `8787`. Tidak listen di IP publik.
- Auth: header `Authorization: Bearer <relayToken>`. Token dibuat random pas setup, disimpan di HP (config) + VM (`~/lumiaclip-relay/token`, mode 600). Receiver tidak pernah nge-log token.
- Dijalankan sebagai systemd user service (`lumiaclip-relay.service`, `enable` supaya auto-start habis restart). **Harus diverifikasi pas build:** apakah service benar auto-start setelah VM restart/replacement. Kalau tidak, dicatat sebagai batasan, bukan diasumsikan jalan.
- Tidak menyimpan rahasia apa pun di queue. Prompt itu teks biasa. File queue mode 600. Queue dibersihkan setelah balasan diambil.
- **Bukti tidak jalan (2026-12-05 ~17:00 WIB):** VM tidak punya interface Tailscale; bind `100.72.99.61` gagal `EADDRNOTAVAIL`; curl lewat proxy dan socat CONNECT ke `100.72.99.61:8787` kosong setelah ~8 detik; journal receiver NOL request. Service di-stop/disable, unit dihapus, direktori `relay/` dihapus dari repo.

### 5.3 VM: hook `lumia-relay` (baru)

- Script `~/hooks/scripts/lumia-relay.sh`: GET `/next` dari mailbox HP (lewat tunnel proxy buat alamat tailnet, langsung buat localhost), lalu `wake` worker dengan payload pesan itu. Dedupe pakai `(kind, id)` di `~/hooks/state/lumia-relay/seen.txt`; dry run pakai `?peek=1` dan tidak menulis state.
- Poll interval: 10 detik. Ringan (satu curl `--max-time 10`).
- Prompt worker (instruksi yang dibawa wake): baca `~/lumiaclip-relay/README.md` (protokol + lokasi AGENTS.md/SKILL.md repo LumiaClip), baca prompt + state percakapan dari payload, kerjakan satu langkah (mikir, lalu tulis balasan ATAU tool call ke `<phone>/reply`).
- Worker itu stateless per langkah: state percakapan tinggal di mailbox HP, bukan di memori worker. Setiap wake baca ulang state dari payload. Ini yang bikin loop multi-langkah bisa jalan walau worker-nya beda tiap wake.
- Hook mulai disabled, dites `dry_run` dulu, baru `enable` — ikut aturan hooks. Hook aktif (`lumia-relay`, enabled) sejak v0.1.12.

### 5.4 Protokol v1 (JSON, file-based)

- `prompt`: `{id, text, context: {lastJob, version, lang}}` — `context` supaya worker tidak buta (tahu job terakhir, versi LumiaClip, bahasa).
- `tool-call`: `{tool, args}` — tool = nama fungsi LumiaClip yang sudah ada (bukan nama bebas). Daftar tool v1 kecil dulu (lihat Fase 1).
- `result`: `{ok, output}` — hasil eksekusi tool dari HP.
- `final`: `{answer}` — jawaban akhir buat ditampilkan di chat.
- Semua file JSON, satu file per message, nama file = `<id>.json`. Versi protokol ditulis di tiap file (`v: 1`) supaya nanti bisa berubah tanpa merusak yang lama.

## 6. Alur contoh (end-to-end, sesudah dibalik)

Arief di Lumia Agent (HP): "caption-nya benerin, yang lirik itu"

1. Relay client kirim prompt ke mailbox HP sendiri (lokal).
2. Hook (poll 10 dtk) ambil pesan dari mailbox → `wake` worker dengan payload prompt.
3. Worker baca prompt + state (job terakhir = video Alan Walker, transcript source = subtitles) + AGENTS.md/SKILL.md. Mutusin: masalahnya caption clip-06, tool yang perlu = `rebuildClip` dengan caption style yang bener.
4. Worker POST tool call ke mailbox HP (`/reply`).
5. HP poll mailbox lokal, dapat tool call, eksekusi `rebuildClip` lokal, kirim hasilnya sebagai pesan berikutnya.
6. Hook wake lagi → worker lihat hasil OK → POST jawaban akhir ("Udah dibenerin, clip-06 sekarang...").
7. HP tampilkan jawaban di chat.

Latensi jujur: tiap langkah ~30–60 detik (poll hook 10 dtk + worker mikir + poll HP). Ini bukan chat instan — ini agent yang kerja. Langkah yang berat (render) lebih lama, sama kayak sekarang.

## 7. Fallback + tahan reset VM

- **VM mati / hook mati:** HP timeout 120 detik → pesan jujur di chat → mode offline (matcher lama) jalan seperti biasa. Lumia tidak pernah mati total.
- **VM restart di tengah percakapan:** state ada di mailbox HP (in-memory selama chat online) + prompt gagal tersimpan di `~/.config/lumiaclip/relay-pending.json`. Setelah VM hidup lagi, Arief kirim ulang manual (`resend`). (Tidak ada auto-retry di Fase 1 — keputusan Arief.)
- **HP tidur / sshd mati:** tidak masalah, karena semua komunikasi dimulai dari HP. Relay tidak butuh sshd HP sama sekali.
- **Prompt yang belum terkirim:** disimpan di HP, bisa dicoba lagi. Tidak hilang diam-diam.

## 8. Keamanan

- Tailscale-only. Receiver bind IP Tailscale saja. Tidak ada port publik, tidak ada domain, tidak ada TLS publik (Tailscale sudah terenkripsi).
- Token random per instalasi, mode 600, tidak pernah masuk repo/git. Receiver tolak request tanpa token yang benar.
- Tidak ada credential di queue: tidak ada API key (tidak ada), tidak ada claim code, tidak ada password. Prompt = teks biasa.
- Worker hanya boleh jalanin tool LumiaClip yang ada di daftar v1 (allowlist), bukan perintah shell bebas. Ini yang bedain "agent" dari "remote shell".

## 9. Yang TIDAK dilakukan relay ini

- Tidak nambah LLM berbayar / API key. Otaknya Hoshilily yang sudah ada.
- Tidak ada model lokal di HP.
- Tidak mengubah pipeline clip (download → transcribe → analyse → clip tetap sama).
- Tidak rename MCP tools / CLI flags.
- Tidak bikin server publik / dashboard web.
- Tidak menyelesaikan "VM tidak pernah reset" — itu di luar kendali. Relay bikin Lumia tahan reset, bukan menghilangkan reset.

## 10. Fase + kriteria selesai

**Fase 1 — satu tool end-to-end (bukti jalan).**
Bangun receiver + hook + relay client + protokol v1 + fallback. Satu tool dulu (mis. ganti caption style / "make the captions bigger") dari prompt bebas sampai hasil di HP. Kriteria: Arief ketik bebas di Lumia Agent HP, jawabannya datang, tool-nya ke-eksekusi, dan waktu VM dimatiin sengaja, chat fallback ke offline dengan pesan jujur.

**Status Fase 1: DIBANGUN (v0.1.12), kriteria terpenuhi DI VM
(simulated phone).** Loop "pakai caption pop" jalan penuh (lihat
"Status implementasi" di atas): tool call dieksekusi, `.ass` berubah
44 → 64, jawaban akhir diterima. Fallback juga terbukti (mailbox
mati → `unreachable` + prompt tersimpan + matcher offline jalan).
Yang belum: kriteria yang sama di HP asli (chat Termux online,
jalur Tailscale asli) — itu acceptance, bukan build.

**Fase 2 — tool set penuh + kerja berat di VM.**
Semua tool chat yang ada (ganti judul, durasi, thumbnail, momen, export) lewat relay. Kerja berat (render) dieksekusi di VM oleh worker, hasilnya dikirim balik ke HP. Kriteria: satu job clip lengkap bisa dipesan dari chat Lumia Agent HP.

**Fase 3 — polish.**
Timeout yang enak, status "Hoshilily lagi mikir..." di chat, retry otomatis prompt yang gagal, bersih-bersih queue otomatis, dokumentasi (AGENTS.md + SKILL.md + CHANGELOG) sinkron.

## 11. Pertanyaan buat Arief — DIJAWAB (2026-12-05 16:52 WIB)

1. Timeout 120 detik oke, atau mau lebih pendek/panjang? → **120 detik.**
2. Relay default nyala atau opt-in (nyalain manual di chat)? Usulan: opt-in, default tetap offline. → **Opt-in, default offline.**
3. Tool pertama buat Fase 1: ganti caption style, atau yang lain? → **Ganti caption style.**
4. Kalau VM lagi reset dan prompt Arief belum sempat diproses, mau di-retry otomatis pas VM hidup lagi, atau cukup disimpan dan Arief kirim ulang manual? → **Disimpan + kirim ulang manual (`resend`), tanpa auto-retry di Fase 1.**
