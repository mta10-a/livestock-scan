# LivestockHealth Scan

Aplikasi web responsif dan PWA (*Progressive Web App*) untuk deteksi dini **penyakit luar (fisik)** pada hewan ternak **sapi, kambing, dan ayam** dari satu foto. Hasil AI dilengkapi rekomendasi medis dan herbal, riwayat pemeriksaan, peta wabah terverifikasi, konsultasi dokter hewan berbayar, e-sertifikat kesehatan yang divalidasi dokter, serta dashboard admin.

## Fitur Utama

- Registrasi, login, dan lupa kata sandi dengan verifikasi OTP 6 angka via email (Resend / SMTP, dengan fallback mode demo lokal) serta sesi berbasis cookie `httpOnly` + JWT
- Pembagian hak akses peran (**Peternak**, **Dokter Hewan**, dan **Admin**)
- Pemindaian multi-spesies otomatis berdasarkan jenis ternak:
  - **Sapi**: Sehat, PMK, LSD (akurasi uji 69,8%)
  - **Kambing**: Sehat, Gangguan Kulit / Scabies & Orf (akurasi uji 91,6%)
  - **Ayam**: Sehat, Coccidiosis, Tetelo, Salmonellosis (akurasi uji 78,0%)
- Validasi gambar dan penolakan otomatis foto non-ternak (makanan, benda, manusia, bangunan, maupun hewan selain ternak) menggunakan **EfficientNet-Lite0** & **EfficientDet-Lite0** tanpa memotong kuota
- Penilaian kualitas foto, persentase *confidence score*, peringatan saat keyakinan rendah, serta pendapat kedua opsional dari **Gemini Flash**
- Rekomendasi penanganan **obat medis** dan **jamu/herbal**, beserta riwayat pemeriksaan per akun
- Peta sebaran dan peringatan dini wabah dari laporan peternak yang sudah diverifikasi Admin
- Kuota gratis **3x scan** per akun, penukaran kode voucher, dan pembelian paket token tambahan
- Pembayaran token, konsultasi dokter, dan e-sertifikat terintegrasi **Midtrans Snap API** + verifikasi signature webhook (tersedia juga mode simulasi lokal)
- Konsultasi dokter hewan berbayar (*tele-vet chat*) dengan jadwal praktik dan penyimpanan catatan medis
- Pengajuan **e-Sertifikat Kesehatan** (`LHS-...`) yang hanya terbit setelah divalidasi dokter hewan dan dapat diverifikasi secara publik
- Pendaftaran dokter hewan dengan unggah berkas STR untuk diverifikasi Admin
- Dashboard Admin: manajemen pengguna, verifikasi dokter & laporan wabah, CRUD data penyakit & tarif layanan, rekap transaksi, dan log aktivitas
- Dapat dipasang di layar utama Android/iOS sebagai **PWA** dan siap dideploy ke Docker / Vercel Container Runtime dengan database **SQLite** lokal atau **Turso**

## Teknologi

Node.js (v22.5+), Express, SQLite (`node:sqlite`) / Turso (`@libsql/client`), Python 3.11, Flask, MediaPipe (EfficientNet-Lite0 & EfficientDet-Lite0), NumPy, Pillow, HTML/CSS/JavaScript (PWA), Nodemailer / Resend, Midtrans Snap API, Gemini API, Docker.

## Cara Menjalankan (Pengembangan)

1. Pasang **Node.js >= 22.5** dan **Python 3.11** (MediaPipe membutuhkan Python 3.11–3.13).
2. Buka terminal di folder `livestockhealth-scan`, lalu buat virtual environment Python untuk layanan AI dan pasang dependensinya:

   ```powershell
   cd ai-service
   py -3.11 -m venv .venv-mediapipe
   .\.venv-mediapipe\Scripts\python.exe -m pip install -r ..\requirements.txt
   cd ..
   ```

3. Pasang dependensi backend Node.js:

   ```powershell
   cd backend
   npm install
   cd ..
   ```

4. Jalankan aplikasi (menyalakan layanan AI Flask + backend Express dan membuka browser otomatis):

   ```powershell
   python main.py
   ```

## Konfigurasi Pengembang (`.env` & Akun Demo)

Bagian ini opsional untuk pengembangan lokal; pengguna akhir tidak perlu mengaturnya. Salin `.env.example` menjadi `.env` di folder utama `livestockhealth-scan` jika ingin mengaktifkan layanan eksternal:

