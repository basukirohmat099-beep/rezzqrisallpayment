/**
 * =====================================================================
 *   ██████╗ ███████╗███████╗███████╗██████╗  █████╗ ██╗   ██╗
 *   ██╔══██╗██╔════╝╚══███╔╝╚══███╔╝██╔══██╗██╔══██╗╚██╗ ██╔╝
 *   ██████╔╝█████╗    ███╔╝   ███╔╝ ██████╔╝███████║ ╚████╔╝
 *   ██╔══██╗██╔══╝   ███╔╝   ███╔╝  ██╔═══╝ ██╔══██║  ╚██╔╝
 *   ██║  ██║███████╗███████╗███████╗██║     ██║  ██║   ██║  QRIS
 *   ╚═╝  ╚═╝╚══════╝╚══════╝╚══════╝╚═╝     ╚═╝  ╚═╝   ╚═╝
 * ---------------------------------------------------------------------
 *  REZZPAYQRIS — QRIS Payment Gateway & API Aggregator
 *  Server utama Express.js:
 *    /api/auth/*     Login, register + OTP, captcha anti-bot
 *    /api/user/*     Dashboard User (session cookie)
 *    /api/admin/*    Dashboard Admin / Command Center (role admin)
 *    /api/public/*   Checkout & struk publik
 *    /api/v1/*       REST API merchant (header x-api-key)
 *    /pay/:ref, /receipt/:ref, /dashboard, /admin  → halaman HTML
 * =====================================================================
 */
'use strict';

require('dotenv').config();

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const db = require('./services/db');
const qris = require('./services/qrisService');
const webhook = require('./services/webhookService');
const mail = require('./services/mailService');
const auth = require('./middleware/auth');

const { AppError, num } = db;

// ---------------------------------------------------------------------
// CONFIG
// ---------------------------------------------------------------------
const IS_PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const APP_SECRET = process.env.APP_SECRET || process.env.JWT_SECRET || 'dev_only_app_secret';
const TZ_OFFSET = process.env.APP_TZ_OFFSET || '+07:00';
const OTP_TTL = Number(process.env.OTP_TTL_SECONDS || 300);
const OTP_DEV = String(process.env.OTP_DEV_MODE) === 'true' && !IS_PROD;
const SIMULATOR = String(process.env.ALLOW_PAYMENT_SIMULATOR) === 'true';
const PUBLIC_DIR = path.join(__dirname, 'public');

if (IS_PROD) {
  const weak = (v) => !v || v.length < 32 || /ganti|change|dev_only/i.test(v);
  if (weak(process.env.JWT_SECRET) || weak(process.env.APP_SECRET)) {
    console.error('[FATAL] JWT_SECRET & APP_SECRET wajib diisi string acak ≥ 32 karakter di production.');
    process.exit(1);
  }
}

// ---------------------------------------------------------------------
// APP & GLOBAL MIDDLEWARE
// ---------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
if (String(process.env.TRUST_PROXY) === '1') app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
        'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
        'img-src': ["'self'", 'data:', 'blob:'],
        'connect-src': ["'self'"],
        'upgrade-insecure-requests': null,
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '50kb' }));
app.use(cookieParser());

// ---------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const ok = (res, data = null, message = 'OK', status = 200) => res.status(status).json({ success: true, message, data });
const clientIp = (req) => (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const iso = (d) => (d ? new Date(d).toISOString() : null);
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const hmac = (s) => crypto.createHmac('sha256', APP_SECRET).update(String(s)).digest('hex');

function str(v, max = 255) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}
const isEmail = (v) => typeof v === 'string' && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(v);
function isHttpUrl(v) {
  try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol); } catch (_) { return false; }
}
function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}
function paging(req, maxLimit = 100) {
  const page = Math.max(1, toInt(req.query.page) || 1);
  const limit = Math.min(maxLimit, Math.max(1, toInt(req.query.limit) || 20));
  return { page, limit, offset: (page - 1) * limit };
}
/** Awal hari (zona APP_TZ_OFFSET) n hari lalu → Date UTC */
function tzDayStart(daysAgo = 0) {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(TZ_OFFSET) || ['', '+', '07', '00'];
  const offMs = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000;
  const local = new Date(Date.now() + offMs);
  local.setUTCHours(0, 0, 0, 0);
  local.setUTCDate(local.getUTCDate() - daysAgo);
  return new Date(local.getTime() - offMs);
}
function tzMonthStart() {
  const d = tzDayStart(0);
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(TZ_OFFSET) || ['', '+', '07', '00'];
  const offMs = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000;
  const local = new Date(d.getTime() + offMs);
  local.setUTCDate(1);
  return new Date(local.getTime() - offMs);
}
function lastNDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = tzDayStart(i);
    const m = /^([+-])(\d{2}):(\d{2})$/.exec(TZ_OFFSET) || ['', '+', '07', '00'];
    const offMs = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000;
    out.push(new Date(d.getTime() + offMs).toISOString().slice(0, 10));
  }
  return out;
}
async function audit(actorId, action, target = null, meta = null, ip = null) {
  try {
    await db.query('INSERT INTO audit_logs (actor_id, action, target, meta, ip_address) VALUES (?,?,?,?,?)',
      [actorId, action, target, meta ? JSON.stringify(meta).slice(0, 4000) : null, ip]);
  } catch (e) { console.error('[AUDIT]', e.message); }
}
function publicUser(u) {
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, status: u.status,
    balance: Number(u.balance), api_key_prefix: u.api_key_prefix, has_api_key: Boolean(u.api_key_prefix),
    webhook_url: u.webhook_url, email_verified: Boolean(u.email_verified_at),
    last_login_at: iso(u.last_login_at), created_at: iso(u.created_at),
  };
}
function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new AppError(422, 'Password minimal 8 karakter');
  if (pw.length > 72) throw new AppError(422, 'Password maksimal 72 karakter');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw new AppError(422, 'Password wajib kombinasi huruf & angka');
}

// ---------------------------------------------------------------------
// RATE LIMITERS
// ---------------------------------------------------------------------
const limiterBase = { standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res, _n, opt) => res.status(opt.statusCode).json({ success: false, code: 'RATE_LIMITED', message: 'Terlalu banyak permintaan. Coba lagi nanti.' }) };
const authLimiter = rateLimit({ ...limiterBase, windowMs: 15 * 60 * 1000, limit: 30 });
const otpLimiter = rateLimit({ ...limiterBase, windowMs: 15 * 60 * 1000, limit: 12 });
const publicLimiter = rateLimit({ ...limiterBase, windowMs: 60 * 1000, limit: 120 });
const apiLimiter = rateLimit({
  ...limiterBase, windowMs: 60 * 1000, limit: 180,
  keyGenerator: (req) => (req.get('x-api-key') ? `k:${sha256(req.get('x-api-key')).slice(0, 24)}` : ipKeyGenerator(req.ip)),
});
const dashLimiter = rateLimit({ ...limiterBase, windowMs: 60 * 1000, limit: 300 });

// =====================================================================
// ANTI-BOT: Captcha matematika bertanda tangan HMAC + honeypot + min fill time
// =====================================================================
const usedCaptcha = new Map(); // nonce → expiry (anti replay)
setInterval(() => { const now = Date.now(); for (const [k, v] of usedCaptcha) if (v < now) usedCaptcha.delete(k); }, 60000).unref();

