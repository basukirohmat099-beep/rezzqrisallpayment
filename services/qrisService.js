/**
 * =====================================================================
 *  REZZPAYQRIS — QRIS Service
 * ---------------------------------------------------------------------
 *  1. Parser & builder EMVCo/QRIS (TLV + CRC16-CCITT)
 *  2. Konversi QRIS statis → dinamis (tag 54 = nominal + kode unik)
 *  3. Generator kode unik anti-bentrok (UNIQUE index pending_amount)
 *  4. Settlement transaksi (atomic: status + saldo + ledger)
 *  5. Mutation engine: provider "http" (polling) & "simulator"
 *  6. Background worker: cek mutasi, expire invoice, retry webhook
 * =====================================================================
 */
'use strict';

const crypto = require('crypto');
const QRCode = require('qrcode');
const db = require('./db');
const webhookService = require('./webhookService');

const { AppError, num } = db;
const APP_URL = () => (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');

// =====================================================================
// 1. EMV / QRIS TLV UTILITIES
// =====================================================================

/** CRC16-CCITT (poly 0x1021, init 0xFFFF) — standar checksum QRIS tag 63 */
function crc16(input) {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function parseTLV(payload) {
  const items = [];
  let i = 0;
  while (i < payload.length) {
    const tag = payload.substr(i, 2);
    const lenStr = payload.substr(i + 2, 2);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) {
      throw new AppError(400, `Format TLV QRIS rusak pada posisi ${i}`);
    }
    const len = parseInt(lenStr, 10);
    const value = payload.substr(i + 4, len);
    if (value.length !== len) throw new AppError(400, `Panjang data tag ${tag} tidak sesuai`);
    items.push({ tag, value });
    i += 4 + len;
  }
  return items;
}

function tlv(tag, value) {
  const v = String(value);
  if (v.length > 99) throw new AppError(400, `Nilai tag ${tag} melebihi 99 karakter`);
  return `${tag}${String(v.length).padStart(2, '0')}${v}`;
}

function normalizePayload(p) {
  return String(p || '').trim().replace(/[\r\n\t ]+$/g, '').replace(/^\s+/, '');
}

/** Validasi QRIS statis milik merchant/aggregator */
function validateStatic(payload) {
  const p = normalizePayload(payload);
  if (p.length < 50) return { valid: false, error: 'String QRIS terlalu pendek' };
  if (!p.startsWith('000201')) return { valid: false, error: 'QRIS harus diawali Payload Format Indicator 000201' };
  const body = p.slice(0, -4);
  const crc = p.slice(-4).toUpperCase();
  if (!body.endsWith('6304')) return { valid: false, error: 'Tag CRC (6304) tidak ditemukan di akhir string' };
  if (crc16(body) !== crc) return { valid: false, error: `CRC tidak cocok (seharusnya ${crc16(body)})` };
  try {
    const map = Object.fromEntries(parseTLV(p).map((t) => [t.tag, t.value]));
    return {
      valid: true,
      payload: p,
      merchantName: map['59'] || '-',
      merchantCity: map['60'] || '-',
      isDynamic: map['01'] === '12',
      hasAmount: Boolean(map['54']),
    };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

/** QRIS statis → QRIS dinamis dengan nominal tetap (tag 54) */
function toDynamic(staticPayload, amount) {
  const items = parseTLV(normalizePayload(staticPayload)).filter((t) => t.tag !== '63' && t.tag !== '54');
  const poi = items.find((t) => t.tag === '01');
  if (poi) poi.value = '12'; else items.push({ tag: '01', value: '12' });
  items.push({ tag: '54', value: String(Math.round(amount)) });
  // urutkan berdasarkan nomor tag (sort stabil → urutan tag sama dipertahankan); CRC selalu terakhir
  items.sort((a, b) => Number(a.tag) - Number(b.tag));
  const body = items.map((t) => tlv(t.tag, t.value)).join('') + '6304';
  return body + crc16(body);
}

/** QRIS demo (BUKAN QRIS asli) — dipakai bila admin belum memasang QRIS statis */
function buildDemoStatic() {
  const mai = tlv('00', 'ID.CO.QRIS.WWW') + tlv('01', 'ID1026000000000001') + tlv('02', 'ID1026000000001') + tlv('03', 'UMI');
  const add = tlv('07', 'RZPDEMO01');
  const body =
    tlv('00', '01') + tlv('01', '11') + tlv('51', mai) + tlv('52', '5812') + tlv('53', '360') +
    tlv('58', 'ID') + tlv('59', 'REZZPAYQRIS DEMO') + tlv('60', 'JAKARTA') + tlv('61', '10110') +
    tlv('62', add) + '6304';
  return body + crc16(body);
}

async function getStaticQris() {
  const s = await db.getSettings();
  const p = normalizePayload(s.qris_static);
  return p ? p : buildDemoStatic();
}

async function qrImage(payload, width = 380) {
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width,
    color: { dark: '#04050A', light: '#FFFFFF' },
  });
}

// =====================================================================
// 2. ID GENERATOR
// =====================================================================
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomCode(len) {
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}
function genId(prefix) {
  const ymd = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `${prefix}${ymd}${randomCode(8)}`;
}
const genReference = () => crypto.randomBytes(15).toString('base64url');

// =====================================================================
// 3. FORMATTER (dipakai REST API, webhook, dashboard)
// =====================================================================
const iso = (d) => (d ? new Date(d).toISOString() : null);

function formatTransaction(t, { includeQris = false } = {}) {
  const out = {
    trx_id: t.trx_id,
    reference_id: t.reference_id,
    merchant_ref: t.merchant_ref,
    type: t.type,
    amount: Number(t.amount),
    unique_code: Number(t.unique_code),
    total_amount: Number(t.total_amount),
    fee: Number(t.fee),
    net_amount: Number(t.net_amount),
    status: t.status,
    customer_name: t.customer_name,
    customer_email: t.customer_email,
    description: t.description,
    paid_via: t.paid_via || null,
    checkout_url: `${APP_URL()}/pay/${t.reference_id}`,
    receipt_url: t.status === 'PAID' ? `${APP_URL()}/receipt/${t.reference_id}` : null,
    expired_at: iso(t.expired_at),
    paid_at: iso(t.paid_at),
    created_at: iso(t.created_at),
  };
  if (includeQris && t.status === 'PENDING') out.qris_string = t.qris_payload;
  return out;
}

// =====================================================================
// 4. CREATE TRANSACTION (kode unik anti-bentrok)
// =====================================================================
function calcFee(type, amount, s) {
  if (type === 'topup') return Math.round((amount * num(s.topup_fee_percent, 0)) / 100);
  return Math.round((amount * num(s.fee_percent, 0)) / 100) + Math.round(num(s.fee_flat, 0));
}

async function createTransaction({
  user, type = 'payment', amount, merchantRef = null, customerName = null, customerEmail = null,
  description = null, callbackUrl = null, redirectUrl = null, expiredMinutes = null,
}) {
  const s = await db.getSettings();
  if (s.maintenance_mode === '1') throw new AppError(503, 'Sistem REZZPAYQRIS sedang maintenance. Coba beberapa saat lagi.');

  amount = Number(amount);
  if (!Number.isInteger(amount)) throw new AppError(422, 'amount harus bilangan bulat (Rupiah tanpa desimal)');
  const min = num(s.min_transaction, 1000);
  const max = num(s.max_transaction, 10000000);
  if (amount < min) throw new AppError(422, `Nominal minimal Rp${min.toLocaleString('id-ID')}`);
  if (amount > max) throw new AppError(422, `Nominal maksimal Rp${max.toLocaleString('id-ID')}`);

  if (merchantRef) {
    const dup = await db.one(
      "SELECT trx_id FROM transactions WHERE user_id = ? AND merchant_ref = ? AND status IN ('PENDING','PAID') LIMIT 1",
      [user.id, merchantRef]
    );
    if (dup) throw new AppError(409, `merchant_ref "${merchantRef}" sudah dipakai oleh ${dup.trx_id}`);
  }

  const expiry = Math.min(Math.max(Number(expiredMinutes) || num(s.trx_expiry_minutes, 15), 1), 1440);
  const codeMin = Math.max(0, Math.floor(num(s.unique_code_min, 1)));
  const codeMax = Math.max(codeMin, Math.floor(num(s.unique_code_max, 999)));
  const staticQris = await getStaticQris();
  const fee = calcFee(type, amount, s);

  // Lepaskan slot nominal milik invoice yang sudah lewat waktu
  await expirePending({ low: amount + codeMin, high: amount + codeMax });

  for (let attempt = 0; attempt < 8; attempt++) {
    const taken = await db.query(
      'SELECT pending_amount FROM transactions WHERE pending_amount BETWEEN ? AND ?',
      [amount + codeMin, amount + codeMax]
    );
    const takenSet = new Set(taken.map((r) => Number(r.pending_amount)));
    const free = [];
    for (let c = codeMin; c <= codeMax; c++) if (!takenSet.has(amount + c)) free.push(c);
    if (!free.length) {
      throw new AppError(429, 'Slot kode unik untuk nominal ini sedang penuh. Coba nominal lain atau tunggu beberapa menit.');
    }
    const uniqueCode = free[crypto.randomInt(free.length)];
    const total = amount + uniqueCode;
    const net = Math.max(0, total - fee);
    const trxId = genId('RZP');
    const reference = genReference();
    const payload = toDynamic(staticQris, total);
    const expiredAt = new Date(Date.now() + expiry * 60 * 1000);

    try {
      const r = await db.query(
        `INSERT INTO transactions
          (trx_id, reference_id, merchant_ref, user_id, type, amount, unique_code, total_amount, fee, net_amount,
           pending_amount, status, qris_payload, customer_name, customer_email, description, callback_url, redirect_url, expired_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?, 'PENDING', ?,?,?,?,?,?,?)`,
        [trxId, reference, merchantRef, user.id, type, amount, uniqueCode, total, fee, net,
          total, payload, customerName, customerEmail, description, callbackUrl, redirectUrl, expiredAt]
      );
      return db.one('SELECT * FROM transactions WHERE id = ?', [r.insertId]);
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') continue; // bentrok race-condition → ulangi dengan kode lain
      throw err;
    }
  }
  throw new AppError(503, 'Gagal mengalokasikan kode unik, silakan coba lagi.');
}

// =====================================================================
// 5. SETTLEMENT & STATUS CHANGES
// =====================================================================

/** Kirim webhook untuk transaksi tipe payment */
async function notifyTransaction(trx, event) {
  if (trx.type !== 'payment') return;
  const user = await db.one('SELECT id, webhook_url FROM users WHERE id = ?', [trx.user_id]);
  const url = trx.callback_url || (user && user.webhook_url);
  if (!url) return;
  await webhookService.enqueue({
    userId: trx.user_id,
    transactionId: trx.id,
    event,
    url,
    data: formatTransaction(trx),
  });
}

/**
 * Tandai transaksi PAID secara atomic:
 *   status → PAID, lepas pending_amount, kredit saldo merchant, catat ledger.
 * @param {number} id  ID internal transaksi
 * @param {object} opt { via: 'mutation'|'simulator'|'admin', mutationId, force }
 */
async function settleTransaction(id, { via = 'mutation', mutationId = null, force = false } = {}) {
  const result = await db.withTransaction(async (tx) => {
    const trx = await tx.one('SELECT * FROM transactions WHERE id = ? FOR UPDATE', [id]);
    if (!trx) throw new AppError(404, 'Transaksi tidak ditemukan');
    if (trx.status === 'PAID') return { already: true, trx };
    if (trx.status !== 'PENDING' && !force) {
      throw new AppError(409, `Transaksi berstatus ${trx.status}, tidak dapat ditandai PAID`);
    }
    await tx.query(
      `UPDATE transactions SET status = 'PAID', pending_amount = NULL, paid_at = UTC_TIMESTAMP(),
         paid_via = ?, mutation_id = ? WHERE id = ?`,
      [via, mutationId, id]
    );
    await tx.query('UPDATE users SET balance = balance + ? WHERE id = ?', [trx.net_amount, trx.user_id]);
    const u = await tx.one('SELECT balance FROM users WHERE id = ?', [trx.user_id]);
    await tx.query(
      `INSERT INTO balance_ledger (user_id, direction, amount, balance_after, source, ref_id, description)
       VALUES (?, 'credit', ?, ?, ?, ?, ?)`,
      [trx.user_id, trx.net_amount, u.balance, trx.type, trx.trx_id,
        trx.type === 'topup'
          ? `Topup saldo via QRIS (kode unik ${trx.unique_code})`
          : `Pembayaran QRIS ${trx.merchant_ref || trx.trx_id} (fee Rp${Number(trx.fee).toLocaleString('id-ID')})`]
    );
    const updated = await tx.one('SELECT * FROM transactions WHERE id = ?', [id]);
    return { already: false, trx: updated };
  });

  if (!result.already) {
    notifyTransaction(result.trx, 'payment.paid').catch((e) => console.error('[WEBHOOK] enqueue gagal:', e.message));
  }
  return result.trx;
}

/** Expire invoice PENDING yang lewat waktu (opsional dibatasi rentang nominal) */
async function expirePending(range = null) {
  let sql = "SELECT * FROM transactions WHERE status = 'PENDING' AND expired_at < UTC_TIMESTAMP()";
  const params = [];
  if (range) { sql += ' AND pending_amount BETWEEN ? AND ?'; params.push(range.low, range.high); }
  sql += ' LIMIT 500';
  const rows = await db.query(sql, params);
  let count = 0;
  for (const trx of rows) {
    const r = await db.query(
      "UPDATE transactions SET status = 'EXPIRED', pending_amount = NULL WHERE id = ? AND status = 'PENDING'",
      [trx.id]
    );
    if (r.affectedRows) {
      count++;
      notifyTransaction({ ...trx, status: 'EXPIRED' }, 'payment.expired').catch(() => {});
    }
  }
  return count;
}

async function cancelTransaction(trx, reason = 'cancelled') {
  const r = await db.query(
    "UPDATE transactions SET status = 'CANCELLED', pending_amount = NULL WHERE id = ? AND status = 'PENDING'",
    [trx.id]
  );
  if (!r.affectedRows) throw new AppError(409, 'Hanya transaksi PENDING yang dapat dibatalkan');
  const updated = await db.one('SELECT * FROM transactions WHERE id = ?', [trx.id]);
  notifyTransaction(updated, 'payment.cancelled').catch(() => {});
  return updated;
}

// =====================================================================
// 6. MUTATION ENGINE
// =====================================================================

function parseAmount(v) {
  if (typeof v === 'number') return Math.round(v);
  let s = String(v || '').replace(/rp/gi, '').trim();
  if (/^\d+([.,]\d{1,2})$/.test(s) && !/^\d{1,3}([.,]\d{3})+$/.test(s)) return Math.round(parseFloat(s.replace(',', '.')));
  s = s.replace(/[^\d]/g, '');
  return s ? parseInt(s, 10) : 0;
}

/** Normalisasi satu item mutasi dari berbagai format provider */
function normalizeMutation(m) {
  const amount = parseAmount(m.amount ?? m.nominal ?? m.kredit ?? m.credit ?? m.value);
  const type = String(m.type ?? m.status ?? m.jenis ?? 'CR').toUpperCase();
  const isCredit = !['DB', 'DEBIT', 'OUT', 'KELUAR', 'D'].includes(type);
  const ref = m.id ?? m.ref ?? m.reference ?? m.trx_id ?? m.rrn ??
    crypto.createHash('sha1').update(JSON.stringify(m)).digest('hex');
  const issuer = (m.brand && (m.brand.name || m.brand)) || m.issuer || m.issuer_name || m.bank || null;
  const timeRaw = m.date ?? m.tanggal ?? m.created_at ?? m.time ?? null;
  const time = timeRaw && !Number.isNaN(new Date(timeRaw).getTime()) ? new Date(timeRaw) : null;
  return { ref: String(ref).slice(0, 120), amount, isCredit, issuer: issuer ? String(issuer).slice(0, 100) : null, time, raw: m };
}

/** Ambil mutasi dari provider HTTP (OrderKuota / GoBiz / middleware sendiri) */
async function fetchHttpMutations() {
  const url = process.env.MUTATION_API_URL;
  if (!url) return [];
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      ...(process.env.MUTATION_API_KEY ? { Authorization: `Bearer ${process.env.MUTATION_API_KEY}` } : {}),
    },
    signal: AbortSignal.timeout(Number(process.env.MUTATION_API_TIMEOUT_MS || 15000)),
  });
  if (!res.ok) throw new Error(`Provider mutasi HTTP ${res.status}`);
  const json = await res.json();
  const list = Array.isArray(json) ? json : json.data || json.result || json.mutations || json.qris_history || [];
  return (Array.isArray(list) ? list : []).map(normalizeMutation);
}

