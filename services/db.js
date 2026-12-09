/**
 * REZZPAYQRIS — Database layer (MySQL / MariaDB via mysql2)
 * - Pool koneksi dengan time_zone UTC
 * - Helper query() & withTransaction()
 * - Auto-migrate dari database.sql + seed admin
 */
'use strict';

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const cfg = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'rezzpayqris',
};

let pool = null;

function createPool() {
  pool = mysql.createPool({
    ...cfg,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL_SIZE || 10),
    timezone: 'Z',
    dateStrings: false,
    supportBigNumbers: true,
    bigNumberStrings: false,
    decimalNumbers: true,
    charset: 'utf8mb4',
  });
  // Semua DATETIME (termasuk CURRENT_TIMESTAMP) disimpan dalam UTC
  pool.pool.on('connection', (conn) => conn.query("SET time_zone = '+00:00'"));
  return pool;
}

function getPool() {
  if (!pool) createPool();
  return pool;
}

/** Query sederhana → mengembalikan rows / ResultSetHeader */
async function query(sql, params = []) {
  const [rows] = await getPool().query(sql, params);
  return rows;
}

async function one(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

/** Jalankan fn di dalam DB transaction (commit/rollback otomatis) */
async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  const tx = {
    query: async (sql, params = []) => (await conn.query(sql, params))[0],
    one: async (sql, params = []) => ((await conn.query(sql, params))[0][0] || null),
  };
  try {
    await conn.beginTransaction();
    const result = await fn(tx);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

/** Buat database (jika belum ada) & jalankan database.sql */
async function migrate() {
  const bootstrap = await mysql.createConnection({
    host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, multipleStatements: true,
  });
  try {
    await bootstrap.query(
      `CREATE DATABASE IF NOT EXISTS \`${cfg.database.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await bootstrap.query(`USE \`${cfg.database.replace(/`/g, '')}\``);
    await bootstrap.query("SET time_zone = '+00:00'");
    const sql = fs.readFileSync(path.join(__dirname, '..', 'database.sql'), 'utf8');
    await bootstrap.query(sql);
  } finally {
    await bootstrap.end();
  }
}

/** Seed akun admin pertama dari .env */
async function seedAdmin() {
  const existing = await one("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
  if (existing) return null;
  const email = (process.env.ADMIN_EMAIL || 'admin@rezzpayqris.local').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'Admin#12345';
  const hash = await bcrypt.hash(password, 12);
  await query(
    `INSERT INTO users (name, email, password_hash, role, status, email_verified_at)
     VALUES (?, ?, ?, 'admin', 'active', UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE role = 'admin'`,
    [process.env.ADMIN_NAME || 'Rezz Command', email, hash]
  );
  return email;
}

async function init({ autoMigrate = true } = {}) {
  if (autoMigrate) await migrate();
  createPool();
  await query('SELECT 1');
  const seeded = await seedAdmin();
  return { seededAdmin: seeded };
}

module.exports = { init, migrate, query, one, withTransaction, getPool, config: cfg };

// =====================================================================
//  Core helpers: AppError & Settings cache
// =====================================================================

/** Error terkontrol → dikirim ke client dengan status & pesan yang aman */
class AppError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const SETTINGS_TTL_MS = 5000;
let settingsCache = null;
let settingsCachedAt = 0;

async function getSettings(force = false) {
  if (!force && settingsCache && Date.now() - settingsCachedAt < SETTINGS_TTL_MS) return settingsCache;
  const rows = await query('SELECT `key`, `value` FROM settings');
  const obj = {};
  rows.forEach((r) => { obj[r.key] = r.value == null ? '' : String(r.value); });
  settingsCache = obj;
  settingsCachedAt = Date.now();
  return obj;
}

async function updateSettings(patch) {
  const entries = Object.entries(patch);
  for (const [k, v] of entries) {
    await query(
      'INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)',
      [k, v == null ? '' : String(v)]
    );
  }
  settingsCache = null;
  return getSettings(true);
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

module.exports.AppError = AppError;
module.exports.getSettings = getSettings;
module.exports.updateSettings = updateSettings;
module.exports.num = num;
