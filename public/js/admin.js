/* =====================================================================
   REZZPAYQRIS — admin.js (Admin Command Center, SPA/AJAX)
   Overview + grafik platform · transaksi global (mark paid/cancel)
   mutasi & simulator · webhook monitor (retry) · approve/reject WD
   manajemen user (suspend, adjust saldo) · pengaturan sistem · audit
   ===================================================================== */
(function () {
  'use strict';
  const R = window.RZP;
  const { $, $$, esc, rupiah, date, badge, get, post, put, patch, loading, ok, err } = R;
  R.hydrateIcons();
  R.clock($('#clock'));

  const VIEWS = ['overview', 'transactions', 'mutations', 'webhooks', 'withdrawals', 'users', 'settings', 'audit'];
  const TITLES = { overview: 'OVERVIEW', transactions: 'TRANSAKSI', mutations: 'MUTASI', webhooks: 'WEBHOOK', withdrawals: 'PENARIKAN', users: 'USER', settings: 'PENGATURAN', audit: 'AUDIT LOG' };
  const pages = { transactions: 1, mutations: 1, webhooks: 1, withdrawals: 1, users: 1, audit: 1 };
  const st = { chart: null, wdStatus: 'PENDING', demoQris: '' };
  const loaded = {};
  const parseNum = (v) => Number(String(v || '').replace(/\D/g, '')) || 0;
  const emptyRow = (cols, text = 'Belum ada data') => `<tr><td colspan="${cols}"><div class="empty">${esc(text)}</div></td></tr>`;
  const skeletonRows = (cols, n = 5) => Array.from({ length: n }, () => `<tr>${'<td><div class="skeleton"></div></td>'.repeat(cols)}</tr>`).join('');
  const qs = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v != null)).toString();
  const uptime = (s) => `${Math.floor(s / 86400)}h ${Math.floor((s % 86400) / 3600)}j ${Math.floor((s % 3600) / 60)}m`;

  // ------------------------------------------------------------------
  // ROUTER
  // ------------------------------------------------------------------
  function route() {
    const v = (location.hash || '#overview').slice(1);
    const view = VIEWS.includes(v) ? v : 'overview';
    $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
    $$('.side-nav a[data-view]').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
    $('#crumb').textContent = TITLES[view];
    $('#app').classList.remove('side-open');
    window.scrollTo({ top: 0 });
    if (!loaded[view] || ['overview', 'withdrawals', 'webhooks'].includes(view)) { loaded[view] = true; LOADERS[view](); }
  }
  window.addEventListener('hashchange', route);
  $('#menuBtn').addEventListener('click', () => $('#app').classList.toggle('side-open'));
  $('#app').addEventListener('click', (e) => { if (e.target === $('#app')) $('#app').classList.remove('side-open'); });
  $$('[data-refresh]').forEach((b) => b.addEventListener('click', () => LOADERS[b.dataset.refresh]()));
  $('#logoutBtn').addEventListener('click', async () => { try { await post('/api/auth/logout'); } catch (_) { /* */ } location.href = '/login'; });

  // ------------------------------------------------------------------
  // OVERVIEW
  // ------------------------------------------------------------------
  async function loadOverview() {
    $('#aRecent').innerHTML = skeletonRows(6, 4);
    try {
      const { data } = await get('/api/admin/overview');
      const t = data.transactions;
      $('#aTodayVol').textContent = rupiah(t.today_volume);
      $('#aTodayCnt').textContent = `${R.num(t.today_paid)} transaksi PAID`;
      $('#aMonthFee').textContent = rupiah(t.month_fee);
      $('#aTodayFee').textContent = `Hari ini ${rupiah(t.today_fee)} · volume bulan ${R.compact(t.month_volume)}`;
      $('#aHeld').textContent = rupiah(data.users.balance_held);
      $('#aUsers').textContent = `${R.num(data.users.total)} merchant · ${data.users.suspended} suspended · +${data.users.new_today} hari ini`;
      $('#aWdAmt').textContent = rupiah(data.withdrawals.pending_amount);
      $('#aWdCnt').textContent = `${data.withdrawals.pending_count} permintaan menunggu`;
      $('#aPending').textContent = R.num(t.pending);
      $('#aCreated').textContent = `${R.num(t.today_created)} invoice dibuat hari ini`;
      $('#aWhOk').textContent = data.webhooks.success;
      $('#aWhFail').textContent = data.webhooks.failed;
      $('#aWhRetry').textContent = `${data.webhooks.retrying} retrying / pending`;
      $('#aUnmatched').textContent = data.unmatched_mutations;
      setCount('#wdPendCount', data.withdrawals.pending_count);
      setCount('#whFailCount', data.webhooks.failed);

      const sys = data.system;
      $('#qrisWarn').classList.toggle('hide', sys.qris_ready);
      $('#qrisWarn').innerHTML = `<b class="mono small">// QRIS_NOT_CONFIGURED</b>&nbsp; ${esc(sys.qris_status)}. Pasang QRIS statis asli di <a href="#settings">Pengaturan Sistem</a> sebelum go-live.`;
      $('#sysLive').innerHTML = sys.worker_error
        ? '<span class="pulse-dot red"></span><span class="text-magenta">WORKER ERROR</span>'
        : sys.maintenance ? '<span class="pulse-dot red"></span><span class="text-yellow">MAINTENANCE</span>' : '<span class="pulse-dot"></span>SYSTEM ONLINE';
      $('#sysList').innerHTML = [
        ['Mutation Provider', `<span class="text-cyan">${esc(sys.provider.toUpperCase())}</span>`],
        ['Worker', sys.worker_error ? `<span class="text-magenta">${esc(sys.worker_error)}</span>` : `<span class="text-emerald">OK</span> · ${R.ago(sys.worker_last_run)}`],
        ['Interval', `${sys.worker_interval_ms / 1000} dtk · ${R.num(sys.worker_ticks)} tick`],
        ['QRIS Induk', sys.qris_ready ? `<span class="text-emerald">${esc(sys.qris_status)}</span>` : `<span class="text-yellow">${esc(sys.qris_status)}</span>`],
        ['Simulator', sys.simulator ? '<span class="text-yellow">ENABLED</span>' : '<span class="muted">DISABLED</span>'],
        ['Maintenance', sys.maintenance ? '<span class="text-magenta">ON</span>' : '<span class="text-emerald">OFF</span>'],
        ['SMTP / OTP Mail', sys.smtp ? '<span class="text-emerald">CONFIGURED</span>' : '<span class="text-yellow">CONSOLE (DEV)</span>'],
        ['Runtime', `Node ${esc(sys.node)} · up ${uptime(sys.uptime_sec)}`],
      ].map(([k, v]) => `<li><span>${k}</span><span>${v}</span></li>`).join('');

      const cfg = {
        labels: data.chart.map((c) => R.dayLabel(c.date)),
        tooltipLabels: data.chart.map((c) => R.date(`${c.date}T12:00:00+07:00`, false)),
        series: [
          { label: 'Volume', data: data.chart.map((c) => c.volume), color: '#00F0FF', type: 'line' },
          { label: 'Fee', data: data.chart.map((c) => c.fee), color: '#FF003C', type: 'line' },
          { label: 'Transaksi', data: data.chart.map((c) => c.count), color: '#FCEE09', type: 'bar', axis: 'y2', money: false },
        ],
      };
      if (st.chart) st.chart.update(cfg); else st.chart = R.neonChart($('#adminChart'), cfg);

      $('#aRecent').innerHTML = data.recent.length ? data.recent.map((x) => `
        <tr><td class="mono small">${esc(x.trx_id)}</td><td>${esc(x.merchant_name)}</td><td>${badge(x.type)}</td>
        <td class="num text-yellow">${rupiah(x.total_amount)}</td><td>${badge(x.status)}</td><td class="small muted">${R.ago(x.created_at)}</td></tr>`).join('') : emptyRow(6);
    } catch (e) { err(e); }
  }
  function setCount(sel, n) { const el = $(sel); el.textContent = n; el.classList.toggle('hide', !n); }

  $('#runWorker').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    loading(b, true, '');
    try { const r = await post('/api/admin/worker/run'); ok(r.message); loadOverview(); } catch (ex) { err(ex); } finally { loading(b, false); }
  });

  // ------------------------------------------------------------------
  // TRANSACTIONS
  // ------------------------------------------------------------------
  async function loadTransactions() {
    $('#tBody').innerHTML = skeletonRows(8);
    try {
      const { data } = await get(`/api/admin/transactions?${qs({ page: pages.transactions, limit: 20, q: $('#tSearch').value.trim(), status: $('#tStatus').value, type: $('#tType').value })}`);
      $('#tBody').innerHTML = data.items.length ? data.items.map((t) => `
        <tr>
          <td><div class="cell-main mono small">${esc(t.trx_id)}</div><div class="cell-sub">${esc(t.merchant_ref || '-')} · kode +${t.unique_code}</div></td>
          <td><div class="cell-main">${esc(t.merchant_name)}</div><div class="cell-sub">${esc(t.merchant_email)}</div></td>
          <td>${badge(t.type)}</td>
          <td class="num text-yellow">${rupiah(t.total_amount)}</td>
          <td class="num">${rupiah(t.fee)}</td>
          <td>${badge(t.status)}${t.paid_via ? `<div class="cell-sub">via ${esc(t.paid_via)}</div>` : ''}</td>
          <td class="small nowrap">${date(t.created_at)}</td>
          <td class="nowrap">
            ${['PENDING', 'EXPIRED', 'CANCELLED'].includes(t.status) ? `<button class="btn btn-success btn-xs" data-paid="${esc(t.trx_id)}" data-amt="${t.total_amount}">Mark Paid</button>` : ''}
            ${t.status === 'PENDING' ? `<button class="btn btn-danger btn-xs" data-cancel="${esc(t.trx_id)}">Cancel</button>` : ''}
            ${t.status === 'PAID' ? `<a class="btn btn-plain btn-xs" target="_blank" rel="noopener" href="${esc(t.receipt_url)}">Struk</a>` : ''}
            ${t.status === 'PENDING' ? `<a class="btn btn-plain btn-xs" target="_blank" rel="noopener" href="${esc(t.checkout_url)}">Checkout</a>` : ''}
          </td>
        </tr>`).join('') : emptyRow(8, 'Tidak ada transaksi');
      $$('[data-paid]', $('#tBody')).forEach((b) => b.addEventListener('click', async () => {
        const c = await R.confirm('Tandai PAID Manual?', `Transaksi <b class="mono">${esc(b.dataset.paid)}</b> senilai <b class="text-yellow mono">${rupiah(b.dataset.amt)}</b> akan ditandai PAID, saldo merchant dikredit, dan webhook dikirim. Pastikan dana benar-benar sudah masuk.`,
          { confirmText: 'Mark Paid', input: { label: 'Catatan (opsional)', placeholder: 'Contoh: bayar terlambat, cek mutasi manual' } });
        if (!c) return;
        try { const r = await post(`/api/admin/transactions/${encodeURIComponent(b.dataset.paid)}/mark-paid`, { note: c.value }); ok(r.message); loadTransactions(); } catch (e) { err(e); }
      }));
      $$('[data-cancel]', $('#tBody')).forEach((b) => b.addEventListener('click', async () => {
        const c = await R.confirm('Batalkan Invoice?', `Invoice <b class="mono">${esc(b.dataset.cancel)}</b> akan dibatalkan dan slot kode unik dilepas.`, { danger: true, confirmText: 'Batalkan' });
        if (!c) return;
        try { const r = await post(`/api/admin/transactions/${encodeURIComponent(b.dataset.cancel)}/cancel`); ok(r.message); loadTransactions(); } catch (e) { err(e); }
      }));
      R.pager($('#tPager'), data, (p) => { pages.transactions = p; loadTransactions(); });
    } catch (e) { err(e); }
  }
  const reloadT = () => { pages.transactions = 1; loadTransactions(); };
  $('#tSearch').addEventListener('input', R.debounce(reloadT, 350));
  $('#tStatus').addEventListener('change', reloadT);
  $('#tType').addEventListener('change', reloadT);

  // ------------------------------------------------------------------
  // MUTATIONS & SIMULATOR
  // ------------------------------------------------------------------
  async function loadMutations() {
    $('#mBody').innerHTML = skeletonRows(6);
    try {
      const { data } = await get(`/api/admin/mutations?page=${pages.mutations}&limit=20`);
      $('#mBody').innerHTML = data.items.length ? data.items.map((m) => `
        <tr><td class="small nowrap">${date(m.created_at)}</td><td><span class="badge ${m.provider === 'simulator' ? 'badge-pending' : 'badge-info'}">${esc(m.provider)}</span></td>
        <td class="mono small" style="max-width:180px;overflow:hidden;text-overflow:ellipsis">${esc(m.provider_ref)}</td><td class="small">${esc(m.issuer || '—')}</td>
        <td class="num text-emerald">${rupiah(m.amount)}</td>
        <td>${m.trx_id ? `<span class="badge badge-paid">${esc(m.trx_id)}</span>` : '<span class="badge badge-failed">Unmatched</span>'}</td></tr>`).join('') : emptyRow(6, 'Belum ada mutasi');
      R.pager($('#mPager'), data, (p) => { pages.mutations = p; loadMutations(); });
    } catch (e) { err(e); }
  }
  $('#simForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseNum($('#simAmount').value);
    if (!amount) return R.toast('Masukkan nominal mutasi', 'warn');
    const btn = $('button[type="submit"]', e.target);
    loading(btn, true, 'Injecting');
    try {
      const r = await post('/api/admin/mutations/simulate', { amount, issuer: $('#simIssuer').value });
      R.toast(r.message, r.data.matched ? 'success' : 'warn', r.data.matched ? 'AUTO-MATCH' : 'UNMATCHED');
      $('#simAmount').value = '';
      loadMutations();
    } catch (ex) { err(ex); } finally { loading(btn, false); }
  });

  // ------------------------------------------------------------------
  // WEBHOOKS
  // ------------------------------------------------------------------
  async function loadWebhooks() {
    $('#whBody').innerHTML = skeletonRows(9);
    try {
      const { data } = await get(`/api/admin/webhooks?${qs({ page: pages.webhooks, limit: 20, status: $('#whStatus').value })}`);
      $('#whBody').innerHTML = data.items.length ? data.items.map((w) => `
        <tr><td class="small nowrap">${date(w.created_at)}</td><td class="small">${esc(w.user_email)}</td>
        <td><div class="mono small">${esc(w.event)}</div><div class="cell-sub mono">${esc(w.trx_id || '')}</div></td>
        <td class="mono small" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(w.url)}">${esc(w.url)}</td>
        <td>${badge(w.status)}</td><td class="mono">${w.response_code || '—'}</td><td class="mono small">${w.attempts}/${w.max_attempts}</td>
        <td class="small muted" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(w.response_body || '')}">${esc(w.response_body || '')}</td>
        <td>${w.status !== 'SUCCESS' ? `<button class="btn btn-ghost btn-xs" data-retry="${w.id}">Retry</button>` : ''}</td></tr>`).join('') : emptyRow(9, 'Belum ada webhook');
      $$('[data-retry]', $('#whBody')).forEach((b) => b.addEventListener('click', async () => {
        loading(b, true, '');
        try { const r = await post(`/api/admin/webhooks/${b.dataset.retry}/retry`); R.toast(`${r.message} → ${r.data.status} (HTTP ${r.data.response_code || '-'})`, r.data.ok ? 'success' : 'warn'); } catch (e) { err(e); }
        loadWebhooks();
      }));
      R.pager($('#whPager'), data, (p) => { pages.webhooks = p; loadWebhooks(); });
    } catch (e) { err(e); }
  }
  $('#whStatus').addEventListener('change', () => { pages.webhooks = 1; loadWebhooks(); });

  // ------------------------------------------------------------------
  // WITHDRAWALS
  // ------------------------------------------------------------------
  async function loadWithdrawals() {
    $('#wdBody').innerHTML = skeletonRows(7);
    try {
      const { data } = await get(`/api/admin/withdrawals?${qs({ page: pages.withdrawals, limit: 20, status: st.wdStatus })}`);
      $('#wdBody').innerHTML = data.items.length ? data.items.map((w) => `
        <tr>
          <td><div class="cell-main mono small">${esc(w.wd_id)}</div><div class="cell-sub">${date(w.created_at)}</div></td>
          <td><div class="cell-main">${esc(w.user_name)}</div><div class="cell-sub">${esc(w.user_email)} · saldo ${rupiah(w.user_balance)}</div></td>
          <td><div class="cell-main">${esc(w.method)} · <span class="mono">${esc(w.account_number)}</span> <button class="btn btn-plain btn-xs" data-copy="${esc(w.account_number)}">Copy</button></div><div class="cell-sub">a.n. ${esc(w.account_name)}</div></td>
          <td class="num">${rupiah(w.amount)}</td>
          <td class="num text-emerald"><b>${rupiah(w.net_amount)}</b><div class="cell-sub">fee ${rupiah(w.fee)}</div></td>
          <td>${badge(w.status)}${w.admin_note ? `<div class="cell-sub">${esc(w.admin_note)}</div>` : ''}</td>
          <td class="nowrap">${w.status === 'PENDING' ? `<button class="btn btn-success btn-xs" data-approve="${esc(w.wd_id)}" data-net="${w.net_amount}">Approve</button>
            <button class="btn btn-danger btn-xs" data-reject="${esc(w.wd_id)}">Reject</button>` : `<span class="small muted">${date(w.processed_at)}</span>`}</td>
        </tr>`).join('') : emptyRow(7, 'Tidak ada penarikan');
      $$('[data-copy]', $('#wdBody')).forEach((b) => b.addEventListener('click', () => R.copy(b.dataset.copy, 'Nomor rekening disalin')));
      $$('[data-approve]', $('#wdBody')).forEach((b) => b.addEventListener('click', async () => {
        const c = await R.confirm('Approve Penarikan', `Pastikan kamu sudah mentransfer <b class="text-emerald mono">${rupiah(b.dataset.net)}</b> ke rekening tujuan.`,
          { confirmText: 'Approve', input: { label: 'Catatan / No. referensi transfer', placeholder: 'Contoh: TRF BCA 0912xx' } });
        if (!c) return;
        try { const r = await post(`/api/admin/withdrawals/${encodeURIComponent(b.dataset.approve)}/approve`, { note: c.value }); ok(r.message); loadWithdrawals(); } catch (e) { err(e); }
      }));
      $$('[data-reject]', $('#wdBody')).forEach((b) => b.addEventListener('click', async () => {
        const c = await R.confirm('Reject Penarikan', 'Saldo akan dikembalikan ke merchant. Alasan wajib diisi dan terlihat oleh merchant.',
          { danger: true, confirmText: 'Reject', input: { label: 'Alasan penolakan', required: true, placeholder: 'Contoh: nama rekening tidak sesuai' } });
        if (!c) return;
        try { const r = await post(`/api/admin/withdrawals/${encodeURIComponent(b.dataset.reject)}/reject`, { note: c.value }); ok(r.message); loadWithdrawals(); } catch (e) { err(e); }
      }));
      R.pager($('#wdPager'), data, (p) => { pages.withdrawals = p; loadWithdrawals(); });
    } catch (e) { err(e); }
  }
  $$('#wdTabs .tab').forEach((t) => t.addEventListener('click', () => {
    $$('#wdTabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    st.wdStatus = t.dataset.s;
    pages.withdrawals = 1;
    loadWithdrawals();
  }));

  // ------------------------------------------------------------------
  // USERS
  // ------------------------------------------------------------------
  async function loadUsers() {
    $('#uBody').innerHTML = skeletonRows(8);
    try {
      const { data } = await get(`/api/admin/users?${qs({ page: pages.users, limit: 20, q: $('#uSearch').value.trim(), status: $('#uStatus').value, role: $('#uRole').value })}`);
      $('#uBody').innerHTML = data.items.length ? data.items.map((u) => `
        <tr>
          <td><div class="row"><div class="avatar ${u.role === 'admin' ? 'admin' : ''}" style="width:34px;height:34px;font-size:.75rem">${esc(R.initials(u.name))}</div>
            <div><div class="cell-main">${esc(u.name)}</div><div class="cell-sub">${esc(u.email)}${u.phone ? ` · ${esc(u.phone)}` : ''}</div></div></div></td>
          <td>${badge(u.role)}</td>
          <td>${badge(u.status)}</td>
          <td class="num text-emerald">${rupiah(u.balance)}</td>
          <td class="num">${rupiah(u.paid_volume)}<div class="cell-sub">${R.num(u.paid_count)} trx</div></td>
          <td>${u.has_api_key ? '<span class="badge badge-active">Key</span>' : '<span class="badge badge-muted">—</span>'}</td>
          <td class="small">${u.last_login_at ? R.ago(u.last_login_at) : '—'}<div class="cell-sub mono">${esc(u.last_login_ip || '')}</div></td>
          <td class="nowrap">
            <button class="btn btn-ghost btn-xs" data-bal="${u.id}" data-name="${esc(u.name)}" data-balance="${u.balance}">Saldo</button>
            ${u.status === 'active' ? `<button class="btn btn-danger btn-xs" data-status="suspended" data-id="${u.id}" data-name="${esc(u.name)}">Suspend</button>`
              : `<button class="btn btn-success btn-xs" data-status="active" data-id="${u.id}" data-name="${esc(u.name)}">Aktifkan</button>`}
          </td>
        </tr>`).join('') : emptyRow(8, 'Tidak ada user');
      $$('[data-status]', $('#uBody')).forEach((b) => b.addEventListener('click', async () => {
        const suspend = b.dataset.status === 'suspended';
        const c = await R.confirm(suspend ? 'Suspend Akun?' : 'Aktifkan Akun?',
          suspend ? `<b>${esc(b.dataset.name)}</b> tidak akan bisa login maupun memakai API key.` : `<b>${esc(b.dataset.name)}</b> akan dapat login dan memakai API kembali.`,
          { danger: suspend, confirmText: suspend ? 'Suspend' : 'Aktifkan' });
        if (!c) return;
        try { const r = await patch(`/api/admin/users/${b.dataset.id}/status`, { status: b.dataset.status }); ok(r.message); loadUsers(); } catch (e) { err(e); }
      }));
      $$('[data-bal]', $('#uBody')).forEach((b) => b.addEventListener('click', () => adjustBalance(b.dataset.bal, b.dataset.name, Number(b.dataset.balance))));
      R.pager($('#uPager'), data, (p) => { pages.users = p; loadUsers(); });
    } catch (e) { err(e); }
  }
  const reloadU = () => { pages.users = 1; loadUsers(); };
  $('#uSearch').addEventListener('input', R.debounce(reloadU, 350));
  $('#uStatus').addEventListener('change', reloadU);
  $('#uRole').addEventListener('change', reloadU);

  function adjustBalance(id, name, balance) {
    const m = R.modal({
      title: `Penyesuaian Saldo — ${name}`, accent: 'accent-magenta',
      body: `<p class="small muted">Saldo saat ini: <b class="text-emerald mono">${rupiah(balance)}</b>. Setiap penyesuaian dicatat di ledger &amp; audit log.</p>
        <div class="field"><label>Arah</label><select id="adjDir"><option value="credit">Kredit (+ tambah saldo)</option><option value="debit">Debit (− kurangi saldo)</option></select></div>
        <div class="field"><label>Nominal</label><div class="input-group"><span class="input-prefix">Rp</span><input id="adjAmt" class="mono" inputmode="numeric" placeholder="10000" /></div></div>
        <div class="field mb-0"><label>Catatan (wajib)</label><input id="adjNote" placeholder="Contoh: kompensasi gangguan, koreksi mutasi" /></div>`,
      actions: [
        { label: 'Batal', class: 'btn-plain' },
        {
          label: 'Simpan', class: 'btn-primary',
          onClick: async ({ close, button }) => {
            const amount = parseNum($('#adjAmt', m.el).value);
            const note = $('#adjNote', m.el).value.trim();
            if (!amount || !note) return R.toast('Nominal & catatan wajib diisi', 'warn');
            loading(button, true, '');
            try {
              const r = await post(`/api/admin/users/${id}/balance`, { direction: $('#adjDir', m.el).value, amount, note });
              ok(`${r.message} → ${rupiah(r.data.balance)}`); close(); loadUsers();
            } catch (e) { err(e); loading(button, false); }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------------
  // SETTINGS
  // ------------------------------------------------------------------
  function renderQrisInfo(v) {
    const el = $('#qrisInfo');
    if (!v) { el.innerHTML = '<div class="alert warn small">QRIS belum diatur — sistem memakai <b>QRIS DEMO</b> (tidak dapat dibayar sungguhan).</div>'; return; }
    el.innerHTML = v.valid
      ? `<div class="alert success small"><b class="mono">VALID</b> · Merchant: <b>${esc(v.merchantName)}</b> · Kota: ${esc(v.merchantCity)} · Tipe asal: ${v.isDynamic ? 'Dinamis' : 'Statis'}</div>`
      : `<div class="alert danger small"><b class="mono">INVALID</b> · ${esc(v.error)}</div>`;
  }
  async function loadSettings() {
    try {
      const { data } = await get('/api/admin/settings');
      st.demoQris = data.demo_qris;
      const f = $('#settingsForm');
      Object.entries(data.settings).forEach(([k, v]) => {
        const input = f.elements[k];
        if (!input) return;
        if (input.type === 'checkbox') input.checked = v === '1'; else input.value = v;
      });
      renderQrisInfo(data.qris_validation);
    } catch (e) { err(e); }
  }
  $('#useDemo').addEventListener('click', () => { $('#sQris').value = st.demoQris; R.toast('QRIS demo diisi — klik Simpan untuk menerapkan', 'info'); });
  $('#settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = {};
    Array.from(f.elements).forEach((el) => {
      if (!el.name) return;
      body[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
    });
    const btn = $('button[type="submit"]', f);
    loading(btn, true, 'Menyimpan');
    try { const r = await put('/api/admin/settings', body); ok(r.message, 'CONFIG SAVED'); loadSettings(); } catch (ex) { err(ex); } finally { loading(btn, false); }
  });

  // ------------------------------------------------------------------
  // AUDIT
  // ------------------------------------------------------------------
  async function loadAudit() {
    $('#aBody').innerHTML = skeletonRows(6);
    try {
      const { data } = await get(`/api/admin/audit-logs?page=${pages.audit}&limit=25`);
      $('#aBody').innerHTML = data.items.length ? data.items.map((a) => `
        <tr><td class="small nowrap">${date(a.created_at)}</td><td class="small">${esc(a.actor_email || 'system / guest')}</td>
        <td><span class="badge ${/admin\./.test(a.action) ? 'badge-admin' : /failed/.test(a.action) ? 'badge-pending' : 'badge-info'}">${esc(a.action)}</span></td>
        <td class="mono small">${esc(a.target || '—')}</td>
        <td class="mono small muted" style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(a.meta || '')}">${esc(a.meta || '—')}</td>
        <td class="mono small">${esc(a.ip_address || '—')}</td></tr>`).join('') : emptyRow(6);
      R.pager($('#aPager'), data, (p) => { pages.audit = p; loadAudit(); });
    } catch (e) { err(e); }
  }

  const LOADERS = {
    overview: loadOverview, transactions: loadTransactions, mutations: loadMutations, webhooks: loadWebhooks,
    withdrawals: loadWithdrawals, users: loadUsers, settings: loadSettings, audit: loadAudit,
  };

  // ------------------------------------------------------------------
  // INIT
  // ------------------------------------------------------------------
  (async () => {
    try {
      const { data } = await get('/api/auth/me');
      if (data.role !== 'admin') { location.href = '/dashboard'; return; }
      $('#adminName').textContent = data.name;
      $('#adminEmail').textContent = data.email;
      $('#adminAvatar').textContent = R.initials(data.name);
    } catch (_) { location.href = '/login?next=/admin'; return; }
    route();
    setInterval(() => {
      if (document.visibilityState === 'visible' && (location.hash || '#overview') === '#overview') loadOverview();
    }, 20000);
  })();
})();
