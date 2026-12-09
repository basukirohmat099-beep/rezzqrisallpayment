/* =====================================================================
   REZZPAYQRIS — checkout.js
   Dipakai oleh 2 halaman publik:
     · pay.html     → QRIS checkout: timer hitung mundur, auto-polling status,
                      simulator (mode sandbox), unduh QR, redirect saat PAID
     · receipt.html → Struk digital + download PNG (digambar ulang via Canvas)
   ===================================================================== */
(function () {
  'use strict';
  const R = window.RZP;
  const { $, esc, rupiah } = R;
  R.hydrateIcons();

  const page = document.body.dataset.page;
  const ref = decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
  const show = (id) => ['#stLoading', '#stPending', '#stPaid', '#stFail'].forEach((s) => { const el = $(s); if (el) el.classList.toggle('hide', s !== id); });

  if (page === 'pay') initPay();
  if (page === 'receipt') initReceipt();

  // ===================================================================
  // CHECKOUT
  // ===================================================================
  function initPay() {
    let inv = null;
    let skew = 0;            // selisih jam server - klien
    let totalSpan = 1;       // durasi invoice (ms) untuk progress bar
    let pollTimer = null;
    let tickTimer = null;
    let finished = false;

    function fmtTotalHtml(total) {
      const s = R.num(total);
      return `Rp ${esc(s.slice(0, -3))}<span class="uc">${esc(s.slice(-3))}</span>`;
    }

    function renderPending(d) {
      $('#merchantName').textContent = d.merchant_name;
      $('#trxDesc').textContent = d.description || (d.type === 'topup' ? 'Topup saldo akun REZZPAYQRIS' : 'Pembayaran via QRIS');
      $('#totalAmount').innerHTML = fmtTotalHtml(d.total_amount);
      $('#uniqueCode').textContent = d.unique_code;
      $('#baseAmount').textContent = rupiah(d.amount);
      $('#uniqueLine').textContent = `+${d.unique_code}`;
      $('#totalLine').textContent = rupiah(d.total_amount);
      $('#trxId').textContent = d.trx_id;
      $('#merchantRef').textContent = d.merchant_ref || '—';
      $('#qrisName').textContent = d.qris_name || 'REZZPAYQRIS';
      if (d.qr_image) $('#qrImage').src = d.qr_image;
      $('#simulateBtn').classList.toggle('hide', !d.simulator);
      document.title = `Bayar ${rupiah(d.total_amount)} — REZZPAYQRIS`;
      skew = new Date(d.server_time).getTime() - Date.now();
      totalSpan = Math.max(1, new Date(d.expired_at).getTime() - new Date(d.created_at).getTime());
      show('#stPending');
      startTick();
      startPolling();
    }

    function renderPaid(d) {
      finished = true;
      stopAll();
      $('#paidAmount').textContent = rupiah(d.total_amount);
      $('#paidInfo').textContent = `${d.trx_id} · dibayar ${R.date(d.paid_at)} · ${d.merchant_name}`;
      $('#receiptBtn').href = `/receipt/${encodeURIComponent(d.reference_id)}`;
      document.title = 'Pembayaran Berhasil — REZZPAYQRIS';
      show('#stPaid');
      if (d.redirect_url) {
        const back = $('#backMerchant');
        back.href = d.redirect_url;
        back.classList.remove('hide');
        let n = 5;
        const note = $('#redirectNote');
        note.classList.remove('hide');
        const t = setInterval(() => {
          note.textContent = `Mengalihkan kembali ke merchant dalam ${n} detik…`;
          if (n-- <= 0) { clearInterval(t); location.href = d.redirect_url; }
        }, 1000);
      }
    }

    function renderFail(status, message) {
      finished = true;
      stopAll();
      const map = {
        EXPIRED: ['INVOICE_EXPIRED', 'Invoice Kedaluwarsa', 'Batas waktu pembayaran telah habis. Jangan melakukan pembayaran ke QR ini — silakan buat pesanan baru di merchant.'],
        CANCELLED: ['INVOICE_CANCELLED', 'Invoice Dibatalkan', 'Invoice ini telah dibatalkan oleh merchant. Jangan melakukan pembayaran ke QR ini.'],
        NOT_FOUND: ['INVOICE_NOT_FOUND', 'Invoice Tidak Ditemukan', message || 'Link pembayaran tidak valid atau sudah dihapus.'],
      }[status] || ['ERROR', 'Terjadi Kesalahan', message || 'Silakan muat ulang halaman.'];
      $('#failCode').textContent = map[0];
      $('#failTitle').textContent = map[1];
      $('#failText').textContent = map[2];
      show('#stFail');
    }

    function handle(d) {
      inv = { ...(inv || {}), ...d };
      if (d.status === 'PAID') return renderPaid(inv);
      if (d.status === 'EXPIRED' || d.status === 'CANCELLED') return renderFail(d.status);
      if (!$('#stPending').classList.contains('hide')) return null;
      return renderPending(inv);
    }

    function startTick() {
      clearInterval(tickTimer);
      const tick = () => {
        const left = new Date(inv.expired_at).getTime() - (Date.now() + skew);
        if (left <= 0) {
          $('#countdown').textContent = '00:00';
          $('#timeBar').style.width = '0%';
          clearInterval(tickTimer);
          setTimeout(poll, 1200); // konfirmasi status EXPIRED ke server
          return;
        }
        const m = Math.floor(left / 60000);
        const s = Math.floor((left % 60000) / 1000);
        const h = Math.floor(m / 60);
        $('#countdown').textContent = h ? `${h}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        $('#timeBar').style.width = `${Math.max(0, Math.min(100, (left / totalSpan) * 100))}%`;
        $('#countdownBox').classList.toggle('danger', left < 60000);
      };
      tick();
      tickTimer = setInterval(tick, 1000);
    }

    let polling = false;
    async function poll() {
      if (finished || polling) return;
      polling = true;
      try {
        const { data } = await R.get(`/api/public/pay/${encodeURIComponent(ref)}?qr=0`);
        handle(data);
        $('#pollText').textContent = `Menunggu pembayaran · cek terakhir ${new Date().toLocaleTimeString('id-ID')}`;
      } catch (e) {
        if (e.status === 404) renderFail('NOT_FOUND', e.message);
      } finally { polling = false; }
    }
    function startPolling() {
      clearInterval(pollTimer);
      pollTimer = setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 3000);
    }
    function stopAll() { clearInterval(pollTimer); clearInterval(tickTimer); }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });

    $('#copyTotal').addEventListener('click', () => inv && R.copy(String(inv.total_amount), `Nominal ${rupiah(inv.total_amount)} disalin`));
    $('#downloadQr').addEventListener('click', () => {
      if (!inv || !$('#qrImage').src) return;
      const a = document.createElement('a');
      a.href = $('#qrImage').src;
      a.download = `QRIS-REZZPAYQRIS-${inv.trx_id}.png`;
      a.click();
    });
    $('#simulateBtn').addEventListener('click', async (e) => {
      const b = e.currentTarget;
      R.loading(b, true, 'Mengirim mutasi');
      try {
        await R.post(`/api/public/pay/${encodeURIComponent(ref)}/simulate`);
        R.toast('Mutasi simulasi dikirim — menunggu auto-match…', 'info', 'SANDBOX');
        setTimeout(poll, 500);
      } catch (ex) { R.err(ex); } finally { R.loading(b, false); }
    });

    // Load awal (dengan gambar QR)
    R.get(`/api/public/pay/${encodeURIComponent(ref)}`)
      .then(({ data }) => handle(data))
      .catch((e) => renderFail(e.status === 404 ? 'NOT_FOUND' : 'ERROR', e.message));
  }

  // ===================================================================
  // RECEIPT
  // ===================================================================
  function initReceipt() {
    let rc = null;
    const methodLabel = (d) => (d.issuer && !/SIMULATOR/i.test(d.issuer) ? `QRIS · ${d.issuer}` : d.paid_via === 'admin' ? 'QRIS · Verifikasi Manual' : 'QRIS');

    R.get(`/api/public/receipt/${encodeURIComponent(ref)}`)
      .then(({ data }) => {
        rc = data;
        $('#rcAmount').textContent = rupiah(data.total_amount);
        $('#rcMerchant').textContent = data.merchant_name;
        $('#rcTrx').textContent = data.trx_id;
        $('#rcRef').textContent = data.merchant_ref || '—';
        $('#rcPaidAt').textContent = R.date(data.paid_at);
        $('#rcMethod').textContent = methodLabel(data);
        $('#rcDesc').textContent = data.description || (data.type === 'topup' ? 'Topup saldo' : '—');
        $('#rcBase').textContent = rupiah(data.amount);
        $('#rcUnique').textContent = `+${data.unique_code}`;
        $('#rcTotal').textContent = rupiah(data.total_amount);
        $('#rcHash').textContent = data.verify_hash;
        document.title = `Struk ${data.trx_id} — REZZPAYQRIS`;
        $('#rcLoading').classList.add('hide');
        $('#receipt').classList.remove('hide');
        $('#rcActions').classList.remove('hide');
      })
      .catch((e) => {
        $('#rcLoading').classList.add('hide');
        $('#rcError').classList.remove('hide');
        $('#rcErrorText').textContent = e.message;
      });

    $('#copyLink').addEventListener('click', () => R.copy(location.href, 'Link struk disalin'));
    $('#downloadPng').addEventListener('click', async (e) => {
      if (!rc) return;
      const b = e.currentTarget;
      R.loading(b, true, 'Rendering');
      try {
        await drawReceiptPng(rc, methodLabel(rc));
        R.toast('Struk PNG berhasil diunduh', 'success', 'DOWNLOAD');
      } catch (ex) { R.err(ex); } finally { R.loading(b, false); }
    });
  }

  /** Gambar struk ke canvas (tanpa library) lalu unduh sebagai PNG */
  async function drawReceiptPng(d, method) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const W = 640;
    const H = 1000;
    const S = 2; // retina
    const c = document.createElement('canvas');
    c.width = W * S; c.height = H * S;
    const x = c.getContext('2d');
    x.scale(S, S);

    // Background + zigzag bawah
    const bg = x.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0B0F1D'); bg.addColorStop(1, '#05060C');
    x.fillStyle = '#04050A'; x.fillRect(0, 0, W, H);
    x.save();
    x.beginPath();
    x.moveTo(0, 0); x.lineTo(W, 0); x.lineTo(W, H - 16);
    for (let i = W; i >= 0; i -= 20) { x.lineTo(i - 10, H); x.lineTo(i - 20, H - 16); }
    x.closePath();
    x.fillStyle = bg; x.fill();
    x.strokeStyle = 'rgba(0,240,255,.35)'; x.lineWidth = 1; x.stroke();
    x.clip();

    // Grid halus
    x.strokeStyle = 'rgba(0,240,255,.05)';
    for (let gx = 0; gx < W; gx += 32) { x.beginPath(); x.moveTo(gx, 0); x.lineTo(gx, H); x.stroke(); }
    for (let gy = 0; gy < H; gy += 32) { x.beginPath(); x.moveTo(0, gy); x.lineTo(W, gy); x.stroke(); }

    // Bar neon atas
    const bar = x.createLinearGradient(0, 0, W, 0);
    bar.addColorStop(0, '#FF003C'); bar.addColorStop(.5, '#FCEE09'); bar.addColorStop(1, '#00F0FF');
    x.fillStyle = bar; x.fillRect(0, 0, W, 5);

    const center = (txt, y, font, color, glow) => {
      x.font = font; x.textAlign = 'center'; x.fillStyle = color;
      x.shadowColor = glow || 'transparent'; x.shadowBlur = glow ? 16 : 0;
      x.fillText(txt, W / 2, y); x.shadowBlur = 0;
    };
    const dashed = (y) => { x.save(); x.setLineDash([6, 6]); x.strokeStyle = 'rgba(0,240,255,.35)'; x.beginPath(); x.moveTo(40, y); x.lineTo(W - 40, y); x.stroke(); x.restore(); };

    // Brand
    x.fillStyle = '#FCEE09';
    x.beginPath(); x.moveTo(W / 2 - 150 + 8, 50); x.lineTo(W / 2 - 150 + 40, 50); x.lineTo(W / 2 - 150 + 40, 74); x.lineTo(W / 2 - 150 + 32, 82); x.lineTo(W / 2 - 150, 82); x.lineTo(W / 2 - 150, 58); x.closePath(); x.fill();
    x.fillStyle = '#04050A'; x.font = '900 18px Orbitron, sans-serif'; x.textAlign = 'center'; x.fillText('R', W / 2 - 150 + 20, 73);
    x.textAlign = 'left'; x.font = '900 24px Orbitron, sans-serif';
    let bx = W / 2 - 98;
    [['REZZ', '#E8ECF7'], ['PAY', '#FCEE09'], ['QRIS', '#00F0FF']].forEach(([t, col]) => {
      x.fillStyle = col; x.shadowColor = col === '#E8ECF7' ? 'transparent' : col; x.shadowBlur = col === '#E8ECF7' ? 0 : 12;
      x.fillText(t, bx, 75); bx += x.measureText(t).width + 2;
    });
    x.shadowBlur = 0;
    center('DIGITAL RECEIPT // QRIS', 112, '500 12px "JetBrains Mono", monospace', '#00F0FF');
    dashed(136);

    // Status
    x.save();
    x.translate(W / 2, 192);
    x.strokeStyle = '#00FF9D'; x.lineWidth = 3; x.shadowColor = '#00FF9D'; x.shadowBlur = 18;
    x.beginPath(); x.moveTo(-24, -28); x.lineTo(28, -28); x.lineTo(32, -24); x.lineTo(32, 28); x.lineTo(-28, 28); x.lineTo(-32, 24); x.lineTo(-32, -24); x.closePath(); x.stroke();
    x.beginPath(); x.moveTo(-13, 1); x.lineTo(-3, 11); x.lineTo(15, -9); x.stroke();
    x.restore();
    center('PEMBAYARAN BERHASIL', 258, '700 13px "JetBrains Mono", monospace', '#7D87A8');
    center(rupiah(d.total_amount), 312, '800 46px "JetBrains Mono", monospace', '#00FF9D', '#00FF9D');
    center(d.merchant_name, 346, '600 16px "Plus Jakarta Sans", sans-serif', '#B4BCD6');

    // Stamp PAID
    x.save();
    x.translate(W - 110, 230); x.rotate(-0.21);
    x.strokeStyle = '#00FF9D'; x.lineWidth = 2.5; x.shadowColor = '#00FF9D'; x.shadowBlur = 10;
    x.strokeRect(-52, -20, 104, 40);
    x.fillStyle = '#00FF9D'; x.font = '900 20px Orbitron, sans-serif'; x.textAlign = 'center'; x.fillText('PAID', 0, 8);
    x.restore();

    dashed(380);
    const rows = [
      ['ID TRANSAKSI', d.trx_id, true],
      ['ORDER / REF', d.merchant_ref || '—', true],
      ['WAKTU BAYAR', R.date(d.paid_at)],
      ['METODE', method],
      ['DESKRIPSI', d.description || (d.type === 'topup' ? 'Topup saldo' : '—')],
      ['NOMINAL', rupiah(d.amount), true],
      ['KODE UNIK', `+${d.unique_code}`, true],
    ];
    let y = 422;
    rows.forEach(([k, v, mono]) => {
      x.textAlign = 'left'; x.font = '500 12px "JetBrains Mono", monospace'; x.fillStyle = '#7D87A8'; x.fillText(k, 44, y);
      x.textAlign = 'right'; x.font = mono ? '600 15px "JetBrains Mono", monospace' : '600 15px "Plus Jakarta Sans", sans-serif'; x.fillStyle = '#E8ECF7';
      let val = String(v);
      while (x.measureText(val).width > 380 && val.length > 4) val = `${val.slice(0, -2)}…`;
      x.fillText(val, W - 44, y);
      y += 40;
    });
    dashed(y - 10);
    y += 28;
    x.textAlign = 'left'; x.font = '700 13px "JetBrains Mono", monospace'; x.fillStyle = '#B4BCD6'; x.fillText('TOTAL DIBAYAR', 44, y);
    x.textAlign = 'right'; x.font = '800 24px "JetBrains Mono", monospace'; x.fillStyle = '#FCEE09'; x.shadowColor = '#FCEE09'; x.shadowBlur = 12;
    x.fillText(rupiah(d.total_amount), W - 44, y + 2); x.shadowBlur = 0;
    dashed(y + 30);

    // Barcode dekoratif dari hash
    const seed = `${d.trx_id}${d.verify_hash}`;
    let bxp = 120;
    x.fillStyle = '#E8ECF7';
    for (let i = 0; bxp < W - 120; i++) {
      const code = seed.charCodeAt(i % seed.length);
      const w = (code % 3) + 1;
      if (i % 2 === 0) x.fillRect(bxp, y + 56, w, 60);
      bxp += w + ((code >> 2) % 3) + 1;
    }
    center(`VERIFY: ${d.verify_hash}`, y + 142, '500 12px "JetBrains Mono", monospace', '#7D87A8');
    center('Struk elektronik sah diterbitkan oleh REZZPAYQRIS', y + 174, '500 12px "Plus Jakarta Sans", sans-serif', '#4A5375');
    center('QRIS Payment Gateway & API Aggregator', y + 194, '500 12px "Plus Jakarta Sans", sans-serif', '#4A5375');
    x.restore();

    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Struk-REZZPAYQRIS-${d.trx_id}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
})();
