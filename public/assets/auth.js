(function () {
  'use strict';

  var boot = {};
  try {
    var bootEl = document.getElementById('boot');
    if (bootEl) boot = JSON.parse(bootEl.textContent || '{}') || {};
  } catch (e) { boot = {}; }

  function $(id) { return document.getElementById(id); }

  var err = $('err');
  var submitBtn = $('submitBtn');
  var form = $('form');
  if (!form) return;

  function showErr(msg) {
    err.textContent = msg;
    err.classList.add('show');
  }

  function clearErr() {
    err.textContent = '';
    err.classList.remove('show');
  }

  function postJson(url, payload) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-GlassDock': '1' },
      body: JSON.stringify(payload || {}),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data || {} };
      });
    });
  }

  function fmtRemain(ms) {
    var t = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(t / 60);
    var s = t % 60;
    return (m < 10 ? '0' + m : String(m)) + ':' + (s < 10 ? '0' + s : String(s));
  }

  /* ================= 首次设置管理密码 ================= */
  if ($('pw1')) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearErr();
      var pw1 = $('pw1').value;
      var pw2 = $('pw2').value;
      if (pw1.length < 6) { showErr('管理密码至少 6 位'); $('pw1').focus(); return; }
      if (pw1.length > 128) { showErr('管理密码最长 128 位'); return; }
      if (pw1 !== pw2) { showErr('两次输入的密码不一致，请重新确认'); $('pw2').focus(); return; }
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
      postJson('/api/admin/setup', { password: pw1 }).then(function (r) {
        if (r.status === 200 && r.data.ok) {
          location.href = '/admin';
          return;
        }
        if (r.data && r.data.error === 'ALREADY_INITIALIZED') {
          location.href = '/login';
          return;
        }
        showErr((r.data && r.data.message) || '设置失败，请重试');
        submitBtn.disabled = false;
      }).catch(function () {
        showErr('网络异常，请稍后重试');
        submitBtn.disabled = false;
      });
    });
    return;
  }

  /* ================= 管理员登录 ================= */
  var pw = $('pw');
  var lockTimer = null;

  function setLocked(until) {
    var target = document.getElementById('pw');
    submitBtn.disabled = true;
    target.disabled = true;
    target.value = '';
    clearErr();
    function tick() {
      var left = until - Date.now();
      if (left <= 0) {
        clearInterval(lockTimer);
        lockTimer = null;
        submitBtn.disabled = false;
        target.disabled = false;
        clearErr();
        target.focus();
        return;
      }
      showErr('错误次数过多，已锁定 · 剩余 ' + fmtRemain(left));
    }
    if (lockTimer) clearInterval(lockTimer);
    tick();
    lockTimer = setInterval(tick, 1000);
    lockTimer.__gd = true;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;
    clearErr();
    var value = pw.value;
    if (!value) { showErr('请输入管理密码'); pw.focus(); return; }
    submitBtn.disabled = true;
    postJson('/api/admin/login', { password: value }).then(function (r) {
      if (r.status === 200 && r.data.ok) {
        location.href = '/admin';
        return;
      }
      submitBtn.disabled = false;
      if (r.status === 423 || r.data.error === 'LOCKED') {
        setLocked(Number(r.data.lockedUntil) || (Date.now() + 10 * 60 * 1000));
        return;
      }
      if (r.data.error === 'NOT_INITIALIZED') {
        location.href = '/setup';
        return;
      }
      if (r.data.error === 'WRONG') {
        showErr('密码错误，还可尝试 ' + (r.data.remaining != null ? r.data.remaining : 0) + ' 次');
        pw.value = '';
        pw.focus();
        return;
      }
      showErr((r.data && r.data.message) || '登录失败，请重试');
    }).catch(function () {
      submitBtn.disabled = false;
      showErr('网络异常，请稍后重试');
    });
  });

  if (boot.lockedUntil && Number(boot.lockedUntil) > Date.now()) {
    setLocked(Number(boot.lockedUntil));
  } else {
    pw.focus();
  }
})();
