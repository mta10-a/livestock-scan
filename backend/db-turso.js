const path = require('node:path');
const { Worker } = require('node:worker_threads');

const buffer = new SharedArrayBuffer(16 * 1024 * 1024);
const flag = new Int32Array(buffer, 0, 2);
const worker = new Worker(path.join(__dirname, 'db-turso-worker.js'), {
  workerData: { buffer },
});
worker.unref();

let nomor = 0;

function panggil(aksi, sql, args = []) {
  const id = ++nomor;
  Atomics.store(flag, 0, 0);
  worker.postMessage({ id, aksi, sql, args });
  const status = Atomics.wait(flag, 0, 0, 60000);
  if (status === 'timed-out') throw new Error('Koneksi database melebihi batas waktu.');
  const panjang = Atomics.load(flag, 1);
  const teks = Buffer.from(buffer, 8, panjang).toString('utf8');
  const hasil = JSON.parse(teks);
  if (!hasil.ok) throw new Error(hasil.error || 'Kesalahan database.');
  return hasil;
}

function pecah(sql) {
  if (/^\s*CREATE\s+TRIGGER\b/i.test(sql)) return [sql];
  return String(sql)
    .split(';')
    .map((bagian) => bagian.trim())
    .filter(Boolean);
}

function siapkan(sql, args) {
  const info = /^\s*PRAGMA\s+table_info\(([^)]+)\)\s*;?\s*$/i.exec(sql);
  if (info) {
    const tabel = info[1].replace(/['"]/g, '').trim();
    return { sql: 'SELECT name FROM pragma_table_info(?)', args: [tabel] };
  }
  return { sql, args };
}

const db = {
  exec(sql) {
    for (const bagian of pecah(sql)) panggil('exec', bagian);
  },
  prepare(sql) {
    return {
      get(...args) {
        const s = siapkan(sql, args);
        const hasil = panggil('all', s.sql, s.args);
        return hasil.rows[0];
      },
      all(...args) {
        const s = siapkan(sql, args);
        return panggil('all', s.sql, s.args).rows;
      },
      run(...args) {
        const s = siapkan(sql, args);
        const hasil = panggil('run', s.sql, s.args);
        return {
          changes: hasil.changes,
          lastInsertRowid: hasil.lastInsertRowid,
        };
      },
    };
  },
};

module.exports = db;
