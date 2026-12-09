/* =====================================================================
   REZZPAYQRIS — landing.js
   Navbar · reveal on scroll · hero live feed · ticker · counters
   switcher kode integrasi · FAQ accordion · config publik
   ===================================================================== */
(function () {
  'use strict';
  const { $, $$, rupiah, highlight, copy } = window.RZP;
  RZP.hydrateIcons();

  const ORIGIN = location.origin;
  $('#year').textContent = new Date().getFullYear();

  // ---------- Navbar ----------
  const nav = $('#nav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 20);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  $('#navToggle').addEventListener('click', () => nav.classList.toggle('open'));
  $$('#navLinks a').forEach((a) => a.addEventListener('click', () => nav.classList.remove('open')));

  // ---------- Reveal on scroll ----------
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { threshold: 0.12 });
  $$('.reveal').forEach((el, i) => { el.style.transitionDelay = `${(i % 6) * 60}ms`; io.observe(el); });

  // ---------- Counters ----------
  $$('[data-count]').forEach((el) => {
    const target = parseFloat(el.dataset.count);
    const pre = el.dataset.prefix ? el.dataset.prefix.replace('&lt;', '<') : '';
    const suf = el.dataset.suffix || '';
    const dec = String(target).includes('.') ? 1 : 0;
    const start = performance.now();
    const run = (t) => {
      const p = Math.min(1, (t - start) / 1400);
      const v = target * (1 - Math.pow(1 - p, 3));
      el.textContent = `${pre}${v.toFixed(dec).replace('.', ',')}${suf}`;
      if (p < 1) requestAnimationFrame(run);
    };
    requestAnimationFrame(run);
  });

  // ---------- Hero live feed (simulasi visual) ----------
  const ISSUERS = ['GOPAY', 'OVO', 'DANA', 'SHOPEEPAY', 'BCA', 'BRIMO', 'LIVIN', 'BSI', 'JAGO', 'LINKAJA'];
  const feed = $('#heroFeed');
  let balance = 12480900;
  const rand = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;
  const rid = () => `RZP${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  function pushFeed() {
    const base = [10000, 15000, 25000, 50000, 75000, 100000, 150000, 250000][rand(0, 7)];
    const total = base + rand(1, 999);
    balance += Math.round(total * 0.993);
    const el = document.createElement('div');
    el.className = 'feed-item';
    el.innerHTML = `<span class="badge badge-paid">Paid</span><span class="id">${rid()} · ${ISSUERS[rand(0, ISSUERS.length - 1)]}</span><span class="amt">+${rupiah(total)}</span>`;
    feed.prepend(el);
    while (feed.children.length > 4) feed.lastElementChild.remove();
    $('#heroBalance').textContent = rupiah(balance);
    $$('#miniBars i').forEach((b) => { b.style.height = `${rand(22, 100)}%`; });
  }
  for (let i = 0; i < 4; i++) pushFeed();
  setInterval(pushFeed, 2600);

  // ---------- Ticker ----------
  const tickerItems = Array.from({ length: 14 }, () => {
    const t = rand(10000, 500000);
    return `<span><i>▲</i> ${rid()} · ${ISSUERS[rand(0, ISSUERS.length - 1)]} · <b>${rupiah(t)}</b> · PAID</span>`;
  }).join('');
  $('#ticker').innerHTML = tickerItems + tickerItems;

  // ---------- Code switcher ----------
  const SNIPPETS = {
    curl: `# Buat invoice QRIS baru
curl -X POST ${ORIGIN}/api/v1/qris/create \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: rzp_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" \\
  -d '{
    "amount": 50000,
    "merchant_ref": "INV-2026-0001",
    "customer_name": "Budi Netrunner",
    "customer_email": "budi@nightcity.id",
    "description": "Top up Diamond 344",
    "expired_minutes": 15,
    "callback_url": "https://tokokamu.id/webhook/rezzpay"
  }'

# Cek status (trx_id / reference_id / merchant_ref)
curl ${ORIGIN}/api/v1/qris/status/INV-2026-0001 \\
  -H "x-api-key: rzp_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"`,
    node: `// Node.js 18+ (fetch bawaan)
const REZZPAY_KEY = process.env.REZZPAY_API_KEY; // rzp_live_...

async function createInvoice(order) {
  const res = await fetch('${ORIGIN}/api/v1/qris/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': REZZPAY_KEY },
    body: JSON.stringify({
      amount: order.total,
      merchant_ref: order.id,
      customer_name: order.customer,
      callback_url: 'https://tokokamu.id/webhook/rezzpay',
    }),
  });
  const json = await res.json();
  if (!json.success) throw new Error(json.message);
  return json.data; // { trx_id, total_amount, checkout_url, qris_string, qr_image, ... }
}

const invoice = await createInvoice({ id: 'INV-2026-0001', total: 50000, customer: 'Budi' });
console.log('Bayar di:', invoice.checkout_url, '→', invoice.total_amount);`,
    php: `<?php
// PHP 7.4+ (ext-curl)
$apiKey = getenv('REZZPAY_API_KEY'); // rzp_live_...

