# Desain Speaker-Focus (Face Tracking) — LumiaClip v0.1.16

> Dibangun jadi v0.1.16 (commit v0.1.16, tag v0.1.16). Keputusan di §9
> dibuat Arief (2026-12-05 20:55–20:59 WIB). Desain ini yang aslinya
> ditulis sebelum bangun; yang berubah saat bangun dicatat di §10.

## 1. Tujuannya

Di video 2 orang (podcast, interview, ngobrol), crop 9:16-nya ngikutin
orang yang lagi ngomong. Pas A ngomong, frame fokus ke A; pas B jawab,
frame geser halus ke B. Kayak potongan podcast yang pindah-pindah kamera.

## 2. Yang sekarang (sebelum v0.1.16)

- Crop 9:16 statis (tengah terus), nggak peduli siapa yang ngomong.
- AGENTS.md §2 masih melarang face-tracking reframe (aturan v0.1.0).
  Aturan ini DICABUT di v0.1.16, di commit yang sama.
- OpenCV (cv2 5.1.0) udah ada di HP ayy lewat uv, dan udah dideteksi
  di v0.1.15 (doctor ngelaporin ada / nggak).

## 3. Cara kerjanya (4 langkah)

### 3.1 Deteksi + lacak muka (sekali per video)

- OpenCV (cv2) lewat python yang sama (uv), jalan sebagai subprocess
  (sama kayak faster-whisper — nggak ada native binding).
- **YuNet** (bukan Haar — lihat §10): detektor DNN kecil (~230 KB
  ONNX, `face_detection_yunet_2023mar.onnx`), didownload sekali dari
  OpenCV Zoo ke cache dir, lalu dipakai terus. Sampel 2 frame/detik.
  Output: track muka (id, x, y, w, h per waktu).
- Disimpan di `faces.json` di folder project (cache, jadi render ulang
  nggak deteksi lagi).
- Kalau nggak ada muka → fallback ke crop tengah (yang sekarang),
  dan dibilangin ke user.

### 3.2 Tau siapa yang ngomong (cocokin suara ke muka)

- Dari transkrip (word timestamps): potong jadi giliran bicara (turn)
  berdasarkan jeda + pergantian.
- Buat tiap turn, ukur gerakan mulut tiap muka (beda frame di area
  mulut, 32x16). Muka yang mulutnya paling gerak = yang ngomong.
- Jujur: ini nggak 100%. Pendengar yang ketawa / angguk bisa kepilih
  salah. Makanya ada override (§3.5) + confidence.
- v0.1.16: 2 orang aja (podcast paling umum). Kalau mukanya lebih
  dari 2, fokus ke 2 yang paling gede / tengah. Kalau 1 orang, crop
  nempel ke muka itu (bonus: video 1 orang juga jadi lebih bagus).

### 3.3 Jalur crop (gerak halus)

- Crop 9:16 (lebar dihitung dari video sumber) posisi x-nya gerak
  ngikutin muka yang ngomong; y tetap (tengah vertikal muka, dijaga
  biar caption nggak ketutup).
- Gerakannya dihalusin (low-pass + transisi 0,3–0,5 detik pas ganti
  orang) biar nggak loncat-loncat / bikin pusing.
- ffmpeg `crop` pakai expression waktu (`t`), jadi tetap 1x render,
  nggak ada biaya render tambahan.
- Disimpan per clip (`cropPath`) bareng moment-nya.

### 3.4 Render

- `buildClip` pakai crop expression itu (bukan crop statis). Caption +
  safe zone tetap (caption di lower-middle band, nggak ketutup muka).
- Kalau face detection gagal / nggak ada muka → crop tengah biasa +
  notifikasi.

### 3.5 Override (kalau mesin salah pilih)

- Chat: "fokus ke orang kiri" / "fokus ke orang kanan" / "nyalain
  speaker-focus buat klip N" / "matiin speaker-focus".
- Kalau confidence rendah, clip ditandain biar ayy cek dulu.

## 4. Integrasi ke pipeline

- Stage baru `faces` (deteksi muka, sekali per video, cache) — jalan
  habis transcribe, sebelum analyse; matching-nya di analyse.
- Setting: speaker-focus default NYALA (Arief, 2026-12-05 20:55 WIB:
  "hal wajib di dunia clipper"), dan ada toggle on/off di Settings
  (Arief, 2026-12-05 20:57 WIB) — jadi ayy bisa matiin kapan aja
  tanpa ubah kode. Arief nggak perlu jalanin apa-apa — begitu nyala,
  pipeline otomatis deteksi muka + cocokin speaker + gerakin crop di
  setiap clip. Yang manual cuma override kalau salah pilih, atau
  matiin per job / di Settings kalau lagi nggak butuh. Kalau
  videonya nggak ada muka (misal music video), otomatis balik ke crop
  tengah, jadi nggak ganggu.