function makeCaptcha() {
  const ops = ['+', '-', '×'];
  const op = ops[crypto.randomInt(ops.length)];
  let a = crypto.randomInt(2, 20);
  let b = crypto.randomInt(1, 10);
  if (op === '-' && b > a) [a, b] = [b, a];
  const answer = op === '+' ? a + b : op === '-' ? a - b : a * b;
  const issued = Date.now();
  const nonce = crypto.randomBytes(8).toString('hex');
  return { question: `${a} ${op} ${b} = ?`, token: `${issued}.${nonce}.${hmac(`${issued}.${nonce}.${answer}`)}` };
}
function verifyAntiBot(body) {
  if (body.website) throw new AppError(400, 'Permintaan ditolak (bot terdeteksi).'); // honeypot
  const [issued, nonce, sig] = String(body.captcha_token || '').split('.');
  const age = Date.now() - Number(issued);
  if (!issued || !nonce || !sig || !Number.isFinite(age)) throw new AppError(400, 'Captcha tidak valid, muat ulang captcha.');
  if (age < 1500) throw new AppError(400, 'Terlalu cepat — verifikasi anti-bot gagal.');
  if (age > 10 * 60 * 1000) throw new AppError(400, 'Captcha kedaluwarsa, muat ulang captcha.');
  if (usedCaptcha.has(nonce)) throw new AppError(400, 'Captcha sudah dipakai, muat ulang captcha.');
  const expected = hmac(`${issued}.${nonce}.${toInt(body.captcha_answer)}`);
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new AppError(400, 'Jawaban captcha salah.');
  usedCaptcha.set(nonce, Date.now() + 11 * 60 * 1000);
}

// =====================================================================
// AUTH API
// =====================================================================
const authRouter = express.Router();

authRouter.get('/captcha', (req, res) => ok(res, makeCaptcha()));

async function issueOtp({ email, name, payload, ip }) {
  const last = await db.one(
    "SELECT created_at FROM otp_codes WHERE email = ? AND purpose = 'register' ORDER BY id DESC LIMIT 1", [email]);
  if (last && Date.now() - new Date(last.created_at).getTime() < 60 * 1000) {
    throw new AppError(429, 'Tunggu 60 detik sebelum meminta kode OTP baru.');
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.query(
    `INSERT INTO otp_codes (email, purpose, code_hash, payload, ip_address, expires_at) VALUES (?, 'register', ?, ?, ?, ?)`,
    [email, hmac(`${email}:${code}`), JSON.stringify(payload), ip, new Date(Date.now() + OTP_TTL * 1000)]
  );
  await mail.sendOtp({ to: email, name, code, ttlSeconds: OTP_TTL });
  if (OTP_DEV) console.log(`[OTP:DEV] ${email} → ${code}`);
  return { email, ttl_seconds: OTP_TTL, resend_in: 60, ...(OTP_DEV ? { dev_otp: code } : {}) };
}

authRouter.post('/register', authLimiter, ah(async (req, res) => {
  const s = await db.getSettings();
  if (s.register_enabled === '0') throw new AppError(403, 'Pendaftaran merchant baru sedang ditutup.');
  verifyAntiBot(req.body);

  const name = str(req.body.name, 100);
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = str(req.body.phone, 30);
  const password = req.body.password;
  if (!name || name.length < 3) throw new AppError(422, 'Nama minimal 3 karakter');
  if (!isEmail(email)) throw new AppError(422, 'Format email tidak valid');
  if (phone && !/^\+?\d{9,15}$/.test(phone.replace(/[\s-]/g, ''))) throw new AppError(422, 'Nomor WhatsApp tidak valid');
  validatePassword(password);
  if (await db.one('SELECT id FROM users WHERE email = ?', [email])) throw new AppError(409, 'Email sudah terdaftar, silakan login.');

  const passwordHash = await bcrypt.hash(password, 12);
  const data = await issueOtp({ email, name, ip: clientIp(req), payload: { name, phone: phone ? phone.replace(/[\s-]/g, '') : null, password_hash: passwordHash } });
  ok(res, data, `Kode OTP dikirim ke ${email}`);
}));

authRouter.post('/resend-otp', otpLimiter, ah(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const prev = await db.one(
    "SELECT * FROM otp_codes WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL ORDER BY id DESC LIMIT 1", [email]);
  if (!prev) throw new AppError(404, 'Sesi pendaftaran tidak ditemukan, silakan daftar ulang.');
  const payload = JSON.parse(prev.payload || '{}');
  const data = await issueOtp({ email, name: payload.name, payload, ip: clientIp(req) });
  ok(res, data, 'Kode OTP baru telah dikirim');
}));

authRouter.post('/verify-otp', otpLimiter, ah(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').replace(/\D/g, '');
  const otp = await db.one(
    "SELECT * FROM otp_codes WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL ORDER BY id DESC LIMIT 1", [email]);
  if (!otp) throw new AppError(400, 'Kode OTP tidak ditemukan. Minta kode baru.');
  if (new Date(otp.expires_at).getTime() < Date.now()) throw new AppError(400, 'Kode OTP kedaluwarsa. Minta kode baru.');
  if (otp.attempts >= 5) throw new AppError(429, 'Terlalu banyak percobaan salah. Minta kode OTP baru.');
  const a = Buffer.from(hmac(`${email}:${code}`));
  const b = Buffer.from(otp.code_hash);
  if (code.length !== 6 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    await db.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', [otp.id]);
    throw new AppError(400, `Kode OTP salah. Sisa percobaan: ${Math.max(0, 4 - otp.attempts)}`);
  }

  const payload = JSON.parse(otp.payload || '{}');
  const userId = await db.withTransaction(async (tx) => {
    const consumed = await tx.query('UPDATE otp_codes SET consumed_at = UTC_TIMESTAMP() WHERE id = ? AND consumed_at IS NULL', [otp.id]);
    if (!consumed.affectedRows) throw new AppError(409, 'Kode OTP sudah digunakan.');
    try {
      const r = await tx.query(
        `INSERT INTO users (name, email, phone, password_hash, role, status, webhook_secret, email_verified_at, last_login_at, last_login_ip)
         VALUES (?,?,?,?, 'user', 'active', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?)`,
        [payload.name, email, payload.phone, payload.password_hash, webhook.generateSecret(), clientIp(req)]
      );
      return r.insertId;
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'Email sudah terdaftar, silakan login.');
      throw err;
    }
  });
  const user = await db.one('SELECT * FROM users WHERE id = ?', [userId]);
  auth.signSession(res, user);
  await audit(userId, 'user.register', email, null, clientIp(req));
  ok(res, { user: publicUser(user), redirect: '/dashboard' }, 'Akun REZZPAYQRIS berhasil diaktifkan');
}));

const DUMMY_HASH = bcrypt.hashSync('rezzpayqris-dummy-password', 10);
authRouter.post('/login', authLimiter, ah(async (req, res) => {
  verifyAntiBot(req.body);
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = isEmail(email) ? await db.one('SELECT * FROM users WHERE email = ?', [email]) : null;
  const valid = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !valid) {
    await audit(user ? user.id : null, 'auth.login_failed', email, null, clientIp(req));
    throw new AppError(401, 'Email atau password salah.');
  }
  if (user.status !== 'active') throw new AppError(403, 'Akun Anda ditangguhkan. Hubungi admin REZZPAYQRIS.');
  await db.query('UPDATE users SET last_login_at = UTC_TIMESTAMP(), last_login_ip = ? WHERE id = ?', [clientIp(req), user.id]);
  auth.signSession(res, user);
  await audit(user.id, 'auth.login', email, null, clientIp(req));
  ok(res, { user: publicUser(user), redirect: user.role === 'admin' ? '/admin' : '/dashboard' }, 'Login berhasil');
}));

