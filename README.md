# LivestockHealth Scan

Aplikasi web responsif dan PWA untuk deteksi dini **penyakit luar (fisik)** pada
ternak sapi, kambing, dan ayam dari satu foto. Hasil AI dilengkapi rekomendasi
medis dan herbal, riwayat pemeriksaan, konsultasi dokter hewan berbayar,
e-sertifikat yang divalidasi dokter, peta wabah terverifikasi, serta dashboard
admin.

Tampilan dapat dipasang di layar utama Android/iOS sebagai PWA. Repositori ini
tidak berisi proyek Android Studio atau Xcode; aplikasi tetap berjalan di
peramban dan memakai API yang sama.

## Isi folder

| Folder | Isi |
|---|---|
| `frontend/` | Halaman HTML/CSS/JS, manifest PWA, dan service worker |
| `backend/` | Server Node.js (Express + SQLite/Turso): akun, OTP, kuota, pesanan, riwayat, sertifikat, konsultasi, laporan, dan admin |
| `ai-service/` | Layanan Python (Flask) untuk inferensi foto dan pendapat kedua Gemini |
| `tests/` | Skrip uji otomatis API |

Alur utama: browser/PWA → backend → layanan AI. Pembayaran diteruskan ke
Midtrans Snap, dan notifikasi pembayaran diverifikasi tanda tangannya.

## Cara menjalankan

```powershell
python main.py
```

Perintah itu menyalakan layanan AI dan backend, lalu membuka aplikasi di
peramban. Port dan batas pemakaian diatur di `config.py`.

Uji API:

```powershell
node tests/uji-api.mjs
```

Uji membutuhkan layanan AI aktif di `http://127.0.0.1:5000` dan backend di
`http://127.0.0.1:3000`. Hasil terakhir: **127 pemeriksaan lulus**.

### Docker lokal

```powershell
Copy-Item .env.example .env
docker build -t livestockhealth .
docker run -p 3000:3000 -v livestockhealth-data:/data -e DATA_DIR=/data --env-file .env livestockhealth
```

Satu container menjalankan backend, layanan AI, dan frontend. Pada Docker lokal,
database SQLite, berkas STR, serta secret JWT disimpan di volume `/data`.

### Vercel

Deploy memakai Vercel Container Runtime dari `Dockerfile.vercel` di akar proyek.
Database memakai Turso dari Vercel Marketplace karena Vercel tidak menyediakan
disk persisten. Berkas STR disimpan di tabel database, bukan di disk container.

