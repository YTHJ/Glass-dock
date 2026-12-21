'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomHex, newId } = require('./crypto');

const MAX_BUTTONS = 10;

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function blankButton() {
  return { id: newId(), name: '', url: null, pin: null };
}

function defaultSettings() {
  return {
    buttonCount: 4,
    buttons: [blankButton(), blankButton(), blankButton(), blankButton()],
    theme: 'glass',
    wallpaper: { mode: 'bing', custom: null, bing: null, version: 1 },
    frost: { blur: 12, shade: 20 },
    access: {
      enabled: true,
      maxAttempts: 5,
      lockMinutes: 30,
      remember: true,
      rememberMode: 'permanent',
      rememberCustomDays: 30,
      epoch: randomHex(8),
    },
    gate: { enabled: false, pin: null, epoch: randomHex(8) },
  };
}

function isCipher(v) {
  return !!v && typeof v === 'object'
    && typeof v.iv === 'string' && typeof v.tag === 'string' && typeof v.data === 'string';
}

function normalizeRecord(rec, scope, ip) {
  return {
    scope: scope || (rec && rec.scope) || 'pin',
    ip: ip || (rec && rec.ip) || '',
    count: clampInt(rec && rec.count, 0, 100000, 0),
    lockedUntil: Number(rec && rec.lockedUntil) > 0 ? Number(rec.lockedUntil) : 0,
    lastAt: Number(rec && rec.lastAt) > 0 ? Number(rec.lastAt) : Date.now(),
  };
}

function normalizeData(d) {
  const def = defaultSettings();
  const src = d && typeof d === 'object' ? d : {};
  const s = src.settings && typeof src.settings === 'object' ? src.settings : {};
  const admin = src.admin && typeof src.admin === 'object' ? src.admin : {};

  const out = {
    version: 1,
    admin: {
      passwordHash: typeof admin.passwordHash === 'string' ? admin.passwordHash : null,
      updatedAt: typeof admin.updatedAt === 'string' ? admin.updatedAt : null,
    },
    settings: {
      buttonCount: 1,
      buttons: [],
      theme: s.theme === 'wood' ? 'wood' : 'glass',
      wallpaper: {
        mode: s.wallpaper && s.wallpaper.mode === 'custom' ? 'custom' : 'bing',
        custom: s.wallpaper && s.wallpaper.custom && typeof s.wallpaper.custom.file === 'string'
          ? { file: s.wallpaper.custom.file, mime: s.wallpaper.custom.mime || 'image/jpeg' }
          : null,
        bing: s.wallpaper && s.wallpaper.bing && typeof s.wallpaper.bing.file === 'string'
          ? { date: String(s.wallpaper.bing.date || ''), file: s.wallpaper.bing.file }
          : null,
        version: clampInt(s.wallpaper && s.wallpaper.version, 1, 1e9, 1),
      },
      frost: {
        blur: clampInt(s.frost && s.frost.blur, 0, 40, def.frost.blur),
        shade: clampInt(s.frost && s.frost.shade, 0, 80, def.frost.shade),
      },
      access: {
        enabled: s.access && s.access.enabled === false ? false : true,
        maxAttempts: clampInt(s.access && s.access.maxAttempts, 1, 50, 5),
        lockMinutes: clampInt(s.access && s.access.lockMinutes, 1, 1440, 30),
        remember: s.access && s.access.remember === false ? false : true,
        rememberMode: ['7d', '30d', 'permanent', 'custom'].includes(s.access && s.access.rememberMode)
          ? s.access.rememberMode : 'permanent',
        rememberCustomDays: clampInt(s.access && s.access.rememberCustomDays, 1, 3650, 30),
        epoch: typeof (s.access && s.access.epoch) === 'string' && s.access.epoch
          ? s.access.epoch : randomHex(8),
      },
      gate: {
        enabled: !!(s.gate && s.gate.enabled),
        pin: isCipher(s.gate && s.gate.pin) ? s.gate.pin : null,
        epoch: typeof (s.gate && s.gate.epoch) === 'string' && s.gate.epoch ? s.gate.epoch : randomHex(8),
      },
    },
    runtime: {
      records: {},
      adminLogin: {},
    },
  };

  const rawButtons = Array.isArray(s.buttons) ? s.buttons.slice(0, MAX_BUTTONS) : [];
  const buttons = [];
  for (const b of rawButtons) {
    if (!b || typeof b !== 'object') continue;
    buttons.push({
      id: typeof b.id === 'string' && /^b_[0-9a-f]{8}$/.test(b.id) ? b.id : newId(),
      name: typeof b.name === 'string' ? b.name.slice(0, 64) : '',
      url: isCipher(b.url) ? b.url : null,
      pin: isCipher(b.pin) ? b.pin : null,
    });
  }
  const count = clampInt(s.buttonCount, 1, MAX_BUTTONS, Math.max(1, buttons.length || 4));
  while (buttons.length < count) buttons.push(blankButton());
  out.settings.buttonCount = count;
  out.settings.buttons = buttons.slice(0, count);

  const rt = src.runtime && typeof src.runtime === 'object' ? src.runtime : {};
  if (rt.records && typeof rt.records === 'object') {
    for (const [key, rec] of Object.entries(rt.records)) {
      if (!rec || typeof rec !== 'object') continue;
      const scope = rec.scope === 'gate' ? 'gate' : 'pin';
      const ip = typeof rec.ip === 'string' && rec.ip ? rec.ip : '';
      if (!ip) continue;
      out.runtime.records[scope + '|' + ip] = normalizeRecord(rec, scope, ip);
    }
  }
  if (rt.adminLogin && typeof rt.adminLogin === 'object') {
    for (const [ip, rec] of Object.entries(rt.adminLogin)) {
      if (!rec || typeof rec !== 'object' || !ip) continue;
      out.runtime.adminLogin[ip] = {
        count: clampInt(rec.count, 0, 100000, 0),
        lockedUntil: Number(rec.lockedUntil) > 0 ? Number(rec.lockedUntil) : 0,
        lastAt: Number(rec.lastAt) > 0 ? Number(rec.lastAt) : Date.now(),
      };
    }
  }
  return out;
}

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'data.json');
    this.data = null;
    this._timer = null;
    this._dirty = false;
    this._writing = false;
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    let raw = null;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (raw) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        throw new Error(`data.json 解析失败，请检查或从备份恢复：${e.message}`);
      }
      this.data = normalizeData(parsed);
    } else {
      this.data = normalizeData(null);
    }
    return this.data;
  }

  /** 立即原子写入 data.json（配置变更时调用） */
  saveNow() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._dirty = false;
    if (!this.data) return;
    if (this._writing) {
      this._dirty = true;
      return;
    }
    this._writing = true;
    const tmp = `${this.file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] 写入 data.json 失败：', err.message);
      try { fs.unlinkSync(tmp); } catch {}
    } finally {
      this._writing = false;
    }
    if (this._dirty) {
      this._dirty = false;
      this.saveNow();
    }
  }

  /** 延迟合并写入（登录失败记录等高频小更新） */
  scheduleSave(delay = 800) {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.saveNow();
    }, delay);
    if (this._timer.unref) this._timer.unref();
  }

  flush() {
    if (this._dirty || this._timer) this.saveNow();
  }
}

module.exports = { Store, defaultSettings, normalizeData, blankButton, MAX_BUTTONS, clampInt };
