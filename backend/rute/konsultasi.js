const { db } = require('../db');
const midtrans = require('../midtrans');
const { ambilTarif } = require('../tarif');
const { buatPesanan } = require('../pesanan');
const { catatLog } = require('../log');

const PILIH_KONSULTASI = `
  SELECT k.*,
         u.nama AS nama_peternak,
         d.nama AS nama_dokter,
         dk.jadwal_hari AS jadwal_hari,
         dk.jadwal_jam AS jadwal_jam,
         (SELECT COUNT(*) FROM pesan_konsultasi p WHERE p.konsultasi_id = k.id) AS jumlah_pesan,
         (SELECT MAX(p.created_at) FROM pesan_konsultasi p WHERE p.konsultasi_id = k.id) AS pesan_terakhir
  FROM konsultasi k
  JOIN users u ON u.id = k.user_id
  LEFT JOIN users d ON d.id = k.dokter_id
  LEFT JOIN dokter dk ON dk.user_id = k.dokter_id
`;

function ringkas(b, peran, userId) {
  return {
    id: Number(b.id),
    topik: b.topik,
    status: b.status,
    user_id: Number(b.user_id),
    dokter_id: b.dokter_id ? Number(b.dokter_id) : null,
    nama_peternak: b.nama_peternak,
    nama_dokter: b.nama_dokter || '',
    jadwal_dokter: b.jadwal_hari
      ? `${b.jadwal_hari}, ${b.jadwal_jam || ''}`.replace(/, $/, '')
      : '',
    lawan: peran === 'dokter' ? b.nama_peternak : (b.nama_dokter || 'Belum diambil dokter'),
    jumlah_pesan: Number(b.jumlah_pesan),
    biaya: Number(b.biaya || 0),
    pesanan_kode: b.pesanan_kode || '',
    dibayar_at: b.dibayar_at || null,
    catatan_medis: b.catatan_medis || '',
    created_at: b.created_at,
    diperbarui: b.pesan_terakhir || b.updated_at,
    milik_saya: Number(b.user_id) === Number(userId),
  };
}

function bolehLihat(b, peran, userId) {
  if (peran === 'admin') return true;
  if (Number(b.user_id) === Number(userId)) return true;
  if (peran !== 'dokter') return false;
  if (Number(b.dokter_id) === Number(userId)) return true;
  return !b.dokter_id && b.status === 'menunggu';
}

