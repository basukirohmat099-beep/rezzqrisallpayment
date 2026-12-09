# REZZPAYQRIS — QRIS Payment Gateway & API Aggregator (Base)

Kerangka proyek siap jalan untuk gateway QRIS dengan **sistem kode unik**, **REST API (x-api-key)**, dan **Webhook HMAC-SHA256 + auto-retry**. Backend memakai Node.js (Express) + MySQL. Frontend memakai HTML5, Vanilla JS modular, dan CSS dengan tema **Cyberpunk Premium**.

---

## 1. Quick Start

```bash
# 1. Prasyarat: Node.js >= 18.17, MySQL 8 / MariaDB 10.6+
cd rezzpayqris-base
npm install

# 2. Konfigurasi
cp .env.example .env        # lalu isi DB_USER, DB_PASSWORD, JWT_SECRET, APP_SECRET, dll.

# 3. Jalankan (database + tabel dibuat otomatis bila DB_AUTO_MIGRATE=true)
npm start                   # atau: npm run dev  (auto-reload)
```

Buka `http://localhost:3000`

| Halaman | URL |
|---|---|
| Landing page | `/` |
| Login / Daftar (OTP + anti-bot) | `/login`, `/register` |
| Dashboard User | `/dashboard` |
| Admin Command Center | `/admin` |
| Checkout publik | `/pay/:reference_id` |
| Struk digital (PNG) | `/receipt/:reference_id` |

**Akun admin awal** dibuat otomatis dari `.env` dengan nilai default `admin@rezzpayqris.local` / `Admin#12345`. Ganti password ini segera setelah login pertama.

> Migrasi manual: `npm run migrate` atau `mysql -u root -p rezzpayqris < database.sql`

---

## 2. Struktur Proyek

```text
rezzpayqris-base/
├── package.json
├── .env.example
├── database.sql               # 9 tabel: users, otp_codes, transactions, mutations, withdrawals,
│                              #          balance_ledger, webhook_logs, settings, audit_logs
├── index.js                   # Express: routing auth, user, admin, public, REST API v1, halaman HTML
├── middleware/
│   └── auth.js                # Sesi JWT (cookie httpOnly), role admin, CSRF guard, x-api-key
├── services/
│   ├── db.js                  # (tambahan) pool MySQL, transaction helper, auto-migrate, settings cache
│   ├── mailService.js         # (tambahan) kirim OTP via SMTP / console (dev)
│   ├── qrisService.js         # TLV/CRC16 QRIS, statis→dinamis, kode unik, settlement, mutasi, worker
│   └── webhookService.js      # HMAC-SHA256, antrean persisten, auto-retry backoff, proteksi SSRF
└── public/
    ├── favicon.svg
    ├── css/style.css          # Design system Cyberpunk (grid neon, scanlines, chamfer, glitch, HUD)
    ├── js/
    │   ├── core.js            # (tambahan) helper bersama: API client, toast, modal, neon chart, ikon
    │   ├── auth.js            # (tambahan) logika login/register/OTP (CSP melarang inline script)
    │   ├── landing.js
    │   ├── dashboard.js
    │   ├── admin.js
    │   └── checkout.js        # dipakai pay.html & receipt.html (termasuk render PNG struk)
    ├── index.html  login.html  dashboard.html  admin.html  pay.html  receipt.html
```

---

## 3. Alur Kode Unik

1. Merchant memanggil `POST /api/v1/qris/create` dengan `amount` = 50000.
2. Sistem memilih kode unik acak (default 1–999) yang **belum dipakai invoice PENDING lain**, misalnya 127, sehingga total menjadi **Rp50.127**.
   Kolom `pending_amount` memakai **UNIQUE index**, jadi bentrok akibat race condition tidak mungkin terjadi.
3. QRIS statis milik admin dikonversi menjadi **QRIS dinamis**: tag `01` diubah ke `12`, tag `54` diisi `50127`, lalu CRC16-CCITT dihitung ulang.
4. Worker (tiap `MUTATION_INTERVAL_MS`) mengambil mutasi masuk. Setiap mutasi kredit dengan nominal **persis 50127** dicocokkan ke invoice tersebut.
5. Settlement berjalan secara atomic: status `PAID`, saldo merchant bertambah `net_amount`, ledger dicatat, lalu webhook `payment.paid` dikirim.

