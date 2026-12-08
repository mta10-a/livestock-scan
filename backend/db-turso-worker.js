const { parentPort, workerData } = require('node:worker_threads');
const { createClient } = require('@libsql/client');

const client = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN || undefined,
});

let transaksi = null;
const encoder = new TextEncoder();
const flag = new Int32Array(workerData.buffer, 0, 2);

function nilaiAman(nilai) {
  if (typeof nilai === 'bigint') return Number(nilai);
  if (nilai instanceof Uint8Array) return Buffer.from(nilai).toString('base64');
  return nilai;
}

function kirim(hasil) {
  const teks = JSON.stringify(hasil, (_kunci, nilai) => nilaiAman(nilai));
  const bytes = encoder.encode(teks);
  new Uint8Array(workerData.buffer).set(bytes, 8);
  Atomics.store(flag, 1, bytes.length);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}

function target() {
  return transaksi || client;
}

async function jalankan(pesan) {
  const { aksi, sql, args = [] } = pesan;
  if (aksi === 'exec') {
    const teks = String(sql).trim();
    if (/^BEGIN\b/i.test(teks)) {
      if (transaksi) await transaksi.rollback();
      transaksi = await client.transaction('write');
      return {};
    }
    if (/^COMMIT\b/i.test(teks)) {
      if (transaksi) await transaksi.commit();
      transaksi = null;
      return {};
    }
    if (/^ROLLBACK\b/i.test(teks)) {
      if (transaksi) await transaksi.rollback();
      transaksi = null;
      return {};
    }
    if (/^PRAGMA\s+(journal_mode|foreign_keys)\b/i.test(teks)) return {};
    await target().execute(teks);
    return {};
  }

  const hasil = await target().execute({ sql, args });
  if (aksi === 'run') {
    return {
      changes: hasil.rowsAffected,
      lastInsertRowid: hasil.lastInsertRowid === undefined ? 0 : Number(hasil.lastInsertRowid),
    };
  }
  return { rows: hasil.rows };
}

parentPort.on('message', async (pesan) => {
  try {
    const hasil = await jalankan(pesan);
    kirim({ id: pesan.id, ok: true, ...hasil });
  } catch (err) {
    kirim({ id: pesan.id, ok: false, error: err.message || 'Kesalahan database.' });
  }
});