authRouter.post('/logout', (req, res) => { auth.clearSession(res); ok(res, null, 'Logout berhasil'); });

authRouter.get('/me', auth.requireAuth, (req, res) => ok(res, publicUser(req.user)));

/** Cek sesi tanpa error 401 (dipakai halaman login untuk auto-redirect) */
authRouter.get('/session', ah(async (req, res) => {
  const user = await auth.loadSessionUser(req);
  ok(res, { authenticated: Boolean(user), user: user ? publicUser(user) : null });
}));

app.use('/api/auth', authRouter);

// =====================================================================
// PUBLIC API (checkout & receipt)
// =====================================================================
const publicRouter = express.Router();
publicRouter.use(publicLimiter);

publicRouter.get('/config', ah(async (req, res) => {
  const s = await db.getSettings();
  ok(res, {
    app_name: 'REZZPAYQRIS',
    app_url: APP_URL,
    simulator: SIMULATOR,
    provider: qris.getWorkerState().provider,
    fee_percent: num(s.fee_percent),
    fee_flat: num(s.fee_flat),
    min_transaction: num(s.min_transaction),
    max_transaction: num(s.max_transaction),
    min_withdraw: num(s.min_withdraw),
    withdraw_fee: num(s.withdraw_fee),
    maintenance: s.maintenance_mode === '1',
    register_enabled: s.register_enabled !== '0',
    announcement: s.announcement || '',
  });
}));

async function findByReference(ref) {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(String(ref))) throw new AppError(404, 'Invoice tidak ditemukan');
  const trx = await db.one(
    `SELECT t.*, u.name AS merchant_name FROM transactions t JOIN users u ON u.id = t.user_id WHERE t.reference_id = ?`, [ref]);
  if (!trx) throw new AppError(404, 'Invoice tidak ditemukan');
  if (trx.status === 'PENDING' && new Date(trx.expired_at).getTime() < Date.now()) {
    await qris.expirePending({ low: trx.total_amount, high: trx.total_amount });
    trx.status = 'EXPIRED';
  }
  return trx;
}

publicRouter.get('/pay/:ref', ah(async (req, res) => {
  const trx = await findByReference(req.params.ref);
  const s = await db.getSettings();
  const data = {
    trx_id: trx.trx_id,
    reference_id: trx.reference_id,
    merchant_ref: trx.merchant_ref,
    merchant_name: trx.type === 'topup' ? 'REZZPAYQRIS · Topup Saldo' : trx.merchant_name,
    qris_name: s.merchant_display_name || 'REZZPAYQRIS',
    type: trx.type,
    description: trx.description,
    amount: Number(trx.amount),
    unique_code: Number(trx.unique_code),
    total_amount: Number(trx.total_amount),
    status: trx.status,
    expired_at: iso(trx.expired_at),
    paid_at: iso(trx.paid_at),
    created_at: iso(trx.created_at),
    server_time: new Date().toISOString(),
    redirect_url: trx.status === 'PAID' ? trx.redirect_url : null,
    simulator: SIMULATOR,
  };
  if (trx.status === 'PENDING' && req.query.qr !== '0') {
    data.qr_image = await qris.qrImage(trx.qris_payload);
    data.qris_string = trx.qris_payload;
  }
  res.set('Cache-Control', 'no-store');
  ok(res, data);
}));

publicRouter.post('/pay/:ref/simulate', auth.csrfGuard, ah(async (req, res) => {
  if (!SIMULATOR) throw new AppError(403, 'Simulator pembayaran dinonaktifkan.');
  const trx = await findByReference(req.params.ref);
  if (trx.status !== 'PENDING') throw new AppError(409, `Invoice berstatus ${trx.status}`);
  const result = await qris.simulateMutation(Number(trx.total_amount), 'SIMULATOR-CHECKOUT');
  ok(res, result, 'Mutasi simulasi diproses');
}));

publicRouter.get('/receipt/:ref', ah(async (req, res) => {
  const trx = await findByReference(req.params.ref);
  if (trx.status !== 'PAID') throw new AppError(404, 'Struk hanya tersedia untuk transaksi berstatus PAID');
  const mutation = trx.mutation_id ? await db.one('SELECT issuer, provider_ref FROM mutations WHERE id = ?', [trx.mutation_id]) : null;
  ok(res, {
    trx_id: trx.trx_id,
    reference_id: trx.reference_id,
    merchant_ref: trx.merchant_ref,
    merchant_name: trx.type === 'topup' ? 'REZZPAYQRIS · Topup Saldo' : trx.merchant_name,
    type: trx.type,
    description: trx.description,
    customer_name: trx.customer_name,
    amount: Number(trx.amount),
    unique_code: Number(trx.unique_code),
    total_amount: Number(trx.total_amount),
    status: trx.status,
    paid_via: trx.paid_via,
    issuer: mutation ? mutation.issuer : null,
    rrn: mutation ? mutation.provider_ref : null,
    paid_at: iso(trx.paid_at),
    created_at: iso(trx.created_at),
    verify_hash: hmac(`receipt:${trx.trx_id}:${trx.total_amount}`).slice(0, 16).toUpperCase(),
  });
}));

app.use('/api/public', publicRouter);

// =====================================================================
// REST API v1 — MERCHANT (x-api-key)
// =====================================================================
const v1 = express.Router();
v1.use(apiLimiter, auth.requireApiKey);

v1.get('/ping', (req, res) => ok(res, { merchant: req.merchant.name, mode: 'live', server_time: new Date().toISOString() }, 'pong'));