**Provider mutasi** (`MUTATION_PROVIDER`):
- `simulator`: tidak memakai provider nyata. Pembayaran diuji lewat tombol **Simulasi Bayar** di checkout atau **Inject Mutasi** di Admin.
- `http`: polling `MUTATION_API_URL` (OrderKuota, GoBiz, atau middleware sendiri). Response berupa array JSON atau `{data:[...]}` dengan field `id`, `amount`/`nominal`/`kredit`, `type`, `date`, dan `brand`/`issuer`. Ubah `normalizeMutation()` di `qrisService.js` bila format provider kamu berbeda.

---

## 4. REST API v1

Header wajib: `x-api-key: rzp_live_...` (dibuat di Dashboard → Developer API).

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/v1/ping` | Cek API key |
| POST | `/api/v1/qris/create` | Buat invoice QRIS |
| GET | `/api/v1/qris/status/:id` | `:id` = trx_id / reference_id / merchant_ref |
| POST | `/api/v1/qris/cancel/:id` | Batalkan invoice PENDING |
| GET | `/api/v1/transactions?status=&page=&limit=` | Daftar transaksi |
| GET | `/api/v1/balance` | Saldo merchant |

**Body `POST /qris/create`:**
```json
{
  "amount": 50000,
  "merchant_ref": "INV-2026-0001",
  "customer_name": "Budi",
  "customer_email": "budi@mail.id",
  "description": "Top up Diamond",
  "expired_minutes": 15,
  "callback_url": "https://tokokamu.id/webhook/rezzpay",
  "redirect_url": "https://tokokamu.id/order/INV-2026-0001"
}
```
Response berisi `trx_id`, `total_amount`, `unique_code`, `fee`, `net_amount`, `checkout_url`, `qris_string`, `qr_image` (base64 PNG), dan `expired_at`.

---

## 5. Webhook

Event: `payment.paid`, `payment.expired`, `payment.cancelled`, `webhook.test`

```
POST {callback_url || webhook_url}
X-Rezzpay-Event: payment.paid
X-Rezzpay-Timestamp: 1765260131
X-Rezzpay-Signature: sha256=<HMAC_SHA256(webhook_secret, timestamp + "." + raw_body)>
X-Rezzpay-Delivery: 42
```

- Server kamu harus membalas **2xx** dalam `WEBHOOK_TIMEOUT_MS`. Jika tidak, webhook di-retry sesuai `WEBHOOK_RETRY_SCHEDULE` (default 1m, 5m, 15m, 1j, 3j).
- Antrean disimpan di tabel `webhook_logs`, jadi tetap aman saat server restart. Retry manual bisa dilakukan dari Dashboard User dan Admin.
- Contoh kode verifikasi tersedia di landing page (`/#api`, tab **Webhook**).

---

## 6. Keamanan Bawaan

- Password di-hash dengan bcrypt (cost 12). API key disimpan sebagai **hash SHA-256** dan hanya ditampilkan sekali.
- Sesi memakai JWT di cookie `httpOnly` + `SameSite=Lax` (+ `Secure` di production). Request dashboard wajib menyertakan header `X-Requested-With` (CSRF guard).
- Registrasi memakai **OTP email** 6 digit (hash HMAC, maks 5 percobaan, cooldown 60 dtk).
- Proteksi anti-bot: captcha matematika bertanda tangan HMAC (anti-replay), honeypot, dan batas waktu isi minimum.
- Helmet CSP (tanpa inline script), rate limit per IP dan per API key.
- Saldo diubah secara atomic (`UPDATE ... WHERE balance >= ?`) dengan `CHECK (balance >= 0)`, ditambah **balance ledger** dan **audit log**.
- Proteksi SSRF pada URL webhook (set `WEBHOOK_ALLOW_PRIVATE=false` di production).

---

## 7. Checklist Production

- [ ] `NODE_ENV=production`, isi `JWT_SECRET` & `APP_SECRET` dengan string acak ≥ 32 karakter (server menolak start jika lemah)
- [ ] `OTP_DEV_MODE=false`, isi kredensial SMTP
- [ ] `ALLOW_PAYMENT_SIMULATOR=false`, `MUTATION_PROVIDER=http` + `MUTATION_API_URL`
- [ ] `WEBHOOK_ALLOW_PRIVATE=false`
- [ ] Pasang **QRIS statis asli** di Admin → Pengaturan Sistem
- [ ] `APP_URL` = domain HTTPS publik; `TRUST_PROXY=1` bila di belakang Nginx/Cloudflare
- [ ] Ganti password admin default
- [ ] Jalankan dengan process manager (PM2/systemd) dan backup database rutin