- MCP: param `speakerFocus` di `cut_clips` / `clip_video`
  (**default true**, karena fiturnya default nyala).
- CLI: flag `--speaker-focus on|off` di direct mode.
- File: baru `src/faces.ts` (+ `python/faces.py`), ubah
  `src/analyze.ts`, `src/clip.ts`, `src/pipeline.ts`, `src/config.ts`,
  `src/chat.ts`, `src/mcp.ts`, AGENTS.md (§2, §8), SKILL.md, README,
  CHANGELOG.

## 5. Performa (HP)

- YuNet 2 fps: video 60 detik (~120 frame) kira-kira 7 detik di VM
  (diukur 2026-12-05). Video 5 menit kira-kira 35–60 detik. Oke.
- Render: sama kayak sekarang (1x ffmpeg).
- Yang nambah waktu cuma deteksi muka (sekali per video).

## 6. Testing

- Video 2 orang beneran (Wikimedia Commons, CC: Tammy + Michele
  hstack, 60 detik) di VM: 2 track kedeteksi, crop ngikutin speaker,
  muka di tengah frame clip (x=366 dari 720). Lihat CHANGELOG [0.1.16].
- Acceptance di HP ayy (nonton clip-nya): video 2 orang beneran,
  cek crop ngikutin speaker.

## 7. Risiko / batas jujur

- Cocokin suara-ke-muka bisa salah (ketawa, angguk). Ada override +
  confidence.
- YuNet bisa miss muka miring / gelap / ketutup. Lebih akurat dari
  Haar, tapi tetap bukan sempurna.
- 3+ orang: v0.1.16 cuma 2. Lebih dari itu → fokus 2 teratas atau
  fallback.
- Butuh video test 2 orang beneran; video sintetis nggak bisa ngetes
  ini.

## 8. Rilis (v0.1.16)

- v0.1.16 itu rilis multi-fitur pertama (aturan baru Arief 2026-12-05
  21:01 WIB: banyak fitur per rilis, satu-satu boros token). Selain
  speaker-focus, v0.1.16 juga bawa: override deskripsi/tag,
  perbaikan resume, dan 3 perbaikan kecil doctor/transkrip.
  AGENTS.md §2 dicabut di commit yang sama. CHANGELOG [0.1.16].

## 9. Pertanyaan buat ayy (diputuskan sebelum bangun)

1. Default mati (opt-in) — DIJAWAB Arief (2026-12-05 20:55 WIB):
   default NYALA, "hal wajib di dunia clipper". Tools yang ngurus
   sendiri, ayy nggak jalanin apa-apa. Tambahan (2026-12-05 20:57 WIB):
   masukin toggle on/off-nya ke Settings.
2. v0.1.16 cuma 2 orang — DIJAWAB (Arief: "terserah ayy aja",
   2026-12-05 20:59 WIB): iya, 2 orang dulu (rekomendasi).
3. Cocokin otomatis (gerakan mulut) + override manual — DIJAWAB
   (sama): iya (rekomendasi).
4. Haar dulu (cepat, tanpa download) — DIJAWAB (sama): iya,
   DNN nanti (rekomendasi). **TAPI saat bangun ternyata Haar nggak
   bisa dipakai (lihat §10).**

## 10. Yang berubah saat bangun (catatan jujur)

- **Haar → YuNet.** Desain awal bilang Haar cascade dulu, tapi
  `cv2.CascadeClassifier` nggak ada di opencv 5.x pip build
  (headless maupun biasa) — modul `objdetect` dicabut. Jadi
  detektornya YuNet (`cv2.FaceDetectorYN`), model ONNX ~230 KB dari
  OpenCV Zoo, didownload sekali ke cache dir (pola yang sama kayak
  model Whisper). YuNet lebih akurat dari Haar, dan tetap cepat di CPU.
  Keputusan ini diambil saat bangun karena Haar memang nggak jalan;
  bukan karena mau nambah fitur.
- **Crop filter pakai named options.** `crop=w=405:h=720:x='...':y=0`,
  bukan `crop=405:720:x='...':0` — ffmpeg nolak bentuk positional
  setelah `x=` ("No option name near '0'"). Expression-nya tetap
  single-quoted (komanya aman di dalam quote).
- **Override deskripsi/tag bisa hilang pas rebuild.** `rebuildClip`
  render ulang clip dari nol, jadi override yang diset rebuild
  sebelumnya kehapus sama rebuild berikutnya. Diperbaiki di v0.1.16:
  override disimpan di ClipAsset (`titleOverride` /
  `descriptionOverride` / `tagsOverride`) dan dibawa terus pas rebuild.
- **MCP default `speakerFocus` = true** (bukan false seperti di
  draf awal) — konsisten sama default fitur yang nyala.