Environment variable wajib: `PORT=3000`, `DATA_DIR=/tmp/data`, `BASE_URL`,
`JWT_SECRET`, `TURSO_DATABASE_URL`, dan `TURSO_AUTH_TOKEN`. OTP dikirim lewat
Resend (`RESEND_API_KEY`) atau SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASS`) dengan `EMAIL_FROM` sebagai pengirim. `OTP_DEMO=1` hanya menjadi
cadangan saat email belum dikonfigurasi. Kunci Midtrans Sandbox dan Gemini
diisi lewat dashboard Vercel, bukan di repository. Langkah lengkap ada di
`docs/Panduan_Deploy.md`.

## Kesesuaian dengan SRS

Seluruh 40 kebutuhan fungsional pada SRS sudah memiliki alur di aplikasi:

| Kode | Fitur |
|---|---|
| RF-01 | Registrasi akun dengan verifikasi OTP |
| RF-02 | Login dan pengarahan dashboard sesuai peran |
| RF-03 | Profil peternakan: lokasi, nomor HP, jenis, dan jumlah ternak |
| RF-04 | Registrasi dokter dan verifikasi berkas STR oleh admin |
| RF-05 | Pilihan spesies sapi, kambing, atau ayam |
| RF-06 | Ambil/unggah foto dengan validasi format, ukuran, dan isi gambar |
| RF-07 | Validasi data scan, hak akses, dan kuota/token |
| RF-08 | Pra-pemrosesan gambar dan penilaian kualitas foto |
| RF-09 | Pemilihan model AI sesuai spesies |
| RF-10 | Ekstraksi dan evaluasi fitur visual |
| RF-11 | Klasifikasi penyakit berdasarkan pola |
| RF-12 | Nama penyakit dan confidence score dalam persen |
| RF-13 | Peringatan dan saran konsultasi saat keyakinan rendah |
| RF-14 | Rekomendasi medis |
| RF-15 | Rekomendasi jamu/herbal |
| RF-16 | Penyimpanan hasil ke riwayat medis |
| RF-17 | Hasil diagnosis tersedia untuk peternak |
| RF-18 | Lihat riwayat dan catatan medis |
| RF-19 | Peta wabah dari laporan yang sudah diverifikasi admin |
| RF-20 | Tarif dan persyaratan e-sertifikat |
| RF-21 | Pengajuan e-sertifikat dengan data hewan |
| RF-22 | Permintaan validasi e-sertifikat ke dokter hewan |
| RF-23 | Penerbitan kode e-sertifikat setelah validasi |
| RF-24 | Pengiriman laporan wabah oleh peternak |
| RF-25 | Verifikasi laporan wabah oleh admin |
| RF-26 | Kuota gratis 3x scan per akun |
| RF-27 | Halaman pembelian token saat kuota habis |
| RF-28 | Rincian biaya layanan dan total pembayaran |
| RF-29 | Penerusan pembayaran ke Midtrans Snap |
| RF-30 | Pencatatan transaksi dan pembaruan kuota |
| RF-31 | Daftar dokter terverifikasi beserta biaya konsultasi |
| RF-32 | Permintaan konsultasi dengan memilih dokter |
| RF-33 | Dokter meninjau kasus dan membalas |
| RF-34 | Penyimpanan balasan, catatan medis, dan status selesai |
| RF-35 | Pengajuan dokter dengan dokumen STR |
| RF-36 | Admin memeriksa data dan dokumen dokter |
| RF-37 | Perubahan status verifikasi dokter |
| RF-38 | Admin melihat dan mengubah data pengguna |
| RF-39 | Admin mengelola data penyakit dan tarif |
| RF-40 | Laporan transaksi, statistik, dan log aktivitas |

Catatan kesesuaian: SRS menyebut aplikasi Android/iOS. Implementasi ini adalah
web responsif yang dapat dipasang sebagai PWA, bukan aplikasi native. Fitur dan
API yang sama dipakai di peramban desktop dan ponsel.

## Model AI

Model dilatih dari 10.156 foto ternak dari empat sumber dataset, memakai
EfficientNet-Lite0 (terlatih ImageNet) sebagai pengekstrak ciri dan classifier
softmax yang dilatih dari dataset ternak.

| Spesies | Akurasi uji | Rincian per kelas |
|---|---|---|
| Kambing | 91,6% | Sehat 89,1% · Gangguan Kulit (Scabies/Orf) 93,7% |
| Ayam | 78,0% | Coccidiosis 85,1% · Sehat 76,8% · Salmonellosis 73,0% · Tetelo 72,4% |
| Sapi | 69,8% | PMK 81,8% · Sehat 54,9% · LSD 80,0% |

Angka tersebut berasal dari foto uji yang tidak dipakai saat pelatihan. Recall
LSD dinaikkan ke 80%; konsekuensinya sebagian foto sapi sehat ikut tertandai LSD.
Untuk skrining, false negative LSD dianggap lebih berisiko.

Kelas yang dikenali: sapi (Sehat, LSD, PMK), kambing (Sehat, Gangguan Kulit),
ayam (Sehat, Coccidiosis, Tetelo, Salmonellosis).

### Pendapat kedua Gemini

Klasifikasi utama tetap berasal dari model latihan. Gemini Flash hanya memberi
pendapat kedua dan penjelasan bahasa sehari-hari. Pendapat kedua dibatasi sekitar
4 detik; bila lambat, kuota habis, atau internet mati, hasil utama tetap tampil
tanpa pesan error. Kunci disimpan di `ai-service/.gemini-key` dan tidak
di-commit. Statusnya dapat dilihat di `/health`.

## Pembayaran Midtrans

Pembelian token, biaya konsultasi, dan biaya e-sertifikat memakai Midtrans Snap.
QRIS, VA, dan e-wallet tampil di jendela Midtrans. Kuota atau layanan baru aktif
setelah status transaksi dicek ke Midtrans atau notifikasi bertanda tangan valid
diterima. Sandbox memakai uang uji, bukan uang nyata.

Isi `backend/data/.midtrans`:

```
MIDTRANS_SERVER_KEY=Mid-server-...
MIDTRANS_CLIENT_KEY=Mid-client-...
MIDTRANS_SIGNATURE_KEY=Mid-server-...
MIDTRANS_MODE=sandbox
```

`MIDTRANS_SIGNATURE_KEY` diisi Signature Secret Key. Untuk produksi, akun harus
disetujui Midtrans, key produksi dipakai, dan `MIDTRANS_MODE=production` diisi
secara eksplisit. Tanpa key, aplikasi memakai mode simulasi yang ditandai jelas;
mode simulasi tidak dipakai saat Midtrans aktif. Kredensial tidak boleh
di-commit. Key yang pernah terekspos sebaiknya dirotasi.

Webhook: `POST /api/pembayaran/midtrans/notifikasi`. Isi `BASE_URL` bila alamat
publik berbeda dari alamat lokal.

## OTP

Registrasi memakai OTP 6 angka yang berlaku 10 menit. OTP dikirim ke alamat
email yang didaftarkan melalui Resend atau SMTP. Bila email belum dikonfigurasi
dan `OTP_DEMO=1`, kode demo dikembalikan sebagai `otp_demo` agar alur lokal bisa
diuji. Begitu email dikonfigurasi, kode demo tidak lagi ditampilkan.

Konfigurasi Resend memakai `EMAIL_FROM` dan `RESEND_API_KEY`. Konfigurasi SMTP
memakai `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, dan
`SMTP_PASS`. Untuk Gmail, `SMTP_PASS` harus berupa App Password. Jangan commit
kredensial email.

