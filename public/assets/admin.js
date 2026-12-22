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
      body: JSON.stringify(payload || {}),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) {
          try { location.href = '/login'; } catch (e) {}
        }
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

  /* ================= 按钮列表 ================= */

  var btnCount = $('btnCount');
  var btnRows = $('btnRows');
  var rowTpl = $('rowTpl');
  var state = { rows: [] };

  function rowsFromBoot(list) {
    return (list || []).map(function (b) {
      return { id: b.id || '', name: b.name || '', url: b.url || '', pin: b.pin || '' };
    });
  }

  function readRowsFromDom() {
    var nodes = btnRows.querySelectorAll('.brow');
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      out.push({
        id: n.getAttribute('data-id') || '',
        name: n.querySelector('.r-name').value,
        url: n.querySelector('.r-url').value,
        pin: n.querySelector('.r-pin').value,
      });
    }
    state.rows = out;
  }

  function syncPinClear(clearBtn, pinInput) {
    if (pinInput.value.length > 0) clearBtn.classList.add('shown');
    else clearBtn.classList.remove('shown');
  }

  function wireRow(row) {
    var nameIn = row.querySelector('.r-name');
    var pinIn = row.querySelector('.r-pin');
    var showBtn = row.querySelector('.r-show');
    var clearBtn = row.querySelector('.r-clear');
    showBtn.addEventListener('click', function () {
      var showing = pinIn.type === 'text';
      pinIn.type = showing ? 'password' : 'text';
      showBtn.textContent = showing ? '显示' : '隐藏';
    });
    clearBtn.addEventListener('click', function () {
      pinIn.value = '';
      pinIn.type = 'password';
      showBtn.textContent = '显示';
      syncPinClear(clearBtn, pinIn);
      pinIn.focus();
    });
    pinIn.addEventListener('input', function () {
      var v = pinIn.value.replace(/\D/g, '').slice(0, 4);
      if (v !== pinIn.value) pinIn.value = v;
      syncPinClear(clearBtn, pinIn);
    });
    nameIn.addEventListener('input', function () {
      var v = nameIn.value.slice(0, 24);
      if (v !== nameIn.value) nameIn.value = v;
    });
  }

  function renderRows(count) {
    btnRows.textContent = '';
    while (state.rows.length < count) state.rows.push({ id: '', name: '', url: '', pin: '' });
    for (var i = 0; i < count; i++) {
      var r = state.rows[i];
      var frag = rowTpl.content.cloneNode(true);
      var row = frag.querySelector('.brow');
      row.setAttribute('data-id', r.id || '');
      row.querySelector('.idx').textContent = String(i + 1);
      row.querySelector('.r-name').value = r.name || '';
      row.querySelector('.r-url').value = r.url || '';
      var pinIn = row.querySelector('.r-pin');
      pinIn.value = r.pin || '';
      wireRow(row);
      syncPinClear(row.querySelector('.r-clear'), pinIn);
      btnRows.appendChild(frag);
    }
  }

  btnCount.addEventListener('change', function () {
    readRowsFromDom();
    renderRows(Number(btnCount.value));
  });

  /* ================= 按钮风格 ================= */

  var themeInputs = document.querySelectorAll('.theme-radio');

  function setTheme(theme) {
    for (var i = 0; i < themeInputs.length; i++) {
      var input = themeInputs[i];
      var card = input.closest('.theme-card');
      var on = input.value === theme;
      input.checked = on;
      if (card) card.classList.toggle('selected', on);
    }
  }

  for (var ti = 0; ti < themeInputs.length; ti++) {
    themeInputs[ti].addEventListener('change', function () {
      if (this.checked) setTheme(this.value);
    });
  }

  function currentTheme() {
    for (var i = 0; i < themeInputs.length; i++) {
      if (themeInputs[i].checked) return themeInputs[i].value;
    }
    return 'glass';
  }

  /* ================= 壁纸 ================= */

  var wpThumb = $('wpThumb');
  var wpModeBing = $('wpModeBing');
  var wpModeCustom = $('wpModeCustom');
  var wpFile = $('wpFile');
  var wpFileName = $('wpFileName');
  var wpUpload = $('wpUpload');
  var wpStatus = $('wpStatus');
  var wp = boot.wallpaper || { mode: 'bing', url: '', hasCustom: false, bingDate: '' };

  function setWpStatus(text, cls) {
    wpStatus.className = 'status' + (cls ? ' ' + cls : '');
    wpStatus.textContent = text || '';
  }

  function setWallpaperUI(info, keepStatus) {
    wp = info || { mode: 'bing', url: '', hasCustom: false, bingDate: '' };
    wpModeBing.checked = wp.mode !== 'custom';
    wpModeCustom.checked = wp.mode === 'custom';
    wpThumb.textContent = '';
    if (wp.url) {
      var img = document.createElement('img');
      img.src = wp.url;
      img.alt = '当前壁纸预览';
      wpThumb.appendChild(img);
    } else {
      var none = document.createElement('div');
      none.className = 'wp-none';
      none.textContent = wp.mode === 'custom' ? '未上传图片' : '暂无壁纸（等待抓取）';
      wpThumb.appendChild(none);
    }
    if (!keepStatus) {
      if (wp.url) {
        var label = wp.mode === 'custom'
          ? '自定义图片'
          : ('Bing 每日壁纸' + (wp.bingDate ? '（' + wp.bingDate + '）' : ''));
        setWpStatus('当前生效：' + label);
      } else {
        setWpStatus('');
      }
    }
  }

  wpModeBing.addEventListener('change', function () {
    if (this.checked && wp.mode === 'custom') setWpStatus('保存设置后切换为 Bing 每日壁纸');
  });

  wpModeCustom.addEventListener('change', function () {
    if (this.checked && !wp.hasCustom) {
      setWpStatus('尚未上传自定义图片，请先上传并启用', 'err');
    } else if (this.checked) {
      setWpStatus('保存设置后切换为已上传的自定义图片');
    }
  });

  wpFile.addEventListener('change', function () {
    var f = wpFile.files && wpFile.files[0];
    wpFileName.textContent = f ? f.name : '未选择文件';
    if (f) setWpStatus('');
  });

  function guessMime(file) {
    if (file.type && /^image\/(jpeg|png|webp)$/.test(file.type)) return file.type;
    var n = (file.name || '').toLowerCase();
    if (/\.jpe?g$/.test(n)) return 'image/jpeg';
    if (/\.png$/.test(n)) return 'image/png';
    if (/\.webp$/.test(n)) return 'image/webp';
    return '';
  }

  wpUpload.addEventListener('click', function () {
    var f = wpFile.files && wpFile.files[0];
    if (!f) { setWpStatus('请先选择图片文件', 'err'); return; }
    var type = guessMime(f);
    if (!type) { setWpStatus('仅支持 jpg / png / webp 图片', 'err'); return; }
    if (f.size > 15 * 1024 * 1024) { setWpStatus('图片不能超过 15MB', 'err'); return; }
    if (f.size < 64) { setWpStatus('图片文件无效', 'err'); return; }
    wpUpload.disabled = true;
    setWpStatus('上传中…');
    fetch('/api/admin/wallpaper', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': type, 'X-GlassDock': '1' },
      body: f,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) {
          location.href = '/login';
          return;
        }
        if (res.ok && data.ok) {
          setWallpaperUI(data.wallpaper, true);
          setWpStatus('已上传并启用自定义壁纸', 'ok');
          wpFile.value = '';
          wpFileName.textContent = '未选择文件';
        } else {
          setWpStatus((data && data.message) || '上传失败，请重试', 'err');
        }
      });
    }).catch(function () {
      setWpStatus('网络异常，上传失败', 'err');
    }).then(function () {
      wpUpload.disabled = false;
    });
  });

  /* ================= 毛玻璃滑块 ================= */

  var blurRange = $('blurRange');
  var shadeRange = $('shadeRange');
  var blurVal = $('blurVal');
  var shadeVal = $('shadeVal');

  function wireRange(el, valEl, fmt) {
    function upd() {
      var v = Number(el.value);
      valEl.textContent = fmt(v);
      var min = Number(el.min);
      var max = Number(el.max);
      var p = max > min ? ((v - min) / (max - min) * 100) : 0;
      el.style.setProperty('--p', p.toFixed(1) + '%');
    }
    el.addEventListener('input', upd);
    el.__upd = upd;
    upd();
  }

  wireRange(blurRange, blurVal, function (v) { return v + 'px'; });
  wireRange(shadeRange, shadeVal, function (v) { return v + '%'; });

  /* ================= 首页访问密码 ================= */

  var gateSwitch = $('gateSwitch');
  var gatePinRow = $('gatePinRow');
  var gatePin = $('gatePin');
  var gatePinShow = $('gatePinShow');
  var gatePinClear = $('gatePinClear');
  var gateOffHint = $('gateOffHint');

  function updateGateUI() {
    var on = gateSwitch.checked;
    gatePinRow.hidden = !on;
    gateOffHint.hidden = on;
  }

  gateSwitch.addEventListener('change', updateGateUI);

  gatePin.addEventListener('input', function () {
    var v = gatePin.value.replace(/\D/g, '').slice(0, 4);
    if (v !== gatePin.value) gatePin.value = v;
  });

  gatePinShow.addEventListener('click', function () {
    var showing = gatePin.type === 'text';
    gatePin.type = showing ? 'password' : 'text';
    gatePinShow.textContent = showing ? '显示' : '隐藏';
  });

  gatePinClear.addEventListener('click', function () {
    gatePin.value = '';
    gatePin.type = 'password';
    gatePinShow.textContent = '显示';
    gatePin.focus();
  });

  /* ================= 访问密码设置 ================= */

  var accessSwitch = $('accessSwitch');
  var maxAttempts = $('maxAttempts');
  var lockMinutes = $('lockMinutes');
  var rememberSwitch = $('rememberSwitch');
  var rememberMode = $('rememberMode');
  var rememberCustomDays = $('rememberCustomDays');
  var customDaysWrap = $('customDaysWrap');
  var clearRemember = $('clearRemember');
  var rememberStatus = $('rememberStatus');

  function rememberModeLabel() {
    var m = rememberMode.value;
    if (m === '7d') return '7 天';
    if (m === '30d') return '30 天';
    if (m === 'custom') return (Number(rememberCustomDays.value) || 30) + ' 天';
    return '永久';
  }

  function updateRememberStatus(extra) {
    if (extra) {
      rememberStatus.className = 'status' + (extra.cls ? ' ' + extra.cls : '');
      rememberStatus.textContent = extra.text;
      return;
    }
    rememberStatus.className = 'status';
    if (!rememberSwitch.checked) {
      rememberStatus.textContent = '已关闭：每次访问都需要输入密码';
    } else {
      rememberStatus.textContent = '已开启 · 有效期：' + rememberModeLabel();
    }
  }

  function updateCustomDays() {
    customDaysWrap.hidden = rememberMode.value !== 'custom';
    updateRememberStatus();
  }

  rememberMode.addEventListener('change', updateCustomDays);
  rememberSwitch.addEventListener('change', function () { updateRememberStatus(); });
  rememberCustomDays.addEventListener('input', function () { updateRememberStatus(); });

  clearRemember.addEventListener('click', function () {
    if (clearRemember.disabled) return;
    clearRemember.disabled = true;
    postJson('/api/admin/access/clear-remember', {}).then(function (r) {
      if (r.status === 200 && r.data.ok) {
        updateRememberStatus({ cls: 'ok', text: '已清除所有免密记录，所有浏览器需重新验证' });
      } else if (r.status !== 401) {
        updateRememberStatus({ cls: 'err', text: (r.data && r.data.message) || '操作失败，请重试' });
      }
    }).catch(function () {
      updateRememberStatus({ cls: 'err', text: '网络异常，请重试' });
    }).then(function () {
      clearRemember.disabled = false;
    });
  });

  /* ================= 锁定 / 失败记录 ================= */

  var recordsList = $('recordsList');
  var unlockAll = $('unlockAll');
  var records = (boot.records || []).slice();

  function renderRecords() {
    recordsList.textContent = '';
    if (!records.length) {
      var empty = document.createElement('div');
      empty.className = 'records-empty';
      empty.textContent = '暂无锁定或失败记录';
      recordsList.appendChild(empty);
      return;
    }
    records.forEach(function (rec) {
      var row = document.createElement('div');
      row.className = 'lock-row';
      var left = document.createElement('div');
      left.className = 'l-left';
      var ipEl = document.createElement('span');
      ipEl.className = 'ip';
      ipEl.textContent = rec.ip;
      left.appendChild(ipEl);
      var scope = document.createElement('span');
      scope.className = 'tag scope';
      scope.textContent = rec.scope === 'gate' ? '首页访问密码' : '按钮密码';
      left.appendChild(scope);
      if (rec.locked) {
        var tag = document.createElement('span');
        tag.className = 'tag locked';
        tag.setAttribute('data-until', String(rec.lockedUntil));
        tag.textContent = '已锁定 · 剩余 ' + fmtRemain(rec.lockedUntil - Date.now());
        left.appendChild(tag);
      } else {
        var tag2 = document.createElement('span');
        tag2.className = 'tag';
        tag2.textContent = '失败 ' + rec.count + ' 次';
        left.appendChild(tag2);
      }
      row.appendChild(left);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini';
      btn.textContent = '解除';
      btn.addEventListener('click', function () { unlockOne(rec.scope, rec.ip, btn); });
      row.appendChild(btn);
      recordsList.appendChild(row);
    });
  }

  function tickRecords() {
    var now = Date.now();
    var changed = false;
    var next = [];
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (r.locked && r.lockedUntil <= now) { changed = true; continue; }
      next.push(r);
    }
    if (changed) {
      records = next;
      renderRecords();
      return;
    }
    var tags = recordsList.querySelectorAll('.tag.locked');
    for (var j = 0; j < tags.length; j++) {
      var until = Number(tags[j].getAttribute('data-until'));
      tags[j].textContent = '已锁定 · 剩余 ' + fmtRemain(until - now);
    }
  }

  function unlockOne(scope, ip, btn) {
    if (btn) btn.disabled = true;
    postJson('/api/admin/records/unlock', { scope: scope, ip: ip }).then(function (r) {
      if (r.status === 200 && r.data.ok) {
        records = r.data.records || [];
        renderRecords();
      } else if (btn) {
        btn.disabled = false;
      }
    }).catch(function () {
      if (btn) btn.disabled = false;
    });
  }

  unlockAll.addEventListener('click', function () {
    if (unlockAll.disabled) return;
    unlockAll.disabled = true;
    postJson('/api/admin/records/unlock', { all: true }).then(function (r) {
      if (r.status === 200 && r.data.ok) {
        records = r.data.records || [];
        renderRecords();
      }
    }).catch(function () {}).then(function () {
      unlockAll.disabled = false;
    });
  });

  setInterval(tickRecords, 1000);

  /* ================= 管理密码 ================= */

  var newAdminPw = $('newAdminPw');
  var changePw = $('changePw');
  var pwStatus = $('pwStatus');

  function setPwStatus(text, cls) {
    pwStatus.className = 'status' + (cls ? ' ' + cls : '');
    pwStatus.textContent = text || '';
  }

  function doChangePw() {
    var pw = newAdminPw.value;
    if (pw.length < 6) { setPwStatus('新管理密码至少 6 位', 'err'); return; }
    if (changePw.disabled) return;
    changePw.disabled = true;
    setPwStatus('正在修改…');
    postJson('/api/admin/password', { password: pw }).then(function (r) {
      if (r.status === 200 && r.data.ok) {
        newAdminPw.value = '';
        setPwStatus('管理密码已修改，其他已登录的浏览器将失效', 'ok');
      } else if (r.status !== 401) {
        setPwStatus((r.data && r.data.message) || '修改失败，请重试', 'err');
      }
    }).catch(function () {
      setPwStatus('网络异常，请重试', 'err');
    }).then(function () {
      changePw.disabled = false;
    });
  }

  changePw.addEventListener('click', doChangePw);
  newAdminPw.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); doChangePw(); }
  });

  /* ================= 配置导出 / 导入 ================= */

  var exportCfg = $('exportCfg');
  var importCfgFile = $('importCfgFile');
  var importCfgName = $('importCfgName');
  var importCfg = $('importCfg');
  var cfgStatus = $('cfgStatus');

  function setCfgStatus(text, cls) {
    cfgStatus.className = 'status' + (cls ? ' ' + cls : '');
    cfgStatus.textContent = text || '';
  }

  exportCfg.addEventListener('click', function () {
    if (exportCfg.disabled) return;
    exportCfg.disabled = true;
    setCfgStatus('正在导出…');
    fetch('/api/admin/config/export', { credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      if (res.status === 401) {
        location.href = '/login';
        return null;
      }
      if (!res.ok) throw new Error('export failed');
      var cd = res.headers.get('Content-Disposition') || '';
      var m = /filename="([^"]+)"/.exec(cd);
      var name = m ? m[1] : 'glassdock-config.json';
      return res.blob().then(function (blob) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        setCfgStatus('已导出配置文件：' + name, 'ok');
      });
    }).catch(function () {
      setCfgStatus('导出失败，请重试', 'err');
    }).then(function () {
      exportCfg.disabled = false;
    });
  });

  importCfgFile.addEventListener('change', function () {
    var f = importCfgFile.files && importCfgFile.files[0];
    importCfgName.textContent = f ? f.name : '未选择文件';
    if (f) setCfgStatus('');
  });

  importCfg.addEventListener('click', function () {
    var f = importCfgFile.files && importCfgFile.files[0];
    if (!f) { setCfgStatus('请先选择配置文件', 'err'); return; }
    if (f.size > 512 * 1024) { setCfgStatus('配置文件过大（最多 512KB）', 'err'); return; }
    if (importCfg.disabled) return;
    importCfg.disabled = true;
    setCfgStatus('正在读取配置文件…');
    var reader = new FileReader();
    reader.onerror = function () {
      setCfgStatus('读取文件失败，请重试', 'err');
      importCfg.disabled = false;
    };
    reader.onload = function () {
      var payload;
      try {
        payload = JSON.parse(String(reader.result || ''));
      } catch (e) {
        setCfgStatus('配置文件不是有效的 JSON', 'err');
        importCfg.disabled = false;
        return;
      }
      setCfgStatus('正在导入…');
      postJson('/api/admin/config/import', payload).then(function (r) {
        if (r.status === 200 && r.data.ok && r.data.data) {
          applyData(r.data.data);
          importCfgFile.value = '';
          importCfgName.textContent = '未选择文件';
          setCfgStatus('配置已导入并生效', 'ok');
        } else if (r.status !== 401) {
          setCfgStatus((r.data && r.data.message) || '导入失败，请检查配置文件', 'err');
        }
      }).catch(function () {
        setCfgStatus('网络异常，导入失败', 'err');
      }).then(function () {
        importCfg.disabled = false;
      });
    };
    reader.readAsText(f);
  });

  /* ================= 保存设置 / 退出 ================= */

  var saveBtn = $('saveBtn');
  var saveStatus = $('saveStatus');
  var logoutBtn = $('logoutBtn');

  function setSaveStatus(text, cls) {
    saveStatus.className = 'save-status' + (cls ? ' ' + cls : '');
    saveStatus.textContent = text || '';
  }

  function collectPayload() {
    readRowsFromDom();
    var count = Number(btnCount.value);
    var rows = state.rows.slice(0, count);
    while (rows.length < count) rows.push({ id: '', name: '', url: '', pin: '' });
    return {
      buttonCount: count,
      buttons: rows.map(function (r) {
        return { id: r.id, name: r.name, url: r.url, pin: r.pin };
      }),
      theme: currentTheme(),
      wallpaper: { mode: wpModeCustom.checked ? 'custom' : 'bing' },
      frost: { blur: Number(blurRange.value), shade: Number(shadeRange.value) },
      access: {
        enabled: accessSwitch.checked,
        maxAttempts: Number(maxAttempts.value),
        lockMinutes: Number(lockMinutes.value),
        remember: rememberSwitch.checked,
        rememberMode: rememberMode.value,
        rememberCustomDays: Number(rememberCustomDays.value),
      },
      gate: { enabled: gateSwitch.checked, pin: gatePin.value },
    };
  }

  function applyData(data) {
    state.rows = rowsFromBoot(data.buttons);
    var count = Number(data.buttonCount) || 1;
    btnCount.value = String(count);
    renderRows(count);
    setTheme(data.theme === 'wood' ? 'wood' : 'glass');
    setWallpaperUI(data.wallpaper || { mode: 'bing', url: '', hasCustom: false, bingDate: '' });
    blurRange.value = String(data.frost && data.frost.blur != null ? data.frost.blur : 12);
    shadeRange.value = String(data.frost && data.frost.shade != null ? data.frost.shade : 20);
    if (blurRange.__upd) blurRange.__upd();
    if (shadeRange.__upd) shadeRange.__upd();
    var acc = data.access || {};
    accessSwitch.checked = acc.enabled !== false;
    maxAttempts.value = String(acc.maxAttempts != null ? acc.maxAttempts : 5);
    lockMinutes.value = String(acc.lockMinutes != null ? acc.lockMinutes : 30);
    rememberSwitch.checked = acc.remember !== false;
    rememberMode.value = acc.rememberMode || 'permanent';
    rememberCustomDays.value = String(acc.rememberCustomDays != null ? acc.rememberCustomDays : 30);
    var g = data.gate || {};
    gateSwitch.checked = !!g.enabled;
    gatePin.value = g.pin || '';
    gatePin.type = 'password';
    gatePinShow.textContent = '显示';
    updateGateUI();
    updateCustomDays();
    records = (data.records || []).slice();
    renderRecords();
  }

  saveBtn.addEventListener('click', function () {
    if (saveBtn.disabled) return;
    var payload = collectPayload();
    saveBtn.disabled = true;
    setSaveStatus('正在保存…');
    postJson('/api/admin/settings', payload).then(function (r) {
      if (r.status === 200 && r.data.ok && r.data.data) {
        applyData(r.data.data);
        setSaveStatus('设置已保存，首页已生效', 'ok');
      } else if (r.status !== 401) {
        setSaveStatus((r.data && r.data.message) || '保存失败，请检查填写内容', 'err');
      }
    }).catch(function () {
      setSaveStatus('网络异常，保存失败', 'err');
    }).then(function () {
      saveBtn.disabled = false;
    });
  });

  logoutBtn.addEventListener('click', function () {
    postJson('/api/admin/logout', {}).catch(function () {}).then(function () {
      location.href = '/login';
    });
  });

  /* ================= 初始化 ================= */
  applyData(boot);
})();
