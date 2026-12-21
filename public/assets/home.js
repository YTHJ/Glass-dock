(function () {
  'use strict';

  var boot = {};
  try {
    boot = JSON.parse(document.getElementById('boot').textContent || '{}') || {};
  } catch (e) { boot = {}; }

  function $(id) { return document.getElementById(id); }

  function postJson(url, payload) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-GlassDock': '1' },
      body: JSON.stringify(payload),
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

  function startCountdown(until, onTick, onDone) {
    var timer = setInterval(function () {
      var left = until - Date.now();
      if (left <= 0) {
        clearInterval(timer);
        onDone();
        return;
      }
      onTick(left);
    }, 1000);
    onTick(Math.max(0, until - Date.now()));
    return function stop() { clearInterval(timer); };
  }

  /* 4 位数字 PIN 输入控制器：隐藏 input 唤起数字键盘 + 4 格圆点 */
  function createPinPad(cfg) {
    var input = cfg.input;
    var boxes = cfg.boxes;
    var disabled = false;
    var submitting = false;

    function draw(filled, active) {
      boxes.textContent = '';
      for (var i = 0; i < 4; i++) {
        var d = document.createElement('div');
        d.className = 'pin-box' + (i < filled ? ' filled' : '') + (i === active ? ' active' : '') + (disabled ? ' disabled' : '');
        if (i < filled) {
          var dot = document.createElement('span');
          dot.className = 'dot';
          d.appendChild(dot);
        }
        boxes.appendChild(d);
      }
    }

    function drawFromInput() {
      var v = input.value.replace(/\D/g, '').slice(0, 4);
      if (v !== input.value) input.value = v;
      var active = disabled ? -1 : (v.length < 4 ? v.length : -1);
      draw(v.length, active);
      return v;
    }

    input.addEventListener('input', function () {
      if (disabled || submitting) { input.value = ''; drawFromInput(); return; }
      var v = drawFromInput();
      if (v.length === 4) {
        submitting = true;
        input.blur();
        Promise.resolve(cfg.onSubmit(v)).finally(function () { submitting = false; });
      }
    });

    input.addEventListener('focus', function () {
      if (!disabled) drawFromInput();
    });
    input.addEventListener('blur', function () {
      if (!disabled) {
        var v = input.value.replace(/\D/g, '').slice(0, 4);
        draw(v.length, -1);
      }
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && cfg.onEscape) cfg.onEscape();
    });

    cfg.card.addEventListener('click', function (e) {
      if (disabled) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      input.focus();
    });

    return {
      focus: function () {
        if (disabled) return;
        try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
      },
      clear: function () {
        input.value = '';
        if (disabled) draw(0, -1); else drawFromInput();
      },
      setDisabled: function (flag) {
        disabled = !!flag;
        if (disabled) {
          input.value = '';
          input.blur();
          draw(0, -1);
        } else {
          drawFromInput();
        }
      },
      isDisabled: function () { return disabled; },
    };
  }

  /* 按钮文字自适应：过长时逐步缩小字号（仍放不下则由 CSS 省略号截断） */
  function fitLabels() {
    var labels = document.querySelectorAll('.lbl');
    for (var i = 0; i < labels.length; i++) {
      var el = labels[i];
      var size = parseFloat(window.getComputedStyle(el).fontSize) || 16;
      var guard = 0;
      while (el.scrollWidth > el.clientWidth + 1 && size > 10 && guard < 12) {
        size -= 1;
        el.style.fontSize = size + 'px';
        guard++;
      }
    }
  }

  /* ===== 首页访问密码（整页验证） ===== */
  var gateEl = $('gate');
  if (gateEl) {
    var gCard = gateEl.querySelector('.gcard');
    var gSub = $('gSub');
    var gErr = $('gErr');
    var gTip = $('gTip');
    var gPad = createPinPad({
      input: $('gPinInput'),
      boxes: $('gPinBoxes'),
      card: gCard,
      onSubmit: submitGate,
    });
    var gStop = null;

    function gateNormal() {
      gSub.textContent = '请输入 4 位访问密码';
      gErr.textContent = '';
      gErr.classList.remove('show');
      gTip.textContent = '输入 4 位数字后自动验证，验证通过后显示按钮';
      gPad.setDisabled(false);
      gPad.clear();
      gPad.focus();
    }

    function gateLocked(until) {
      gPad.setDisabled(true);
      gSub.textContent = '暂时无法访问，请稍后再试';
      gErr.textContent = '尝试次数过多，已锁定 · 剩余 ' + fmtRemain(until - Date.now());
      gErr.classList.add('show');
      gTip.textContent = '锁定期内即使输入正确密码也无法进入';
      if (gStop) gStop();
      gStop = startCountdown(until, function (left) {
        gErr.textContent = '尝试次数过多，已锁定 · 剩余 ' + fmtRemain(left);
      }, function () {
        gStop = null;
        gateNormal();
      });
    }

    function submitGate(pin) {
      return postJson('/api/gate/verify', { pin: pin }).then(function (r) {
        if (r.status === 200 && r.data.ok) {
          location.reload();
          return;
        }
        var d = r.data;
        if (d.error === 'LOCKED' && d.lockedUntil) {
          gateLocked(d.lockedUntil);
          return;
        }
        if (d.error === 'WRONG') {
          gErr.textContent = '密码错误，还可尝试 ' + (d.remaining != null ? d.remaining : 0) + ' 次';
          gErr.classList.add('show');
          var max = d.maxAttempts || (boot.access && boot.access.maxAttempts) || 5;
          var mins = d.lockMinutes || (boot.access && boot.access.lockMinutes) || 30;
          gTip.textContent = '连续输错 ' + max + ' 次将锁定 ' + mins + ' 分钟';
          gPad.clear();
          gPad.focus();
          return;
        }
        gErr.textContent = d.message || '验证失败，请重试';
        gErr.classList.add('show');
        gPad.clear();
        gPad.focus();
      }).catch(function () {
        gErr.textContent = '网络异常，请稍后重试';
        gErr.classList.add('show');
        gPad.clear();
        gPad.focus();
      });
    }

    var gLockedUntil = boot.gate && Number(boot.gate.lockedUntil);
    if (gLockedUntil && gLockedUntil > Date.now()) gateLocked(gLockedUntil);
    else gateNormal();
  }

  /* ===== 首页按钮 + 按钮 PIN 弹窗 ===== */
  var buttons = document.querySelectorAll('.btn');
  if (buttons.length) {
    var modal = $('modal');
    var mCard = modal ? modal.querySelector('.mcard') : null;
    var mTitle = $('mTitle');
    var mSub = $('mSub');
    var mErr = $('mErr');
    var mTip = $('mTip');
    var currentId = null;
    var mStop = null;
    var pad = null;

    if (modal) {
      pad = createPinPad({
        input: $('pinInput'),
        boxes: $('pinBoxes'),
        card: mCard,
        onSubmit: submitPin,
        onEscape: closeModal,
      });
      $('mCancel').addEventListener('click', closeModal);
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeModal();
      });
    }

    function resetModalText() {
      mSub.textContent = '请输入 4 位访问密码';
      mErr.textContent = '';
      mErr.classList.remove('show');
      mTip.textContent = '输入 4 位数字后自动验证，输对立即跳转';
    }

    function openModal(btn) {
      var lbl = btn.querySelector('.lbl');
      currentId = btn.getAttribute('data-id');
      mTitle.textContent = lbl ? lbl.textContent : '';
      resetModalText();
      if (mStop) { mStop(); mStop = null; }
      modal.classList.add('show');
      pad.setDisabled(false);
      pad.clear();
      pad.focus();
    }

    function closeModal() {
      if (!modal || !modal.classList.contains('show')) return;
      modal.classList.remove('show');
      if (mStop) { mStop(); mStop = null; }
      if (pad) { pad.setDisabled(false); pad.clear(); }
      currentId = null;
    }

    function modalLocked(until) {
      pad.setDisabled(true);
      mSub.textContent = '该按钮暂时无法访问';
      mErr.textContent = '尝试次数过多，已锁定 · 剩余 ' + fmtRemain(until - Date.now());
      mErr.classList.add('show');
      mTip.textContent = '锁定期内即使输入正确密码也无法跳转';
      if (mStop) mStop();
      mStop = startCountdown(until, function (left) {
        mErr.textContent = '尝试次数过多，已锁定 · 剩余 ' + fmtRemain(left);
      }, function () {
        mStop = null;
        resetModalText();
        pad.setDisabled(false);
        pad.clear();
        pad.focus();
      });
    }

    function submitPin(pin) {
      var id = currentId;
      return postJson('/api/verify', { id: id, pin: pin }).then(function (r) {
        if (r.status === 200 && r.data.ok && r.data.token) {
          location.href = '/go/' + encodeURIComponent(id) + '?t=' + encodeURIComponent(r.data.token);
          return;
        }
        var d = r.data;
        if (d.error === 'LOCKED' && d.lockedUntil) {
          modalLocked(d.lockedUntil);
          return;
        }
        if (d.error === 'WRONG') {
          mErr.textContent = '密码错误，还可尝试 ' + (d.remaining != null ? d.remaining : 0) + ' 次';
          mErr.classList.add('show');
          var max = d.maxAttempts || (boot.access && boot.access.maxAttempts) || 5;
          var mins = d.lockMinutes || (boot.access && boot.access.lockMinutes) || 30;
          mTip.textContent = '连续输错 ' + max + ' 次将锁定 ' + mins + ' 分钟';
          pad.clear();
          pad.focus();
          return;
        }
        mErr.textContent = d.message || '验证失败，请重试';
        mErr.classList.add('show');
        pad.clear();
        pad.focus();
      }).catch(function () {
        mErr.textContent = '网络异常，请稍后重试';
        mErr.classList.add('show');
        pad.clear();
        pad.focus();
      });
    }

    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        var id = this.getAttribute('data-id');
        var hasPin = this.getAttribute('data-pin') === '1';
        var remembered = this.getAttribute('data-remembered') === '1';
        var needPin = hasPin && !remembered && boot.access && boot.access.enabled;
        if (needPin && modal) openModal(this);
        else location.href = '/go/' + encodeURIComponent(id);
      });
    }
  }

  fitLabels();
})();
