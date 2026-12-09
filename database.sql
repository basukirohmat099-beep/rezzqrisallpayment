-- =====================================================================
--  REZZPAYQRIS — QRIS Payment Gateway & API Aggregator
--  Skema database MySQL 8.0+ / MariaDB 10.6+
-- ---------------------------------------------------------------------
--  Cara pakai manual:
--    CREATE DATABASE rezzpayqris CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
--    mysql -u root -p rezzpayqris < database.sql
--  Atau biarkan server menjalankannya otomatis (DB_AUTO_MIGRATE=true).
--
--  Konvensi:
--    * Semua nominal disimpan dalam RUPIAH UTUH (BIGINT, tanpa desimal).
--    * Semua DATETIME disimpan dalam UTC (koneksi memakai time_zone '+00:00').
-- =====================================================================

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------
-- 1. USERS — merchant & admin
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name              VARCHAR(100)    NOT NULL,
  email             VARCHAR(190)    NOT NULL,
  phone             VARCHAR(30)     NULL,
  password_hash     VARCHAR(100)    NOT NULL,
  role              ENUM('user','admin') NOT NULL DEFAULT 'user',
  status            ENUM('active','suspended') NOT NULL DEFAULT 'active',
  balance           BIGINT          NOT NULL DEFAULT 0,
  api_key_hash      CHAR(64)        NULL COMMENT 'SHA-256 dari API key rzp_live_...',
  api_key_prefix    VARCHAR(24)     NULL COMMENT 'Potongan awal key untuk ditampilkan',
  api_key_created_at DATETIME       NULL,
  webhook_url       VARCHAR(500)    NULL,
  webhook_secret    VARCHAR(80)     NULL COMMENT 'Secret HMAC-SHA256 (whsec_...)',
  email_verified_at DATETIME        NULL,
  last_login_at     DATETIME        NULL,
  last_login_ip     VARCHAR(64)     NULL,
  created_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_api_key (api_key_hash),
  KEY idx_users_role_status (role, status),
  CONSTRAINT chk_users_balance CHECK (balance >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 2. OTP CODES — verifikasi registrasi (payload = data pendaftaran tertunda)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS otp_codes (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email        VARCHAR(190)    NOT NULL,
  purpose      ENUM('register','reset_password') NOT NULL DEFAULT 'register',
  code_hash    CHAR(64)        NOT NULL,
  payload      TEXT            NULL,
  attempts     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  ip_address   VARCHAR(64)     NULL,
  expires_at   DATETIME        NOT NULL,
  consumed_at  DATETIME        NULL,
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_otp_email_purpose (email, purpose, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 3. TRANSACTIONS — invoice QRIS (payment via API & topup saldo)
--    pending_amount = total_amount selama status PENDING, NULL setelahnya.
--    UNIQUE index pada kolom ini menjamin TIDAK ADA dua invoice aktif
--    dengan nominal (nominal + kode unik) yang sama → pencocokan mutasi akurat.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS transactions (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  trx_id          VARCHAR(32)     NOT NULL COMMENT 'ID transaksi REZZPAYQRIS (RZP...)',
  reference_id    VARCHAR(40)     NOT NULL COMMENT 'Token publik untuk /pay/:reference_id',
  merchant_ref    VARCHAR(100)    NULL COMMENT 'Order ID dari sistem merchant',
  user_id         BIGINT UNSIGNED NOT NULL,
  type            ENUM('payment','topup') NOT NULL DEFAULT 'payment',
  amount          BIGINT          NOT NULL COMMENT 'Nominal dasar',
  unique_code     INT             NOT NULL DEFAULT 0,
  total_amount    BIGINT          NOT NULL COMMENT 'amount + unique_code (yang dibayar customer)',
  fee             BIGINT          NOT NULL DEFAULT 0,
  net_amount      BIGINT          NOT NULL DEFAULT 0 COMMENT 'Yang masuk ke saldo merchant',
  pending_amount  BIGINT          NULL,
  status          ENUM('PENDING','PAID','EXPIRED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  qris_payload    TEXT            NOT NULL,
  customer_name   VARCHAR(100)    NULL,
  customer_email  VARCHAR(190)    NULL,
  description     VARCHAR(255)    NULL,
  callback_url    VARCHAR(500)    NULL,
  redirect_url    VARCHAR(500)    NULL,
  paid_via        VARCHAR(40)     NULL COMMENT 'mutation | simulator | admin',
  mutation_id     BIGINT UNSIGNED NULL,
  expired_at      DATETIME        NOT NULL,
  paid_at         DATETIME        NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_trx_trx_id (trx_id),
  UNIQUE KEY uq_trx_reference (reference_id),
  UNIQUE KEY uq_trx_pending_amount (pending_amount),
  KEY idx_trx_user_created (user_id, created_at),
  KEY idx_trx_status_expired (status, expired_at),
  KEY idx_trx_merchant_ref (user_id, merchant_ref),
  CONSTRAINT fk_trx_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 4. MUTATIONS — mutasi masuk dari provider (anti double-processing)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mutations (
  id                      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider                VARCHAR(40)     NOT NULL,
  provider_ref            VARCHAR(120)    NOT NULL,
  amount                  BIGINT          NOT NULL,
  issuer                  VARCHAR(100)    NULL,
  raw                     TEXT            NULL,
  matched_transaction_id  BIGINT UNSIGNED NULL,
  mutation_time           DATETIME        NULL,
  created_at              DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_mutation_ref (provider, provider_ref),
  KEY idx_mutation_amount (amount)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 5. WITHDRAWALS — penarikan saldo (approve / reject oleh admin)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS withdrawals (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wd_id           VARCHAR(32)     NOT NULL,
  user_id         BIGINT UNSIGNED NOT NULL,
  amount          BIGINT          NOT NULL COMMENT 'Dipotong dari saldo',
  fee             BIGINT          NOT NULL DEFAULT 0,
  net_amount      BIGINT          NOT NULL COMMENT 'Yang ditransfer ke rekening',
  method          VARCHAR(40)     NOT NULL COMMENT 'BCA, BRI, DANA, OVO, ...',
  account_number  VARCHAR(40)     NOT NULL,
  account_name    VARCHAR(100)    NOT NULL,
  status          ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  admin_note      VARCHAR(255)    NULL,
  processed_by    BIGINT UNSIGNED NULL,
  processed_at    DATETIME        NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_wd_id (wd_id),
  KEY idx_wd_user (user_id, created_at),
  KEY idx_wd_status (status, created_at),
  CONSTRAINT fk_wd_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 6. BALANCE LEDGER — buku besar setiap perubahan saldo (audit trail)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balance_ledger (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id        BIGINT UNSIGNED NOT NULL,
  direction      ENUM('credit','debit') NOT NULL,
  amount         BIGINT          NOT NULL,
  balance_after  BIGINT          NOT NULL,
  source         ENUM('payment','topup','withdraw','withdraw_refund','adjustment') NOT NULL,
  ref_id         VARCHAR(40)     NULL,
  description    VARCHAR(255)    NULL,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ledger_user (user_id, created_at),
  CONSTRAINT fk_ledger_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 7. WEBHOOK LOGS — antrean + riwayat pengiriman webhook (auto-retry)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_logs (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         BIGINT UNSIGNED NOT NULL,
  transaction_id  BIGINT UNSIGNED NULL,
  event           VARCHAR(50)     NOT NULL,
  url             VARCHAR(500)    NOT NULL,
  payload         MEDIUMTEXT      NOT NULL,
  status          ENUM('PENDING','SUCCESS','RETRYING','FAILED') NOT NULL DEFAULT 'PENDING',
  attempts        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts    TINYINT UNSIGNED NOT NULL DEFAULT 5,
  response_code   INT             NULL,
  response_body   VARCHAR(1000)   NULL,
  duration_ms     INT             NULL,
  next_retry_at   DATETIME        NULL,
  last_attempt_at DATETIME        NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_wh_user (user_id, created_at),
  KEY idx_wh_retry (status, next_retry_at),
  CONSTRAINT fk_wh_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 8. SETTINGS — konfigurasi sistem (dikelola dari Dashboard Admin)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
  `key`       VARCHAR(64)  NOT NULL,
  `value`     TEXT         NULL,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 9. AUDIT LOGS — jejak aksi sensitif (admin & user)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_id    BIGINT UNSIGNED NULL,
  action      VARCHAR(60)     NOT NULL,
  target      VARCHAR(100)    NULL,
  meta        TEXT            NULL,
  ip_address  VARCHAR(64)     NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_created (created_at),
  KEY idx_audit_actor (actor_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 10. DEFAULT SETTINGS (INSERT IGNORE → aman dijalankan berulang)
-- ---------------------------------------------------------------------
INSERT IGNORE INTO settings (`key`, `value`) VALUES
  ('qris_static',          ''),
  ('merchant_display_name','REZZPAYQRIS'),
  ('fee_percent',          '0.7'),
  ('fee_flat',             '0'),
  ('topup_fee_percent',    '0'),
  ('unique_code_min',      '1'),
  ('unique_code_max',      '999'),
  ('trx_expiry_minutes',   '15'),
  ('min_transaction',      '1000'),
  ('max_transaction',      '10000000'),
  ('min_withdraw',         '50000'),
  ('withdraw_fee',         '2500'),
  ('maintenance_mode',     '0'),
  ('register_enabled',     '1'),
  ('announcement',         'Selamat datang di REZZPAYQRIS — gateway QRIS kode unik generasi berikutnya.');

-- Akun admin dibuat otomatis saat server pertama kali jalan
-- (ADMIN_EMAIL / ADMIN_PASSWORD di file .env).
