const nodemailer = require('nodemailer');

const ALAMAT_PENGIRIM =
  process.env.EMAIL_FROM || process.env.SMTP_FROM || process.env.SMTP_USER || '';

let pengirimSmtp;

function emailSiap() {
  if (process.env.RESEND_API_KEY) return Boolean(ALAMAT_PENGIRIM);
  return Boolean(process.env.SMTP_HOST && ALAMAT_PENGIRIM);
}

function isiPesan(kode, jenis = 'verifikasi') {
  const reset = jenis === 'reset';
  const pembuka = reset ? 'Kode OTP untuk mengatur ulang kata sandi akun Anda:' : 'Kode OTP untuk verifikasi akun Anda:';
  const penutup = reset
    ? 'Jika Anda tidak meminta pengaturan ulang kata sandi, abaikan email ini.'
    : 'Jika Anda tidak mendaftar, abaikan email ini.';

  const teks = [
    'LivestockHealth Scan',
    '',
    `Kode OTP Anda: ${kode}`,
    '',
    'Kode berlaku 10 menit. Jangan bagikan kode ini kepada siapa pun.',
    penutup,
  ].join('\n');

  const html = `<!doctype html>
<html lang="id">
  <body style="margin:0;padding:24px;background:#f4f6f3;font-family:Arial,sans-serif;color:#1f2933">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #dfe6dc;border-radius:12px;padding:28px">
      <div style="font-size:18px;font-weight:700;color:#17633f;margin-bottom:20px">LivestockHealth Scan</div>
      <p style="margin:0 0 12px">${pembuka}</p>
      <div style="font-size:34px;font-weight:700;letter-spacing:8px;color:#17633f;margin:18px 0;padding:16px 20px;background:#eef6f0;border-radius:10px;text-align:center">${kode}</div>
      <p style="margin:0 0 8px">Kode berlaku 10 menit.</p>
      <p style="margin:0;color:#5b6770;font-size:13px">Jangan bagikan kode ini kepada siapa pun. ${penutup}</p>
    </div>
  </body>
</html>`;

  return { teks, html };
}

async function kirimLewatResend(email, kode, jenis = 'verifikasi') {
  const pesan = isiPesan(kode, jenis);
  const subjek = jenis === 'reset'
    ? 'Kode Reset Kata Sandi LivestockHealth Scan'
    : 'Kode OTP LivestockHealth Scan';
  const respons = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: ALAMAT_PENGIRIM,
      to: [email],
      subject: subjek,
      text: pesan.teks,
      html: pesan.html,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!respons.ok) {
    const isi = await respons.text();
    throw new Error(`Resend gagal (${respons.status}): ${isi.slice(0, 200)}`);
  }
}

function ambilPengirimSmtp() {
  if (pengirimSmtp) return pengirimSmtp;
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE
    ? String(process.env.SMTP_SECURE).toLowerCase() === 'true'
    : port === 465;
  const auth = process.env.SMTP_USER
    ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    : undefined;

  pengirimSmtp = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  return pengirimSmtp;
}

async function kirimLewatSmtp(email, kode, jenis = 'verifikasi') {
  const pesan = isiPesan(kode, jenis);
  const subjek = jenis === 'reset'
    ? 'Kode Reset Kata Sandi LivestockHealth Scan'
    : 'Kode OTP LivestockHealth Scan';
  await ambilPengirimSmtp().sendMail({
    from: ALAMAT_PENGIRIM,
    to: email,
    subject: subjek,
    text: pesan.teks,
    html: pesan.html,
  });
}

async function kirimOtp(email, kode, jenis = 'verifikasi') {
  let galatResend;
  if (process.env.RESEND_API_KEY) {
    try {
      await kirimLewatResend(email, kode, jenis);
      return;
    } catch (err) {
      galatResend = err;
      if (!process.env.SMTP_HOST) throw err;
    }
  }

  if (process.env.SMTP_HOST) {
    await kirimLewatSmtp(email, kode, jenis);
    return;
  }

  throw galatResend || new Error('Layanan email OTP belum dikonfigurasi.');
}

module.exports = { kirimOtp, emailSiap };