v1.post('/qris/create', ah(async (req, res) => {
  const b = req.body || {};
  const callbackUrl = str(b.callback_url, 500);
  const redirectUrl = str(b.redirect_url, 500);
  if (callbackUrl && !isHttpUrl(callbackUrl)) throw new AppError(422, 'callback_url harus URL http/https');
  if (redirectUrl && !isHttpUrl(redirectUrl)) throw new AppError(422, 'redirect_url harus URL http/https');
  const customerEmail = str(b.customer_email, 190);
  if (customerEmail && !isEmail(customerEmail)) throw new AppError(422, 'customer_email tidak valid');
  const merchantRef = str(b.merchant_ref ?? b.order_id, 100);
  if (merchantRef && !/^[\w.\-:#/]{1,100}$/.test(merchantRef)) throw new AppError(422, 'merchant_ref hanya boleh huruf, angka, dan . - _ : # /');

  const trx = await qris.createTransaction({
    user: req.merchant,
    type: 'payment',
    amount: b.amount,
    merchantRef,
    customerName: str(b.customer_name, 100),
    customerEmail,
    description: str(b.description, 255),
    callbackUrl,
    redirectUrl,
    expiredMinutes: b.expired_minutes,
  });
  const data = qris.formatTransaction(trx, { includeQris: true });
  if (b.with_qr_image !== false) data.qr_image = await qris.qrImage(trx.qris_payload);
  ok(res, data, 'Invoice QRIS berhasil dibuat', 201);
}));

async function findMerchantTrx(merchantId, id) {
  const trx = await db.one(
    `SELECT * FROM transactions WHERE user_id = ? AND (trx_id = ? OR reference_id = ? OR merchant_ref = ?)
     ORDER BY id DESC LIMIT 1`, [merchantId, id, id, id]);
  if (!trx) throw new AppError(404, 'Transaksi tidak ditemukan');
  if (trx.status === 'PENDING' && new Date(trx.expired_at).getTime() < Date.now()) {
    await qris.expirePending({ low: trx.total_amount, high: trx.total_amount });
    return db.one('SELECT * FROM transactions WHERE id = ?', [trx.id]);
  }
  return trx;
}

v1.get('/qris/status/:id', ah(async (req, res) => {
  const trx = await findMerchantTrx(req.merchant.id, req.params.id);
  ok(res, qris.formatTransaction(trx, { includeQris: true }));
}));

v1.post('/qris/cancel/:id', ah(async (req, res) => {
  const trx = await findMerchantTrx(req.merchant.id, req.params.id);
  const updated = await qris.cancelTransaction(trx);
  ok(res, qris.formatTransaction(updated), 'Invoice dibatalkan');
}));

v1.get('/transactions', ah(async (req, res) => {
  const { page, limit, offset } = paging(req, 100);
  const where = ['user_id = ?', "type = 'payment'"];
  const params = [req.merchant.id];
  if (['PENDING', 'PAID', 'EXPIRED', 'CANCELLED'].includes(String(req.query.status))) { where.push('status = ?'); params.push(req.query.status); }
  const [{ total }] = await db.query(`SELECT COUNT(*) total FROM transactions WHERE ${where.join(' AND ')}`, params);
  const rows = await db.query(`SELECT * FROM transactions WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  ok(res, { items: rows.map((t) => qris.formatTransaction(t)), page, limit, total: Number(total) });
}));

v1.get('/balance', ah(async (req, res) => {
  const u = await db.one('SELECT balance FROM users WHERE id = ?', [req.merchant.id]);
  const pending = await db.one("SELECT COALESCE(SUM(amount),0) s FROM withdrawals WHERE user_id = ? AND status = 'PENDING'", [req.merchant.id]);
  ok(res, { balance: Number(u.balance), withdraw_pending: Number(pending.s), currency: 'IDR' });
}));

app.use('/api/v1', v1);

// =====================================================================
// USER DASHBOARD API
// =====================================================================
const userRouter = express.Router();
userRouter.use(dashLimiter, auth.csrfGuard, auth.requireAuth);

userRouter.get('/overview', ah(async (req, res) => {
  const uid = req.user.id;
  const today = tzDayStart(0);
  const month = tzMonthStart();
  const week = tzDayStart(6);
  const [stats] = await db.query(
    `SELECT
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN total_amount END),0) AS today_volume,
       COALESCE(SUM(status='PAID' AND paid_at >= ?),0) AS today_count,
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN net_amount END),0) AS month_net,
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN 1 END),0) AS month_count,
       COALESCE(SUM(status='PENDING'),0) AS pending_count,
       COALESCE(SUM(status='PAID'),0) AS paid_total,
       COUNT(*) AS all_total
     FROM transactions WHERE user_id = ? AND type = 'payment'`,
    [today, today, month, month, uid]
  );
  const chartRows = await db.query(
    `SELECT DATE_FORMAT(CONVERT_TZ(paid_at,'+00:00',?),'%Y-%m-%d') d,
            SUM(CASE WHEN type='payment' THEN total_amount ELSE 0 END) volume,
            SUM(CASE WHEN type='topup' THEN total_amount ELSE 0 END) topup,
            SUM(type='payment') cnt
     FROM transactions WHERE user_id = ? AND status = 'PAID' AND paid_at >= ? GROUP BY d`,
    [TZ_OFFSET, uid, week]
  );
  const map = Object.fromEntries(chartRows.map((r) => [r.d, r]));
  const chart = lastNDays(7).map((d) => ({
    date: d, volume: Number(map[d]?.volume || 0), topup: Number(map[d]?.topup || 0), count: Number(map[d]?.cnt || 0),
  }));
  const recent = await db.query('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 6', [uid]);
  const wdPending = await db.one("SELECT COALESCE(SUM(amount),0) s, COUNT(*) c FROM withdrawals WHERE user_id = ? AND status='PENDING'", [uid]);
  const s = await db.getSettings();
  const all = Number(stats.all_total);
  ok(res, {
    user: publicUser(req.user),
    stats: {
      balance: Number(req.user.balance),
      today_volume: Number(stats.today_volume),
      today_count: Number(stats.today_count),
      month_net: Number(stats.month_net),
      month_count: Number(stats.month_count),
      pending_count: Number(stats.pending_count),
      success_rate: all ? Math.round((Number(stats.paid_total) / all) * 1000) / 10 : 0,
      withdraw_pending: Number(wdPending.s),
      withdraw_pending_count: Number(wdPending.c),
    },
    chart,
    recent: recent.map((t) => qris.formatTransaction(t)),
    announcement: s.announcement || '',
  });
}));

userRouter.get('/transactions', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const where = ['user_id = ?'];
  const params = [req.user.id];
  if (['PENDING', 'PAID', 'EXPIRED', 'CANCELLED'].includes(String(req.query.status))) { where.push('status = ?'); params.push(req.query.status); }
  if (['payment', 'topup'].includes(String(req.query.type))) { where.push('type = ?'); params.push(req.query.type); }
  const q = str(req.query.q, 100);
  if (q) { where.push('(trx_id LIKE ? OR merchant_ref LIKE ? OR customer_name LIKE ? OR CAST(total_amount AS CHAR) = ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`, q); }
  const w = where.join(' AND ');
  const [{ total }] = await db.query(`SELECT COUNT(*) total FROM transactions WHERE ${w}`, params);
  const rows = await db.query(`SELECT * FROM transactions WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  ok(res, { items: rows.map((t) => qris.formatTransaction(t)), page, limit, total: Number(total) });
}));

userRouter.get('/ledger', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const [{ total }] = await db.query('SELECT COUNT(*) total FROM balance_ledger WHERE user_id = ?', [req.user.id]);
  const rows = await db.query('SELECT * FROM balance_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', [req.user.id, limit, offset]);
  ok(res, { items: rows.map((r) => ({ ...r, amount: Number(r.amount), balance_after: Number(r.balance_after), created_at: iso(r.created_at) })), page, limit, total: Number(total) });
}));

userRouter.post('/topup', ah(async (req, res) => {
  const amount = toInt(req.body.amount);
  const trx = await qris.createTransaction({ user: req.user, type: 'topup', amount, description: 'Topup saldo REZZPAYQRIS' });
  await audit(req.user.id, 'user.topup_create', trx.trx_id, { amount }, clientIp(req));
  ok(res, qris.formatTransaction(trx), 'Invoice topup dibuat', 201);
}));

const WD_METHODS = ['BCA', 'BRI', 'BNI', 'MANDIRI', 'BSI', 'CIMB', 'PERMATA', 'SEABANK', 'JAGO', 'DANA', 'OVO', 'GOPAY', 'SHOPEEPAY', 'LINKAJA'];

userRouter.get('/withdrawals', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const [{ total }] = await db.query('SELECT COUNT(*) total FROM withdrawals WHERE user_id = ?', [req.user.id]);
  const rows = await db.query('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', [req.user.id, limit, offset]);
  const s = await db.getSettings();
  ok(res, {
    items: rows.map(formatWithdrawal), page, limit, total: Number(total),
    methods: WD_METHODS, min_withdraw: num(s.min_withdraw), withdraw_fee: num(s.withdraw_fee), balance: Number(req.user.balance),
  });
}));

function formatWithdrawal(w) {
  return { ...w, amount: Number(w.amount), fee: Number(w.fee), net_amount: Number(w.net_amount),
    processed_at: iso(w.processed_at), created_at: iso(w.created_at), updated_at: iso(w.updated_at) };
}

userRouter.post('/withdrawals', ah(async (req, res) => {
  const s = await db.getSettings();
  const amount = toInt(req.body.amount);
  const method = String(req.body.method || '').toUpperCase();
  const accountNumber = String(req.body.account_number || '').replace(/[\s-]/g, '');
  const accountName = str(req.body.account_name, 100);
  const minWd = num(s.min_withdraw, 50000);
  const fee = num(s.withdraw_fee, 0);
  if (!Number.isInteger(amount) || amount < minWd) throw new AppError(422, `Minimal penarikan Rp${minWd.toLocaleString('id-ID')}`);
  if (amount - fee <= 0) throw new AppError(422, 'Nominal tidak mencukupi biaya penarikan');
  if (!WD_METHODS.includes(method)) throw new AppError(422, 'Metode penarikan tidak didukung');
  if (!/^\d{6,30}$/.test(accountNumber)) throw new AppError(422, 'Nomor rekening / e-wallet tidak valid');
  if (!accountName || accountName.length < 3) throw new AppError(422, 'Nama pemilik rekening wajib diisi');

  const me = await db.one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await bcrypt.compare(String(req.body.password || ''), me.password_hash))) throw new AppError(401, 'Password konfirmasi salah');

  const pendingCount = await db.one("SELECT COUNT(*) c FROM withdrawals WHERE user_id = ? AND status = 'PENDING'", [req.user.id]);
  if (Number(pendingCount.c) >= 3) throw new AppError(429, 'Maksimal 3 penarikan PENDING sekaligus');

  const wdId = qris.genId('WD');
  await db.withTransaction(async (tx) => {
    const r = await tx.query('UPDATE users SET balance = balance - ? WHERE id = ? AND balance >= ?', [amount, req.user.id, amount]);
    if (!r.affectedRows) throw new AppError(400, 'Saldo tidak mencukupi');
    const u = await tx.one('SELECT balance FROM users WHERE id = ?', [req.user.id]);
    await tx.query(
      `INSERT INTO withdrawals (wd_id, user_id, amount, fee, net_amount, method, account_number, account_name) VALUES (?,?,?,?,?,?,?,?)`,
      [wdId, req.user.id, amount, fee, amount - fee, method, accountNumber, accountName]);
    await tx.query(
      `INSERT INTO balance_ledger (user_id, direction, amount, balance_after, source, ref_id, description) VALUES (?, 'debit', ?, ?, 'withdraw', ?, ?)`,
      [req.user.id, amount, u.balance, wdId, `Penarikan ke ${method} ${accountNumber.slice(0, 3)}••••${accountNumber.slice(-3)}`]);
  });
  await audit(req.user.id, 'user.withdraw_request', wdId, { amount, method }, clientIp(req));
  ok(res, formatWithdrawal(await db.one('SELECT * FROM withdrawals WHERE wd_id = ?', [wdId])), 'Permintaan penarikan dikirim', 201);
}));

// ---------- Developer: API key & webhook ----------
userRouter.get('/developer', ah(async (req, res) => {
  const u = await db.one('SELECT api_key_prefix, api_key_created_at, webhook_url, webhook_secret FROM users WHERE id = ?', [req.user.id]);
  ok(res, {
    has_api_key: Boolean(u.api_key_prefix),
    api_key_prefix: u.api_key_prefix,
    api_key_created_at: iso(u.api_key_created_at),
    webhook_url: u.webhook_url,
    webhook_secret: u.webhook_secret,
    base_url: `${APP_URL}/api/v1`,
  });
}));

userRouter.post('/developer/api-key', ah(async (req, res) => {
  const k = auth.generateApiKey();
  await db.query('UPDATE users SET api_key_hash = ?, api_key_prefix = ?, api_key_created_at = UTC_TIMESTAMP() WHERE id = ?', [k.hash, k.prefix, req.user.id]);
  await audit(req.user.id, 'user.api_key_regenerate', null, { prefix: k.prefix }, clientIp(req));
  ok(res, { api_key: k.key, api_key_prefix: k.prefix }, 'API key baru dibuat. Simpan sekarang — tidak akan ditampilkan lagi!');
}));

userRouter.put('/developer/webhook', ah(async (req, res) => {
  const url = str(req.body.webhook_url, 500);
  if (url && !isHttpUrl(url)) throw new AppError(422, 'Webhook URL harus diawali http:// atau https://');
  if (url) {
    try { await webhook.assertSafeUrl(url); } catch (e) { throw new AppError(422, e.message); }
  }
  await db.query('UPDATE users SET webhook_url = ? WHERE id = ?', [url, req.user.id]);
  await audit(req.user.id, 'user.webhook_update', url, null, clientIp(req));
  ok(res, { webhook_url: url }, 'Webhook URL disimpan');
}));

userRouter.post('/developer/webhook-secret', ah(async (req, res) => {
  const secret = webhook.generateSecret();
  await db.query('UPDATE users SET webhook_secret = ? WHERE id = ?', [secret, req.user.id]);
  await audit(req.user.id, 'user.webhook_secret_regenerate', null, null, clientIp(req));
  ok(res, { webhook_secret: secret }, 'Webhook secret diperbarui');
}));

userRouter.post('/developer/webhook-test', ah(async (req, res) => {
  const u = await db.one('SELECT id, webhook_url FROM users WHERE id = ?', [req.user.id]);
  const result = await webhook.sendTest(u);
  ok(res, result, result.ok ? 'Webhook uji berhasil diterima server Anda' : 'Webhook uji gagal — lihat detail respons');
}));

userRouter.get('/developer/webhook-logs', ah(async (req, res) => {
  const rows = await db.query(
    `SELECT w.id, w.event, w.url, w.status, w.attempts, w.max_attempts, w.response_code, w.response_body, w.duration_ms,
            w.next_retry_at, w.created_at, w.last_attempt_at, t.trx_id
     FROM webhook_logs w LEFT JOIN transactions t ON t.id = w.transaction_id
     WHERE w.user_id = ? ORDER BY w.id DESC LIMIT 30`, [req.user.id]);
  ok(res, rows.map((r) => ({ ...r, next_retry_at: iso(r.next_retry_at), created_at: iso(r.created_at), last_attempt_at: iso(r.last_attempt_at) })));
}));

userRouter.post('/developer/webhook-logs/:id/retry', ah(async (req, res) => {
  const log = await db.one('SELECT id FROM webhook_logs WHERE id = ? AND user_id = ?', [toInt(req.params.id), req.user.id]);
  if (!log) throw new AppError(404, 'Log webhook tidak ditemukan');
  ok(res, await webhook.manualRetry(log.id), 'Webhook dikirim ulang');
}));

// ---------- Profile ----------
userRouter.put('/profile', ah(async (req, res) => {
  const name = str(req.body.name, 100);
  const phone = str(req.body.phone, 30);
  if (!name || name.length < 3) throw new AppError(422, 'Nama minimal 3 karakter');
  if (phone && !/^\+?\d{9,15}$/.test(phone.replace(/[\s-]/g, ''))) throw new AppError(422, 'Nomor WhatsApp tidak valid');
  await db.query('UPDATE users SET name = ?, phone = ? WHERE id = ?', [name, phone ? phone.replace(/[\s-]/g, '') : null, req.user.id]);
  ok(res, publicUser(await db.one('SELECT * FROM users WHERE id = ?', [req.user.id])), 'Profil diperbarui');
}));

userRouter.put('/password', ah(async (req, res) => {
  const me = await db.one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await bcrypt.compare(String(req.body.current_password || ''), me.password_hash))) throw new AppError(401, 'Password lama salah');
  validatePassword(req.body.new_password);
  await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(req.body.new_password, 12), req.user.id]);
  await audit(req.user.id, 'user.password_change', null, null, clientIp(req));
  ok(res, null, 'Password berhasil diganti');
}));

app.use('/api/user', userRouter);

// =====================================================================
// ADMIN API — COMMAND CENTER
// =====================================================================
const adminRouter = express.Router();
adminRouter.use(dashLimiter, auth.csrfGuard, auth.requireAuth, auth.requireAdmin);

adminRouter.get('/overview', ah(async (req, res) => {
  const today = tzDayStart(0);
  const month = tzMonthStart();
  const week = tzDayStart(6);
  const [users] = await db.query(
    `SELECT COUNT(*) total, COALESCE(SUM(status='active'),0) active, COALESCE(SUM(status='suspended'),0) suspended,
            COALESCE(SUM(created_at >= ?),0) new_today, COALESCE(SUM(balance),0) balance_held
     FROM users WHERE role = 'user'`, [today]);
  const [trx] = await db.query(
    `SELECT
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN total_amount END),0) today_volume,
       COALESCE(SUM(status='PAID' AND paid_at >= ?),0) today_paid,
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN fee END),0) today_fee,
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN total_amount END),0) month_volume,
       COALESCE(SUM(CASE WHEN status='PAID' AND paid_at >= ? THEN fee END),0) month_fee,
       COALESCE(SUM(status='PENDING'),0) pending,
       COALESCE(SUM(created_at >= ?),0) today_created
     FROM transactions`, [today, today, today, month, month, today]);
  const wd = await db.one("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM withdrawals WHERE status = 'PENDING'");
  const [wh] = await db.query(
    `SELECT COALESCE(SUM(status='SUCCESS'),0) success, COALESCE(SUM(status='FAILED'),0) failed,
            COALESCE(SUM(status IN ('RETRYING','PENDING')),0) retrying
     FROM webhook_logs WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY`);
  const unmatched = await db.one('SELECT COUNT(*) c FROM mutations WHERE matched_transaction_id IS NULL AND created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY');
  const chartRows = await db.query(
    `SELECT DATE_FORMAT(CONVERT_TZ(paid_at,'+00:00',?),'%Y-%m-%d') d, SUM(total_amount) volume, SUM(fee) fee, COUNT(*) cnt
     FROM transactions WHERE status = 'PAID' AND paid_at >= ? GROUP BY d`, [TZ_OFFSET, week]);
  const map = Object.fromEntries(chartRows.map((r) => [r.d, r]));
  const chart = lastNDays(7).map((d) => ({ date: d, volume: Number(map[d]?.volume || 0), fee: Number(map[d]?.fee || 0), count: Number(map[d]?.cnt || 0) }));
  const recent = await db.query(
    `SELECT t.*, u.name merchant_name FROM transactions t JOIN users u ON u.id = t.user_id ORDER BY t.id DESC LIMIT 8`);
  const worker = qris.getWorkerState();
  const s = await db.getSettings();
  const qv = s.qris_static ? qris.validateStatic(s.qris_static) : { valid: false, error: 'Belum diatur (memakai QRIS DEMO)' };
  ok(res, {
    users: Object.fromEntries(Object.entries(users).map(([k, v]) => [k, Number(v)])),
    transactions: Object.fromEntries(Object.entries(trx).map(([k, v]) => [k, Number(v)])),
    withdrawals: { pending_count: Number(wd.c), pending_amount: Number(wd.s) },
    webhooks: { success: Number(wh.success), failed: Number(wh.failed), retrying: Number(wh.retrying) },
    unmatched_mutations: Number(unmatched.c),
    chart,
    recent: recent.map((t) => ({ ...qris.formatTransaction(t), merchant_name: t.merchant_name })),
    system: {
      provider: worker.provider,
      worker_interval_ms: worker.intervalMs,
      worker_last_run: iso(worker.lastRunAt),
      worker_error: worker.lastError,
      worker_ticks: worker.ticks,
      simulator: SIMULATOR,
      maintenance: s.maintenance_mode === '1',
      qris_status: qv.valid ? `OK · ${qv.merchantName}` : qv.error,
      qris_ready: qv.valid,
      smtp: mail.isConfigured(),
      node: process.version,
      uptime_sec: Math.round(process.uptime()),
    },
  });
}));

adminRouter.get('/users', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const where = ['1=1'];
  const params = [];
  const q = str(req.query.q, 100);
  if (q) { where.push('(name LIKE ? OR email LIKE ? OR phone LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (['active', 'suspended'].includes(String(req.query.status))) { where.push('status = ?'); params.push(req.query.status); }
  if (['user', 'admin'].includes(String(req.query.role))) { where.push('role = ?'); params.push(req.query.role); }
  const w = where.join(' AND ');
  const [{ total }] = await db.query(`SELECT COUNT(*) total FROM users WHERE ${w}`, params);
  const rows = await db.query(
    `SELECT u.*, (SELECT COUNT(*) FROM transactions t WHERE t.user_id = u.id AND t.status = 'PAID') paid_count,
            (SELECT COALESCE(SUM(total_amount),0) FROM transactions t WHERE t.user_id = u.id AND t.status = 'PAID') paid_volume
     FROM users u WHERE ${w} ORDER BY u.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  ok(res, { items: rows.map((u) => ({ ...publicUser(u), paid_count: Number(u.paid_count), paid_volume: Number(u.paid_volume), last_login_ip: u.last_login_ip })), page, limit, total: Number(total) });
}));