$ch = curl_init('${ORIGIN}/api/v1/qris/create');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    'Content-Type: application/json',
    'x-api-key: ' . $apiKey,
  ],
  CURLOPT_POSTFIELDS => json_encode([
    'amount' => 50000,
    'merchant_ref' => 'INV-2026-0001',
    'customer_name' => 'Budi Netrunner',
    'callback_url' => 'https://tokokamu.id/webhook/rezzpay',
  ]),
]);
$res = json_decode(curl_exec($ch), true);
curl_close($ch);

if ($res['success']) {
  header('Location: ' . $res['data']['checkout_url']);
}`,
    python: `# Python 3 (pip install requests)
import os, requests

API_KEY = os.environ["REZZPAY_API_KEY"]  # rzp_live_...

res = requests.post(
    "${ORIGIN}/api/v1/qris/create",
    headers={"x-api-key": API_KEY},
    json={
        "amount": 50000,
        "merchant_ref": "INV-2026-0001",
        "customer_name": "Budi Netrunner",
        "callback_url": "https://tokokamu.id/webhook/rezzpay",
    },
    timeout=15,
).json()

if res["success"]:
    print("Total bayar:", res["data"]["total_amount"])
    print("Checkout  :", res["data"]["checkout_url"])`,
    webhook: `// Verifikasi webhook REZZPAYQRIS (Express.js)
const crypto = require('crypto');
const express = require('express');
const app = express();

app.post('/webhook/rezzpay', express.raw({ type: 'application/json' }), (req, res) => {
  const ts = req.get('X-Rezzpay-Timestamp');
  const sig = req.get('X-Rezzpay-Signature'); // "sha256=<hex>"
  const expected = 'sha256=' + crypto
    .createHmac('sha256', process.env.REZZPAY_WEBHOOK_SECRET) // whsec_...
    .update(ts + '.' + req.body.toString('utf8'))
    .digest('hex');

  const valid = sig && sig.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!valid || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.status(401).end();

  const event = JSON.parse(req.body);
  if (event.event === 'payment.paid') {
    // TODO: tandai order event.data.merchant_ref sebagai LUNAS (idempotent!)
  }
  res.json({ received: true }); // balas 2xx agar tidak di-retry
});`,
    response: `// 201 Created — POST /api/v1/qris/create
{
  "success": true,
  "message": "Invoice QRIS berhasil dibuat",
  "data": {
    "trx_id": "RZP261209K7QF2M9X",
    "reference_id": "q8Zr1xN0bVd3LmT6pYw2",
    "merchant_ref": "INV-2026-0001",
    "type": "payment",
    "amount": 50000,
    "unique_code": 127,
    "total_amount": 50127,
    "fee": 351,
    "net_amount": 49776,
    "status": "PENDING",
    "checkout_url": "${ORIGIN}/pay/q8Zr1xN0bVd3LmT6pYw2",
    "qris_string": "00020101021226...6304A1B2",
    "qr_image": "data:image/png;base64,iVBORw0KGgo...",
    "expired_at": "2026-12-09T06:15:00.000Z",
    "created_at": "2026-12-09T06:00:00.000Z"
  }
}

// Webhook payload → POST callback_url / webhook_url
{
  "id": "evt_3f9a1c...",
  "event": "payment.paid",
  "created_at": "2026-12-09T06:02:11.000Z",
  "data": { "trx_id": "RZP261209K7QF2M9X", "status": "PAID", "total_amount": 50127, ... }
}`,
  };
  let currentLang = 'curl';
  const renderCode = () => { $('#codeOut').innerHTML = highlight(SNIPPETS[currentLang]); };
  $$('#codeSwitcher .tab').forEach((t) => t.addEventListener('click', () => {
    $$('#codeSwitcher .tab').forEach((x) => x.classList.toggle('active', x === t));
    currentLang = t.dataset.lang;
    renderCode();
  }));
  $('#copyCode').addEventListener('click', () => copy(SNIPPETS[currentLang], 'Snippet kode disalin'));
  renderCode();

  // ---------- FAQ ----------
  $$('#faqList .faq-item').forEach((item) => {
    const q = $('.faq-q', item);
    const a = $('.faq-a', item);
    q.setAttribute('aria-expanded', 'false');
    q.addEventListener('click', () => {
      const open = !item.classList.contains('open');
      $$('#faqList .faq-item.open').forEach((o) => { o.classList.remove('open'); $('.faq-a', o).style.maxHeight = '0'; $('.faq-q', o).setAttribute('aria-expanded', 'false'); });
      if (open) { item.classList.add('open'); a.style.maxHeight = `${a.scrollHeight}px`; q.setAttribute('aria-expanded', 'true'); }
    });
  });

  // ---------- Public config (fee dsb.) ----------
  RZP.get('/api/public/config').then(({ data }) => {
    const fee = `${String(data.fee_percent).replace('.', ',')}%${data.fee_flat ? ` + ${rupiah(data.fee_flat)}` : ''}`;
    $('#feeMeta').textContent = fee;
    $('#faqFee').textContent = fee;
  }).catch(() => {});
})();