/**
 * Proses daftar mutasi: simpan (idempotent) → cocokkan nominal persis dengan invoice PENDING → settle
 * @returns {{ processed:number, matched:number, results:Array }}
 */
async function processMutations(list, provider) {
  const results = [];
  let matched = 0;
  for (const m of list) {
    if (!m.isCredit || !m.amount || m.amount <= 0) continue;
    let mutationId;
    try {
      const r = await db.query(
        `INSERT INTO mutations (provider, provider_ref, amount, issuer, raw, mutation_time) VALUES (?,?,?,?,?,?)`,
        [provider, m.ref, m.amount, m.issuer, JSON.stringify(m.raw || {}).slice(0, 4000), m.time]
      );
      mutationId = r.insertId;
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') continue; // mutasi ini sudah pernah diproses
      throw err;
    }
    const trx = await db.one('SELECT id, trx_id FROM transactions WHERE pending_amount = ? AND status = \'PENDING\' LIMIT 1', [m.amount]);
    if (!trx) {
      results.push({ mutation_id: mutationId, amount: m.amount, matched: false });
      continue;
    }
    try {
      await settleTransaction(trx.id, { via: provider === 'simulator' ? 'simulator' : 'mutation', mutationId });
      await db.query('UPDATE mutations SET matched_transaction_id = ? WHERE id = ?', [trx.id, mutationId]);
      matched++;
      results.push({ mutation_id: mutationId, amount: m.amount, matched: true, trx_id: trx.trx_id });
    } catch (err) {
      results.push({ mutation_id: mutationId, amount: m.amount, matched: false, error: err.message });
    }
  }
  return { processed: results.length, matched, results };
}

