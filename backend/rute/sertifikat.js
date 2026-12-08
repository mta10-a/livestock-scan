const { db, kodeSertifikatBaru } = require('../db');
const midtrans = require('../midtrans');
const { ambilTarif } = require('../tarif');
const { buatPesanan } = require('../pesanan');
const { catatLog } = require('../log');

const POLA_KODE = /^LHS-[A-Z0-9]{6,16}$/;
const SYARAT = [
  'Ternak berasal dari peternakan yang datanya sesuai dengan hasil pemeriksaan.',
  'Hasil scan menunjukkan kondisi yang dapat diverifikasi oleh dokter hewan.',
  'Pengajuan memuat identitas hewan, pemilik, dan tujuan penerbitan.',
  'Dokter hewan terverifikasi menyetujui hasil pemeriksaan.',
];

function barisSertifikat(b) {
  return {
    id: Number(b.id),
    jenis: 'kesehatan',
    kode: b.kode || '',
    status: b.status,
    nama_hewan: b.nama_hewan,
    spesies: b.spesies,
    umur: b.umur || '',
    jenis_kelamin: b.jenis_kelamin || '',
    tujuan: b.tujuan || '',
    catatan: b.catatan || '',
    biaya: Number(b.biaya || 0),
    pesanan_kode: b.pesanan_kode || '',
    dokter_id: b.dokter_id ? Number(b.dokter_id) : null,
    nama_dokter: b.nama_dokter || '',
    catatan_dokter: b.catatan_dokter || '',
    nama_pemilik: b.nama_pemilik || '',
    nama_peternakan: b.nama_peternakan || '',
    alamat: b.alamat || '',
    riwayat_id: b.riwayat_id ? Number(b.riwayat_id) : null,
    penyakit: b.penyakit || '',
    keyakinan: b.keyakinan === null || b.keyakinan === undefined ? null : Number(b.keyakinan),
    created_at: b.created_at,
    dibayar_at: b.dibayar_at || null,
    diputuskan_at: b.diputuskan_at || null,
  };
}

