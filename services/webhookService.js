/**
 * =====================================================================
 *  REZZPAYQRIS — Webhook Service
 * ---------------------------------------------------------------------
 *  - Payload JSON ditandatangani HMAC-SHA256:
 *        signature = HMAC_SHA256(webhook_secret, `${timestamp}.${raw_body}`)
 *    Header yang dikirim:
 *        X-Rezzpay-Event      : payment.paid | payment.expired | payment.cancelled | webhook.test
 *        X-Rezzpay-Timestamp  : unix epoch (detik)
 *        X-Rezzpay-Signature  : sha256=<hex>
 *        X-Rezzpay-Delivery   : ID log pengiriman
 *  - Antrean persisten di tabel webhook_logs → tahan restart server
 *  - Auto-retry exponential backoff (WEBHOOK_RETRY_SCHEDULE)
 *  - Proteksi SSRF (blokir IP privat bila WEBHOOK_ALLOW_PRIVATE=false)
 * =====================================================================
 */
'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const db = require('./db');

const TIMEOUT_MS = () => Number(process.env.WEBHOOK_TIMEOUT_MS || 10000);
const MAX_ATTEMPTS = () => Math.min(10, Math.max(1, Number(process.env.WEBHOOK_MAX_ATTEMPTS || 5)));
const RETRY_SCHEDULE = () =>
  String(process.env.WEBHOOK_RETRY_SCHEDULE || '60,300,900,3600,10800')
    .split(',').map((x) => Number(x.trim())).filter((x) => x > 0);

function sign(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', String(secret || '')).update(`${timestamp}.${rawBody}`).digest('hex');
}

function generateSecret() {
  return `whsec_${crypto.randomBytes(24).toString('hex')}`;
}

// ---------------------------------------------------------------------
// SSRF guard
// ---------------------------------------------------------------------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

async function assertSafeUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch (_) { throw new Error('URL webhook tidak valid'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('URL webhook harus http/https');
  if (String(process.env.WEBHOOK_ALLOW_PRIVATE) === 'true') return;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('URL webhook mengarah ke jaringan privat (diblokir)');
}

// ---------------------------------------------------------------------
// Queue & delivery
// ---------------------------------------------------------------------

/**
 * Masukkan event ke antrean lalu kirim (async).
 * @returns {Promise<number>} ID webhook_logs
 */
async function enqueue({ userId, transactionId = null, event, url, data, deliverNow = true }) {
  const payload = {
    id: `evt_${crypto.randomBytes(10).toString('hex')}`,
    event,
    created_at: new Date().toISOString(),
    data,
  };
  const r = await db.query(
    `INSERT INTO webhook_logs (user_id, transaction_id, event, url, payload, status, max_attempts)
     VALUES (?,?,?,?,?, 'PENDING', ?)`,
    [userId, transactionId, event, url, JSON.stringify(payload), MAX_ATTEMPTS()]
  );
  if (deliverNow) setImmediate(() => deliver(r.insertId).catch((e) => console.error('[WEBHOOK]', e.message)));
  return r.insertId;
}

/** Kirim satu webhook (dengan klaim atomic agar tidak dobel kirim) */
async function deliver(logId) {
  const claim = await db.query(
    `UPDATE webhook_logs SET status = 'RETRYING', next_retry_at = NULL, attempts = attempts + 1, last_attempt_at = UTC_TIMESTAMP()
     WHERE id = ? AND (status = 'PENDING' OR (status = 'RETRYING' AND next_retry_at IS NOT NULL AND next_retry_at <= UTC_TIMESTAMP()))`,
    [logId]
  );
  if (!claim.affectedRows) return null;

  const log = await db.one(
    `SELECT w.*, u.webhook_secret FROM webhook_logs w JOIN users u ON u.id = w.user_id WHERE w.id = ?`,
    [logId]
  );
  const body = log.payload;
  const ts = Math.floor(Date.now() / 1000);
  const signature = sign(log.webhook_secret, ts, body);
  const started = Date.now();

  let ok = false;
  let code = null;
  let responseBody = '';
  try {
    await assertSafeUrl(log.url);
    const res = await fetch(log.url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'REZZPAYQRIS-Webhook/1.0',
        'X-Rezzpay-Event': log.event,
        'X-Rezzpay-Timestamp': String(ts),
        'X-Rezzpay-Signature': `sha256=${signature}`,
        'X-Rezzpay-Delivery': String(log.id),
        'X-Rezzpay-Attempt': String(log.attempts),
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS()),
    });
    code = res.status;
    responseBody = (await res.text().catch(() => '')).slice(0, 1000);
    ok = res.status >= 200 && res.status < 300;
  } catch (err) {
    responseBody = `ERROR: ${err.name === 'TimeoutError' ? `timeout ${TIMEOUT_MS()}ms` : err.message}`.slice(0, 1000);
  }

  const duration = Date.now() - started;
  let status;
  let nextRetry = null;
  if (ok) status = 'SUCCESS';
  else if (log.attempts >= log.max_attempts) status = 'FAILED';
  else {
    status = 'RETRYING';
    const schedule = RETRY_SCHEDULE();
    const delaySec = schedule[Math.min(log.attempts - 1, schedule.length - 1)] || 60;
    nextRetry = new Date(Date.now() + delaySec * 1000);
  }

  await db.query(
    `UPDATE webhook_logs SET status = ?, response_code = ?, response_body = ?, duration_ms = ?, next_retry_at = ? WHERE id = ?`,
    [status, code, responseBody, duration, nextRetry, log.id]
  );
  return { id: log.id, ok, status, response_code: code, response_body: responseBody, duration_ms: duration, attempts: log.attempts };
}

