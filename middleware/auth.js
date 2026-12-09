/**
 * =====================================================================
 *  REZZPAYQRIS — Auth Middleware
 * ---------------------------------------------------------------------
 *  - Sesi login: JWT di cookie httpOnly (rzp_session)
 *  - requireAuth / requireAdmin  → untuk API dashboard
 *  - pageGuard('user'|'admin')   → proteksi halaman HTML
 *  - csrfGuard                   → wajib header X-Requested-With untuk request yang mengubah data
 *  - requireApiKey               → validasi header x-api-key (rzp_live_...) untuk REST API
 * =====================================================================
 */
'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../services/db');

const COOKIE_NAME = 'rzp_session';
const JWT_SECRET = () => process.env.JWT_SECRET || 'dev_only_insecure_secret_change_me';
const IS_PROD = () => process.env.NODE_ENV === 'production';

const SESSION_FIELDS = `id, name, email, phone, role, status, balance, api_key_prefix, api_key_created_at,
  webhook_url, webhook_secret, email_verified_at, last_login_at, created_at`;

// ---------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------
function signSession(res, user) {
  const token = jwt.sign({ sub: String(user.id), role: user.role }, JWT_SECRET(), {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    issuer: 'rezzpayqris',
  });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PROD(),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearSession(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

async function loadSessionUser(req) {
  const token = req.cookies && req.cookies[COOKIE_NAME];
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET(), { issuer: 'rezzpayqris' });
  } catch (_) {
    return null;
  }
  const user = await db.one(`SELECT ${SESSION_FIELDS} FROM users WHERE id = ?`, [payload.sub]);
  if (!user || user.status !== 'active') return null;
  return user;
}

// ---------------------------------------------------------------------
// API middleware
// ---------------------------------------------------------------------
async function requireAuth(req, res, next) {
  try {
    const user = await loadSessionUser(req);
    if (!user) {
      clearSession(res);
      return res.status(401).json({ success: false, message: 'Sesi tidak valid atau telah berakhir. Silakan login ulang.' });
    }
    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Akses ditolak: khusus Admin Command Center.' });
  }
  return next();
}

/** Proteksi CSRF ringan: request non-GET dari dashboard wajib membawa header custom (memicu CORS preflight) */
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'RezzpayQRIS') {
    return res.status(403).json({ success: false, message: 'Request ditolak (CSRF guard).' });
  }
  return next();
}

// ---------------------------------------------------------------------
// Page guard (HTML)
// ---------------------------------------------------------------------
function pageGuard(role = 'user') {
  return async (req, res, next) => {
    try {
      const user = await loadSessionUser(req);
      if (!user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
      if (role === 'admin' && user.role !== 'admin') return res.redirect('/dashboard');
      req.user = user;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

// ---------------------------------------------------------------------
// API Key (REST API merchant)
// ---------------------------------------------------------------------
const API_KEY_RE = /^rzp_live_[A-Za-z0-9]{40}$/;

function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function generateApiKey() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let rand = '';
  for (let i = 0; i < 40; i++) rand += chars[crypto.randomInt(chars.length)];
  const key = `rzp_live_${rand}`;
  return { key, hash: hashApiKey(key), prefix: `${key.slice(0, 15)}…${key.slice(-4)}` };
}

async function requireApiKey(req, res, next) {
  try {
    let key = req.get('x-api-key');
    const authz = req.get('authorization');
    if (!key && authz && /^Bearer\s+/i.test(authz)) key = authz.replace(/^Bearer\s+/i, '').trim();
    if (!key) return res.status(401).json({ success: false, code: 'API_KEY_MISSING', message: 'Header x-api-key wajib diisi.' });
    if (!API_KEY_RE.test(key)) return res.status(401).json({ success: false, code: 'API_KEY_INVALID', message: 'Format API key tidak valid.' });

    const merchant = await db.one(`SELECT ${SESSION_FIELDS} FROM users WHERE api_key_hash = ?`, [hashApiKey(key)]);
    if (!merchant) return res.status(401).json({ success: false, code: 'API_KEY_INVALID', message: 'API key tidak dikenali.' });
    if (merchant.status !== 'active') {
      return res.status(403).json({ success: false, code: 'ACCOUNT_SUSPENDED', message: 'Akun merchant ditangguhkan.' });
    }
    req.merchant = merchant;
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  COOKIE_NAME,
  signSession,
  clearSession,
  loadSessionUser,
  requireAuth,
  requireAdmin,
  csrfGuard,
  pageGuard,
  requireApiKey,
  generateApiKey,
  hashApiKey,
};