```env
PORT=3000
FLASK_URL=http://127.0.0.1:5000
BASE_URL=http://127.0.0.1:3000

# OTP Email (jika kosong dan OTP_DEMO=1, kode OTP tampil di layar untuk uji lokal)
OTP_DEMO=1
EMAIL_FROM=LivestockHealth Scan <email@gmail.com>
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=email@gmail.com
SMTP_PASS=app_password_16_karakter

# Midtrans Sandbox (opsional; jika kosong memakai mode simulasi)
MIDTRANS_MODE=sandbox
MIDTRANS_SERVER_KEY=Mid-server-...
MIDTRANS_CLIENT_KEY=Mid-client-...
MIDTRANS_SIGNATURE_KEY=Mid-server-...

# Gemini (opsional untuk pendapat kedua AI)
GEMINI_API_KEY=...
```

**Akun Demo Bawaan** (dibuat otomatis saat database kosong):
- **Admin:** `admin@livestockhealth.id` / `admin123`
- **Dokter:** `dokter@livestockhealth.id` / `dokter123`

## Cara Memakai

1. Buka aplikasi di peramban (`http://127.0.0.1:3000`), lalu klik **Daftar** untuk membuat akun peternak baru (akun baru mendapat 3 kuota scan gratis) atau **Masuk** dengan akun demo.
2. Lengkapi lokasi dan data peternakan di halaman **Profil** agar peringatan wabah sekitar aktif, atau ajukan akun dokter dengan mengunggah berkas STR.
3. Buka halaman **Scan**, pilih spesies (**Sapi**, **Kambing**, atau **Ayam**), lalu unggah/ambil foto ternak yang jelas untuk melihat hasil diagnosis, confidence score, serta rekomendasi medis dan herbal.
4. Lihat catatan pemeriksaan di **Riwayat**, pantau atau kirim laporan di **Peta Wabah**, beli token di **Token / Bayar**, ajukan **Konsultasi** dengan dokter terverifikasi, atau ajukan **e-Sertifikat** dari hasil scan.
5. Jika masuk sebagai **Dokter**, kelola jadwal praktik, balas konsultasi berbayar, dan validasi pengajuan e-sertifikat. Jika masuk sebagai **Admin**, verifikasi dokter & laporan wabah serta kelola master penyakit, tarif, pengguna, dan transaksi.

## Struktur Folder

```text
main.py          # Entry point lokal (menyalakan AI service & backend)
config.py        # Port, batas ukuran foto, kuota default, dan path folder
requirements.txt # Dependensi Python untuk layanan AI
Dockerfile*      # Konfigurasi container lokal & Vercel Container Runtime
vercel.json      # Konfigurasi region deploy Vercel
ai-service/      # Layanan Flask (app.py), skrip latih (latih.py), dan model TFLite
backend/         # Server Express (server.js), SQLite/Turso (db.js, db-turso.js),
                 # email OTP (email.js), Midtrans, dan rute API (rute/)
frontend/        # Antarmuka web responsif & PWA (HTML, CSS, JS, manifest, sw.js)
tests/           # Skrip uji otomatis API (uji-api.mjs)
docs/            # Panduan deploy, Black Box & White Box testing, dan log uji API
```

## Pengujian Otomatis

Pastikan layanan AI (`127.0.0.1:5000`) dan backend (`127.0.0.1:3000`) sedang berjalan (misalnya lewat `python main.py`), lalu jalankan di terminal lain:

```powershell
node tests/uji-api.mjs
```

Hasil pengujian terakhir: **127 pemeriksaan API lulus, 0 gagal** (rincian ada di `docs/hasil-uji-api.txt`, `docs/Uji_BlackBox.md`, dan `docs/Uji_WhiteBox.md`).

## Catatan

- Foto yang diunggah untuk scan diperiksa validitasnya di memori dan diteruskan ke layanan AI tanpa disimpan permanen sebagai berkas galeri; pemindaian yang ditolak atau gagal tidak mengurangi kuota.
- Hasil deteksi AI dipengaruhi pencahayaan, sudut pengambilan, jarak fokus, dan kondisi fisik objek pada foto.
- Aplikasi ini diimplementasikan sebagai web responsif dan PWA yang dapat dipasang di ponsel, bukan proyek native Android Studio atau Xcode.

## Video Presentasi

[Tonton video presentasi LivestockHealth Scan di YouTube](https://youtu.be/3ceq7c5ijuI)

> Indikator skrining awal berbasis AI, bukan pengganti diagnosis medis resmi dari dokter hewan.