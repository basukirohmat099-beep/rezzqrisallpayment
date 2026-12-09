/**
 * REZZPAYQRIS — Mail service (OTP & notifikasi)
 * Menggunakan SMTP (nodemailer) bila SMTP_HOST di-set, selain itu log ke console.
 */
'use strict';

const nodemailer = require('nodemailer');

let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE) === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

function otpTemplate(name, code, minutes) {
  return `<!doctype html><html><body style="margin:0;background:#04050A;font-family:Arial,sans-serif;color:#E6EAF5">
  <div style="max-width:520px;margin:0 auto;padding:32px 24px">
    <div style="font-size:22px;font-weight:800;letter-spacing:3px;color:#FCEE09">REZZPAYQRIS</div>
    <div style="margin-top:24px;padding:24px;background:#0A0D18;border:1px solid #1d2540;border-left:3px solid #00F0FF">
      <p style="margin:0 0 12px">Halo ${String(name || 'Netrunner').replace(/[<>&"]/g, '')},</p>
      <p style="margin:0 0 16px">Kode verifikasi akun REZZPAYQRIS Anda:</p>
      <div style="font-family:'Courier New',monospace;font-size:34px;letter-spacing:10px;color:#00FF9D;font-weight:700">${code}</div>
      <p style="margin:16px 0 0;color:#8892B0;font-size:13px">Berlaku ${minutes} menit. Jangan bagikan kode ini kepada siapa pun, termasuk tim REZZPAYQRIS.</p>
    </div>
    <p style="color:#4a5375;font-size:12px;margin-top:24px">© REZZPAYQRIS — QRIS Payment Gateway & API Aggregator</p>
  </div></body></html>`;
}

async function sendMail({ to, subject, html, text }) {
  if (!transporter) {
    console.log(`\n[MAIL:DEV] → ${to}\n  Subject: ${subject}\n  ${text || ''}\n`);
    return { delivered: false, dev: true };
  }
  await transporter.sendMail({ from: process.env.MAIL_FROM || 'REZZPAYQRIS <no-reply@rezzpayqris.local>', to, subject, html, text });
  return { delivered: true };
}

async function sendOtp({ to, name, code, ttlSeconds }) {
  const minutes = Math.round(ttlSeconds / 60);
  return sendMail({
    to,
    subject: `[REZZPAYQRIS] Kode Verifikasi: ${code}`,
    html: otpTemplate(name, code, minutes),
    text: `Kode OTP REZZPAYQRIS Anda: ${code} (berlaku ${minutes} menit)`,
  });
}

module.exports = { sendMail, sendOtp, isConfigured: () => Boolean(transporter) };
