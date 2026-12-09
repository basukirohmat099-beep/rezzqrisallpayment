/* =====================================================================
   REZZPAYQRIS — dashboard.js (Dashboard User, SPA/AJAX)
   Overview + grafik neon 7 hari · riwayat transaksi · ledger
   topup QRIS · penarikan saldo · developer API (key, webhook) · akun
   ===================================================================== */
(function () {
  'use strict';
  const R = window.RZP;
  const { $, $$, esc, rupiah, date, badge, get, post, put, loading, ok, err } = R;
  R.hydrateIcons();
  R.clock($('#clock'));

  const state = { me: null, config: null, chart: null, trx: { page: 1 }, ledger: { page: 1 }, wd: { page: 1 }, secret: null, secretShown: false };
  const VIEWS = ['overview', 'transactions', 'ledger', 'topup', 'withdraw', 'developer', 'settings'];
  const TITLES = { overview: 'OVERVIEW', transactions: 'TRANSAKSI', ledger: 'MUTASI SALDO', topup: 'TOPUP', withdraw: 'TARIK SALDO', developer: 'DEVELOPER API', settings: 'PENGATURAN' };
  const loaded = {};
  const parseNum = (v) => Number(String(v || '').replace(/\D/g, '')) || 0;
  const emptyRow = (cols, text = 'Belum ada data') => `<tr><td colspan="${cols}"><div class="empty">${esc(text)}</div></td></tr>`;
  const skeletonRows = (cols, n = 4) => Array.from({ length: n }, () => `<tr>${'<td><div class="skeleton"></div></td>'.repeat(cols)}</tr>`).join('');

  // ------------------------------------------------------------------
  // ROUTER (hash)
  // ------------------------------------------------------------------
  function route() {
    const v = (location.hash || '#overview').slice(1);
    const view = VIEWS.includes(v) ? v : 'overview';
    $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
    $$('.side-nav a[data-view]').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
    $('#crumb').textContent = TITLES[view];
    $('#app').classList.remove('side-open');
    window.scrollTo({ top: 0 });
    if (!loaded[view] || view === 'overview') { loaded[view] = true; LOADERS[view](); }
  }
  window.addEventListener('hashchange', route);
  $('#menuBtn').addEventListener('click', () => $('#app').classList.toggle('side-open'));
  $('#app').addEventListener('click', (e) => { if (e.target === $('#app')) $('#app').classList.remove('side-open'); });
  $$('[data-refresh]').forEach((b) => b.addEventListener('click', () => LOADERS[b.dataset.refresh]()));
  $('#logoutBtn').addEventListener('click', async () => {
    try { await post('/api/auth/logout'); } catch (_) { /* ignore */ }
    location.href = '/login';
  });

  function setBalance(n) {
    $('#topBalance').textContent = rupiah(n);
    $('#ovBalance').innerHTML = `<small>Rp</small>${R.num(n)}`;
    $('#wdBalance').textContent = rupiah(n);
    if (state.me) state.me.balance = n;
  }

  function setUser(u) {
    state.me = u;
    $('#userName').textContent = u.name;
    $('#userEmail').textContent = u.email;
    $('#userAvatar').textContent = R.initials(u.name);
    $('#helloName').textContent = u.name.split(' ')[0];
    $('#adminLink').classList.toggle('hide', u.role !== 'admin');
    setBalance(u.balance);
  }

  // ------------------------------------------------------------------
  // OVERVIEW
  // ------------------------------------------------------------------
  async function loadOverview() {
    $('#recentBody').innerHTML = skeletonRows(5, 3);
    try {
      const { data } = await get('/api/user/overview');
      setUser(data.user);
      const s = data.stats;
      setBalance(s.balance);
      $('#ovWdPending').textContent = `Penarikan diproses: ${rupiah(s.withdraw_pending)} (${s.withdraw_pending_count})`;
      $('#stTodayVol').textContent = rupiah(s.today_volume);
      $('#stTodayCnt').textContent = `${R.num(s.today_count)} transaksi PAID`;
      $('#stMonthNet').textContent = rupiah(s.month_net);
      $('#stMonthCnt').textContent = `${R.num(s.month_count)} transaksi bulan ini`;
      $('#stRate').textContent = `${String(s.success_rate).replace('.', ',')}%`;
      $('#stPending').textContent = R.num(s.pending_count);
      const wdc = $('#wdCount');
      wdc.textContent = s.withdraw_pending_count;
      wdc.classList.toggle('hide', !s.withdraw_pending_count);
      if (data.announcement) { $('#announcement').innerHTML = `<b class="text-cyan mono small">// BROADCAST</b>&nbsp; ${esc(data.announcement)}`; $('#announcement').classList.remove('hide'); }

      const chartCfg = {
        labels: data.chart.map((c) => R.dayLabel(c.date)),
        tooltipLabels: data.chart.map((c) => R.date(`${c.date}T12:00:00+07:00`, false)),
        series: [
          { label: 'Volume Payment', data: data.chart.map((c) => c.volume), color: '#00F0FF', type: 'line' },
          { label: 'Topup', data: data.chart.map((c) => c.topup), color: '#00FF9D', type: 'line' },
          { label: 'Jumlah Transaksi', data: data.chart.map((c) => c.count), color: '#FCEE09', type: 'bar', axis: 'y2', money: false },
        ],
      };
      if (state.chart) state.chart.update(chartCfg); else state.chart = R.neonChart($('#chart7'), chartCfg);

      $('#recentBody').innerHTML = data.recent.length ? data.recent.map((t) => `
        <tr data-trx='${esc(JSON.stringify(t))}' style="cursor:pointer">
          <td><div class="cell-main mono">${esc(t.trx_id)}</div><div class="cell-sub">${esc(t.merchant_ref || t.description || '-')}</div></td>
          <td>${badge(t.type)}</td>
          <td class="num">${rupiah(t.total_amount)}</td>
          <td>${badge(t.status)}</td>
          <td class="small muted">${R.ago(t.created_at)}</td>
        </tr>`).join('') : emptyRow(5, 'Belum ada transaksi. Generate API key & buat invoice pertamamu!');
      bindTrxRows($('#recentBody'));
    } catch (e) { err(e); }
  }

  // ------------------------------------------------------------------
  // TRANSACTIONS
  // ------------------------------------------------------------------
  async function loadTransactions() {
    $('#trxBody').innerHTML = skeletonRows(10);
    const q = new URLSearchParams({ page: state.trx.page, limit: 15 });
    if ($('#trxSearch').value.trim()) q.set('q', $('#trxSearch').value.trim());
    if ($('#trxStatus').value) q.set('status', $('#trxStatus').value);
    if ($('#trxType').value) q.set('type', $('#trxType').value);
    try {
      const { data } = await get(`/api/user/transactions?${q}`);
      $('#trxBody').innerHTML = data.items.length ? data.items.map((t) => `
        <tr data-trx='${esc(JSON.stringify(t))}' style="cursor:pointer">
          <td><div class="cell-main mono">${esc(t.trx_id)}</div><div class="cell-sub">${esc(t.merchant_ref || '-')}</div></td>
          <td>${esc(t.customer_name || '—')}</td>
          <td>${badge(t.type)}</td>
          <td class="num">${rupiah(t.amount)}</td>
          <td class="num text-magenta">+${t.unique_code}</td>
          <td class="num text-yellow">${rupiah(t.total_amount)}</td>
          <td class="num text-emerald">${rupiah(t.net_amount)}</td>
          <td>${badge(t.status)}</td>
          <td class="small muted nowrap">${date(t.created_at)}</td>
          <td><button class="btn btn-plain btn-xs">Detail</button></td>
        </tr>`).join('') : emptyRow(10, 'Tidak ada transaksi yang cocok dengan filter');
      bindTrxRows($('#trxBody'));
      R.pager($('#trxPager'), data, (p) => { state.trx.page = p; loadTransactions(); });
    } catch (e) { err(e); }
  }
  const reloadTrx = () => { state.trx.page = 1; loadTransactions(); };
  $('#trxSearch').addEventListener('input', R.debounce(reloadTrx, 350));
  $('#trxStatus').addEventListener('change', reloadTrx);
  $('#trxType').addEventListener('change', reloadTrx);

  function bindTrxRows(tbody) {
    $$('tr[data-trx]', tbody).forEach((tr) => tr.addEventListener('click', () => showTrx(JSON.parse(tr.dataset.trx))));
  }

  function showTrx(t) {
    const body = `
      <dl class="kv">
        <dt>ID Transaksi</dt><dd class="mono">${esc(t.trx_id)}</dd>
        <dt>Merchant Ref</dt><dd class="mono">${esc(t.merchant_ref || '—')}</dd>
        <dt>Status</dt><dd>${badge(t.status)} ${t.paid_via ? `<span class="small muted">via ${esc(t.paid_via)}</span>` : ''}</dd>
        <dt>Tipe</dt><dd>${badge(t.type)}</dd>
        <dt>Nominal</dt><dd class="mono">${rupiah(t.amount)}</dd>
        <dt>Kode Unik</dt><dd class="mono text-magenta">+${t.unique_code}</dd>
        <dt>Total Bayar</dt><dd class="mono text-yellow"><b>${rupiah(t.total_amount)}</b></dd>
        <dt>Fee</dt><dd class="mono">${rupiah(t.fee)}</dd>
        <dt>Net Masuk</dt><dd class="mono text-emerald">${rupiah(t.net_amount)}</dd>
        <dt>Customer</dt><dd>${esc(t.customer_name || '—')} ${t.customer_email ? `<span class="muted small">(${esc(t.customer_email)})</span>` : ''}</dd>
        <dt>Deskripsi</dt><dd>${esc(t.description || '—')}</dd>
        <dt>Dibuat</dt><dd>${date(t.created_at)}</dd>
        <dt>Kedaluwarsa</dt><dd>${date(t.expired_at)}</dd>
        <dt>Dibayar</dt><dd>${date(t.paid_at)}</dd>
      </dl>
      <div class="secret-box mt-16"><span class="flex-1">${esc(t.checkout_url)}</span></div>`;
    const actions = [{ label: 'Salin Link Checkout', class: 'btn-ghost', onClick: () => R.copy(t.checkout_url, 'Link checkout disalin') }];
    if (t.status === 'PENDING') actions.push({ label: 'Buka Checkout', class: 'btn-primary', onClick: () => window.open(t.checkout_url, '_blank', 'noopener') });
    if (t.status === 'PAID') actions.push({ label: 'Lihat Struk', class: 'btn-success', onClick: () => window.open(t.receipt_url, '_blank', 'noopener') });
    R.modal({ title: `Detail ${t.trx_id}`, body, actions, wide: true, accent: 'accent-yellow' });
  }

  // ------------------------------------------------------------------
  // LEDGER
  // ------------------------------------------------------------------
  const SOURCE_LABEL = { payment: 'Pembayaran', topup: 'Topup', withdraw: 'Penarikan', withdraw_refund: 'Refund WD', adjustment: 'Penyesuaian' };
  async function loadLedger() {
    $('#ledgerBody').innerHTML = skeletonRows(7);
    try {
      const { data } = await get(`/api/user/ledger?page=${state.ledger.page}&limit=20`);
      $('#ledgerBody').innerHTML = data.items.length ? data.items.map((l) => `
        <tr>
          <td class="small nowrap">${date(l.created_at)}</td>
          <td>${badge(l.direction)}</td>
          <td>${esc(SOURCE_LABEL[l.source] || l.source)}</td>
          <td class="mono small">${esc(l.ref_id || '—')}</td>
          <td class="small dim">${esc(l.description || '')}</td>
          <td class="num ${l.direction === 'credit' ? 'text-emerald' : 'text-magenta'}">${l.direction === 'credit' ? '+' : '−'}${rupiah(l.amount)}</td>
          <td class="num">${rupiah(l.balance_after)}</td>
        </tr>`).join('') : emptyRow(7, 'Belum ada mutasi saldo');
      R.pager($('#ledgerPager'), data, (p) => { state.ledger.page = p; loadLedger(); });
    } catch (e) { err(e); }
  }

  // ------------------------------------------------------------------
  // TOPUP
  // ------------------------------------------------------------------
  function fmtInput(input) {
    input.addEventListener('input', () => {
      const n = parseNum(input.value);
      input.value = n ? R.num(n) : '';
      input.dispatchEvent(new CustomEvent('amount', { detail: n }));
    });
  }
  fmtInput($('#topupAmount'));
  function updateTopupSummary() {
    const n = parseNum($('#topupAmount').value);
    $('#tpBase').textContent = rupiah(n);
    $('#tpNet').textContent = `≈ ${rupiah(n)} + kode unik`;
    $$('#topupQuick button').forEach((b) => b.classList.toggle('active', Number(b.dataset.v) === n));
  }
  $('#topupAmount').addEventListener('amount', updateTopupSummary);
  $$('#topupQuick button').forEach((b) => b.addEventListener('click', () => {
    $('#topupAmount').value = R.num(b.dataset.v);
    updateTopupSummary();
  }));
  $('#topupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseNum($('#topupAmount').value);
    if (!amount) return R.toast('Masukkan nominal topup', 'warn');
    const btn = $('button[type="submit"]', e.target);
    loading(btn, true, 'Membuat QRIS');
    try {
      const res = await post('/api/user/topup', { amount });
      ok(`Invoice ${res.data.trx_id} — bayar ${rupiah(res.data.total_amount)}`, 'QRIS READY');
      setTimeout(() => { location.href = res.data.checkout_url; }, 600);
    } catch (ex) { err(ex); loading(btn, false); }
  });
  function loadTopup() { updateTopupSummary(); }

  // ------------------------------------------------------------------
  // WITHDRAW
  // ------------------------------------------------------------------
  fmtInput($('#wdAmount'));
  let wdMeta = { min_withdraw: 50000, withdraw_fee: 0 };
  function updateWdSummary() {
    const n = parseNum($('#wdAmount').value);
    $('#wdSumAmount').textContent = rupiah(n);
    $('#wdSumFee').textContent = `− ${rupiah(wdMeta.withdraw_fee)}`;
    $('#wdSumNet').textContent = rupiah(Math.max(0, n - wdMeta.withdraw_fee));
  }
  $('#wdAmount').addEventListener('amount', updateWdSummary);

  async function loadWithdraw() {
    $('#wdBody').innerHTML = skeletonRows(4, 3);
    try {
      const { data } = await get(`/api/user/withdrawals?page=${state.wd.page}&limit=10`);
      wdMeta = data;
      setBalance(data.balance);
      $('#wdMinHint').textContent = `Minimal ${rupiah(data.min_withdraw)} · biaya ${rupiah(data.withdraw_fee)} per penarikan`;
      const sel = $('#wdMethod');
      if (!sel.options.length) sel.innerHTML = data.methods.map((m) => `<option value="${m}">${m}</option>`).join('');
      updateWdSummary();
      $('#wdBody').innerHTML = data.items.length ? data.items.map((w) => `
        <tr>
          <td><div class="cell-main mono small">${esc(w.wd_id)}</div><div class="cell-sub">${date(w.created_at)}</div></td>
          <td><div class="cell-main">${esc(w.method)} · <span class="mono">${esc(w.account_number)}</span></div><div class="cell-sub">${esc(w.account_name)}${w.admin_note ? ` · <span class="text-magenta">${esc(w.admin_note)}</span>` : ''}</div></td>
          <td class="num text-emerald">${rupiah(w.net_amount)}</td>
          <td>${badge(w.status)}</td>
        </tr>`).join('') : emptyRow(4, 'Belum ada penarikan');
      R.pager($('#wdPager'), data, (p) => { state.wd.page = p; loadWithdraw(); });
    } catch (e) { err(e); }
  }

  $('#wdForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = R.formData(e.target);
    const amount = parseNum(f.amount);
    if (amount < wdMeta.min_withdraw) return R.toast(`Minimal penarikan ${rupiah(wdMeta.min_withdraw)}`, 'warn');
    if (!f.account_number || !f.account_name || !f.password) return R.toast('Lengkapi data rekening & password', 'warn');
    const conf = await R.confirm('Konfirmasi Penarikan',
      `Tarik <b class="text-yellow mono">${rupiah(amount)}</b> ke <b>${esc(f.method)} ${esc(f.account_number)}</b> a.n. <b>${esc(f.account_name)}</b>? Dana diterima <b class="text-emerald mono">${rupiah(amount - wdMeta.withdraw_fee)}</b>.`,
      { confirmText: 'Ajukan' });
    if (!conf) return;
    const btn = $('button[type="submit"]', e.target);
    loading(btn, true, 'Mengirim');
    try {
      const res = await post('/api/user/withdrawals', { ...f, amount });
      ok(res.message, 'WITHDRAW QUEUED');
      e.target.reset();
      state.wd.page = 1;
      await loadWithdraw();
      updateWdSummary();
    } catch (ex) { err(ex); } finally { loading(btn, false); }
  });

  // ------------------------------------------------------------------
  // DEVELOPER
  // ------------------------------------------------------------------
  function renderQuickStart(keyText) {
    const origin = location.origin;
    const code = `curl -X POST ${origin}/api/v1/qris/create \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${keyText || 'rzp_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'}" \\
  -d '{ "amount": 50000, "merchant_ref": "INV-0001", "customer_name": "Budi" }'`;
    $('#quickCode').innerHTML = R.highlight(code);
    $('#copyQuick').onclick = () => R.copy(code, 'Snippet disalin');
  }

  async function loadDeveloper() {
    try {
      const { data } = await get('/api/user/developer');
      $('#keyPrefix').textContent = data.has_api_key ? data.api_key_prefix : 'Belum ada API key — klik Generate';
      $('#keyBadge').className = `badge ${data.has_api_key ? 'badge-active' : 'badge-pending'}`;
      $('#keyBadge').textContent = data.has_api_key ? `Aktif · ${R.date(data.api_key_created_at, false)}` : 'Belum dibuat';
      $('#baseUrl').value = data.base_url;
      $('#whUrl').value = data.webhook_url || '';
      state.secret = data.webhook_secret;
      state.secretShown = false;
      $('#whSecret').textContent = '••••••••••••••••••••••••';
      $('#whReveal').textContent = 'Lihat';
      renderQuickStart();
    } catch (e) { err(e); }
    loadWebhookLogs();
  }

  async function loadWebhookLogs() {
    $('#whBody').innerHTML = skeletonRows(8, 3);
    try {
      const { data } = await get('/api/user/developer/webhook-logs');
      $('#whBody').innerHTML = data.length ? data.map((w) => `
        <tr>
          <td class="small nowrap">${date(w.created_at)}</td>
          <td class="mono small">${esc(w.event)}</td>
          <td class="mono small">${esc(w.trx_id || '—')}</td>
          <td>${badge(w.status)}</td>
          <td class="mono">${w.response_code || '—'}</td>
          <td class="mono small">${w.attempts}/${w.max_attempts}${w.next_retry_at ? `<div class="cell-sub">next ${R.date(w.next_retry_at)}</div>` : ''}</td>
          <td class="small muted" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(w.response_body || '')}">${esc(w.response_body || '')}</td>
          <td>${w.status !== 'SUCCESS' ? `<button class="btn btn-ghost btn-xs" data-retry="${w.id}">Retry</button>` : ''}</td>
        </tr>`).join('') : emptyRow(8, 'Belum ada webhook terkirim');
      $$('[data-retry]', $('#whBody')).forEach((b) => b.addEventListener('click', async () => {
        loading(b, true, '');
        try { const r = await post(`/api/user/developer/webhook-logs/${b.dataset.retry}/retry`); ok(`${r.message} → ${r.data ? r.data.status : ''}`); } catch (ex) { err(ex); }
        loadWebhookLogs();
      }));
    } catch (e) { err(e); }
  }

  $('#genKeyBtn').addEventListener('click', async () => {
    const conf = await R.confirm('Generate API Key Baru?', 'API key lama (jika ada) akan <b class="text-magenta">langsung nonaktif</b>. Integrasi yang memakai key lama harus diperbarui.', { danger: true, confirmText: 'Generate' });
    if (!conf) return;
    try {
      const res = await post('/api/user/developer/api-key');
      const key = res.data.api_key;
      R.modal({
        title: 'API Key Baru', accent: 'accent-yellow',
        body: `<div class="alert warn small mb-16">Salin dan simpan sekarang. Demi keamanan, key ini <b>tidak akan ditampilkan lagi</b>.</div>
               <div class="secret-box"><span class="flex-1">${esc(key)}</span></div>`,
        actions: [{ label: 'Salin API Key', class: 'btn-primary', onClick: () => R.copy(key, 'API key disalin') }, { label: 'Selesai', class: 'btn-plain' }],
      });
      renderQuickStart(key);
      $('#keyPrefix').textContent = res.data.api_key_prefix;
      $('#keyBadge').className = 'badge badge-active';
      $('#keyBadge').textContent = 'Aktif · baru';
    } catch (e) { err(e); }
  });

  $('#whForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type="submit"]', e.target);
    loading(btn, true, 'Menyimpan');
    try { const r = await put('/api/user/developer/webhook', { webhook_url: $('#whUrl').value.trim() }); ok(r.message); } catch (ex) { err(ex); } finally { loading(btn, false); }
  });
  $('#whTestBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    loading(btn, true, 'Mengirim');
    try {
      const r = await post('/api/user/developer/webhook-test');
      R.toast(`${r.message} (HTTP ${r.data.response_code || '-'} · ${r.data.duration_ms}ms)`, r.data.ok ? 'success' : 'warn', 'WEBHOOK TEST');
    } catch (ex) { err(ex); } finally { loading(btn, false); loadWebhookLogs(); }
  });
  $('#whReveal').addEventListener('click', () => {
    state.secretShown = !state.secretShown;
    $('#whSecret').textContent = state.secretShown ? (state.secret || '—') : '••••••••••••••••••••••••';
    $('#whReveal').textContent = state.secretShown ? 'Sembunyikan' : 'Lihat';
  });
  $('#whCopy').addEventListener('click', () => state.secret && R.copy(state.secret, 'Webhook secret disalin'));
  $('#whRegen').addEventListener('click', async () => {
    const conf = await R.confirm('Regenerate Webhook Secret?', 'Server kamu harus memakai secret baru untuk memverifikasi signature webhook berikutnya.', { danger: true, confirmText: 'Regenerate' });
    if (!conf) return;
    try {
      const r = await post('/api/user/developer/webhook-secret');
      state.secret = r.data.webhook_secret;
      state.secretShown = true;
      $('#whSecret').textContent = state.secret;
      $('#whReveal').textContent = 'Sembunyikan';
      ok(r.message);
    } catch (e) { err(e); }
  });
  $$('[data-copy-from]').forEach((b) => b.addEventListener('click', () => R.copy($(`#${b.dataset.copyFrom}`).value)));

  // ------------------------------------------------------------------
  // SETTINGS
  // ------------------------------------------------------------------
  function loadSettings() {
    if (!state.me) return;
    $('#pfName').value = state.me.name;
    $('#pfEmail').value = state.me.email;
    $('#pfPhone').value = state.me.phone || '';
  }
  $('#profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type="submit"]', e.target);
    loading(btn, true, 'Menyimpan');
    try { const r = await put('/api/user/profile', { name: $('#pfName').value, phone: $('#pfPhone').value }); setUser(r.data); ok(r.message); } catch (ex) { err(ex); } finally { loading(btn, false); }
  });
  $('#passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = R.formData(e.target);
    if (f.new_password !== f.confirm) return R.toast('Konfirmasi password baru tidak sama', 'warn');
    const btn = $('button[type="submit"]', e.target);
    loading(btn, true, 'Menyimpan');
    try { const r = await put('/api/user/password', f); ok(r.message); e.target.reset(); } catch (ex) { err(ex); } finally { loading(btn, false); }
  });

  const LOADERS = {
    overview: loadOverview, transactions: loadTransactions, ledger: loadLedger, topup: loadTopup,
    withdraw: loadWithdraw, developer: loadDeveloper, settings: loadSettings,
  };

  // ------------------------------------------------------------------
  // INIT
  // ------------------------------------------------------------------
  (async () => {
    try {
      const { data } = await get('/api/auth/me');
      setUser(data);
    } catch (_) { location.href = '/login?next=/dashboard'; return; }
    route();
    // auto refresh overview tiap 30 detik saat tab aktif
    setInterval(() => {
      if (document.visibilityState === 'visible' && (location.hash || '#overview') === '#overview') loadOverview();
    }, 30000);
  })();
})();
