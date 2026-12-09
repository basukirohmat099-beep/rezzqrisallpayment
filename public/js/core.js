/* =====================================================================
   REZZPAYQRIS — core.js
   Shared helpers untuk seluruh halaman:
   API client · format Rupiah/tanggal · toast · modal · badge · copy
   neon canvas chart · pager · syntax highlight · ikon SVG
   ===================================================================== */
(function (global) {
  'use strict';

  const RZP = {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  RZP.$ = $;
  RZP.$$ = $$;

  // ------------------------------------------------------------------
  // API CLIENT
  // ------------------------------------------------------------------
  RZP.api = async function api(method, url, body, opts = {}) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'RezzpayQRIS',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch (_) { /* non-JSON */ }
    if (res.status === 401 && !opts.noRedirect && /^\/api\/(user|admin)\//.test(url)) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
      throw new Error('Sesi berakhir');
    }
    if (!res.ok || !json || json.success === false) {
      const err = new Error((json && json.message) || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = json;
      throw err;
    }
    return json;
  };
  RZP.get = (u, o) => RZP.api('GET', u, undefined, o);
  RZP.post = (u, b = {}, o) => RZP.api('POST', u, b, o);
  RZP.put = (u, b = {}, o) => RZP.api('PUT', u, b, o);
  RZP.patch = (u, b = {}, o) => RZP.api('PATCH', u, b, o);

  // ------------------------------------------------------------------
  // FORMATTERS
  // ------------------------------------------------------------------
  const nf = new Intl.NumberFormat('id-ID');
  RZP.num = (n) => nf.format(Math.round(Number(n) || 0));
  RZP.rupiah = (n) => `Rp ${nf.format(Math.round(Number(n) || 0))}`;
  RZP.compact = (n) => {
    n = Number(n) || 0;
    const a = Math.abs(n);
    if (a >= 1e9) return `${(n / 1e9).toFixed(1).replace('.', ',').replace(',0', '')} M`;
    if (a >= 1e6) return `${(n / 1e6).toFixed(1).replace('.', ',').replace(',0', '')} jt`;
    if (a >= 1e3) return `${Math.round(n / 1e3)} rb`;
    return String(Math.round(n));
  };
  RZP.date = (iso, withTime = true) => {
    if (!iso) return '—';
    const d = new Date(iso);
    const opt = { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' };
    if (withTime) Object.assign(opt, { hour: '2-digit', minute: '2-digit' });
    return `${d.toLocaleString('id-ID', opt).replace(/\./g, ':')}${withTime ? ' WIB' : ''}`;
  };
  RZP.ago = (iso) => {
    if (!iso) return '—';
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return `${Math.max(s, 0)} dtk lalu`;
    if (s < 3600) return `${Math.floor(s / 60)} mnt lalu`;
    if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
    return `${Math.floor(s / 86400)} hari lalu`;
  };
  RZP.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  RZP.initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  RZP.debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  const BADGE_LABEL = {
    PAID: 'Paid', PENDING: 'Pending', EXPIRED: 'Expired', CANCELLED: 'Cancelled',
    APPROVED: 'Approved', REJECTED: 'Rejected', SUCCESS: 'Success', FAILED: 'Failed', RETRYING: 'Retrying',
    active: 'Active', suspended: 'Suspended', admin: 'Admin', user: 'Merchant', payment: 'Payment', topup: 'Topup',
    credit: 'Kredit', debit: 'Debit',
  };
  RZP.badge = (status) => `<span class="badge badge-${RZP.esc(String(status).toLowerCase())}">${RZP.esc(BADGE_LABEL[status] || status)}</span>`;

  // ------------------------------------------------------------------
  // TOAST
  // ------------------------------------------------------------------
  let stack;
  RZP.toast = function toast(message, type = 'info', title) {
    if (!stack) { stack = document.createElement('div'); stack.className = 'toast-stack'; document.body.appendChild(stack); }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', 'status');
    const ttl = title || { success: 'SUCCESS', error: 'ERROR', warn: 'WARNING', info: 'SYSTEM' }[type] || 'SYSTEM';
    el.innerHTML = `<div><b>// ${RZP.esc(ttl)}</b>${RZP.esc(message)}</div>`;
    stack.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, type === 'error' ? 5200 : 3600);
  };
  RZP.ok = (m, t) => RZP.toast(m, 'success', t);
  RZP.err = (e) => RZP.toast(e && e.message ? e.message : String(e), 'error');

  // ------------------------------------------------------------------
  // MODAL & CONFIRM
  // ------------------------------------------------------------------
  RZP.modal = function modal({ title, body, actions = [], wide = false, accent = '', onClose }) {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `
      <div class="modal panel ${wide ? 'wide' : ''} ${accent}" role="dialog" aria-modal="true">
        <div class="modal-head"><h3>${RZP.esc(title)}</h3><button class="close-x" aria-label="Tutup">×</button></div>
        <div class="modal-body"></div>
        ${actions.length ? '<div class="modal-foot"></div>' : ''}
      </div>`;
    const bodyEl = $('.modal-body', back);
    if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    $('.close-x', back).addEventListener('click', close);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    const foot = $('.modal-foot', back);
    actions.forEach((a) => {
      const b = document.createElement('button');
      b.className = `btn ${a.class || 'btn-plain'} btn-sm`;
      b.textContent = a.label;
      b.addEventListener('click', () => a.onClick ? a.onClick({ close, button: b, el: back }) : close());
      foot.appendChild(b);
    });
    document.body.appendChild(back);
    const first = $('input, select, textarea', bodyEl);
    if (first) setTimeout(() => first.focus(), 50);
    return { close, el: back, body: bodyEl };
  };

  /** Konfirmasi (opsional dengan input teks). Resolve → {value} atau null */
  RZP.confirm = function confirm(title, message, { danger = false, confirmText = 'Konfirmasi', input = null } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const html = `<p class="dim mb-16">${message}</p>${input ? `
        <div class="field mb-0"><label>${RZP.esc(input.label)}</label>
        ${input.textarea ? `<textarea id="cf-input" placeholder="${RZP.esc(input.placeholder || '')}"></textarea>`
          : `<input id="cf-input" type="${input.type || 'text'}" placeholder="${RZP.esc(input.placeholder || '')}" />`}</div>` : ''}`;
      const m = RZP.modal({
        title, body: html, accent: danger ? 'accent-magenta' : 'accent-yellow',
        onClose: () => { if (!done) resolve(null); },
        actions: [
          { label: 'Batal', class: 'btn-plain' },
          {
            label: confirmText, class: danger ? 'btn-danger' : 'btn-primary',
            onClick: ({ close }) => {
              const v = input ? $('#cf-input', m.el).value.trim() : true;
              if (input && input.required && !v) { RZP.toast('Field wajib diisi', 'warn'); return; }
              done = true; close(); resolve({ value: v });
            },
          },
        ],
      });
    });
  };

  // ------------------------------------------------------------------
  // MISC UI
  // ------------------------------------------------------------------
  RZP.copy = async function copy(text, label = 'Disalin ke clipboard') {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    RZP.toast(label, 'success', 'COPIED');
  };

  RZP.loading = function loading(btn, on, text) {
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.innerHTML;
      btn.classList.add('loading');
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span>${text ? RZP.esc(text) : 'Memproses'}`;
    } else {
      btn.classList.remove('loading');
      btn.disabled = false;
      if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
    }
  };

  RZP.formData = (form) => Object.fromEntries(new FormData(form).entries());

  RZP.pager = function pager(el, { page, limit, total }, onChange) {
    const pages = Math.max(1, Math.ceil(total / limit));
    const from = total ? (page - 1) * limit + 1 : 0;
    const to = Math.min(total, page * limit);
    el.innerHTML = `<span>MENAMPILKAN ${from}–${to} DARI ${RZP.num(total)}</span>
      <span class="row"><button class="btn btn-plain btn-xs" data-p="${page - 1}" ${page <= 1 ? 'disabled' : ''}>‹ Prev</button>
      <span>${page}/${pages}</span>
      <button class="btn btn-plain btn-xs" data-p="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next ›</button></span>`;
    $$('button[data-p]', el).forEach((b) => b.addEventListener('click', () => onChange(Number(b.dataset.p))));
  };

  RZP.clock = function clock(el) {
    if (!el) return;
    const tick = () => {
      el.textContent = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).replace(/\./g, ':') + ' WIB';
    };
    tick();
    setInterval(tick, 1000);
  };

  /** Highlight sintaks sederhana (aman: escape dulu, lalu tokenisasi) */
  RZP.highlight = function highlight(code) {
    const tokens = [];
    const re = /(\/\/[^\n]*|#[^\n{]*$|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(const|let|var|await|async|function|return|if|else|import|from|require|new|try|catch|echo|curl|def|print|true|false|null|use|throw|\$[a-zA-Z_]+)\b|\b(\d+(?:\.\d+)?)\b/gm;
    let last = 0;
    let m;
    while ((m = re.exec(code))) {
      tokens.push(RZP.esc(code.slice(last, m.index)));
      const cls = m[1] ? 'tk-c' : m[2] ? 'tk-s' : m[3] ? 'tk-k' : 'tk-n';
      tokens.push(`<span class="${cls}">${RZP.esc(m[0])}</span>`);
      last = re.lastIndex;
    }
    tokens.push(RZP.esc(code.slice(last)));
    return tokens.join('');
  };

  // ------------------------------------------------------------------
  // ICONS (inline SVG, stroke = currentColor)
  // ------------------------------------------------------------------
  const P = {
    grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    wallet: '<path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><path d="M16 14h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    out: '<path d="M7 17 17 7M8 7h9v9"/>',
    code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
    users: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 0 1 0 8M22 21c0-3-2-5-5-6"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    hook: '<path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    copy: '<rect x="9" y="9" width="13" height="13"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    chart: '<path d="M3 3v18h18"/><path d="m7 14 4-4 4 4 5-6"/>',
    qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 17h4v4h-4"/>',
    terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
    radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 19 5"/>',
    ledger: '<path d="M4 4h12l4 4v12H4z"/><path d="M8 10h8M8 14h8M8 18h5"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    home: '<path d="m3 11 9-8 9 8v10H3z"/><path d="M9 21v-6h6v6"/>',
  };
  RZP.icon = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${P[name] || ''}</svg>`;
  /** Ganti <i data-icon="name"></i> menjadi SVG */
  RZP.hydrateIcons = (root = document) => $$('[data-icon]', root).forEach((el) => { el.outerHTML = RZP.icon(el.dataset.icon); });

  // ------------------------------------------------------------------
  // NEON CANVAS CHART (tanpa library)
  //   series: [{ label, data:[], color, type:'line'|'bar', axis:'y'|'y2' }]
  // ------------------------------------------------------------------
  RZP.neonChart = function neonChart(canvas, cfg) {
    const box = canvas.parentElement;
    const ctx = canvas.getContext('2d');
    let tip = $('.chart-tooltip', box);
    if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tooltip'; box.appendChild(tip); }
    let state = cfg;
    let hover = -1;
    let progress = 0;
    let geom = null;

    const niceMax = (v) => {
      if (v <= 0) return 1;
      const p = Math.pow(10, Math.floor(Math.log10(v)));
      const n = v / p;
      return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
    };
    const alpha = (hex, a) => {
      const h = hex.replace('#', '');
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      return `rgba(${r},${g},${b},${a})`;
    };

    function draw() {
      const dpr = window.devicePixelRatio || 1;
      const w = box.clientWidth;
      const h = box.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const { labels, series } = state;
      const pad = { l: 62, r: 14, t: 16, b: 32 };
      const cw = w - pad.l - pad.r;
      const ch = h - pad.t - pad.b;
      const n = labels.length;
      const step = cw / Math.max(n, 1);
      const xAt = (i) => pad.l + step * i + step / 2;
      const raw1 = Math.max(0, ...series.filter((s) => s.axis !== 'y2').flatMap((s) => s.data));
      const max1 = niceMax(raw1 || state.emptyMax || 100000);
      const max2 = niceMax(Math.max(0, ...series.filter((s) => s.axis === 'y2').flatMap((s) => s.data))) * 2.4;
      const yAt = (v, axis) => pad.t + ch - (v / (axis === 'y2' ? max2 : max1)) * ch * progress;
      geom = { pad, step, n, xAt };

      // grid
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const y = pad.t + (ch / 4) * i;
        ctx.strokeStyle = i === 4 ? 'rgba(0,240,255,.35)' : 'rgba(0,240,255,.08)';
        ctx.setLineDash(i === 4 ? [] : [3, 5]);
        ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
        ctx.fillStyle = '#7D87A8';
        ctx.fillText((state.format || RZP.compact)(max1 * (1 - i / 4)), pad.l - 10, y);
      }
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      labels.forEach((l, i) => { ctx.fillStyle = i === hover ? '#FCEE09' : '#7D87A8'; ctx.fillText(l, xAt(i), h - pad.b + 10); });

      // hover column
      if (hover >= 0) {
        ctx.fillStyle = 'rgba(0,240,255,.05)';
        ctx.fillRect(xAt(hover) - step / 2, pad.t, step, ch);
        ctx.strokeStyle = 'rgba(0,240,255,.5)';
        ctx.setLineDash([2, 4]);
        ctx.beginPath(); ctx.moveTo(xAt(hover), pad.t); ctx.lineTo(xAt(hover), pad.t + ch); ctx.stroke();
        ctx.setLineDash([]);
      }

      // bars
      const bars = series.filter((s) => s.type === 'bar');
      bars.forEach((s, bi) => {
        const bw = Math.min(26, step * 0.28);
        s.data.forEach((v, i) => {
          const x = xAt(i) - (bars.length * bw) / 2 + bi * bw;
          const y = yAt(v, s.axis);
          const g = ctx.createLinearGradient(0, y, 0, pad.t + ch);
          g.addColorStop(0, alpha(s.color, i === hover ? 0.75 : 0.45));
          g.addColorStop(1, alpha(s.color, 0.04));
          ctx.fillStyle = g;
          ctx.fillRect(x + 2, y, bw - 4, pad.t + ch - y);
          ctx.fillStyle = s.color;
          ctx.fillRect(x + 2, y, bw - 4, 2);
        });
      });

      // lines
      series.filter((s) => s.type !== 'bar').forEach((s) => {
        const pts = s.data.map((v, i) => [xAt(i), yAt(v, s.axis)]);
        if (!pts.length) return;
        const path = new Path2D();
        path.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) {
          const [x0, y0] = pts[i - 1];
          const [x1, y1] = pts[i];
          const mx = (x0 + x1) / 2;
          path.bezierCurveTo(mx, y0, mx, y1, x1, y1);
        }
        // fill
        const area = new Path2D(path);
        area.lineTo(pts[pts.length - 1][0], pad.t + ch);
        area.lineTo(pts[0][0], pad.t + ch);
        area.closePath();
        const g = ctx.createLinearGradient(0, pad.t, 0, pad.t + ch);
        g.addColorStop(0, alpha(s.color, 0.28));
        g.addColorStop(1, alpha(s.color, 0));
        ctx.fillStyle = g;
        ctx.fill(area);
        // glow stroke
        ctx.save();
        ctx.shadowColor = s.color; ctx.shadowBlur = 16;
        ctx.strokeStyle = s.color; ctx.lineWidth = 2.4;
        ctx.stroke(path);
        ctx.restore();
        // points
        pts.forEach(([x, y], i) => {
          const r = i === hover ? 5 : 3;
          ctx.save();
          ctx.translate(x, y); ctx.rotate(Math.PI / 4);
          ctx.fillStyle = i === hover ? '#fff' : '#04050A';
          ctx.strokeStyle = s.color; ctx.lineWidth = 2;
          ctx.shadowColor = s.color; ctx.shadowBlur = i === hover ? 14 : 6;
          ctx.fillRect(-r, -r, r * 2, r * 2); ctx.strokeRect(-r, -r, r * 2, r * 2);
          ctx.restore();
        });
      });
    }

    function animate() {
      const start = performance.now();
      const run = (t) => {
        progress = Math.min(1, (t - start) / 750);
        progress = 1 - Math.pow(1 - progress, 3);
        draw();
        if (progress < 1) requestAnimationFrame(run);
      };
      requestAnimationFrame(run);
    }

    canvas.addEventListener('mousemove', (e) => {
      if (!geom) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const i = Math.floor((x - geom.pad.l) / geom.step);
      const idx = i >= 0 && i < geom.n ? i : -1;
      if (idx !== hover) { hover = idx; draw(); }
      if (idx >= 0) {
        const fmt = state.tooltipFormat || ((s, v) => (s.money === false ? RZP.num(v) : RZP.rupiah(v)));
        tip.innerHTML = `<div style="color:#FCEE09;margin-bottom:4px">${RZP.esc(state.tooltipLabels ? state.tooltipLabels[idx] : state.labels[idx])}</div>` +
          state.series.map((s) => `<div><span style="color:${s.color}">■</span> ${RZP.esc(s.label)}: <b>${fmt(s, s.data[idx])}</b></div>`).join('');
        tip.style.left = `${geom.xAt(idx)}px`;
        tip.style.top = `${Math.max(60, e.clientY - r.top)}px`;
        tip.classList.add('show');
      } else tip.classList.remove('show');
    });
    canvas.addEventListener('mouseleave', () => { hover = -1; tip.classList.remove('show'); draw(); });
    if ('ResizeObserver' in window) new ResizeObserver(() => draw()).observe(box);
    animate();

    return { update(next) { state = next; animate(); } };
  };

  /** Label hari pendek untuk grafik 7 hari */
  RZP.dayLabel = (ymd) => {
    const d = new Date(`${ymd}T12:00:00+07:00`);
    return d.toLocaleDateString('id-ID', { weekday: 'short', timeZone: 'Asia/Jakarta' }).toUpperCase().replace('.', '');
  };

  global.RZP = RZP;
})(window);
