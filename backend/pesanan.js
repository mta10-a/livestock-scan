const crypto = require('node:crypto');
const { db } = require('./db');
const midtrans = require('./midtrans');
const { catatLog } = require('./log');

const METODE = {
  qris: 'QRIS',
  va: 'Transfer VA',
  ewallet: 'E-wallet',
  midtrans: 'Midtrans (QRIS/VA/e-wallet)',
  simulasi: 'Simulasi',
};

function kodePesanan() {
  return 'INV-' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

function barisKePesanan(b) {
  return {
    kode: b.kode,
    jenis: b.jenis || 'token',
    ref_id: b.ref_id === null || b.ref_id === undefined ? null : Number(b.ref_id),
    paket: b.paket_kode,
    nama_paket: b.nama_paket,
    jumlah_scan: Number(b.jumlah_scan),
    harga: Number(b.harga),
    biaya_layanan: Number(b.biaya),
    total: Number(b.total),
    metode: b.metode,
    metode_label: METODE[b.metode] || b.metode,
    gateway: b.gateway || 'simulasi',
    gateway_token: b.gateway_token || null,
    redirect_url: b.redirect_url || null,
    status: b.status,
    created_at: b.created_at,
    dibayar_at: b.dibayar_at || null,
  };
}

async function buatPesanan({
  userId,
  jenis,
  refId,
  paketKode,
  namaPaket,
  jumlahScan = 0,
  harga,
  biaya = 0,
  metode,
  konf,
  baseUrl,
}) {
  let kode = kodePesanan();
  while (db.prepare('SELECT 1 FROM pesanan WHERE kode = ?').get(kode)) kode = kodePesanan();

  const total = Number(harga) + Number(biaya);
  db.prepare(
    `INSERT INTO pesanan
     (kode, user_id, paket_kode, nama_paket, jumlah_scan, harga, biaya, total, metode, gateway, jenis, ref_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    kode,
    userId,
    paketKode,
    namaPaket,
    Number(jumlahScan),
    Number(harga),
    Number(biaya),
    total,
    metode,
    konf ? 'midtrans' : 'simulasi',
    jenis,
    refId || null
  );

  const baris = db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode);
  if (!konf) return { pesanan: barisKePesanan(baris) };

  try {
    const pengguna = db.prepare('SELECT nama, email FROM users WHERE id = ?').get(userId);
    const snap = await midtrans.buatTransaksi(konf, baris, pengguna, baseUrl);
    db.prepare('UPDATE pesanan SET gateway_token = ?, redirect_url = ? WHERE kode = ?').run(
      snap.token,
      snap.redirect_url,
      kode
    );
    const terbaru = db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode);
    return { pesanan: barisKePesanan(terbaru) };
  } catch (err) {
    db.prepare('DELETE FROM pesanan WHERE kode = ?').run(kode);
    throw err;
  }
}

function tandaiDibayar(kode) {
  const baris = db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode);
  if (!baris) return null;
  if (baris.status === 'dibayar') return { pesanan: barisKePesanan(baris), baru: false };

  db.exec('BEGIN');
  try {
    const ubah = db
      .prepare(`UPDATE pesanan SET status = 'dibayar', dibayar_at = datetime('now')
                WHERE kode = ? AND status = 'menunggu'`)
      .run(kode);
    if (Number(ubah.changes) === 0) {
      db.exec('ROLLBACK');
      return {
        pesanan: barisKePesanan(db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode)),
        baru: false,
      };
    }

    if (baris.jenis === 'konsultasi' && baris.ref_id) {
      db.prepare(
        `UPDATE konsultasi SET status = 'menunggu', dibayar_at = datetime('now')
         WHERE id = ? AND status IN ('menunggu_pembayaran', 'menunggu')`
      ).run(Number(baris.ref_id));
    } else if (baris.jenis === 'sertifikat' && baris.ref_id) {
      db.prepare(
        `UPDATE sertifikat SET status = 'menunggu_validasi', dibayar_at = datetime('now')
         WHERE id = ? AND status = 'menunggu_pembayaran'`
      ).run(Number(baris.ref_id));
    } else {
      db.prepare('UPDATE users SET sisa_scan = sisa_scan + ? WHERE id = ?').run(
        Number(baris.jumlah_scan),
        baris.user_id
      );
      db.prepare('INSERT INTO transaksi (user_id, kode, jumlah_scan, keterangan) VALUES (?, ?, ?, ?)').run(
        baris.user_id,
        kode,
        Number(baris.jumlah_scan),
        `Pembelian ${baris.nama_paket} (${METODE[baris.metode] || baris.metode})`
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  catatLog(baris.user_id, 'pembayaran_diterima', `${baris.jenis || 'token'} ${kode}`);
  return {
    pesanan: barisKePesanan(db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode)),
    baru: true,
  };
}

function batalkan(kode) {
  const baris = db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode);
  if (!baris) return null;
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE pesanan SET status = 'batal' WHERE kode = ? AND status = 'menunggu'`).run(kode);
    if (baris.jenis === 'konsultasi' && baris.ref_id) {
      db.prepare(`UPDATE konsultasi SET status = 'batal' WHERE id = ? AND status = 'menunggu_pembayaran'`)
        .run(Number(baris.ref_id));
    } else if (baris.jenis === 'sertifikat' && baris.ref_id) {
      db.prepare(`UPDATE sertifikat SET status = 'batal' WHERE id = ? AND status = 'menunggu_pembayaran'`)
        .run(Number(baris.ref_id));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return barisKePesanan(db.prepare('SELECT * FROM pesanan WHERE kode = ?').get(kode));
}

module.exports = {
  METODE,
  kodePesanan,
  barisKePesanan,
  buatPesanan,
  tandaiDibayar,
  batalkan,
};