adminRouter.patch('/users/:id/status', ah(async (req, res) => {
  const id = toInt(req.params.id);
  const status = req.body.status;
  if (!['active', 'suspended'].includes(status)) throw new AppError(422, 'Status tidak valid');
  if (id === req.user.id) throw new AppError(400, 'Tidak dapat mengubah status akun sendiri');
  const target = await db.one('SELECT id, email, role FROM users WHERE id = ?', [id]);
  if (!target) throw new AppError(404, 'User tidak ditemukan');
  await db.query('UPDATE users SET status = ? WHERE id = ?', [status, id]);
  await audit(req.user.id, `admin.user_${status}`, target.email, null, clientIp(req));
  ok(res, { id, status }, `User ${target.email} → ${status.toUpperCase()}`);
}));

adminRouter.post('/users/:id/balance', ah(async (req, res) => {
  const id = toInt(req.params.id);
  const direction = req.body.direction;
  const amount = toInt(req.body.amount);
  const note = str(req.body.note, 200);
  if (!['credit', 'debit'].includes(direction)) throw new AppError(422, 'direction harus credit / debit');
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError(422, 'Nominal tidak valid');
  if (!note) throw new AppError(422, 'Catatan penyesuaian wajib diisi');
  const balance = await db.withTransaction(async (tx) => {
    const r = direction === 'credit'
      ? await tx.query('UPDATE users SET balance = balance + ? WHERE id = ?', [amount, id])
      : await tx.query('UPDATE users SET balance = balance - ? WHERE id = ? AND balance >= ?', [amount, id, amount]);
    if (!r.affectedRows) throw new AppError(400, direction === 'debit' ? 'Saldo user tidak mencukupi' : 'User tidak ditemukan');
    const u = await tx.one('SELECT balance FROM users WHERE id = ?', [id]);
    await tx.query(
      `INSERT INTO balance_ledger (user_id, direction, amount, balance_after, source, ref_id, description) VALUES (?,?,?,?, 'adjustment', ?, ?)`,
      [id, direction, amount, u.balance, `ADM-${req.user.id}`, `Penyesuaian admin: ${note}`]);
    return Number(u.balance);
  });
  await audit(req.user.id, 'admin.balance_adjust', String(id), { direction, amount, note }, clientIp(req));
  ok(res, { id, balance }, 'Saldo user diperbarui');
}));