## E-Sertifikat

Hasil scan biasa adalah lembar hasil AI. E-Sertifikat adalah layanan terpisah:

1. Peternak memilih hasil scan dan mengisi data hewan.
2. Sistem membuat tagihan sesuai tarif e-sertifikat.
3. Setelah dibayar, pengajuan masuk antrean dokter hewan.
4. Dokter menyetujui atau menolak dengan catatan.
5. Kode `LHS-...` hanya terbit setelah disetujui dan dapat diverifikasi publik.

Sertifikat lama yang sudah punya kode tetap bisa dibuka. Scan baru tidak lagi
otomatis mendapat kode sertifikat.

## Konsultasi

Peternak memilih dokter terverifikasi, melihat biaya, mengirim topik, lalu
membayar. Setelah pembayaran masuk, dokter dapat membalas. Balasan dan catatan
medis tersimpan; setelah konsultasi ditutup, percakapan tidak bisa ditambah.

## Peran akun

| Peran | Menu utama |
|---|---|
| Peternak | Scan, riwayat, peta wabah, konsultasi, e-sertifikat, lapor wabah, token, profil |
| Dokter | Konsultasi, validasi e-sertifikat, jadwal, riwayat jawaban, rekap aktivitas, profil/STR |
| Admin | Dashboard, pengguna, verifikasi dokter, verifikasi laporan, master penyakit, tarif, transaksi, log |

## Akun demo

| Peran | Email | Kata sandi |
|---|---|---|
| Admin | admin@livestockhealth.id | admin123 |
| Dokter | dokter@livestockhealth.id | dokter123 |

Akun demo dibuat saat basis data kosong dan ditandai sebagai demo di aplikasi.
Ganti kata sandinya sebelum dipakai di luar pengujian lokal.

## Endpoint utama