/** Dipanggil worker: kirim ulang webhook yang jatuh tempo + PENDING yang tertinggal */
async function processDueRetries(limit = 25) {
  const rows = await db.query(
    `SELECT id FROM webhook_logs
     WHERE (status = 'RETRYING' AND next_retry_at IS NOT NULL AND next_retry_at <= UTC_TIMESTAMP())
        OR (status = 'PENDING' AND created_at < UTC_TIMESTAMP() - INTERVAL 1 MINUTE)
     ORDER BY id ASC LIMIT ?`,
    [limit]
  );
  for (const r of rows) {
    try { await deliver(r.id); } catch (e) { console.error('[WEBHOOK] retry gagal', r.id, e.message); }
  }
  return rows.length;
}

/** Retry manual (admin / user) — memberi 1 kesempatan ekstra bila sudah FAILED */
async function manualRetry(logId) {
  await db.query(
    `UPDATE webhook_logs SET status = 'RETRYING', next_retry_at = UTC_TIMESTAMP(),
       max_attempts = GREATEST(max_attempts, attempts + 1) WHERE id = ? AND status <> 'SUCCESS'`,
    [logId]
  );
  return deliver(logId);
}

/** Kirim event uji ke webhook URL user & tunggu hasilnya */
async function sendTest(user) {
  if (!user.webhook_url) throw new db.AppError(400, 'Webhook URL belum diatur');
  const id = await enqueue({
    userId: user.id,
    event: 'webhook.test',
    url: user.webhook_url,
    deliverNow: false,
    data: {
      trx_id: 'RZP000000TESTEVT',
      reference_id: 'test_reference',
      merchant_ref: 'ORDER-TEST-001',
      type: 'payment',
      amount: 50000,
      unique_code: 127,
      total_amount: 50127,
      fee: 350,
      net_amount: 49777,
      status: 'PAID',
      message: 'Ini adalah webhook uji dari REZZPAYQRIS',
      paid_at: new Date().toISOString(),
    },
  });
  return deliver(id);
}

module.exports = { sign, generateSecret, enqueue, deliver, processDueRetries, manualRetry, sendTest, assertSafeUrl, isPrivateIp };
