const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const { REKOMENDASI } = require('./rekomendasi');

const DIR_DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DIR_DATA, { recursive: true });

if (process.env.VERCEL && !process.env.TURSO_DATABASE_URL) {
  console.error('[backend] TURSO_DATABASE_URL wajib diisi di Vercel. Disk container tidak persisten.');
  process.exit(1);
}

const db = process.env.TURSO_DATABASE_URL
  ? require('./db-turso')
  : new DatabaseSync(path.join(DIR_DATA, 'livestock.db'));

console.log(`[backend] database: ${process.env.TURSO_DATABASE_URL ? 'Turso' : 'SQLite lokal'}`);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    nama          TEXT    NOT NULL,
    email         TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    peran         TEXT    NOT NULL DEFAULT 'peternak',
    status        TEXT    NOT NULL DEFAULT 'aktif',
    no_hp         TEXT,
    otp_hash      TEXT,
    otp_expires_at TEXT,
    otp_attempts  INTEGER NOT NULL DEFAULT 0,
    sisa_scan     INTEGER NOT NULL DEFAULT 3 CHECK (sisa_scan >= 0),
    token_version INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS reset_password (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    otp_hash   TEXT    NOT NULL,
    expires_at TEXT    NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS riwayat (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    spesies      TEXT    NOT NULL,
    penyakit     TEXT    NOT NULL,
    confidence   REAL    NOT NULL,
    peringatan   INTEGER NOT NULL DEFAULT 0,
    gejala       TEXT,
    fitur_visual TEXT,
    model        TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS laporan_wabah (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    spesies      TEXT    NOT NULL,
    penyakit     TEXT    NOT NULL,
    jumlah_sakit INTEGER NOT NULL,
    kecamatan    TEXT    NOT NULL,
    catatan      TEXT,
    status       TEXT    NOT NULL DEFAULT 'menunggu',
    catatan_admin TEXT,
    diverifikasi_oleh INTEGER REFERENCES users(id) ON DELETE SET NULL,
    diverifikasi_at TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS voucher (
    kode           TEXT    PRIMARY KEY,
    jumlah_scan    INTEGER NOT NULL,
    sisa_pemakaian INTEGER NOT NULL,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS transaksi (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kode        TEXT    NOT NULL,
    jumlah_scan INTEGER NOT NULL,
    keterangan  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pesanan (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kode        TEXT    NOT NULL UNIQUE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    paket_kode  TEXT    NOT NULL,
    nama_paket  TEXT    NOT NULL,
    jumlah_scan INTEGER NOT NULL,
    harga       INTEGER NOT NULL,
    biaya       INTEGER NOT NULL DEFAULT 0,
    total       INTEGER NOT NULL,
    metode      TEXT    NOT NULL,
    gateway     TEXT    NOT NULL DEFAULT 'simulasi',
    gateway_token TEXT,
    redirect_url TEXT,
    jenis       TEXT    NOT NULL DEFAULT 'token',
    ref_id      INTEGER,
    status      TEXT    NOT NULL DEFAULT 'menunggu',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    dibayar_at  TEXT
  );

  CREATE TABLE IF NOT EXISTS dokter (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    nomor_str  TEXT    NOT NULL,
    wilayah    TEXT,
    berkas     TEXT,
    status     TEXT    NOT NULL DEFAULT 'menunggu',
    catatan    TEXT,
    dibuat     TEXT    NOT NULL DEFAULT (datetime('now')),
    diputuskan TEXT
  );

  CREATE TABLE IF NOT EXISTS berkas_str (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nama       TEXT NOT NULL,
    mime       TEXT NOT NULL,
    isi        TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS konsultasi (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dokter_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    riwayat_id INTEGER REFERENCES riwayat(id) ON DELETE SET NULL,
    topik      TEXT    NOT NULL,
    status     TEXT    NOT NULL DEFAULT 'menunggu',
    biaya      INTEGER NOT NULL DEFAULT 0,
    pesanan_kode TEXT,
    dibayar_at TEXT,
    catatan_medis TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pesan_konsultasi (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    konsultasi_id INTEGER NOT NULL REFERENCES konsultasi(id) ON DELETE CASCADE,
    pengirim_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    isi           TEXT    NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sertifikat (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kode         TEXT UNIQUE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    riwayat_id   INTEGER REFERENCES riwayat(id) ON DELETE SET NULL,
    nama_hewan   TEXT NOT NULL,
    spesies      TEXT NOT NULL,
    umur         TEXT,
    jenis_kelamin TEXT,
    tujuan       TEXT,
    catatan      TEXT,
    status       TEXT NOT NULL DEFAULT 'menunggu_pembayaran',
    biaya        INTEGER NOT NULL DEFAULT 0,
    pesanan_kode TEXT,
    dokter_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    catatan_dokter TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    dibayar_at   TEXT,
    diputuskan_at TEXT
  );

  CREATE TABLE IF NOT EXISTS tarif (
    kunci       TEXT PRIMARY KEY,
    nilai       INTEGER NOT NULL,
    keterangan  TEXT,
    diperbarui  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS penyakit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nama        TEXT NOT NULL UNIQUE,
    medis       TEXT NOT NULL,
    herbal      TEXT NOT NULL,
    sumber      TEXT,
    gejala      TEXT,
    aktif       INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS log_aktivitas (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    aksi        TEXT NOT NULL,
    detail      TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_riwayat_user ON riwayat(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_laporan_waktu ON laporan_wabah(id DESC);
  CREATE INDEX IF NOT EXISTS idx_laporan_user ON laporan_wabah(user_id, id DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_transaksi_unik ON transaksi(user_id, kode);
  CREATE INDEX IF NOT EXISTS idx_pesanan_user ON pesanan(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_konsultasi_user ON konsultasi(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_konsultasi_dokter ON konsultasi(dokter_id, status);
  CREATE INDEX IF NOT EXISTS idx_pesan_konsultasi ON pesan_konsultasi(konsultasi_id, id);
  CREATE INDEX IF NOT EXISTS idx_sertifikat_user ON sertifikat(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_sertifikat_status ON sertifikat(status, id DESC);
  CREATE INDEX IF NOT EXISTS idx_log_waktu ON log_aktivitas(id DESC);
`);

function tambahKolom(tabel, kolom, definisi) {
  const ada = db.prepare(`PRAGMA table_info(${tabel})`).all().map((k) => k.name);
  if (ada.includes(kolom)) return false;
  db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${definisi}`);
  return true;
}

tambahKolom('riwayat', 'model', 'TEXT');
tambahKolom('riwayat', 'pendapat_kedua', 'TEXT');
tambahKolom('riwayat', 'kode_sertifikat', 'TEXT');
tambahKolom('laporan_wabah', 'lat', 'REAL');
tambahKolom('laporan_wabah', 'lng', 'REAL');
const statusLaporanBaru = tambahKolom('laporan_wabah', 'status', "TEXT NOT NULL DEFAULT 'menunggu'");
tambahKolom('laporan_wabah', 'catatan_admin', 'TEXT');
tambahKolom('laporan_wabah', 'diverifikasi_oleh', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
tambahKolom('laporan_wabah', 'diverifikasi_at', 'TEXT');
if (statusLaporanBaru) db.exec(`UPDATE laporan_wabah SET status = 'valid'`);
tambahKolom('pesanan', 'gateway', "TEXT NOT NULL DEFAULT 'simulasi'");
tambahKolom('pesanan', 'gateway_token', 'TEXT');
tambahKolom('pesanan', 'redirect_url', 'TEXT');
tambahKolom('pesanan', 'jenis', "TEXT NOT NULL DEFAULT 'token'");
tambahKolom('pesanan', 'ref_id', 'INTEGER');
tambahKolom('konsultasi', 'biaya', 'INTEGER NOT NULL DEFAULT 0');
tambahKolom('konsultasi', 'pesanan_kode', 'TEXT');
tambahKolom('konsultasi', 'dibayar_at', 'TEXT');
tambahKolom('konsultasi', 'catatan_medis', 'TEXT');
tambahKolom('dokter', 'jadwal_hari', 'TEXT');
tambahKolom('dokter', 'jadwal_jam', 'TEXT');
tambahKolom('users', 'token_version', 'INTEGER NOT NULL DEFAULT 0');
tambahKolom('users', 'nama_peternakan', 'TEXT');
tambahKolom('users', 'alamat', 'TEXT');
tambahKolom('users', 'jenis_ternak', 'TEXT');
tambahKolom('users', 'jumlah_ternak', 'INTEGER');
tambahKolom('users', 'status', "TEXT NOT NULL DEFAULT 'aktif'");
tambahKolom('users', 'no_hp', 'TEXT');
tambahKolom('users', 'otp_hash', 'TEXT');
tambahKolom('users', 'otp_expires_at', 'TEXT');
tambahKolom('users', 'otp_attempts', 'INTEGER NOT NULL DEFAULT 0');
tambahKolom('users', 'lat', 'REAL');
tambahKolom('users', 'lng', 'REAL');

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sertifikat_kode
  ON riwayat(kode_sertifikat) WHERE kode_sertifikat IS NOT NULL;
`);

db.exec(`
  CREATE TRIGGER IF NOT EXISTS cegah_kuota_negatif
  BEFORE UPDATE OF sisa_scan ON users
  WHEN NEW.sisa_scan < 0
  BEGIN
    SELECT RAISE(ABORT, 'sisa_scan tidak boleh negatif');
  END;
`);

db.exec('UPDATE users SET sisa_scan = 0 WHERE sisa_scan < 0');

const jumlahVoucher = Number(db.prepare('SELECT COUNT(*) AS n FROM voucher').get().n);
if (jumlahVoucher === 0) {
  const isi = db.prepare('INSERT INTO voucher (kode, jumlah_scan, sisa_pemakaian) VALUES (?, ?, ?)');
  isi.run('LHS-DEMO-3', 3, 500);
  isi.run('LHS-DEMO-10', 10, 500);
}

const TARIF_AWAL = [
  ['biaya_layanan', 2500, 'Biaya layanan pembelian token'],
  ['biaya_konsultasi', 15000, 'Biaya konsultasi dokter hewan'],
  ['biaya_sertifikat', 25000, 'Biaya pengajuan e-Sertifikat Kesehatan'],
];
const isiTarif = db.prepare('INSERT OR IGNORE INTO tarif (kunci, nilai, keterangan) VALUES (?, ?, ?)');
for (const baris of TARIF_AWAL) isiTarif.run(...baris);

const jumlahPenyakit = Number(db.prepare('SELECT COUNT(*) AS n FROM penyakit').get().n);
if (jumlahPenyakit === 0) {
  const isiPenyakit = db.prepare(
    'INSERT OR IGNORE INTO penyakit (nama, medis, herbal, sumber) VALUES (?, ?, ?, ?)'
  );
  const sumber = [
    'WOAH Terrestrial Animal Health Code',
    'Merck Veterinary Manual',
    'FAO Animal Health',
    'Dinas Peternakan setempat',
  ].join('\n');
  for (const [nama, isi] of Object.entries(REKOMENDASI)) {
    isiPenyakit.run(nama, JSON.stringify(isi.medis || []), JSON.stringify(isi.herbal || []), sumber);
  }
}

const AKUN_DEMO = [
  { email: 'admin@livestockhealth.id', nama: 'Admin Demo', sandi: 'admin123', peran: 'admin' },
  { email: 'dokter@livestockhealth.id', nama: 'drh. Mutia Rahmawati', sandi: 'dokter123', peran: 'dokter' },
];

for (const akun of AKUN_DEMO) {
  const ada = db.prepare('SELECT id FROM users WHERE email = ?').get(akun.email);
  if (!ada) {
    db.prepare('INSERT INTO users (nama, email, password_hash, peran, sisa_scan) VALUES (?, ?, ?, ?, ?)')
      .run(akun.nama, akun.email, bcrypt.hashSync(akun.sandi, 10), akun.peran, 3);
  }
}

const akunDokter = db.prepare('SELECT id FROM users WHERE email = ?').get('dokter@livestockhealth.id');
if (akunDokter && !db.prepare('SELECT user_id FROM dokter WHERE user_id = ?').get(akunDokter.id)) {
  db.prepare(
    `INSERT INTO dokter (user_id, nomor_str, wilayah, status, catatan, diputuskan)
     VALUES (?, ?, ?, 'terverifikasi', ?, datetime('now'))`
  ).run(akunDokter.id, 'DEMO-STR-0001', 'Kota Bandung', 'Akun contoh untuk demo konsultasi');
}
if (akunDokter) {
  db.prepare("UPDATE users SET nama = ? WHERE id = ? AND nama = ?")
    .run('drh. Mutia Rahmawati', akunDokter.id, 'drh. Demo Pratama');
  db.prepare(
    `UPDATE dokter SET jadwal_hari = COALESCE(jadwal_hari, 'Senin-Jumat'),
     jadwal_jam = COALESCE(jadwal_jam, '08.00-16.00') WHERE user_id = ?`
  ).run(akunDokter.id);
}

module.exports = { db, DIR_DATA, kodeSertifikatBaru: () => 'LHS-' + crypto.randomBytes(5).toString('hex').toUpperCase() };