module.exports = (app, { auth }) => {
  app.get('/api/sertifikat/biaya', auth, (_req, res) => {
    res.json({
      biaya: ambilTarif('biaya_sertifikat', 25000),
      syarat: SYARAT,
    });
  });

  app.get('/api/sertifikat/saya', auth, (req, res) => {
    const baru = db
      .prepare(
        `SELECT s.*, u.nama AS nama_pemilik, u.nama_peternakan, u.alamat,
                d.nama AS nama_dokter, r.penyakit, r.confidence AS keyakinan
         FROM sertifikat s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN users d ON d.id = s.dokter_id
         LEFT JOIN riwayat r ON r.id = s.riwayat_id
         WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 50`
      )
      .all(req.userId)
      .map(barisSertifikat);

    const lama = db
      .prepare('SELECT * FROM riwayat WHERE user_id = ? AND kode_sertifikat IS NOT NULL ORDER BY id DESC LIMIT 50')
      .all(req.userId)
      .map((b) => ({
        id: Number(b.id),
        jenis: 'hasil',
        kode: b.kode_sertifikat,
        status: 'hasil_scan',
        spesies: b.spesies,
        penyakit: b.penyakit,
        keyakinan: Number(b.confidence),
        created_at: b.created_at,
      }));

    res.json({ sertifikat: [...baru, ...lama] });
  });

  app.get('/api/sertifikat/antrean', auth, (req, res) => {
    const user = db.prepare('SELECT peran FROM users WHERE id = ?').get(req.userId);
    if (!user || user.peran !== 'dokter') {
      return res.status(403).json({ error: 'Antrean validasi hanya untuk dokter hewan.' });
    }

    const baris = db
      .prepare(
        `SELECT s.*, u.nama AS nama_pemilik, u.nama_peternakan, u.alamat,
                r.penyakit, r.confidence AS keyakinan
         FROM sertifikat s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN riwayat r ON r.id = s.riwayat_id
         WHERE s.status = 'menunggu_validasi'
         ORDER BY s.id ASC LIMIT 100`
      )
      .all()
      .map(barisSertifikat);

    res.json({ sertifikat: baris });
  });

  app.post('/api/sertifikat', auth, async (req, res) => {
    const user = db.prepare('SELECT peran FROM users WHERE id = ?').get(req.userId);
    if (!user || user.peran !== 'peternak') {
      return res.status(403).json({ error: 'Pengajuan sertifikat dibuat dari akun peternak.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const riwayatId = Number(body.riwayat_id) || 0;
    const namaHewan = String(body.nama_hewan || '').trim().slice(0, 80);
    const umur = String(body.umur || '').trim().slice(0, 30);
    const jenisKelamin = String(body.jenis_kelamin || '').trim().toLowerCase();
    const tujuan = String(body.tujuan || '').trim().slice(0, 160);
    const catatan = String(body.catatan || '').trim().slice(0, 300);

    const riwayat = db
      .prepare('SELECT * FROM riwayat WHERE id = ? AND user_id = ?')
      .get(riwayatId, req.userId);
    if (!riwayat) return res.status(404).json({ error: 'Pilih hasil scan yang valid terlebih dahulu.' });
    if (namaHewan.length < 2) return res.status(400).json({ error: 'Nama atau kode hewan minimal 2 karakter.' });
    if (!['jantan', 'betina', ''].includes(jenisKelamin)) {
      return res.status(400).json({ error: 'Jenis kelamin hewan tidak valid.' });
    }
    if (tujuan.length < 5) return res.status(400).json({ error: 'Tujuan penerbitan minimal 5 karakter.' });

    const aktif = db
      .prepare(
        `SELECT id FROM sertifikat WHERE user_id = ? AND riwayat_id = ?
         AND status IN ('menunggu_pembayaran', 'menunggu_validasi', 'disetujui')`
      )
      .get(req.userId, riwayatId);
    if (aktif) return res.status(409).json({ error: 'Hasil scan ini sudah punya pengajuan sertifikat aktif.' });

    const biaya = ambilTarif('biaya_sertifikat', 25000);
    const info = db
      .prepare(
        `INSERT INTO sertifikat
         (user_id, riwayat_id, nama_hewan, spesies, umur, jenis_kelamin, tujuan, catatan, status, biaya)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'menunggu_pembayaran', ?)`
      )
      .run(
        req.userId,
        riwayatId,
        namaHewan,
        riwayat.spesies,
        umur || null,
        jenisKelamin || null,
        tujuan,
        catatan || null,
        biaya
      );

    const id = Number(info.lastInsertRowid);
    try {
      const konf = midtrans.konfigurasi();
      const hasil = await buatPesanan({
        userId: req.userId,
        jenis: 'sertifikat',
        refId: id,
        paketKode: 'sertifikat',
        namaPaket: 'E-Sertifikat Kesehatan',
        harga: biaya,
        biaya: 0,
        metode: konf ? 'midtrans' : 'simulasi',
        konf,
        baseUrl: (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, ''),
      });
      db.prepare('UPDATE sertifikat SET pesanan_kode = ? WHERE id = ?').run(hasil.pesanan.kode, id);
      catatLog(req.userId, 'ajukan_sertifikat', `${id} untuk riwayat ${riwayatId}`);
      const baris = db
        .prepare(
          `SELECT s.*, u.nama AS nama_pemilik, u.nama_peternakan, u.alamat,
                  r.penyakit, r.confidence AS keyakinan
           FROM sertifikat s JOIN users u ON u.id = s.user_id
           LEFT JOIN riwayat r ON r.id = s.riwayat_id WHERE s.id = ?`
        )
        .get(id);
      res.status(201).json({
        sertifikat: barisSertifikat(baris),
        pesanan: hasil.pesanan,
        pesan: konf
          ? 'Pengajuan dibuat. Selesaikan pembayaran lewat Midtrans.'
          : 'Pengajuan dibuat. Selesaikan pembayaran untuk dikirim ke dokter.',
      });
    } catch (err) {
      db.prepare('DELETE FROM sertifikat WHERE id = ?').run(id);
      console.error('[backend] gagal membuat tagihan sertifikat:', err.message);
      res.status(502).json({ error: 'Gagal membuat tagihan sertifikat. Coba lagi.' });
    }
  });

  app.post('/api/sertifikat/:id/validasi', auth, (req, res) => {
    const user = db.prepare('SELECT peran FROM users WHERE id = ?').get(req.userId);
    if (!user || user.peran !== 'dokter') {
      return res.status(403).json({ error: 'Validasi hanya dapat dilakukan dokter hewan.' });
    }
    const dokter = db
      .prepare(`SELECT status FROM dokter WHERE user_id = ?`)
      .get(req.userId);
    if (!dokter || dokter.status !== 'terverifikasi') {
      return res.status(403).json({ error: 'Akun dokter belum terverifikasi admin.' });
    }

    const id = Number(req.params.id) || 0;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const keputusan = String(body.keputusan || '').trim().toLowerCase();
    const catatan = String(body.catatan || '').trim().slice(0, 500);
    if (!['terima', 'tolak'].includes(keputusan)) {
      return res.status(400).json({ error: 'Keputusan harus "terima" atau "tolak".' });
    }

    const baris = db.prepare('SELECT * FROM sertifikat WHERE id = ?').get(id);
    if (!baris) return res.status(404).json({ error: 'Pengajuan sertifikat tidak ditemukan.' });
    if (baris.status !== 'menunggu_validasi') {
      return res.status(409).json({ error: 'Pengajuan ini sudah diproses atau belum dibayar.' });
    }
    if (keputusan === 'tolak' && catatan.length < 5) {
      return res.status(400).json({ error: 'Alasan penolakan minimal 5 karakter.' });
    }

    const status = keputusan === 'terima' ? 'disetujui' : 'ditolak';
    const kode = keputusan === 'terima' ? kodeSertifikatBaru() : null;
    db.prepare(
      `UPDATE sertifikat SET status = ?, kode = ?, dokter_id = ?, catatan_dokter = ?,
       diputuskan_at = datetime('now') WHERE id = ?`
    ).run(status, kode, req.userId, catatan || null, id);

    catatLog(req.userId, 'validasi_sertifikat', `${id} ${status}`);
    const hasil = db
      .prepare(
        `SELECT s.*, u.nama AS nama_pemilik, u.nama_peternakan, u.alamat,
                d.nama AS nama_dokter, r.penyakit, r.confidence AS keyakinan
         FROM sertifikat s JOIN users u ON u.id = s.user_id
         LEFT JOIN users d ON d.id = s.dokter_id
         LEFT JOIN riwayat r ON r.id = s.riwayat_id WHERE s.id = ?`
      )
      .get(id);
    res.json({
      sertifikat: barisSertifikat(hasil),
      pesan: keputusan === 'terima'
        ? 'Sertifikat disetujui dan kode penerbitan dibuat.'
        : 'Pengajuan sertifikat ditolak.',
    });
  });

  app.get('/api/sertifikat/:kode', (req, res) => {
    const kode = String(req.params.kode || '').trim().toUpperCase();
    if (!POLA_KODE.test(kode)) {
      return res.status(400).json({ error: 'Format kode sertifikat tidak valid.' });
    }

    const baru = db
      .prepare(
        `SELECT s.*, u.nama AS nama_pemilik, u.nama_peternakan, u.alamat,
                d.nama AS nama_dokter, r.penyakit, r.confidence AS keyakinan
         FROM sertifikat s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN users d ON d.id = s.dokter_id
         LEFT JOIN riwayat r ON r.id = s.riwayat_id
         WHERE s.kode = ? AND s.status = 'disetujui'`
      )
      .get(kode);

    if (baru) return res.json({ sertifikat: barisSertifikat(baru) });

    const lama = db
      .prepare(
        `SELECT r.*, u.nama, u.nama_peternakan, u.alamat
         FROM riwayat r JOIN users u ON u.id = r.user_id
         WHERE r.kode_sertifikat = ?`
      )
      .get(kode);

    if (!lama) {
      return res.status(404).json({ error: 'Sertifikat tidak ditemukan. Periksa kembali kodenya.' });
    }

    res.json({
      sertifikat: {
        jenis: 'hasil',
        kode: lama.kode_sertifikat,
        status: 'hasil_scan',
        nama_pemilik: lama.nama,
        nama_peternakan: lama.nama_peternakan || '',
        alamat: lama.alamat || '',
        spesies: lama.spesies,
        penyakit: lama.penyakit,
        keyakinan: Number(lama.confidence),
        model: lama.model || '',
        tanggal: lama.created_at,
        catatan: 'Indikasi awal dari model AI, bukan diagnosis resmi dokter hewan.',
      },
    });
  });
};
