const { db } = require('./db');

function ambilTarif(kunci, cadangan = 0) {
  const baris = db.prepare('SELECT nilai FROM tarif WHERE kunci = ?').get(String(kunci));
  return baris ? Number(baris.nilai) : Number(cadangan);
}

function daftarTarif() {
  return db.prepare('SELECT kunci, nilai, keterangan, diperbarui FROM tarif ORDER BY kunci').all().map((b) => ({
    kunci: b.kunci,
    nilai: Number(b.nilai),
    keterangan: b.keterangan || '',
    diperbarui: b.diperbarui,
  }));
}

module.exports = { ambilTarif, daftarTarif };
