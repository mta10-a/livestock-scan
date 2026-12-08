const { db } = require('./db');

function catatLog(userId, aksi, detail = '') {
  try {
    db.prepare('INSERT INTO log_aktivitas (user_id, aksi, detail) VALUES (?, ?, ?)').run(
      userId ? Number(userId) : null,
      String(aksi || '').slice(0, 80),
      String(detail || '').slice(0, 500)
    );
  } catch {}
}

module.exports = { catatLog };
