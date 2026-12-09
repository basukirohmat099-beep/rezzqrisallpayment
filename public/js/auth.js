/* =====================================================================
   REZZPAYQRIS — auth.js (login.html)
   Login · Register · captcha anti-bot · OTP 6 digit · resend cooldown
   ===================================================================== */
(function () {
  'use strict';
  const { $, $$, post, get, loading, toast, err } = window.RZP;
  RZP.hydrateIcons();

  const params = new URLSearchParams(location.search);
  const nextUrl = (() => {
    const n = params.get('next');
    return n && /^\/(dashboard|admin)(\/|$|\?)/.test(n) ? n : null;
  })();

  // Jika sudah login → langsung ke dashboard
  get('/api/auth/session')
    .then(({ data }) => { if (data.authenticated) location.replace(nextUrl || (data.user.role === 'admin' ? '/admin' : '/dashboard')); })
    .catch(() => {});

  // ---------- Tabs ----------
  const forms = { login: $('#loginForm'), register: $('#registerForm') };
  function switchTab(name) {
    $$('#stepForms .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    Object.entries(forms).forEach(([k, f]) => f.classList.toggle('hide', k !== name));
    history.replaceState(null, '', `/${name === 'login' ? 'login' : 'register'}${location.search}`);
    document.title = `${name === 'login' ? 'Masuk' : 'Daftar'} — REZZPAYQRIS`;
    loadCaptcha(forms[name]);
  }
  $$('#stepForms .tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  $$('[data-switch]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); switchTab(a.dataset.switch); }));

  // ---------- Password toggle & meter ----------
  $$('.pw-toggle').forEach((b) => b.addEventListener('click', () => {
    const input = b.parentElement.querySelector('input');
    input.type = input.type === 'password' ? 'text' : 'password';
  }));
  $('#rgPass').addEventListener('input', (e) => {
    const v = e.target.value;
    let s = 0;
    if (v.length >= 8) s++;
    if (/[A-Za-z]/.test(v) && /\d/.test(v)) s++;
    if (/[A-Z]/.test(v) && /[a-z]/.test(v)) s++;
    if (/[^A-Za-z0-9]/.test(v) || v.length >= 14) s++;
    $('#pwMeter').dataset.s = v ? String(Math.max(1, s)) : '0';
  });

  // ---------- Captcha ----------
  async function loadCaptcha(form) {
    const q = $('[data-captcha-q]', form);
    q.textContent = '…';
    try {
      const { data } = await get('/api/auth/captcha');
      form.dataset.captchaToken = data.token;
      q.textContent = data.question;
      $('[name="captcha_answer"]', form).value = '';
    } catch (e) { q.textContent = 'ERR'; }
  }
  $$('[data-captcha-refresh]').forEach((b) => b.addEventListener('click', () => loadCaptcha(b.closest('form'))));

  function payload(form) {
    const data = RZP.formData(form);
    data.captcha_token = form.dataset.captchaToken;
    return data;
  }

  // ---------- Login ----------
  forms.login.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type="submit"]', forms.login);
    const data = payload(forms.login);
    if (!data.email || !data.password) return toast('Email & password wajib diisi', 'warn');
    if (!data.captcha_answer) return toast('Jawab captcha anti-bot terlebih dulu', 'warn');
    loading(btn, true, 'Autentikasi');
    try {
      const res = await post('/api/auth/login', data);
      toast(res.message, 'success', 'ACCESS GRANTED');
      setTimeout(() => location.assign(res.data.user.role === 'admin' && !nextUrl ? '/admin' : nextUrl || res.data.redirect), 500);
    } catch (ex) {
      err(ex);
      loadCaptcha(forms.login);
      loading(btn, false);
    }
  });

  // ---------- Register ----------
  let pendingEmail = null;
  forms.register.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type="submit"]', forms.register);
    const data = payload(forms.register);
    if (!data.agree) return toast('Centang persetujuan Syarat Layanan', 'warn');
    if (!data.name || !data.email || !data.password) return toast('Lengkapi nama, email & password', 'warn');
    if (!data.captcha_answer) return toast('Jawab captcha anti-bot terlebih dulu', 'warn');
    delete data.agree;
    loading(btn, true, 'Mengirim OTP');
    try {
      const res = await post('/api/auth/register', data);
      pendingEmail = res.data.email;
      showOtp(res.data);
      toast(res.message, 'success', 'OTP SENT');
    } catch (ex) {
      err(ex);
      loadCaptcha(forms.register);
    } finally {
      loading(btn, false);
    }
  });

  // ---------- OTP ----------
  const otpInputs = $$('#otpInputs input');
  let resendTimer;

  function showOtp(info) {
    $('#stepForms').classList.add('hide');
    $('#stepOtp').classList.remove('hide');
    $('#otpEmail').textContent = info.email;
    $('#otpTtl').textContent = Math.round(info.ttl_seconds / 60);
    const dev = $('#devOtp');
    if (info.dev_otp) {
      dev.classList.remove('hide');
      dev.innerHTML = `MODE DEVELOPMENT — kode OTP: <b class="mono text-yellow">${RZP.esc(info.dev_otp)}</b> (nonaktifkan OTP_DEV_MODE di production)`;
    } else dev.classList.add('hide');
    otpInputs.forEach((i) => { i.value = ''; });
    otpInputs[0].focus();
    startResendCooldown(info.resend_in || 60);
  }

  function startResendCooldown(sec) {
    const btn = $('#otpResend');
    clearInterval(resendTimer);
    let left = sec;
    btn.disabled = true;
    btn.textContent = `Kirim ulang (${left})`;
    resendTimer = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(resendTimer); btn.disabled = false; btn.textContent = 'Kirim ulang OTP'; }
      else btn.textContent = `Kirim ulang (${left})`;
    }, 1000);
  }

  otpInputs.forEach((input, idx) => {
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(-1);
      if (input.value && idx < otpInputs.length - 1) otpInputs[idx + 1].focus();
      if (otpInputs.every((i) => i.value)) $('#otpForm').requestSubmit();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !input.value && idx > 0) otpInputs[idx - 1].focus();
    });
    input.addEventListener('paste', (e) => {
      const text = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
      if (!text) return;
      e.preventDefault();
      text.split('').forEach((c, i) => { if (otpInputs[i]) otpInputs[i].value = c; });
      otpInputs[Math.min(text.length, 5)].focus();
      if (text.length === 6) $('#otpForm').requestSubmit();
    });
  });

  let verifying = false;
  $('#otpForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (verifying) return;
    const code = otpInputs.map((i) => i.value).join('');
    if (code.length !== 6) return toast('Masukkan 6 digit kode OTP', 'warn');
    const btn = $('button[type="submit"]', e.target);
    verifying = true;
    loading(btn, true, 'Memverifikasi');
    try {
      const res = await post('/api/auth/verify-otp', { email: pendingEmail, code });
      toast(res.message, 'success', 'ACCOUNT ONLINE');
      setTimeout(() => location.assign(res.data.redirect), 600);
    } catch (ex) {
      err(ex);
      otpInputs.forEach((i) => { i.value = ''; });
      otpInputs[0].focus();
      loading(btn, false);
    } finally {
      verifying = false;
    }
  });

  $('#otpResend').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    loading(btn, true, 'Mengirim');
    try {
      const res = await post('/api/auth/resend-otp', { email: pendingEmail });
      loading(btn, false);
      showOtp(res.data);
      toast(res.message, 'success');
    } catch (ex) { err(ex); loading(btn, false); }
  });

  $('#otpBack').addEventListener('click', () => {
    $('#stepOtp').classList.add('hide');
    $('#stepForms').classList.remove('hide');
    loadCaptcha(forms.register);
  });

  // ---------- Init ----------
  switchTab(location.pathname.startsWith('/register') ? 'register' : 'login');
  if (params.get('next')) toast('Silakan login untuk melanjutkan', 'info', 'AUTH REQUIRED');
})();