| Endpoint | Fungsi |
|---|---|
| POST /api/register | Daftar akun dan membuat OTP |
| POST /api/register/verifikasi | Verifikasi OTP dan mengaktifkan akun |
| POST /api/register/kirim-ulang | Kirim ulang OTP |
| POST /api/login | Masuk dan membuat sesi |
| POST /api/logout | Keluar dan mencabut token |
| GET /api/me | Data akun aktif |
| POST /api/scan | Validasi, cek kuota, analisis AI, simpan hasil |
| GET /api/riwayat | Riwayat pemeriksaan pengguna |
| GET /api/riwayat/:id | Rincian pemeriksaan |
| GET/PUT /api/profil | Profil, nomor HP, dan titik lokasi |
| GET /api/laporan | Laporan milik pengguna |
| POST /api/laporan | Kirim laporan wabah |
| GET /api/peta/sebaran | Titik dan rekap laporan terverifikasi |
| GET /api/wabah/sekitar | Peringatan wabah di sekitar profil |
| GET /api/sertifikat/biaya | Tarif dan syarat e-sertifikat |
| POST /api/sertifikat | Ajukan e-sertifikat dan buat tagihan |
| GET /api/sertifikat/saya | Pengajuan dan sertifikat pengguna |
| GET /api/sertifikat/antrean | Antrean validasi dokter |
| POST /api/sertifikat/:id/validasi | Setujui atau tolak pengajuan |
| GET /api/sertifikat/:kode | Verifikasi publik |
| POST /api/dokter/daftar | Ajukan akun dokter dengan STR |
| GET /api/dokter/tersedia | Daftar dokter dan biaya |
| PUT /api/dokter/jadwal | Atur jadwal praktik |
| GET /api/konsultasi | Daftar konsultasi sesuai peran |
| POST /api/konsultasi | Ajukan konsultasi dan tagihan |
| GET /api/konsultasi/:id | Rincian percakapan |
| POST /api/konsultasi/:id/pesan | Kirim balasan |
| POST /api/konsultasi/:id/selesai | Tutup konsultasi |
| GET /api/token/paket | Paket token dan tarif |
| POST /api/token/tukar | Tukar kode token |
| GET /api/token/transaksi | Riwayat transaksi pengguna |
| POST /api/pembayaran | Buat pesanan token/konsultasi/sertifikat |
| GET /api/pembayaran/config | Status gateway |
| GET /api/pembayaran/:kode | Rincian pesanan |
| POST /api/pembayaran/:kode/cek | Cek status pembayaran |
| POST /api/pembayaran/:kode/bayar | Konfirmasi mode simulasi |
| POST /api/pembayaran/midtrans/notifikasi | Webhook Midtrans |
| GET /api/admin/ringkasan | Statistik dashboard |
| GET /api/admin/pengguna | Melihat pengguna |
| PUT /api/admin/pengguna/:id | Mengubah pengguna |
| GET /api/admin/laporan | Laporan wabah |
| POST /api/admin/laporan/:id/verifikasi | Validasi/tolak laporan |
| GET/POST /api/admin/penyakit | Melihat/menambah data master penyakit |
| PUT/DELETE /api/admin/penyakit/:id | Mengubah/menghapus data master penyakit |
| GET /api/admin/tarif | Tarif layanan |
| PUT /api/admin/tarif/:kunci | Mengubah tarif layanan |
| GET /api/admin/transaksi | Transaksi dan pendapatan |
| GET /api/admin/log | Log aktivitas |
| GET /api/admin/sertifikat | Daftar sertifikat untuk admin |
| GET /health | Status layanan AI dan Gemini |
| POST /predict | Inferensi foto |

## Catatan keamanan dan perilaku

- Kata sandi disimpan sebagai hash.
- Sesi memakai cookie httpOnly + SameSite=Lax; logout mencabut token aktif.
- Rahasia JWT dibuat otomatis di `backend/data/.jwt-secret`.
- Registrasi dan login dibatasi 10 percobaan per 10 menit per IP.
- Foto diperiksa dari isi (magic bytes), bukan hanya nama/MIME.
- Pemindaian gagal tidak mengurangi kuota.
- Keyakinan rendah berwarna hijau dengan peringatan; keyakinan tinggi berwarna
  merah karena indikasi makin kuat. Hasil "Sehat" selalu hijau.
- Peta hanya menampilkan laporan yang sudah diverifikasi admin.
- Laporan tanpa titik lokasi tetap masuk rekap wilayah.
- Dokter demo dan akun demo diberi label demo; bukan layanan medis sungguhan.
- Warna, ikon, dan navigasi mengikuti peran pengguna.

## Tautan

- Video presentasi YouTube: https://youtu.be/3ceq7c5ijuI