module.exports = (app, { auth, bodyJson }) => {
  function peranPengguna(id) {
    const baris = db.prepare('SELECT peran FROM users WHERE id = ?').get(id);
    return baris ? baris.peran : 'peternak';
  }

  app.get('/api/konsultasi', auth, (req, res) => {
    const peran = peranPengguna(req.userId);
    let baris;

    if (peran === 'admin') {
      baris = db.prepare(`${PILIH_KONSULTASI} ORDER BY k.id DESC LIMIT 100`).all();
    } else if (peran === 'dokter') {
      baris = db
        .prepare(
          `${PILIH_KONSULTASI}
           WHERE (k.dokter_id = ? AND k.status <> 'menunggu_pembayaran')
              OR (k.dokter_id IS NULL AND k.status = 'menunggu')
           ORDER BY k.id DESC LIMIT 100`
        )
        .all(req.userId);
    } else {
      baris = db
        .prepare(`${PILIH_KONSULTASI} WHERE k.user_id = ? ORDER BY k.id DESC LIMIT 100`)
        .all(req.userId);
    }

    const daftar = baris.map((b) => ringkas(b, peran, req.userId));
    res.json({
      peran,
      menunggu: daftar.filter((k) => k.status === 'menunggu').length,
      konsultasi: daftar,
    });
  });

  app.post('/api/konsultasi', auth, async (req, res) => {
    const peran = peranPengguna(req.userId);
    if (peran !== 'peternak') {
      return res.status(403).json({ error: 'Konsultasi diajukan dari akun peternak.' });
    }

    const body = bodyJson(req);
    const topik = String(body.topik || '').trim().slice(0, 120);
    const dokterId = Number(body.dokter_id) || 0;
    if (topik.length < 5) {
      return res.status(400).json({ error: 'Topik konsultasi minimal 5 karakter.' });
    }
    if (!dokterId) {
      return res.status(400).json({ error: 'Pilih dokter hewan terlebih dahulu.' });
    }

    const dokter = db
      .prepare(
        `SELECT u.id, u.nama FROM users u JOIN dokter d ON d.user_id = u.id
         WHERE u.id = ? AND u.status = 'aktif' AND d.status = 'terverifikasi'`
      )
      .get(dokterId);
    if (!dokter) return res.status(404).json({ error: 'Dokter yang dipilih tidak tersedia.' });

    let riwayatId = null;
    if (body.riwayat_id !== undefined && body.riwayat_id !== null && body.riwayat_id !== '') {
      const hasil = db
        .prepare('SELECT id FROM riwayat WHERE id = ? AND user_id = ?')
        .get(Number(body.riwayat_id) || 0, req.userId);
      if (!hasil) return res.status(404).json({ error: 'Riwayat yang dipilih tidak ditemukan.' });
      riwayatId = Number(hasil.id);
    }

    const biaya = ambilTarif('biaya_konsultasi', 15000);
    const info = db
      .prepare(
        `INSERT INTO konsultasi (user_id, dokter_id, riwayat_id, topik, status, biaya)
         VALUES (?, ?, ?, ?, 'menunggu_pembayaran', ?)`
      )
      .run(req.userId, dokterId, riwayatId, topik, biaya);

    const id = Number(info.lastInsertRowid);
    try {
      const konf = midtrans.konfigurasi();
      const hasil = await buatPesanan({
        userId: req.userId,
        jenis: 'konsultasi',
        refId: id,
        paketKode: 'konsultasi',
        namaPaket: `Konsultasi ${dokter.nama}`.slice(0, 50),
        harga: biaya,
        biaya: 0,
        metode: konf ? 'midtrans' : 'simulasi',
        konf,
        baseUrl: (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, ''),
      });
      db.prepare('UPDATE konsultasi SET pesanan_kode = ? WHERE id = ?').run(hasil.pesanan.kode, id);
      const baris = db.prepare(`${PILIH_KONSULTASI} WHERE k.id = ?`).get(id);
      catatLog(req.userId, 'ajukan_konsultasi', `${id} ke dokter ${dokter.nama}`);
      res.status(201).json({
        konsultasi: ringkas(baris, peran, req.userId),
        pesanan: hasil.pesanan,
        pesan: konf
          ? 'Konsultasi dibuat. Selesaikan pembayaran lewat Midtrans.'
          : 'Konsultasi dibuat. Selesaikan pembayaran untuk mulai bertanya.',
      });
    } catch (err) {
      db.prepare('DELETE FROM konsultasi WHERE id = ?').run(id);
      console.error('[backend] gagal membuat tagihan konsultasi:', err.message);
      res.status(502).json({ error: 'Gagal membuat tagihan konsultasi. Coba lagi.' });
    }
  });

  app.get('/api/konsultasi/:id', auth, (req, res) => {
    const id = Number(req.params.id) || 0;
    const baris = db.prepare(`${PILIH_KONSULTASI} WHERE k.id = ?`).get(id);
    if (!baris) return res.status(404).json({ error: 'Konsultasi tidak ditemukan.' });

    const peran = peranPengguna(req.userId);
    if (!bolehLihat(baris, peran, req.userId)) {
      return res.status(403).json({ error: 'Anda tidak punya akses ke konsultasi ini.' });
    }

    const pesan = db
      .prepare(
        `SELECT p.*, u.nama, u.peran
         FROM pesan_konsultasi p JOIN users u ON u.id = p.pengirim_id
         WHERE p.konsultasi_id = ? ORDER BY p.id ASC`
      )
      .all(id)
      .map((p) => ({
        id: Number(p.id),
        isi: p.isi,
        nama: p.nama,
        peran: p.peran,
        milik_saya: Number(p.pengirim_id) === Number(req.userId),
        created_at: p.created_at,
      }));

    const detail = ringkas(baris, peran, req.userId);
    detail.pesan = pesan;
    res.json({ konsultasi: detail, peran });
  });

  app.post('/api/konsultasi/:id/ambil', auth, (req, res) => {
    const peran = peranPengguna(req.userId);
    if (peran !== 'dokter') {
      return res.status(403).json({ error: 'Hanya akun dokter yang bisa mengambil konsultasi.' });
    }

    const id = Number(req.params.id) || 0;
    const baris = db.prepare('SELECT * FROM konsultasi WHERE id = ?').get(id);
    if (!baris) return res.status(404).json({ error: 'Konsultasi tidak ditemukan.' });
    if (baris.dokter_id && Number(baris.dokter_id) !== Number(req.userId)) {
      return res.status(409).json({ error: 'Konsultasi ini sudah ditangani dokter lain.' });
    }
    if (baris.status === 'selesai') {
      return res.status(409).json({ error: 'Konsultasi ini sudah selesai.' });
    }
    if (baris.status === 'menunggu_pembayaran') {
      return res.status(409).json({ error: 'Konsultasi belum dibayar oleh peternak.' });
    }
    if (baris.status === 'batal') {
      return res.status(409).json({ error: 'Konsultasi ini dibatalkan.' });
    }

    db.prepare(
      `UPDATE konsultasi SET dokter_id = ?, status = 'aktif', updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.userId, id);
    catatLog(req.userId, 'ambil_konsultasi', String(id));

    const terbaru = db.prepare(`${PILIH_KONSULTASI} WHERE k.id = ?`).get(id);
    res.json({
      konsultasi: ringkas(terbaru, peran, req.userId),
      pesan: 'Konsultasi berhasil diambil. Silakan balas pesan peternak.',
    });
  });

  app.post('/api/konsultasi/:id/pesan', auth, (req, res) => {
    const id = Number(req.params.id) || 0;
    const baris = db.prepare('SELECT * FROM konsultasi WHERE id = ?').get(id);
    if (!baris) return res.status(404).json({ error: 'Konsultasi tidak ditemukan.' });

    const peran = peranPengguna(req.userId);
    const pemilik = Number(baris.user_id) === Number(req.userId);
    const dokter = peran === 'dokter' && Number(baris.dokter_id) === Number(req.userId);
    if (!pemilik && !dokter) {
      return res.status(403).json({ error: 'Anda tidak punya akses ke konsultasi ini.' });
    }
    if (baris.status === 'selesai') {
      return res.status(409).json({ error: 'Konsultasi sudah ditutup. Buat konsultasi baru bila perlu.' });
    }
    if (baris.status === 'menunggu_pembayaran' || baris.status === 'batal') {
      return res.status(409).json({ error: 'Konsultasi belum aktif karena pembayaran belum selesai.' });
    }

    const isi = String(bodyJson(req).isi || '').trim().slice(0, 1000);
    if (!isi) return res.status(400).json({ error: 'Isi pesan tidak boleh kosong.' });

    const info = db
      .prepare('INSERT INTO pesan_konsultasi (konsultasi_id, pengirim_id, isi) VALUES (?, ?, ?)')
      .run(id, req.userId, isi);

    const statusBaru = peran === 'dokter' ? 'aktif' : baris.status;
    db.prepare(
      `UPDATE konsultasi SET updated_at = datetime('now'), status = ? WHERE id = ?`
    ).run(statusBaru, id);

    res.status(201).json({
      pesan: {
        id: Number(info.lastInsertRowid),
        isi,
        milik_saya: true,
        created_at: new Date().toISOString(),
      },
    });
  });

  app.post('/api/konsultasi/:id/selesai', auth, (req, res) => {
    const id = Number(req.params.id) || 0;
    const baris = db.prepare('SELECT * FROM konsultasi WHERE id = ?').get(id);
    if (!baris) return res.status(404).json({ error: 'Konsultasi tidak ditemukan.' });

    const peran = peranPengguna(req.userId);
    const pemilik = Number(baris.user_id) === Number(req.userId);
    const dokter = peran === 'dokter' && Number(baris.dokter_id) === Number(req.userId);
    if (!pemilik && !dokter) {
      return res.status(403).json({ error: 'Anda tidak punya akses ke konsultasi ini.' });
    }
    if (baris.status === 'menunggu_pembayaran' || baris.status === 'batal') {
      return res.status(409).json({ error: 'Konsultasi belum aktif karena pembayaran belum selesai.' });
    }

    const catatanMedis = String(bodyJson(req).catatan_medis || '').trim().slice(0, 1000);
    db.prepare(
      `UPDATE konsultasi SET status = 'selesai', catatan_medis = COALESCE(NULLIF(?, ''), catatan_medis),
       updated_at = datetime('now') WHERE id = ?`
    ).run(catatanMedis, id);

    catatLog(req.userId, 'selesai_konsultasi', String(id));
    res.json({ ok: true, pesan: 'Konsultasi ditandai selesai.' });
  });
};