/** Simulasikan dana masuk (mode sandbox / pengujian) */
async function simulateMutation(amount, issuer = 'SIMULATOR') {
  const m = normalizeMutation({ id: `SIM-${Date.now()}-${randomCode(6)}`, amount, type: 'CR', issuer, date: new Date().toISOString() });
  return processMutations([m], 'simulator');
}

// =====================================================================
// 7. BACKGROUND WORKER
// =====================================================================
const workerState = {
  provider: (process.env.MUTATION_PROVIDER || 'simulator').toLowerCase(),
  intervalMs: Math.max(3000, Number(process.env.MUTATION_INTERVAL_MS || 10000)),
  running: false,
  startedAt: null,
  lastRunAt: null,
  lastError: null,
  totalMatched: 0,
  ticks: 0,
};

async function workerTick() {
  if (workerState.running) return;
  workerState.running = true;
  try {
    if (workerState.provider === 'http') {
      const list = await fetchHttpMutations();
      const r = await processMutations(list, 'http');
      workerState.totalMatched += r.matched;
    }
    await expirePending();
    await webhookService.processDueRetries();
    workerState.lastError = null;
  } catch (err) {
    workerState.lastError = `${new Date().toISOString()} — ${err.message}`;
    console.error('[WORKER]', err.message);
  } finally {
    workerState.running = false;
    workerState.lastRunAt = new Date();
    workerState.ticks++;
  }
}

function startWorker() {
  workerState.startedAt = new Date();
  const timer = setInterval(workerTick, workerState.intervalMs);
  if (timer.unref) timer.unref();
  workerTick();
  return timer;
}

function getWorkerState() {
  return { ...workerState, simulatorEnabled: String(process.env.ALLOW_PAYMENT_SIMULATOR) === 'true' };
}

module.exports = {
  // TLV/QRIS
  crc16, parseTLV, tlv, validateStatic, toDynamic, buildDemoStatic, getStaticQris, qrImage,
  // IDs & format
  genId, randomCode, formatTransaction, calcFee,
  // lifecycle
  createTransaction, settleTransaction, expirePending, cancelTransaction, notifyTransaction,
  // mutations & worker
  normalizeMutation, processMutations, simulateMutation, fetchHttpMutations, startWorker, workerTick, getWorkerState,
};
