const path = require('node:path');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { db, DIR_DATA } = require('../db');
const { catatLog } = require('../log');
const { daftarTarif } = require('../tarif');

const DIR_STR = path.join(DIR_DATA, 'berkas-str');

module.exports = (app, { auth, authPeran, bodyJson }) => {
  app.get('/api/admin/ringkasan', auth, authPeran('admin'), (_req, res) => {
    const hitung = (sql) => Number(db.prepare(sql).get().n);

    const penyakit = db
      .prepare(
        `SELECT penyakit, COUNT(*) AS jumlah FROM riwayat
         GROUP BY penyakit ORDER BY jumlah DESC LIMIT 5`
      )
      .all()
      .map((b) => ({ penyakit: b.penyakit, jumlah: Number(b.jumlah) }));

    const terbaru = db
      .prepare(
        `SELECT r.id, r.spesies, r.penyakit, r.confidence, r.created_at, u.nama
         FROM riwayat r JOIN users u ON u.id = r.user_id
         ORDER BY r.id DESC LIMIT 5`
      )
      .all()
      .map((b) => ({
        id: Number(b.id),
        spesies: b.spesies,
        penyakit: b.penyakit,
        keyakinan: Number(b.confidence),
        created_at: b.created_at,
        nama: b.nama,
      }));

    res.json({
      pengguna: {
        total: hitung('SELECT COUNT(*) AS n FROM users'),
        peternak: hitung(`SELECT COUNT(*) AS n FROM users WHERE peran = 'peternak'`),
        dokter: hitung(`SELECT COUNT(*) AS n FROM users WHERE peran = 'dokter'`),
        admin: hitung(`SELECT COUNT(*) AS n FROM users WHERE peran = 'admin'`),
      },
      scan: {
        total: hitung('SELECT COUNT(*) AS n FROM riwayat'),
        tujuh_hari: hitung(`SELECT COUNT(*) AS n FROM riwayat WHERE created_at >= datetime('now', '-7 days')`),
      },
      laporan: {
        total: hitung('SELECT COUNT(*) AS n FROM laporan_wabah'),
        menunggu: hitung(`SELECT COUNT(*) AS n FROM laporan_wabah WHERE status = 'menunggu'`),
        valid: hitung(`SELECT COUNT(*) AS n FROM laporan_wabah WHERE status = 'valid'`),
        tiga_puluh_hari: hitung(`SELECT COUNT(*) AS n FROM laporan_wabah WHERE created_at >= datetime('now', '-30 days')`),
      },
      sertifikat: {
        menunggu: hitung(`SELECT COUNT(*) AS n FROM sertifikat WHERE status = 'menunggu_validasi'`),
        disetujui: hitung(`SELECT COUNT(*) AS n FROM sertifikat WHERE status = 'disetujui'`),
      },
      token_terjual: hitung('SELECT COALESCE(SUM(jumlah_scan), 0) AS n FROM transaksi'),
      pendapatan: hitung(`SELECT COALESCE(SUM(total), 0) AS n FROM pesanan WHERE status = 'dibayar'`),
      konsultasi: {
        menunggu: hitung(`SELECT COUNT(*) AS n FROM konsultasi WHERE status = 'menunggu'`),
        aktif: hitung(`SELECT COUNT(*) AS n FROM konsultasi WHERE status = 'aktif'`),
        selesai: hitung(`SELECT COUNT(*) AS n FROM konsultasi WHERE status = 'selesai'`),
      },
      dokter_menunggu: hitung(`SELECT COUNT(*) AS n FROM dokter WHERE status = 'menunggu'`),
      penyakit_teratas: penyakit,
      terbaru,
    });
  });

  app.get('/api/admin/pengguna', auth, authPeran('admin'), (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 60);
    const pola = '%' + q.toLowerCase() + '%';

    const baris = db
      .prepare(
        `SELECT u.id, u.nama, u.email, u.peran, u.status, u.no_hp, u.created_at,
                u.sisa_scan,
                (SELECT COUNT(*) FROM riwayat r WHERE r.user_id = u.id) AS total_scan,
                (SELECT status FROM dokter d WHERE d.user_id = u.id) AS status_dokter
         FROM users u
         WHERE (? = '' OR lower(u.nama) LIKE ? OR lower(u.email) LIKE ?)
         ORDER BY u.id DESC LIMIT 60`
      )
      .all(q, pola, pola);

    res.json({
      pengguna: baris.map((b) => ({
        id: Number(b.id),
        nama: b.nama,
        email: b.email,
        peran: b.peran,
        status: b.status || 'aktif',
        no_hp: b.no_hp || '',
        sisa_scan: Number(b.sisa_scan),
        total_scan: Number(b.total_scan),
        status_dokter: b.status_dokter || '',
        created_at: b.created_at,
      })),
    });
  });

  app.put('/api/admin/pengguna/:id', auth, authPeran('admin'), (req, res) => {
    const id = Number(req.params.id) || 0;
    const body = bodyJson(req);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!user) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });

    const nama = String(body.nama === undefined ? user.nama : body.nama).trim().slice(0, 80);
    const email = String(body.email === undefined ? user.email : body.email).trim().toLowerCase();
    const peran = String(body.peran === undefined ? user.peran : body.peran).trim().toLowerCase();
    const status = String(body.status === undefined ? user.status : body.status).trim().toLowerCase();
    const noHp = String(body.no_hp === undefined ? (user.no_hp || '') : body.no_hp).trim().slice(0, 24);
    const sisa = body.sisa_scan === undefined ? Number(user.sisa_scan) : Number(body.sisa_scan);

    if (nama.length < 3) return res.status(400).json({ error: 'Nama minimal 3 karakter.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
    if (!['peternak', 'dokter', 'admin'].includes(peran)) return res.status(400).json({ error: 'Peran tidak valid.' });
    if (!['aktif', 'menunggu'].includes(status)) return res.status(400).json({ error: 'Status akun tidak valid.' });
    if (noHp && !/^[0-9+() -]{8,24}$/.test(noHp)) return res.status(400).json({ error: 'Nomor HP tidak valid.' });
    if (!Number.isInteger(sisa) || sisa < 0 || sisa > 1000000) {
      return res.status(400).json({ error: 'Kuota harus bilangan bulat 0 sampai 1.000.000.' });
    }

    const emailDipakai = db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, id);
    if (emailDipakai) return res.status(409).json({ error: 'Email sudah dipakai akun lain.' });

    const adminAktif = db
      .prepare(`SELECT COUNT(*) AS n FROM users WHERE peran = 'admin' AND status = 'aktif'`)
      .get().n;
    if (user.peran === 'admin' && user.status === 'aktif' && (peran !== 'admin' || status !== 'aktif') && Number(adminAktif) <= 1) {
      return res.status(409).json({ error: 'Minimal harus ada satu admin aktif.' });
    }

    db.prepare(
      `UPDATE users SET nama = ?, email = ?, peran = ?, status = ?, no_hp = ?, sisa_scan = ?
       WHERE id = ?`
    ).run(nama, email, peran, status, noHp || null, sisa, id);
    catatLog(req.userId, 'ubah_pengguna', `${id} ${email} ${peran} ${status}`);

    const terbaru = db.prepare('SELECT id, nama, email, peran, status, no_hp, sisa_scan FROM users WHERE id = ?').get(id);
    res.json({
      pengguna: {
        id: Number(terbaru.id),
        nama: terbaru.nama,
        email: terbaru.email,
        peran: terbaru.peran,
        status: terbaru.status,
        no_hp: terbaru.no_hp || '',
        sisa_scan: Number(terbaru.sisa_scan),
      },
      pesan: 'Data pengguna diperbarui.',
    });
  });

  app.get('/api/admin/dokter', auth, authPeran('admin'), (req, res) => {
    const status = String(req.query.status || '').trim();
    const izin = ['menunggu', 'terverifikasi', 'ditolak'];
    const pakai = izin.includes(status) ? status : null;

    const baris = db
      .prepare(
        `SELECT d.*, u.nama, u.email,
                (SELECT COUNT(*) FROM konsultasi k WHERE k.dokter_id = d.user_id AND k.status = 'selesai') AS selesai,
                (SELECT COUNT(*) FROM konsultasi k WHERE k.dokter_id = d.user_id AND k.status = 'aktif') AS aktif,
                (SELECT COUNT(*) FROM pesan_konsultasi p WHERE p.pengirim_id = d.user_id) AS pesan
         FROM dokter d JOIN users u ON u.id = d.user_id
         WHERE (? IS NULL OR d.status = ?)
         ORDER BY CASE d.status WHEN 'menunggu' THEN 0 ELSE 1 END, d.user_id DESC`
      )
      .all(pakai, pakai);

    res.json({
      dokter: baris.map((b) => ({
        user_id: Number(b.user_id),
        nama: b.nama,
        email: b.email,
        nomor_str: b.nomor_str,
        wilayah: b.wilayah || '',
        status: b.status,
        catatan: b.catatan || '',
        ada_berkas: Boolean(b.berkas),
        jadwal_hari: b.jadwal_hari || '',
        jadwal_jam: b.jadwal_jam || '',
        jadwal: b.jadwal_hari
          ? `${b.jadwal_hari}, ${b.jadwal_jam || ''}`.replace(/, $/, '')
          : '',
        selesai: Number(b.selesai),
        aktif: Number(b.aktif),
        pesan: Number(b.pesan),
        dibuat: b.dibuat,
        diputuskan: b.diputuskan,
      })),
    });
  });

  app.post('/api/admin/dokter', auth, authPeran('admin'), (req, res) => {
    const body = bodyJson(req);
    const nama = String(body.nama || '').trim().slice(0, 80);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const nomorStr = String(body.nomor_str || '').trim().slice(0, 40);
    const wilayah = String(body.wilayah || '').trim().slice(0, 80);
    const noHp = String(body.no_hp || '').trim().slice(0, 24);
    const jadwalHari = String(body.jadwal_hari || 'Senin-Jumat').trim().slice(0, 40) || 'Senin-Jumat';
    const jadwalJam = String(body.jadwal_jam || '08.00-16.00').trim().slice(0, 40) || '08.00-16.00';

    if (nama.length < 3) return res.status(400).json({ error: 'Nama dokter minimal 3 karakter.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
    if (password.length < 6) return res.status(400).json({ error: 'Kata sandi minimal 6 karakter.' });
    if (nomorStr.length < 4) return res.status(400).json({ error: 'Nomor STR minimal 4 karakter.' });
    if (noHp && !/^[0-9+() -]{8,24}$/.test(noHp)) return res.status(400).json({ error: 'Nomor HP tidak valid.' });

    const sudahAda = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (sudahAda) return res.status(409).json({ error: 'Email sudah terdaftar.' });

    const hash = bcrypt.hashSync(password, 10);
    let userId;
    db.exec('BEGIN');
    try {
      const info = db
        .prepare(
          `INSERT INTO users (nama, email, password_hash, peran, status, no_hp, sisa_scan)
           VALUES (?, ?, ?, 'dokter', 'aktif', ?, 3)`
        )
        .run(nama, email, hash, noHp || null);
      userId = Number(info.lastInsertRowid);

      db.prepare(
        `INSERT INTO dokter (user_id, nomor_str, wilayah, status, catatan, jadwal_hari, jadwal_jam, diputuskan)
         VALUES (?, ?, ?, 'terverifikasi', 'Ditambahkan oleh admin', ?, ?, datetime('now'))`
      ).run(userId, nomorStr, wilayah || null, jadwalHari, jadwalJam);

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('[backend] gagal menambah dokter:', err);
      return res.status(500).json({ error: 'Gagal menambahkan akun dokter.' });
    }

    catatLog(req.userId, 'tambah_dokter', `${userId} ${email} ${nomorStr}`);
    res.status(201).json({
      dokter: {
        user_id: userId,
        nama,
        email,
        nomor_str: nomorStr,
        wilayah,
        status: 'terverifikasi',
        jadwal_hari: jadwalHari,
        jadwal_jam: jadwalJam,
      },
      pesan: 'Akun dokter berhasil ditambahkan dan langsung terverifikasi.',
    });
  });

  app.get('/api/admin/dokter/:id/berkas', auth, authPeran('admin'), (req, res) => {
    const baris = db
      .prepare('SELECT berkas FROM dokter WHERE user_id = ?')
      .get(Number(req.params.id) || 0);

    if (!baris || !baris.berkas) {
      return res.status(404).json({ error: 'Berkas STR tidak ditemukan.' });
    }

    if (baris.berkas.startsWith('db:')) {
      const data = db
        .prepare('SELECT nama, mime, isi FROM berkas_str WHERE id = ?')
        .get(Number(baris.berkas.slice(3)) || 0);
      if (!data) return res.status(404).json({ error: 'Berkas STR tidak ditemukan.' });
      res.setHeader('Content-Type', data.mime);
      res.setHeader('Content-Disposition', `inline; filename="${data.nama}"`);
      return res.send(Buffer.from(data.isi, 'base64'));
    }

    const lokasi = path.join(DIR_DATA, baris.berkas);
    if (!lokasi.startsWith(DIR_STR) || !fs.existsSync(lokasi)) {
      return res.status(404).json({ error: 'Berkas STR tidak ditemukan.' });
    }

    res.sendFile(lokasi);
  });

  app.post('/api/admin/dokter/:id/verifikasi', auth, authPeran('admin'), (req, res) => {
    const userId = Number(req.params.id) || 0;
    const body = bodyJson(req);
    const keputusan = String(body.keputusan || '').trim().toLowerCase();
    const catatan = String(body.catatan || '').trim().slice(0, 200);

    if (!['terima', 'tolak'].includes(keputusan)) {
      return res.status(400).json({ error: 'Keputusan harus "terima" atau "tolak".' });
    }

    const baris = db.prepare('SELECT * FROM dokter WHERE user_id = ?').get(userId);
    if (!baris) return res.status(404).json({ error: 'Pengajuan dokter tidak ditemukan.' });

    const status = keputusan === 'terima' ? 'terverifikasi' : 'ditolak';
    if (baris.status === status) {
      return res.status(409).json({ error: 'Pengajuan ini sudah diproses.' });
    }

    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE dokter SET status = ?, catatan = ?, diputuskan = datetime('now') WHERE user_id = ?`
      ).run(status, catatan || null, userId);
      db.prepare('UPDATE users SET peran = ? WHERE id = ?')
        .run(status === 'terverifikasi' ? 'dokter' : 'peternak', userId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('[backend] gagal memverifikasi dokter:', err);
      return res.status(500).json({ error: 'Gagal menyimpan keputusan verifikasi.' });
    }

    const user = db.prepare('SELECT nama, email FROM users WHERE id = ?').get(userId);
    res.json({
      dokter: {
        user_id: userId,
        nama: user.nama,
        email: user.email,
        nomor_str: baris.nomor_str,
        wilayah: baris.wilayah || '',
        status,
        catatan,
        ada_berkas: Boolean(baris.berkas),
        dibuat: baris.dibuat,
        diputuskan: new Date().toISOString(),
      },
      pesan: status === 'terverifikasi'
        ? 'Dokter berhasil diverifikasi.'
        : 'Pengajuan dokter ditolak.',
    });
  });

  app.get('/api/admin/laporan', auth, authPeran('admin'), (req, res) => {
    const status = String(req.query.status || '').trim();
    const izin = ['menunggu', 'valid', 'ditolak'];
    const pakai = izin.includes(status) ? status : null;
    const baris = db
      .prepare(
        `SELECT l.*, u.nama, v.nama AS verifikator
         FROM laporan_wabah l JOIN users u ON u.id = l.user_id
         LEFT JOIN users v ON v.id = l.diverifikasi_oleh
         WHERE (? IS NULL OR l.status = ?)
         ORDER BY CASE l.status WHEN 'menunggu' THEN 0 ELSE 1 END, l.id DESC LIMIT 100`
      )
      .all(pakai, pakai);

    res.json({
      laporan: baris.map((b) => ({
        id: Number(b.id),
        nama: b.nama,
        spesies: b.spesies,
        penyakit: b.penyakit,
        jumlah_sakit: Number(b.jumlah_sakit),
        kecamatan: b.kecamatan,
        catatan: b.catatan || '',
        status: b.status || 'menunggu',
        catatan_admin: b.catatan_admin || '',
        verifikator: b.verifikator || '',
        diverifikasi_at: b.diverifikasi_at || null,
        created_at: b.created_at,
      })),
    });
  });

  app.post('/api/admin/laporan/:id/verifikasi', auth, authPeran('admin'), (req, res) => {
    const id = Number(req.params.id) || 0;
    const body = bodyJson(req);
    const keputusan = String(body.keputusan || '').trim().toLowerCase();
    const catatan = String(body.catatan || '').trim().slice(0, 300);
    if (!['valid', 'ditolak'].includes(keputusan)) {
      return res.status(400).json({ error: 'Keputusan harus "valid" atau "ditolak".' });
    }
    if (keputusan === 'ditolak' && catatan.length < 5) {
      return res.status(400).json({ error: 'Alasan penolakan minimal 5 karakter.' });
    }

    const laporan = db.prepare('SELECT * FROM laporan_wabah WHERE id = ?').get(id);
    if (!laporan) return res.status(404).json({ error: 'Laporan wabah tidak ditemukan.' });
    if (laporan.status === keputusan) {
      return res.status(409).json({ error: 'Laporan sudah diverifikasi dengan status itu.' });
    }

    db.prepare(
      `UPDATE laporan_wabah SET status = ?, catatan_admin = ?, diverifikasi_oleh = ?,
       diverifikasi_at = datetime('now') WHERE id = ?`
    ).run(keputusan, catatan || null, req.userId, id);
    catatLog(req.userId, 'verifikasi_laporan', `${id} ${keputusan}`);

    res.json({
      laporan: {
        id,
        status: keputusan,
        catatan_admin: catatan,
        diverifikasi_at: new Date().toISOString(),
      },
      pesan: keputusan === 'valid'
        ? 'Laporan diverifikasi dan masuk ke peta wabah.'
        : 'Laporan ditolak dan tidak tampil di peta.',
    });
  });

  app.get('/api/admin/penyakit', auth, authPeran('admin'), (_req, res) => {
    const baris = db
      .prepare('SELECT * FROM penyakit ORDER BY nama')
      .all()
      .map((b) => ({
        id: Number(b.id),
        nama: b.nama,
        medis: JSON.parse(b.medis || '[]'),
        herbal: JSON.parse(b.herbal || '[]'),
        sumber: b.sumber || '',
        gejala: b.gejala || '',
        aktif: Boolean(b.aktif),
        updated_at: b.updated_at,
      }));
    res.json({ penyakit: baris });
  });

  app.post('/api/admin/penyakit', auth, authPeran('admin'), (req, res) => {
    const body = bodyJson(req);
    const nama = String(body.nama || '').trim().slice(0, 80);
    const medis = Array.isArray(body.medis) ? body.medis.filter((x) => String(x).trim()).slice(0, 20) : [];
    const herbal = Array.isArray(body.herbal) ? body.herbal.filter((x) => String(x).trim()).slice(0, 20) : [];
    if (nama.length < 3) return res.status(400).json({ error: 'Nama penyakit minimal 3 karakter.' });
    if (!medis.length && !herbal.length) return res.status(400).json({ error: 'Isi minimal satu rekomendasi medis atau herbal.' });

    try {
      const info = db
        .prepare('INSERT INTO penyakit (nama, medis, herbal, sumber, gejala) VALUES (?, ?, ?, ?, ?)')
        .run(nama, JSON.stringify(medis), JSON.stringify(herbal), String(body.sumber || '').slice(0, 500), String(body.gejala || '').slice(0, 500));
      catatLog(req.userId, 'tambah_penyakit', nama);
      res.status(201).json({ id: Number(info.lastInsertRowid), pesan: 'Data penyakit ditambahkan.' });
    } catch {
      res.status(409).json({ error: 'Nama penyakit sudah ada.' });
    }
  });

  app.put('/api/admin/penyakit/:id', auth, authPeran('admin'), (req, res) => {
    const id = Number(req.params.id) || 0;
    const body = bodyJson(req);
    const baris = db.prepare('SELECT * FROM penyakit WHERE id = ?').get(id);
    if (!baris) return res.status(404).json({ error: 'Data penyakit tidak ditemukan.' });
    const nama = String(body.nama === undefined ? baris.nama : body.nama).trim().slice(0, 80);
    const medis = Array.isArray(body.medis) ? body.medis.filter((x) => String(x).trim()).slice(0, 20) : JSON.parse(baris.medis || '[]');
    const herbal = Array.isArray(body.herbal) ? body.herbal.filter((x) => String(x).trim()).slice(0, 20) : JSON.parse(baris.herbal || '[]');
    const aktif = body.aktif === undefined ? Boolean(baris.aktif) : Boolean(body.aktif);
    if (nama.length < 3) return res.status(400).json({ error: 'Nama penyakit minimal 3 karakter.' });
    if (!medis.length && !herbal.length) return res.status(400).json({ error: 'Isi minimal satu rekomendasi medis atau herbal.' });

    try {
      db.prepare(
        `UPDATE penyakit SET nama = ?, medis = ?, herbal = ?, sumber = ?, gejala = ?, aktif = ?,
         updated_at = datetime('now') WHERE id = ?`
      ).run(
        nama,
        JSON.stringify(medis),
        JSON.stringify(herbal),
        String(body.sumber === undefined ? (baris.sumber || '') : body.sumber).slice(0, 500),
        String(body.gejala === undefined ? (baris.gejala || '') : body.gejala).slice(0, 500),
        aktif ? 1 : 0,
        id
      );
      catatLog(req.userId, 'ubah_penyakit', String(id));
      res.json({ pesan: 'Data penyakit diperbarui.' });
    } catch {
      res.status(409).json({ error: 'Nama penyakit sudah dipakai data lain.' });
    }
  });

  app.delete('/api/admin/penyakit/:id', auth, authPeran('admin'), (req, res) => {
    const id = Number(req.params.id) || 0;
    const info = db.prepare('UPDATE penyakit SET aktif = 0, updated_at = datetime(\'now\') WHERE id = ?').run(id);
    if (Number(info.changes) === 0) return res.status(404).json({ error: 'Data penyakit tidak ditemukan.' });
    catatLog(req.userId, 'nonaktif_penyakit', String(id));
    res.json({ pesan: 'Data penyakit dinonaktifkan.' });
  });

  app.get('/api/admin/tarif', auth, authPeran('admin'), (_req, res) => {
    res.json({ tarif: daftarTarif() });
  });

  app.put('/api/admin/tarif/:kunci', auth, authPeran('admin'), (req, res) => {
    const kunci = String(req.params.kunci || '').trim();
    const nilai = Number(bodyJson(req).nilai);
    const izin = ['biaya_layanan', 'biaya_konsultasi', 'biaya_sertifikat'];
    if (!izin.includes(kunci)) return res.status(400).json({ error: 'Kunci tarif tidak dikenal.' });
    if (!Number.isInteger(nilai) || nilai < 0 || nilai > 10000000) {
      return res.status(400).json({ error: 'Tarif harus bilangan bulat 0 sampai 10.000.000.' });
    }
    db.prepare(
      `UPDATE tarif SET nilai = ?, diperbarui = datetime('now') WHERE kunci = ?`
    ).run(nilai, kunci);
    catatLog(req.userId, 'ubah_tarif', `${kunci}=${nilai}`);
    res.json({ pesan: 'Tarif diperbarui.' });
  });

  app.get('/api/admin/transaksi', auth, authPeran('admin'), (_req, res) => {
    const baris = db
      .prepare(
        `SELECT p.*, u.nama, u.email
         FROM pesanan p JOIN users u ON u.id = p.user_id
         ORDER BY p.id DESC LIMIT 100`
      )
      .all()
      .map((b) => ({
        kode: b.kode,
        jenis: b.jenis || 'token',
        nama: b.nama,
        email: b.email,
        nama_paket: b.nama_paket,
        total: Number(b.total),
        status: b.status,
        gateway: b.gateway || 'simulasi',
        created_at: b.created_at,
        dibayar_at: b.dibayar_at || null,
      }));
    const total = db.prepare(`SELECT COALESCE(SUM(total), 0) AS n FROM pesanan WHERE status = 'dibayar'`).get().n;
    res.json({ transaksi: baris, total_pendapatan: Number(total) });
  });

  app.get('/api/admin/log', auth, authPeran('admin'), (_req, res) => {
    const baris = db
      .prepare(
        `SELECT l.*, u.nama FROM log_aktivitas l LEFT JOIN users u ON u.id = l.user_id
         ORDER BY l.id DESC LIMIT 100`
      )
      .all()
      .map((b) => ({
        id: Number(b.id),
        nama: b.nama || 'Sistem',
        aksi: b.aksi,
        detail: b.detail || '',
        created_at: b.created_at,
      }));
    res.json({ log: baris });
  });

  app.get('/api/admin/sertifikat', auth, authPeran('admin'), (_req, res) => {
    const baris = db
      .prepare(
        `SELECT s.*, u.nama AS nama_pemilik, d.nama AS nama_dokter
         FROM sertifikat s JOIN users u ON u.id = s.user_id
         LEFT JOIN users d ON d.id = s.dokter_id
         ORDER BY s.id DESC LIMIT 100`
      )
      .all()
      .map((b) => ({
        id: Number(b.id),
        kode: b.kode || '',
        nama_pemilik: b.nama_pemilik,
        nama_hewan: b.nama_hewan,
        spesies: b.spesies,
        status: b.status,
        biaya: Number(b.biaya),
        nama_dokter: b.nama_dokter || '',
        created_at: b.created_at,
        diputuskan_at: b.diputuskan_at || null,
      }));
    res.json({ sertifikat: baris });
  });
};