adminRouter.get('/transactions', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const where = ['1=1'];
  const params = [];
  if (['PENDING', 'PAID', 'EXPIRED', 'CANCELLED'].includes(String(req.query.status))) { where.push('t.status = ?'); params.push(req.query.status); }
  if (['payment', 'topup'].includes(String(req.query.type))) { where.push('t.type = ?'); params.push(req.query.type); }
  const q = str(req.query.q, 100);
  if (q) { where.push('(t.trx_id LIKE ? OR t.merchant_ref LIKE ? OR u.email LIKE ? OR CAST(t.total_amount AS CHAR) = ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`, q); }
  const w = where.join(' AND ');
  const [{ total }] = await db.query(`SELECT COUNT(*) total FROM transactions t JOIN users u ON u.id = t.user_id WHERE ${w}`, params);
  const rows = await db.query(
    `SELECT t.*, u.name merchant_name, u.email merchant_email FROM transactions t JOIN users u ON u.id = t.user_id
     WHERE ${w} ORDER BY t.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  ok(res, { items: rows.map((t) => ({ ...qris.formatTransaction(t), merchant_name: t.merchant_name, merchant_email: t.merchant_email })), page, limit, total: Number(total) });
}));

adminRouter.post('/transactions/:trxId/mark-paid', ah(async (req, res) => {
  const trx = await db.one('SELECT id, trx_id FROM transactions WHERE trx_id = ?', [req.params.trxId]);
  if (!trx) throw new AppError(404, 'Transaksi tidak ditemukan');
  const updated = await qris.settleTransaction(trx.id, { via: 'admin', force: true });
  await audit(req.user.id, 'admin.trx_mark_paid', trx.trx_id, { note: str(req.body.note, 200) }, clientIp(req));
  ok(res, qris.formatTransaction(updated), 'Transaksi ditandai PAID & saldo merchant dikredit');
}));

adminRouter.post('/transactions/:trxId/cancel', ah(async (req, res) => {
  const trx = await db.one('SELECT * FROM transactions WHERE trx_id = ?', [req.params.trxId]);
  if (!trx) throw new AppError(404, 'Transaksi tidak ditemukan');
  const updated = await qris.cancelTransaction(trx);
  await audit(req.user.id, 'admin.trx_cancel', trx.trx_id, null, clientIp(req));
  ok(res, qris.formatTransaction(updated), 'Transaksi dibatalkan');
}));

adminRouter.get('/withdrawals', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const where = ['1=1'];
  const params = [];
  if (['PENDING', 'APPROVED', 'REJECTED'].includes(String(req.query.status))) { where.push('w.status = ?'); params.push(req.query.status); }
  const w = where.join(' AND ');
  const [{ total }] = await db.query(`SELECT COUNT(*) total FROM withdrawals w WHERE ${w}`, params);
  const rows = await db.query(
    `SELECT w.*, u.name user_name, u.email user_email, u.balance user_balance FROM withdrawals w JOIN users u ON u.id = w.user_id
     WHERE ${w} ORDER BY (w.status = 'PENDING') DESC, w.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  ok(res, { items: rows.map((r) => ({ ...formatWithdrawal(r), user_balance: Number(r.user_balance) })), page, limit, total: Number(total) });
}));

adminRouter.post('/withdrawals/:wdId/:action', ah(async (req, res) => {
  const action = req.params.action;
  if (!['approve', 'reject'].includes(action)) throw new AppError(404, 'Aksi tidak dikenal');
  const note = str(req.body.note, 255);
  if (action === 'reject' && !note) throw new AppError(422, 'Alasan penolakan wajib diisi');
  const result = await db.withTransaction(async (tx) => {
    const wd = await tx.one('SELECT * FROM withdrawals WHERE wd_id = ? FOR UPDATE', [req.params.wdId]);
    if (!wd) throw new AppError(404, 'Penarikan tidak ditemukan');
    if (wd.status !== 'PENDING') throw new AppError(409, `Penarikan sudah ${wd.status}`);
    const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
    await tx.query('UPDATE withdrawals SET status = ?, admin_note = ?, processed_by = ?, processed_at = UTC_TIMESTAMP() WHERE id = ?',
      [status, note, req.user.id, wd.id]);
    if (status === 'REJECTED') {
      await tx.query('UPDATE users SET balance = balance + ? WHERE id = ?', [wd.amount, wd.user_id]);
      const u = await tx.one('SELECT balance FROM users WHERE id = ?', [wd.user_id]);
      await tx.query(
        `INSERT INTO balance_ledger (user_id, direction, amount, balance_after, source, ref_id, description) VALUES (?, 'credit', ?, ?, 'withdraw_refund', ?, ?)`,
        [wd.user_id, wd.amount, u.balance, wd.wd_id, `Refund penarikan ditolak: ${note}`]);
    }
    return tx.one('SELECT * FROM withdrawals WHERE id = ?', [wd.id]);
  });
  await audit(req.user.id, `admin.withdraw_${action}`, result.wd_id, { amount: Number(result.amount), note }, clientIp(req));
  ok(res, formatWithdrawal(result), action === 'approve' ? 'Penarikan disetujui' : 'Penarikan ditolak & saldo dikembalikan');
}));

adminRouter.get('/webhooks', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const where = ['1=1'];
  const params = [];
  if (['PENDING', 'SUCCESS', 'RETRYING', 'FAILED'].includes(String(req.query.status))) { where.push('w.status = ?'); params.push(req.query.status); }
  const w = where.join(' AND ');
  const [{ total }] = await db.query(`SELECT COUNT(*) total FROM webhook_logs w WHERE ${w}`, params);
  const rows = await db.query(
    `SELECT w.id, w.event, w.url, w.status, w.attempts, w.max_attempts, w.response_code, w.response_body, w.duration_ms,
            w.next_retry_at, w.created_at, u.email user_email, t.trx_id
     FROM webhook_logs w JOIN users u ON u.id = w.user_id LEFT JOIN transactions t ON t.id = w.transaction_id
     WHERE ${w} ORDER BY w.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  ok(res, { items: rows.map((r) => ({ ...r, next_retry_at: iso(r.next_retry_at), created_at: iso(r.created_at) })), page, limit, total: Number(total) });
}));

adminRouter.post('/webhooks/:id/retry', ah(async (req, res) => {
  const result = await webhook.manualRetry(toInt(req.params.id));
  if (!result) throw new AppError(409, 'Webhook tidak dapat dikirim ulang (mungkin sudah SUCCESS)');
  ok(res, result, 'Webhook dikirim ulang');
}));

adminRouter.get('/mutations', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const [{ total }] = await db.query('SELECT COUNT(*) total FROM mutations');
  const rows = await db.query(
    `SELECT m.id, m.provider, m.provider_ref, m.amount, m.issuer, m.mutation_time, m.created_at, t.trx_id
     FROM mutations m LEFT JOIN transactions t ON t.id = m.matched_transaction_id ORDER BY m.id DESC LIMIT ? OFFSET ?`, [limit, offset]);
  ok(res, { items: rows.map((r) => ({ ...r, amount: Number(r.amount), mutation_time: iso(r.mutation_time), created_at: iso(r.created_at) })), page, limit, total: Number(total) });
}));

adminRouter.post('/mutations/simulate', ah(async (req, res) => {
  const amount = toInt(req.body.amount);
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError(422, 'Nominal mutasi tidak valid');
  const result = await qris.simulateMutation(amount, str(req.body.issuer, 60) || 'ADMIN-SIMULATOR');
  await audit(req.user.id, 'admin.mutation_simulate', String(amount), result, clientIp(req));
  ok(res, result, result.matched ? `Mutasi cocok dengan ${result.results[0].trx_id}` : 'Mutasi tercatat, tidak ada invoice yang cocok');
}));

adminRouter.post('/worker/run', ah(async (req, res) => {
  await qris.workerTick();
  ok(res, qris.getWorkerState(), 'Worker dijalankan manual');
}));

const SETTING_KEYS = {
  qris_static: 'string', merchant_display_name: 'string', fee_percent: 'number', fee_flat: 'number', topup_fee_percent: 'number',
  unique_code_min: 'int', unique_code_max: 'int', trx_expiry_minutes: 'int', min_transaction: 'int', max_transaction: 'int',
  min_withdraw: 'int', withdraw_fee: 'int', maintenance_mode: 'bool', register_enabled: 'bool', announcement: 'string',
};

adminRouter.get('/settings', ah(async (req, res) => {
  const s = await db.getSettings(true);
  const qv = s.qris_static ? qris.validateStatic(s.qris_static) : null;
  ok(res, { settings: s, qris_validation: qv, demo_qris: qris.buildDemoStatic() });
}));

adminRouter.put('/settings', ah(async (req, res) => {
  const patch = {};
  for (const [key, type] of Object.entries(SETTING_KEYS)) {
    if (!(key in req.body)) continue;
    let v = req.body[key];
    if (type === 'bool') v = v === true || v === '1' || v === 1 || v === 'true' ? '1' : '0';
    else if (type === 'int' || type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new AppError(422, `Nilai ${key} tidak valid`);
      v = type === 'int' ? String(Math.trunc(n)) : String(n);
    } else v = String(v ?? '').trim().slice(0, key === 'qris_static' ? 1000 : 255);
    patch[key] = v;
  }
  if (patch.qris_static) {
    const qv = qris.validateStatic(patch.qris_static);
    if (!qv.valid) throw new AppError(422, `QRIS statis tidak valid: ${qv.error}`);
    patch.qris_static = qv.payload;
  }
  const cur = await db.getSettings(true);
  const merged = { ...cur, ...patch };
  if (Number(merged.unique_code_max) < Number(merged.unique_code_min)) throw new AppError(422, 'unique_code_max harus ≥ unique_code_min');
  if (Number(merged.unique_code_max) > 9999) throw new AppError(422, 'unique_code_max maksimal 9999');
  if (Number(merged.max_transaction) < Number(merged.min_transaction)) throw new AppError(422, 'max_transaction harus ≥ min_transaction');
  if (Number(merged.fee_percent) > 20) throw new AppError(422, 'fee_percent maksimal 20%');
  const updated = await db.updateSettings(patch);
  await audit(req.user.id, 'admin.settings_update', null, { keys: Object.keys(patch) }, clientIp(req));
  ok(res, { settings: updated }, 'Pengaturan sistem disimpan');
}));

adminRouter.get('/audit-logs', ah(async (req, res) => {
  const { page, limit, offset } = paging(req);
  const [{ total }] = await db.query('SELECT COUNT(*) total FROM audit_logs');
  const rows = await db.query(
    `SELECT a.*, u.email actor_email FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT ? OFFSET ?`, [limit, offset]);
  ok(res, { items: rows.map((r) => ({ ...r, created_at: iso(r.created_at) })), page, limit, total: Number(total) });
}));

app.use('/api/admin', adminRouter);

// =====================================================================
// HTML PAGES & STATIC ASSETS
// =====================================================================
const page = (file) => (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(PUBLIC_DIR, file));
};

// Cegah akses langsung *.html → arahkan ke route bersih (agar guard selalu berlaku)
app.get(['/index.html', '/login.html', '/dashboard.html', '/admin.html', '/pay.html', '/receipt.html'], (req, res) => {
  const name = path.basename(req.path, '.html');
  res.redirect(301, name === 'index' ? '/' : `/${name}`);
});

app.get('/', page('index.html'));
app.get(['/login', '/register'], page('login.html'));
app.get('/dashboard', auth.pageGuard('user'), page('dashboard.html'));
app.get('/admin', auth.pageGuard('admin'), page('admin.html'));
app.get('/pay/:ref', page('pay.html'));
app.get('/receipt/:ref', page('receipt.html'));
app.get(['/pay', '/receipt'], (req, res) => res.redirect('/'));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));

app.use(express.static(PUBLIC_DIR, { index: false, extensions: false, maxAge: IS_PROD ? '7d' : 0 }));

// =====================================================================
// 404 & ERROR HANDLER
// =====================================================================
app.use('/api', (req, res) => res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Endpoint tidak ditemukan' }));
app.use((req, res) => {
  res.status(404).type('html').send(`<!doctype html><html lang="id"><head><meta charset="utf-8"><title>404 · REZZPAYQRIS</title>
  <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/style.css"></head>
  <body class="page-center"><div class="cyber-grid"></div><main class="panel panel-pad text-center" style="max-width:460px">
  <div class="hud-label">ERROR_CODE // 404</div><h1 class="glitch-title" data-text="SIGNAL LOST">SIGNAL LOST</h1>
  <p class="muted">Halaman yang kamu cari tidak ada di jaringan REZZPAYQRIS.</p>
  <a class="btn btn-primary" href="/">Kembali ke Beranda</a></main></body></html>`);
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof AppError) {
    return res.status(err.status).json({ success: false, message: err.message, ...err.extra });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: 'Body JSON tidak valid' });
  if (err.type === 'entity.too.large') return res.status(413).json({ success: false, message: 'Payload terlalu besar' });
  console.error('[ERROR]', req.method, req.originalUrl, err);
  return res.status(500).json({ success: false, message: 'Terjadi kesalahan internal pada server REZZPAYQRIS' });
});

// =====================================================================
// BOOTSTRAP
// =====================================================================
async function main() {
  const migrateOnly = process.argv.includes('--migrate-only');
  const autoMigrate = migrateOnly || String(process.env.DB_AUTO_MIGRATE) !== 'false';
  const { seededAdmin } = await db.init({ autoMigrate });
  if (seededAdmin) console.log(`[SEED] Admin dibuat → ${seededAdmin} (segera ganti password!)`);
  if (migrateOnly) {
    console.log('[MIGRATE] Database REZZPAYQRIS siap.');
    process.exit(0);
  }
  qris.startWorker();
  app.listen(PORT, () => {
    const w = qris.getWorkerState();
    console.log(`
  ╔══════════════════════════════════════════════════════════╗
  ║  REZZPAYQRIS  ·  QRIS Payment Gateway & API Aggregator   ║
  ╚══════════════════════════════════════════════════════════╝
  ▸ URL        : ${APP_URL}
  ▸ Dashboard  : ${APP_URL}/dashboard
  ▸ Admin      : ${APP_URL}/admin
  ▸ REST API   : ${APP_URL}/api/v1
  ▸ Env        : ${process.env.NODE_ENV || 'development'}
  ▸ Mutasi     : ${w.provider} (interval ${w.intervalMs}ms)${SIMULATOR ? ' · simulator ON' : ''}
`);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[FATAL] Gagal start REZZPAYQRIS:', err.message);
    process.exit(1);
  });
}

module.exports = app;
