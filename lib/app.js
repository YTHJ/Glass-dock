'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {
  encryptText, decryptText, hashPassword, verifyPassword, safeEqualStr,
  signPayload, verifySigned, fingerprint, randomHex, newId,
} = require('./crypto');
const {
  setBaseHeaders, parseCookies, serializeCookie, clientIp, isSecureRequest,
  readBody, readJson, sendJson, sendHtml, sendText, sendRedirect, sameOriginPost,
} = require('./net');
const { MAX_BUTTONS } = require('./store');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const ASSET_DIR = path.join(PUBLIC_DIR, 'assets');

const ASSET_NAMES = [
  'home.css', 'admin.css', 'auth.css',
  'home.js', 'admin.js', 'auth.js',
  'btn-glass.webp', 'wood.webp', 'logo.webp', 'apple-touch-icon.png', 'favicon.ico',
  'wallpaper-demo.jpg',
];

const MIME_BY_EXT = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const ADMIN_COOKIE_DAYS = 7;
const ADMIN_MAX_FAILS = 10;
const ADMIN_LOCK_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 20 * 1000;
const PERMANENT_MAX_AGE = 400 * 24 * 3600; // 浏览器上限 400 天
const GATE_COOKIE_MAX_AGE = PERMANENT_MAX_AGE;
const MAX_WALLPAPER_BYTES = 15 * 1024 * 1024;
const BUTTON_ID_RE = /^b_[0-9a-f]{8}$/;

const LOCK_SVG =
  '<span class="lock" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span>';
const LOCK_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function bootJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderTemplate(tpl, vars) {
  let out = tpl;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split('{{' + k + '}}').join(v == null ? '' : String(v));
  }
  return out;
}

function fmtRemain(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function hashShort(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
}

function loadAssets() {
  const raw = new Map();
  for (const name of ASSET_NAMES) {
    let buf;
    try {
      buf = fs.readFileSync(path.join(ASSET_DIR, name));
    } catch {
      console.warn(`[assets] 缺少静态文件 public/assets/${name}`);
      continue;
    }
    raw.set(name, { buf, type: MIME_BY_EXT[path.extname(name)] || 'application/octet-stream' });
  }
  const firstVer = {};
  for (const [name, a] of raw) firstVer[name] = hashShort(a.buf);

  const assets = new Map();
  const versions = {};
  for (const [name, a] of raw) {
    let buf = a.buf;
    if (name.endsWith('.css')) {
      const text = buf.toString('utf8').replace(/\{\{A:([A-Za-z0-9._-]+)\}\}/g, (m, ref) => {
        if (!raw.has(ref)) return m;
        return `/assets/${ref}?v=${firstVer[ref]}`;
      });
      buf = Buffer.from(text, 'utf8');
    }
    const ver = hashShort(buf);
    versions[name] = ver;
    const etag = '"' + crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20) + '"';
    let gz = null;
    let br = null;
    if (/\.(css|js)$/.test(name) && buf.length > 1024) {
      gz = zlib.gzipSync(buf, { level: 9 });
      br = zlib.brotliCompressSync(buf, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
        },
      });
    }
    assets.set(name, { buf, type: a.type, etag, gz, br });
  }
  return { assets, versions };
}

function loadTemplates() {
  const t = {};
  for (const name of ['index', 'setup', 'login', 'admin']) {
    t[name] = fs.readFileSync(path.join(PUBLIC_DIR, name + '.html'), 'utf8');
  }
  return t;
}

function toIntStrict(v, min, max) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function createApp({ dataDir, store, keys, wallpaper, trustProxy, tokenTtlMs, logger = console }) {
  const { assets, versions } = loadAssets();
  const templates = loadTemplates();
  const TOKEN_TTL = Number.isFinite(tokenTtlMs) && tokenTtlMs > 0 ? tokenTtlMs : TOKEN_TTL_MS;

  const S = () => store.data.settings;
  const R = () => store.data.runtime;

  const tokens = new Map();

  /* ---------------- 管理员会话 ---------------- */

  function adminFingerprint() {
    return fingerprint(keys.macKey, 'admin', store.data.admin.passwordHash || '');
  }

  function issueAdminCookie(req, res) {
    const maxAge = ADMIN_COOKIE_DAYS * 24 * 3600;
    const token = signPayload(
      { t: 'a', exp: Date.now() + maxAge * 1000, v: adminFingerprint() },
      keys.macKey,
    );
    res.setHeader('Set-Cookie', serializeCookie('gd_admin', token, {
      maxAge,
      secure: isSecureRequest(req, trustProxy),
    }));
  }

  function clearAdminCookie(req, res) {
    res.setHeader('Set-Cookie', serializeCookie('gd_admin', '', {
      maxAge: 0,
      secure: isSecureRequest(req, trustProxy),
    }));
  }

  function isAdmin(req) {
    const raw = parseCookies(req).gd_admin;
    if (!raw) return false;
    const p = verifySigned(raw, keys.macKey);
    if (!p || p.t !== 'a' || !(Number(p.exp) > Date.now())) return false;
    return typeof p.v === 'string' && safeEqualStr(p.v, adminFingerprint());
  }

  /* ---------------- 记住验证 / 首页访问密码 ---------------- */

  function rememberFp(btn) {
    return fingerprint(keys.macKey, 'pin:' + btn.id + ':' + S().access.epoch, JSON.stringify(btn.pin));
  }

  function rememberMaxAge(access) {
    const day = 24 * 3600 * 1000;
    switch (access.rememberMode) {
      case '7d': return { ms: 7 * day, maxAge: 7 * 24 * 3600 };
      case '30d': return { ms: 30 * day, maxAge: 30 * 24 * 3600 };
      case 'custom': {
        const d = Math.min(3650, Math.max(1, Math.round(Number(access.rememberCustomDays) || 30)));
        return { ms: d * day, maxAge: d * 24 * 3600 };
      }
      default: return { ms: null, maxAge: PERMANENT_MAX_AGE };
    }
  }

  function isRemembered(req, btn) {
    const a = S().access;
    if (!a.enabled || !a.remember || !btn || !btn.pin || !btn.url) return false;
    const raw = parseCookies(req)['gd_r_' + btn.id];
    if (!raw) return false;
    const p = verifySigned(raw, keys.macKey);
    if (!p || p.t !== 'r' || p.b !== btn.id) return false;
    if (p.e != null && !(Number(p.e) > Date.now())) return false;
    return typeof p.k === 'string' && safeEqualStr(p.k, rememberFp(btn));
  }

  function gateFp() {
    const g = S().gate;
    return fingerprint(keys.macKey, 'gate:' + g.epoch, JSON.stringify(g.pin));
  }

  function isGateOk(req) {
    const g = S().gate;
    if (!g.enabled) return true;
    if (!g.pin) return true;
    const raw = parseCookies(req).gd_gate;
    if (!raw) return false;
    const p = verifySigned(raw, keys.macKey);
    if (!p || p.t !== 'g') return false;
    return typeof p.k === 'string' && safeEqualStr(p.k, gateFp());
  }

  /* ---------------- 失败 / 锁定记录（按 IP 全局累计） ---------------- */

  function recKey(scope, ip) {
    return scope + '|' + ip;
  }

  function getRecord(scope, ip) {
    const key = recKey(scope, ip);
    const rec = R().records[key];
    if (!rec) return null;
    if (rec.lockedUntil && rec.lockedUntil <= Date.now()) {
      delete R().records[key];
      store.scheduleSave();
      return null;
    }
    return rec;
  }

  function registerFailure(scope, ip) {
    const a = S().access;
    const now = Date.now();
    const key = recKey(scope, ip);
    let rec = R().records[key];
    if (rec && rec.lockedUntil && rec.lockedUntil <= now) {
      delete R().records[key];
      rec = null;
    }
    if (!rec) {
      rec = R().records[key] = { scope, ip, count: 0, lockedUntil: 0, lastAt: now };
    }
    rec.scope = scope;
    rec.ip = ip;
    rec.count += 1;
    rec.lastAt = now;
    const max = a.maxAttempts;
    const mins = a.lockMinutes;
    if (rec.count >= max) {
      rec.lockedUntil = now + mins * 60000;
      store.scheduleSave();
      return { locked: true, lockedUntil: rec.lockedUntil, maxAttempts: max, lockMinutes: mins };
    }
    store.scheduleSave();
    return { locked: false, remaining: max - rec.count, maxAttempts: max, lockMinutes: mins };
  }

  function clearFailure(scope, ip) {
    delete R().records[recKey(scope, ip)];
    store.scheduleSave();
  }

  function adminLockUntil(ip) {
    const rec = R().adminLogin[ip];
    if (!rec) return 0;
    if (rec.lockedUntil && rec.lockedUntil <= Date.now()) {
      delete R().adminLogin[ip];
      store.scheduleSave();
      return 0;
    }
    return rec.lockedUntil > Date.now() ? rec.lockedUntil : 0;
  }

  /* ---------------- 一次性跳转令牌 ---------------- */

  function issueToken(bid, ip) {
    const now = Date.now();
    for (const [k, v] of tokens) {
      if (v.exp <= now) tokens.delete(k);
    }
    while (tokens.size > 5000) {
      const first = tokens.keys().next().value;
      tokens.delete(first);
    }
    const t = randomHex(24);
    tokens.set(t, { bid, ip, exp: now + TOKEN_TTL });
    return t;
  }

  function consumeToken(t, bid, ip) {
    if (typeof t !== 'string' || !t) return false;
    const tok = tokens.get(t);
    if (!tok) return false;
    if (tok.exp <= Date.now()) {
      tokens.delete(t);
      return false;
    }
    if (tok.bid !== bid || tok.ip !== ip) return false;
    tokens.delete(t);
    return true;
  }

  /* ---------------- 业务辅助 ---------------- */

  function findButton(id) {
    if (typeof id !== 'string' || !BUTTON_ID_RE.test(id)) return null;
    return S().buttons.find((b) => b.id === id) || null;
  }

  function buttonUrl(btn) {
    if (!btn || !btn.name || !btn.url) return null;
    const raw = decryptText(btn.url, keys.encKey);
    if (!raw) return null;
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch { /* ignore */ }
    return null;
  }

  function recordsList() {
    const now = Date.now();
    const out = [];
    let pruned = false;
    for (const [key, rec] of Object.entries(R().records)) {
      if (rec.lockedUntil && rec.lockedUntil <= now) {
        delete R().records[key];
        pruned = true;
        continue;
      }
      if (!rec.count && !rec.lockedUntil) continue;
      const locked = rec.lockedUntil > now;
      out.push({
        scope: rec.scope,
        ip: rec.ip,
        count: rec.count,
        locked,
        lockedUntil: locked ? rec.lockedUntil : 0,
        lastAt: rec.lastAt || 0,
      });
    }
    if (pruned) store.scheduleSave();
    out.sort((a, b) => (Number(b.locked) - Number(a.locked)) || (b.lastAt - a.lastAt));
    return out;
  }

  function wallpaperInfo() {
    const s = S();
    const cur = wallpaper.current();
    return {
      mode: s.wallpaper.mode,
      url: cur ? `/wallpaper?v=${cur.version}` : '',
      hasCustom: !!(s.wallpaper.custom && s.wallpaper.custom.file),
      bingDate: s.wallpaper.bing ? String(s.wallpaper.bing.date || '') : '',
      version: s.wallpaper.version,
    };
  }

  function adminPayload() {
    const s = S();
    return {
      buttons: s.buttons.map((b) => ({
        id: b.id,
        name: b.name,
        url: b.url ? (decryptText(b.url, keys.encKey) || '') : '',
        pin: b.pin ? (decryptText(b.pin, keys.encKey) || '') : '',
      })),
      buttonCount: s.buttonCount,
      theme: s.theme,
      wallpaper: wallpaperInfo(),
      frost: { blur: s.frost.blur, shade: s.frost.shade },
      access: {
        enabled: s.access.enabled,
        maxAttempts: s.access.maxAttempts,
        lockMinutes: s.access.lockMinutes,
        remember: s.access.remember,
        rememberMode: s.access.rememberMode,
        rememberCustomDays: s.access.rememberCustomDays,
      },
      gate: {
        enabled: s.gate.enabled,
        pin: s.gate.pin ? (decryptText(s.gate.pin, keys.encKey) || '') : '',
      },
      records: recordsList(),
    };
  }

  function exportConfigPayload() {
    const s = S();
    return {
      app: 'glassdock',
      type: 'config',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: {
        buttonCount: s.buttonCount,
        buttons: s.buttons.map((b) => ({
          id: b.id,
          name: b.name,
          url: b.url ? (decryptText(b.url, keys.encKey) || '') : '',
          pin: b.pin ? (decryptText(b.pin, keys.encKey) || '') : '',
        })),
        theme: s.theme,
        frost: { blur: s.frost.blur, shade: s.frost.shade },
        access: {
          enabled: s.access.enabled,
          maxAttempts: s.access.maxAttempts,
          lockMinutes: s.access.lockMinutes,
          remember: s.access.remember,
          rememberMode: s.access.rememberMode,
          rememberCustomDays: s.access.rememberCustomDays,
        },
        gate: {
          enabled: s.gate.enabled,
          pin: s.gate.pin ? (decryptText(s.gate.pin, keys.encKey) || '') : '',
        },
      },
    };
  }

  function exportConfigFilename() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `glassdock-config-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`;
  }

  function publicState() {
    const s = S();
    const cur = wallpaper.current();
    return {
      initialized: !!store.data.admin.passwordHash,
      theme: s.theme,
      frost: { blur: s.frost.blur, shade: s.frost.shade },
      wallpaper: { version: s.wallpaper.version, available: !!cur },
      access: {
        enabled: s.access.enabled,
        maxAttempts: s.access.maxAttempts,
        lockMinutes: s.access.lockMinutes,
        remember: s.access.remember,
      },
      gate: { enabled: s.gate.enabled },
    };
  }

  /* ---------------- 页面渲染 ---------------- */

  function baseVars() {
    return {
      V_ICO: versions['favicon.ico'] || '1',
      V_TOUCH: versions['apple-touch-icon.png'] || '1',
      V_LOGO: versions['logo.webp'] || '1',
    };
  }

  function bgInlineCss(cur) {
    const s = S();
    let css = `:root{--wp-blur:${s.frost.blur}px;--shade:${(s.frost.shade / 100).toFixed(2)}}`;
    if (cur) css += `#bg{background-image:url("/wallpaper?v=${cur.version}")}`;
    return css;
  }

  function gateBlocksHtml() {
    return `<div class="gate show" id="gate">
  <div class="gcard" role="dialog" aria-modal="true">
    <img class="glogo" src="/assets/logo.webp?v=${versions['logo.webp'] || '1'}" alt="GlassDock" width="58" height="58">
    <div class="gtitle">GlassDock</div>
    <div class="gsub" id="gSub">请输入 4 位访问密码</div>
    <div class="pin-boxes" id="gPinBoxes"></div>
    <input class="pin-input" id="gPinInput" type="text" inputmode="numeric" maxlength="4" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="4 位访问密码">
    <div class="m-err" id="gErr"></div>
    <div class="m-tip" id="gTip">输入 4 位数字后自动验证，验证通过后显示按钮</div>
  </div>
</div>`;
  }

  function modalBlocksHtml() {
    return `<div class="modal" id="modal">
  <div class="mcard" role="dialog" aria-modal="true" aria-labelledby="mTitle">
    <div class="m-icon" aria-hidden="true">${LOCK_ICON_SVG}</div>
    <div class="m-title" id="mTitle"></div>
    <div class="m-sub" id="mSub">请输入 4 位访问密码</div>
    <div class="pin-boxes" id="pinBoxes"></div>
    <input class="pin-input" id="pinInput" type="text" inputmode="numeric" maxlength="4" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="4 位访问密码">
    <div class="m-err" id="mErr"></div>
    <div class="m-tip" id="mTip">输入 4 位数字后自动验证，输对立即跳转</div>
    <button class="m-cancel" id="mCancel" type="button">取消</button>
  </div>
</div>`;
  }

  function renderHome(req, res) {
    if (!store.data.admin.passwordHash) {
      return sendRedirect(req, res, '/setup', 302);
    }
    const s = S();
    const cur = wallpaper.current();
    const themeClass = s.theme === 'wood' ? 'theme-wood' : 'theme-glass';
    const nonce = randomHex(16);
    const gateActive = !!(s.gate.enabled && s.gate.pin);
    const gateOk = !gateActive || isGateOk(req);

    let blocks;
    let bodyClass = themeClass;
    let boot;

    if (gateActive && !gateOk) {
      bodyClass += ' gate-mode';
      const ip = clientIp(req, trustProxy);
      const rec = getRecord('gate', ip);
      const lockedUntil = rec && rec.lockedUntil > Date.now() ? rec.lockedUntil : 0;
      if (lockedUntil) {
        const remain = fmtRemain(lockedUntil - Date.now());
        blocks = `<div class="gate show" id="gate">
  <div class="gcard" role="dialog" aria-modal="true">
    <img class="glogo" src="/assets/logo.webp?v=${versions['logo.webp'] || '1'}" alt="GlassDock" width="58" height="58">
    <div class="gtitle">GlassDock</div>
    <div class="gsub" id="gSub">暂时无法访问，请稍后再试</div>
    <div class="pin-boxes" id="gPinBoxes"></div>
    <input class="pin-input" id="gPinInput" type="text" inputmode="numeric" maxlength="4" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="4 位访问密码" disabled>
    <div class="m-err show" id="gErr">尝试次数过多，已锁定 · 剩余 ${remain}</div>
    <div class="m-tip" id="gTip">锁定期内即使输入正确密码也无法进入</div>
  </div>
</div>`;
      } else {
        blocks = gateBlocksHtml();
      }
      boot = {
        gate: { enabled: true, lockedUntil },
        access: { enabled: s.access.enabled, maxAttempts: s.access.maxAttempts, lockMinutes: s.access.lockMinutes },
      };
    } else {
      const parts = [];
      const visible = [];
      for (const b of s.buttons) {
        const url = buttonUrl(b);
        if (!url) continue;
        visible.push({ b, url });
      }
      if (visible.length) {
        const items = visible.map(({ b }) => {
          const hasPin = !!b.pin;
          const remembered = hasPin && isRemembered(req, b);
          return `<button class="btn" type="button" data-id="${b.id}" data-pin="${hasPin ? '1' : '0'}" data-remembered="${remembered ? '1' : '0'}"><span class="cap"><span class="lbl">${escHtml(b.name)}</span></span>${hasPin ? LOCK_SVG : ''}</button>`;
        }).join('\n      ');
        parts.push(`<main>
  <div class="grid">
      ${items}
  </div>
</main>`);
      } else {
        parts.push('<main><div class="empty">暂无可用的快捷按钮<br><span>请先在管理设置页添加按钮并保存</span></div></main>');
      }
      parts.push(modalBlocksHtml());
      blocks = parts.join('\n');
      boot = {
        gate: { enabled: false, lockedUntil: 0 },
        access: { enabled: s.access.enabled, maxAttempts: s.access.maxAttempts, lockMinutes: s.access.lockMinutes },
      };
    }

    const html = renderTemplate(templates.index, {
      ...baseVars(),
      V_CSS: versions['home.css'],
      V_JS: versions['home.js'],
      NONCE: nonce,
      INLINE_CSS: bgInlineCss(cur),
      PRELOAD: cur ? `<link rel="preload" as="image" href="/wallpaper?v=${cur.version}">` : '',
      BODY_CLASS: bodyClass,
      BG_CLASS: cur ? '' : 'fallback',
      BLOCKS: blocks,
      BOOT_JSON: bootJson(boot),
    });
    return sendHtml(req, res, 200, html, { nonce, noStore: true });
  }

  function renderAdmin(req, res) {
    const html = renderTemplate(templates.admin, {
      ...baseVars(),
      V_CSS: versions['admin.css'],
      V_JS: versions['admin.js'],
      BOOT_JSON: bootJson(adminPayload()),
    });
    return sendHtml(req, res, 200, html, { nonce: null, noStore: true });
  }

  function renderSetup(req, res) {
    const cur = wallpaper.current();
    const nonce = randomHex(16);
    const html = renderTemplate(templates.setup, {
      ...baseVars(),
      V_CSS: versions['auth.css'],
      V_JS: versions['auth.js'],
      NONCE: nonce,
      INLINE_CSS: bgInlineCss(cur),
      BG_CLASS: cur ? '' : 'fallback',
    });
    return sendHtml(req, res, 200, html, { nonce, noStore: true });
  }

  function renderLogin(req, res) {
    const ip = clientIp(req, trustProxy);
    const boot = { lockedUntil: adminLockUntil(ip) };
    const html = renderTemplate(templates.login, {
      ...baseVars(),
      V_CSS: versions['auth.css'],
      V_JS: versions['auth.js'],
      BOOT_JSON: bootJson(boot),
    });
    return sendHtml(req, res, 200, html, { nonce: null, noStore: true });
  }

  /* ---------------- 静态资产 / 壁纸 ---------------- */

  function handleAsset(req, res, name, query) {
    const a = assets.get(name);
    if (!a) return sendText(req, res, 404, 'Not Found');
    const immutable = query.get('v') === versions[name];
    const cacheControl = immutable ? 'public, max-age=31536000, immutable' : 'no-cache';
    const base = {
      'Content-Type': a.type,
      'Cache-Control': cacheControl,
      ETag: a.etag,
      Vary: 'Accept-Encoding',
    };
    const inm = String(req.headers['if-none-match'] || '');
    if (inm && inm.split(',').map((s) => s.trim()).includes(a.etag)) {
      setBaseHeaders(res);
      res.writeHead(304, { ETag: a.etag, 'Cache-Control': cacheControl, Vary: 'Accept-Encoding' });
      res.end();
      return;
    }
    let body = a.buf;
    const ae = String(req.headers['accept-encoding'] || '');
    if (/\bbr\b/.test(ae) && a.br) {
      body = a.br;
      base['Content-Encoding'] = 'br';
    } else if (/\bgzip\b/.test(ae) && a.gz) {
      body = a.gz;
      base['Content-Encoding'] = 'gzip';
    }
    base['Content-Length'] = body.length;
    setBaseHeaders(res);
    res.writeHead(200, base);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  }

  const wpCache = { file: '', mtimeMs: 0, size: 0, buf: null };

  function handleWallpaper(req, res, query) {
    const cur = wallpaper.current();
    if (!cur) return sendText(req, res, 404, 'Not Found');
    let st;
    try {
      st = fs.statSync(cur.file);
    } catch {
      return sendText(req, res, 404, 'Not Found');
    }
    if (!wpCache.buf || wpCache.file !== cur.file || wpCache.mtimeMs !== st.mtimeMs || wpCache.size !== st.size) {
      wpCache.file = cur.file;
      wpCache.mtimeMs = st.mtimeMs;
      wpCache.size = st.size;
      wpCache.buf = fs.readFileSync(cur.file);
    }
    const etag = `"wp-${cur.version}-${st.size}-${Math.round(st.mtimeMs)}"`;
    const cacheControl = query.get('v') === String(cur.version)
      ? 'private, max-age=31536000, immutable'
      : 'no-cache';
    if (String(req.headers['if-none-match'] || '') === etag) {
      setBaseHeaders(res);
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      res.end();
      return;
    }
    setBaseHeaders(res);
    res.writeHead(200, {
      'Content-Type': cur.mime,
      'Content-Length': wpCache.buf.length,
      'Cache-Control': cacheControl,
      ETag: etag,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(wpCache.buf);
  }

  /* ---------------- 跳转 ---------------- */

  function handleGo(req, res, id, query) {
    const btn = findButton(id);
    const url = btn ? buttonUrl(btn) : null;
    if (!url) return sendText(req, res, 403, '该按钮不可用');
    if (!isGateOk(req)) return sendText(req, res, 403, '请先验证首页访问密码');
    const a = S().access;
    if (btn.pin && a.enabled) {
      const remembered = isRemembered(req, btn);
      if (!remembered) {
        const ip = clientIp(req, trustProxy);
        if (!consumeToken(query.get('t'), btn.id, ip)) {
          return sendText(req, res, 403, '需要先验证密码');
        }
      }
    }
    return sendRedirect(req, res, url, 302, {
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'Cache-Control': 'no-store',
    });
  }

  /* ---------------- JSON 读取辅助 ---------------- */

  async function getJson(req, res, limit = 64 * 1024) {
    try {
      return await readJson(req, limit);
    } catch (err) {
      if (err.code === 'UNSUPPORTED_MEDIA_TYPE') {
        sendJson(req, res, 415, { error: 'UNSUPPORTED_MEDIA_TYPE', message: '请求格式不正确' });
      } else if (err.code === 'BODY_TOO_LARGE') {
        sendJson(req, res, 413, { error: 'TOO_LARGE', message: '请求内容过大' });
      } else {
        sendJson(req, res, 400, { error: 'BAD_JSON', message: '请求格式不正确' });
      }
      return null;
    }
  }

  function unauthorized(req, res) {
    return sendJson(req, res, 401, { error: 'UNAUTHORIZED', message: '请先登录管理设置' });
  }

  /* ---------------- API：管理端 ---------------- */

  async function apiSetup(req, res) {
    const body = await getJson(req, res, 8 * 1024);
    if (!body) return;
    if (store.data.admin.passwordHash) {
      return sendJson(req, res, 403, { error: 'ALREADY_INITIALIZED', message: '已完成首次设置，请直接登录' });
    }
    const pw = typeof body.password === 'string' ? body.password : '';
    if (pw.length < 6) return sendJson(req, res, 400, { error: 'VALIDATION', message: '管理密码至少 6 位' });
    if (pw.length > 128) return sendJson(req, res, 400, { error: 'VALIDATION', message: '管理密码最长 128 位' });
    store.data.admin.passwordHash = hashPassword(pw);
    store.data.admin.updatedAt = new Date().toISOString();
    store.saveNow();
    issueAdminCookie(req, res);
    return sendJson(req, res, 200, { ok: true });
  }

  async function apiLogin(req, res) {
    if (!store.data.admin.passwordHash) {
      return sendJson(req, res, 403, { error: 'NOT_INITIALIZED', message: '请先完成首次设置' });
    }
    const body = await getJson(req, res, 8 * 1024);
    if (!body) return;
    const ip = clientIp(req, trustProxy);
    const lockedUntil = adminLockUntil(ip);
    if (lockedUntil) {
      return sendJson(req, res, 423, { error: 'LOCKED', lockedUntil, lockMinutes: 10, message: '错误次数过多，请稍后再试' });
    }
    const pw = typeof body.password === 'string' ? body.password : '';
    const ok = pw.length > 0 && pw.length <= 128 && verifyPassword(pw, store.data.admin.passwordHash);
    if (!ok) {
      let rec = R().adminLogin[ip];
      if (!rec || (rec.lockedUntil && rec.lockedUntil <= Date.now())) {
        rec = R().adminLogin[ip] = { count: 0, lockedUntil: 0, lastAt: Date.now() };
      }
      rec.count += 1;
      rec.lastAt = Date.now();
      if (rec.count >= ADMIN_MAX_FAILS) {
        rec.lockedUntil = Date.now() + ADMIN_LOCK_MS;
        store.scheduleSave();
        return sendJson(req, res, 423, { error: 'LOCKED', lockedUntil: rec.lockedUntil, lockMinutes: 10, message: '错误次数过多，请稍后再试' });
      }
      store.scheduleSave();
      return sendJson(req, res, 401, { error: 'WRONG', remaining: ADMIN_MAX_FAILS - rec.count, message: '密码错误' });
    }
    delete R().adminLogin[ip];
    store.scheduleSave();
    issueAdminCookie(req, res);
    return sendJson(req, res, 200, { ok: true });
  }

  async function apiChangePassword(req, res) {
    const body = await getJson(req, res, 8 * 1024);
    if (!body) return;
    const pw = typeof body.password === 'string' ? body.password : '';
    if (pw.length < 6) return sendJson(req, res, 400, { error: 'VALIDATION', message: '新管理密码至少 6 位' });
    if (pw.length > 128) return sendJson(req, res, 400, { error: 'VALIDATION', message: '新管理密码最长 128 位' });
    store.data.admin.passwordHash = hashPassword(pw);
    store.data.admin.updatedAt = new Date().toISOString();
    store.saveNow();
    issueAdminCookie(req, res);
    return sendJson(req, res, 200, { ok: true });
  }

  async function apiSaveSettings(req, res) {
    const body = await getJson(req, res, 256 * 1024);
    if (!body) return;
    const err = (message) => sendJson(req, res, 400, { error: 'VALIDATION', message });
    const cur = S();

    const count = toIntStrict(body.buttonCount, 1, MAX_BUTTONS);
    if (count == null) return err('按钮数量需为 1–10 的整数');
    if (!Array.isArray(body.buttons) || body.buttons.length !== count) return err('按钮数据与数量不匹配');

    const oldById = new Map(cur.buttons.map((b) => [b.id, b]));
    const usedIds = new Set();
    const newButtons = [];

    for (let i = 0; i < count; i++) {
      const raw = body.buttons[i];
      const label = `第 ${i + 1} 个按钮`;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return err(`${label}数据格式错误`);
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      const urlRaw = typeof raw.url === 'string' ? raw.url.trim() : '';
      const pinRaw = raw.pin == null ? '' : String(raw.pin).trim();
      if (Array.from(name).length > 24) return err(`${label}名称不能超过 24 个字符`);

      const pickId = () => {
        let id = typeof raw.id === 'string' && BUTTON_ID_RE.test(raw.id) && !usedIds.has(raw.id) ? raw.id : newId();
        while (usedIds.has(id)) id = newId();
        usedIds.add(id);
        return id;
      };

      if (!name && !urlRaw) {
        if (pinRaw) return err(`${label}设置了密码，请同时填写名称和链接`);
        newButtons.push({ id: pickId(), name: '', url: null, pin: null });
        continue;
      }
      if (!name) return err(`${label}填写了链接但缺少名称`);
      if (!urlRaw) return err(`${label}填写了名称但缺少链接`);
      if (urlRaw.length > 2048) return err(`${label}链接过长（最多 2048 个字符）`);
      let u;
      try {
        u = new URL(urlRaw);
      } catch {
        return err(`${label}链接格式不正确`);
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return err(`${label}仅支持 http:// 或 https:// 链接`);
      if (!u.hostname) return err(`${label}链接格式不正确`);

      let pin = null;
      if (pinRaw) {
        if (!/^\d{4}$/.test(pinRaw)) return err(`${label}密码需为 4 位数字（或留空表示不设置）`);
        pin = pinRaw;
      }
      const id = pickId();
      const old = oldById.get(id) || null;
      let urlCipher;
      if (old && old.url && decryptText(old.url, keys.encKey) === u.href) urlCipher = old.url;
      else urlCipher = encryptText(u.href, keys.encKey);
      let pinCipher = null;
      if (pin) {
        if (old && old.pin && decryptText(old.pin, keys.encKey) === pin) pinCipher = old.pin;
        else pinCipher = encryptText(pin, keys.encKey);
      }
      newButtons.push({ id, name, url: urlCipher, pin: pinCipher });
    }

    if (body.theme !== 'glass' && body.theme !== 'wood') return err('按钮风格无效');

    const wpm = body.wallpaper && body.wallpaper.mode;
    if (wpm !== 'bing' && wpm !== 'custom') return err('壁纸模式无效');
    if (wpm === 'custom' && !(cur.wallpaper.custom && cur.wallpaper.custom.file)) {
      return err('请先上传自定义壁纸，再选择「自定义图片」');
    }

    const blur = toIntStrict(body.frost && body.frost.blur, 0, 40);
    const shade = toIntStrict(body.frost && body.frost.shade, 0, 80);
    if (blur == null) return err('模糊强度需为 0–40 的整数');
    if (shade == null) return err('遮罩浓度需为 0–80 的整数');

    const acc = body.access && typeof body.access === 'object' ? body.access : {};
    if (typeof acc.enabled !== 'boolean') return err('访问密码开关参数无效');
    if (typeof acc.remember !== 'boolean') return err('记住验证开关参数无效');
    const maxAttempts = toIntStrict(acc.maxAttempts, 1, 50);
    const lockMinutes = toIntStrict(acc.lockMinutes, 1, 1440);
    const rememberCustomDays = toIntStrict(acc.rememberCustomDays, 1, 3650);
    if (maxAttempts == null) return err('错误次数上限需为 1–50 的整数');
    if (lockMinutes == null) return err('锁定时长需为 1–1440 分钟的整数');
    if (!['7d', '30d', 'permanent', 'custom'].includes(acc.rememberMode)) return err('免密有效期选项无效');
    if (rememberCustomDays == null) return err('自定义天数需为 1–3650 的整数');

    const g = body.gate && typeof body.gate === 'object' ? body.gate : {};
    if (typeof g.enabled !== 'boolean') return err('首页访问密码开关参数无效');
    const gateEnabled = g.enabled;
    const gatePinRaw = g.pin == null ? '' : String(g.pin).trim();
    if (gateEnabled && !/^\d{4}$/.test(gatePinRaw)) return err('开启首页访问密码时，请设置 4 位数字密码');
    if (gatePinRaw && !/^\d{4}$/.test(gatePinRaw)) return err('首页访问密码需为 4 位数字');

    // 计算新的 epoch / 密文（全部校验通过后才提交）
    let accessEpoch = cur.access.epoch;
    if ((cur.access.enabled && !acc.enabled) || (cur.access.remember && !acc.remember)) {
      accessEpoch = randomHex(8);
    }

    const oldGatePin = cur.gate.pin ? (decryptText(cur.gate.pin, keys.encKey) || '') : '';
    let gateEpoch = cur.gate.epoch;
    let gatePinCipher = cur.gate.pin;
    if (gatePinRaw && gatePinRaw !== oldGatePin) {
      gatePinCipher = encryptText(gatePinRaw, keys.encKey);
      gateEpoch = randomHex(8);
    }
    if (cur.gate.enabled && !gateEnabled) gateEpoch = randomHex(8);

    let wpVersion = cur.wallpaper.version;
    if (wpm !== cur.wallpaper.mode) wpVersion += 1;

    // 提交
    cur.buttonCount = count;
    cur.buttons = newButtons;
    cur.theme = body.theme;
    cur.wallpaper.mode = wpm;
    cur.wallpaper.version = wpVersion;
    cur.frost.blur = blur;
    cur.frost.shade = shade;
    cur.access.enabled = acc.enabled;
    cur.access.maxAttempts = maxAttempts;
    cur.access.lockMinutes = lockMinutes;
    cur.access.remember = acc.remember;
    cur.access.rememberMode = acc.rememberMode;
    cur.access.rememberCustomDays = rememberCustomDays;
    cur.access.epoch = accessEpoch;
    cur.gate.enabled = gateEnabled;
    cur.gate.pin = gatePinCipher;
    cur.gate.epoch = gateEpoch;
    store.saveNow();

    if (wpm === 'bing') {
      wallpaper.ensure().catch(() => {});
    }
    return sendJson(req, res, 200, { ok: true, data: adminPayload() });
  }

  async function apiImportConfig(req, res) {
    const body = await getJson(req, res, 512 * 1024);
    if (!body) return;
    const err = (message) => sendJson(req, res, 400, { error: 'VALIDATION', message });

    if (body.app !== 'glassdock' || body.type !== 'config') return err('配置文件格式不正确');
    if (body.version !== 1) return err('配置文件版本不受支持');
    const cfg = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
      ? body.settings : null;
    if (!cfg) return err('配置文件缺少设置内容');

    const count = toIntStrict(cfg.buttonCount, 1, MAX_BUTTONS);
    if (count == null) return err('按钮数量需为 1–10 的整数');
    if (!Array.isArray(cfg.buttons) || cfg.buttons.length !== count) return err('按钮数据与数量不匹配');

    const usedIds = new Set();
    const newButtons = [];
    for (let i = 0; i < count; i++) {
      const raw = cfg.buttons[i];
      const label = `第 ${i + 1} 个按钮`;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return err(`${label}数据格式错误`);
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      const urlRaw = typeof raw.url === 'string' ? raw.url.trim() : '';
      const pinRaw = raw.pin == null ? '' : String(raw.pin).trim();
      if (Array.from(name).length > 24) return err(`${label}名称不能超过 24 个字符`);

      const pickId = () => {
        let id = typeof raw.id === 'string' && BUTTON_ID_RE.test(raw.id) && !usedIds.has(raw.id) ? raw.id : newId();
        while (usedIds.has(id)) id = newId();
        usedIds.add(id);
        return id;
      };

      if (!name && !urlRaw) {
        if (pinRaw) return err(`${label}设置了密码，请同时填写名称和链接`);
        newButtons.push({ id: pickId(), name: '', url: null, pin: null });
        continue;
      }
      if (!name) return err(`${label}填写了链接但缺少名称`);
      if (!urlRaw) return err(`${label}填写了名称但缺少链接`);
      if (urlRaw.length > 2048) return err(`${label}链接过长（最多 2048 个字符）`);
      let u;
      try {
        u = new URL(urlRaw);
      } catch {
        return err(`${label}链接格式不正确`);
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return err(`${label}仅支持 http:// 或 https:// 链接`);
      if (!u.hostname) return err(`${label}链接格式不正确`);

      let pin = null;
      if (pinRaw) {
        if (!/^\d{4}$/.test(pinRaw)) return err(`${label}密码需为 4 位数字（或留空表示不设置）`);
        pin = pinRaw;
      }
      newButtons.push({
        id: pickId(),
        name,
        url: encryptText(u.href, keys.encKey),
        pin: pin ? encryptText(pin, keys.encKey) : null,
      });
    }

    if (cfg.theme !== 'glass' && cfg.theme !== 'wood') return err('按钮风格无效');
    const blur = toIntStrict(cfg.frost && cfg.frost.blur, 0, 40);
    const shade = toIntStrict(cfg.frost && cfg.frost.shade, 0, 80);
    if (blur == null) return err('模糊强度需为 0–40 的整数');
    if (shade == null) return err('遮罩浓度需为 0–80 的整数');

    const acc = cfg.access && typeof cfg.access === 'object' ? cfg.access : {};
    if (typeof acc.enabled !== 'boolean') return err('访问密码开关参数无效');
    if (typeof acc.remember !== 'boolean') return err('记住验证开关参数无效');
    const maxAttempts = toIntStrict(acc.maxAttempts, 1, 50);
    const lockMinutes = toIntStrict(acc.lockMinutes, 1, 1440);
    const rememberCustomDays = toIntStrict(acc.rememberCustomDays, 1, 3650);
    if (maxAttempts == null) return err('错误次数上限需为 1–50 的整数');
    if (lockMinutes == null) return err('锁定时长需为 1–1440 分钟的整数');
    if (!['7d', '30d', 'permanent', 'custom'].includes(acc.rememberMode)) return err('免密有效期选项无效');
    if (rememberCustomDays == null) return err('自定义天数需为 1–3650 的整数');

    const g = cfg.gate && typeof cfg.gate === 'object' ? cfg.gate : {};
    if (typeof g.enabled !== 'boolean') return err('首页访问密码开关参数无效');
    const gateEnabled = g.enabled;
    const gatePinRaw = g.pin == null ? '' : String(g.pin).trim();
    if (gateEnabled && !/^\d{4}$/.test(gatePinRaw)) return err('开启首页访问密码时，请设置 4 位数字密码');
    if (gatePinRaw && !/^\d{4}$/.test(gatePinRaw)) return err('首页访问密码需为 4 位数字');

    const cur = S();
    cur.buttonCount = count;
    cur.buttons = newButtons;
    cur.theme = cfg.theme;
    cur.frost.blur = blur;
    cur.frost.shade = shade;
    cur.access.enabled = acc.enabled;
    cur.access.maxAttempts = maxAttempts;
    cur.access.lockMinutes = lockMinutes;
    cur.access.remember = acc.remember;
    cur.access.rememberMode = acc.rememberMode;
    cur.access.rememberCustomDays = rememberCustomDays;
    cur.access.epoch = randomHex(8);
    cur.gate.enabled = gateEnabled;
    cur.gate.pin = gatePinRaw ? encryptText(gatePinRaw, keys.encKey) : null;
    cur.gate.epoch = randomHex(8);
    store.saveNow();

    return sendJson(req, res, 200, { ok: true, data: adminPayload() });
  }

  async function apiWallpaperUpload(req, res) {
    const type = String(req.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
      return sendJson(req, res, 415, { error: 'UNSUPPORTED_MEDIA_TYPE', message: '仅支持 jpg / png / webp 图片' });
    }
    let buf;
    try {
      buf = await readBody(req, MAX_WALLPAPER_BYTES);
    } catch (e) {
      if (e.code === 'BODY_TOO_LARGE') {
        return sendJson(req, res, 413, { error: 'TOO_LARGE', message: '图片不能超过 15MB' });
      }
      return sendJson(req, res, 400, { error: 'BAD_REQUEST', message: '上传失败，请重试' });
    }
    if (buf.length < 64) {
      return sendJson(req, res, 400, { error: 'INVALID_IMAGE', message: '图片文件无效' });
    }
    let ext = null;
    let mime = null;
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
      ext = 'jpg'; mime = 'image/jpeg';
    } else if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) {
      ext = 'png'; mime = 'image/png';
    } else if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      ext = 'webp'; mime = 'image/webp';
    }
    if (!ext) {
      return sendJson(req, res, 400, { error: 'INVALID_IMAGE', message: '文件内容不是有效的 jpg / png / webp 图片' });
    }
    wallpaper.setCustom(buf, ext, mime);
    return sendJson(req, res, 200, { ok: true, wallpaper: wallpaperInfo() });
  }

  /* ---------------- API：首页验证 ---------------- */

  async function apiGateVerify(req, res) {
    const body = await getJson(req, res, 8 * 1024);
    if (!body) return;
    const g = S().gate;
    const a = S().access;
    if (!g.enabled || !g.pin) {
      return sendJson(req, res, 400, { error: 'GATE_DISABLED', message: '首页访问密码未开启' });
    }
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!/^\d{4}$/.test(pin)) {
      return sendJson(req, res, 400, { error: 'INVALID_PIN', message: '请输入 4 位数字密码' });
    }
    const ip = clientIp(req, trustProxy);
    const rec = getRecord('gate', ip);
    if (rec && rec.lockedUntil > Date.now()) {
      return sendJson(req, res, 423, { error: 'LOCKED', lockedUntil: rec.lockedUntil, lockMinutes: a.lockMinutes });
    }
    const expect = decryptText(g.pin, keys.encKey);
    if (!expect) return sendJson(req, res, 500, { error: 'INTERNAL', message: '服务器内部错误' });
    if (!safeEqualStr(pin, expect)) {
      const r = registerFailure('gate', ip);
      if (r.locked) {
        return sendJson(req, res, 423, { error: 'LOCKED', lockedUntil: r.lockedUntil, maxAttempts: r.maxAttempts, lockMinutes: r.lockMinutes });
      }
      return sendJson(req, res, 401, { error: 'WRONG', remaining: r.remaining, maxAttempts: r.maxAttempts, lockMinutes: r.lockMinutes });
    }
    clearFailure('gate', ip);
    const cookie = serializeCookie('gd_gate', signPayload({ t: 'g', k: gateFp() }, keys.macKey), {
      maxAge: GATE_COOKIE_MAX_AGE,
      secure: isSecureRequest(req, trustProxy),
    });
    res.setHeader('Set-Cookie', cookie);
    return sendJson(req, res, 200, { ok: true });
  }

  async function apiVerify(req, res) {
    if (!store.data.admin.passwordHash) {
      return sendJson(req, res, 403, { error: 'NOT_INITIALIZED', message: '服务尚未完成初始化' });
    }
    const body = await getJson(req, res, 8 * 1024);
    if (!body) return;
    const a = S().access;
    if (!a.enabled) {
      return sendJson(req, res, 400, { error: 'ACCESS_DISABLED', message: '密码保护已关闭' });
    }
    if (!isGateOk(req)) {
      return sendJson(req, res, 403, { error: 'GATE_REQUIRED', message: '请先验证首页访问密码' });
    }
    const id = typeof body.id === 'string' ? body.id : '';
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!/^\d{4}$/.test(pin)) {
      return sendJson(req, res, 400, { error: 'INVALID_PIN', message: '请输入 4 位数字密码' });
    }
    const btn = findButton(id);
    if (!btn || !buttonUrl(btn)) {
      return sendJson(req, res, 404, { error: 'NOT_FOUND', message: '按钮不存在' });
    }
    if (!btn.pin) {
      return sendJson(req, res, 400, { error: 'NO_PIN', message: '该按钮未设置密码' });
    }
    const ip = clientIp(req, trustProxy);
    const rec = getRecord('pin', ip);
    if (rec && rec.lockedUntil > Date.now()) {
      return sendJson(req, res, 423, { error: 'LOCKED', lockedUntil: rec.lockedUntil, lockMinutes: a.lockMinutes });
    }
    const expect = decryptText(btn.pin, keys.encKey);
    if (!expect) return sendJson(req, res, 500, { error: 'INTERNAL', message: '服务器内部错误' });
    if (!safeEqualStr(pin, expect)) {
      const r = registerFailure('pin', ip);
      if (r.locked) {
        return sendJson(req, res, 423, { error: 'LOCKED', lockedUntil: r.lockedUntil, maxAttempts: r.maxAttempts, lockMinutes: r.lockMinutes });
      }
      return sendJson(req, res, 401, { error: 'WRONG', remaining: r.remaining, maxAttempts: r.maxAttempts, lockMinutes: r.lockMinutes });
    }
    clearFailure('pin', ip);
    const token = issueToken(btn.id, ip);
    if (a.remember) {
      const { ms, maxAge } = rememberMaxAge(a);
      const payload = {
        t: 'r',
        b: btn.id,
        e: ms == null ? null : Date.now() + ms,
        k: rememberFp(btn),
      };
      res.setHeader('Set-Cookie', serializeCookie('gd_r_' + btn.id, signPayload(payload, keys.macKey), {
        maxAge,
        secure: isSecureRequest(req, trustProxy),
      }));
    }
    return sendJson(req, res, 200, { ok: true, token });
  }

  /* ---------------- 路由 ---------------- */

  async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const method = req.method || 'GET';

      if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
        return sendJson(req, res, 405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD, POST' });
      }

      /* ---- GET / HEAD ---- */
      if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/healthz') {
          return sendJson(req, res, 200, { ok: true, name: 'glassdock' });
        }
        if (pathname === '/') return renderHome(req, res);
        if (pathname === '/favicon.ico') return handleAsset(req, res, 'favicon.ico', url.searchParams);
        if (pathname.startsWith('/assets/')) {
          const name = pathname.slice('/assets/'.length);
          return handleAsset(req, res, name, url.searchParams);
        }
        if (pathname === '/wallpaper') return handleWallpaper(req, res, url.searchParams);
        if (pathname === '/admin') {
          if (!store.data.admin.passwordHash) return sendRedirect(req, res, '/setup');
          if (!isAdmin(req)) return sendRedirect(req, res, '/login');
          return renderAdmin(req, res);
        }
        if (pathname === '/setup') {
          if (store.data.admin.passwordHash) return sendRedirect(req, res, isAdmin(req) ? '/admin' : '/login');
          return renderSetup(req, res);
        }
        if (pathname === '/login') {
          if (!store.data.admin.passwordHash) return sendRedirect(req, res, '/setup');
          if (isAdmin(req)) return sendRedirect(req, res, '/admin');
          return renderLogin(req, res);
        }
        if (pathname.startsWith('/go/')) {
          let id = '';
          try { id = decodeURIComponent(pathname.slice('/go/'.length)); } catch { id = ''; }
          return handleGo(req, res, id, url.searchParams);
        }
        if (pathname === '/api/state') return sendJson(req, res, 200, publicState());
        if (pathname === '/api/admin/data') {
          if (!isAdmin(req)) return unauthorized(req, res);
          return sendJson(req, res, 200, adminPayload());
        }
        if (pathname === '/api/admin/config/export') {
          if (!isAdmin(req)) return unauthorized(req, res);
          return sendJson(req, res, 200, exportConfigPayload(), {
            'Content-Disposition': `attachment; filename="${exportConfigFilename()}"`,
          });
        }
        return sendText(req, res, 404, 'Not Found');
      }

      /* ---- POST ---- */
      if (!pathname.startsWith('/api/')) return sendText(req, res, 404, 'Not Found');
      if (!sameOriginPost(req)) {
        return sendJson(req, res, 403, { error: 'CSRF', message: '请求来源校验失败' });
      }

      switch (pathname) {
        case '/api/admin/setup':
          return apiSetup(req, res);
        case '/api/admin/login':
          return apiLogin(req, res);
        case '/api/gate/verify':
          return apiGateVerify(req, res);
        case '/api/verify':
          return apiVerify(req, res);
        case '/api/admin/logout': {
          clearAdminCookie(req, res);
          return sendJson(req, res, 200, { ok: true });
        }
        default:
          break;
      }

      if (!pathname.startsWith('/api/admin/')) {
        return sendJson(req, res, 404, { error: 'NOT_FOUND' });
      }
      if (!isAdmin(req)) return unauthorized(req, res);

      switch (pathname) {
        case '/api/admin/settings':
          return apiSaveSettings(req, res);
        case '/api/admin/password':
          return apiChangePassword(req, res);
        case '/api/admin/config/import':
          return apiImportConfig(req, res);
        case '/api/admin/access/clear-remember': {
          S().access.epoch = randomHex(8);
          store.saveNow();
          return sendJson(req, res, 200, { ok: true });
        }
        case '/api/admin/records/unlock': {
          const body = await getJson(req, res, 8 * 1024);
          if (!body) return;
          if (body.all === true) {
            R().records = {};
            store.saveNow();
          } else {
            const scope = body.scope === 'gate' ? 'gate' : body.scope === 'pin' ? 'pin' : null;
            const ip = typeof body.ip === 'string' ? body.ip : '';
            if (!scope || !ip) {
              return sendJson(req, res, 400, { error: 'VALIDATION', message: '参数无效' });
            }
            delete R().records[recKey(scope, ip)];
            store.saveNow();
          }
          return sendJson(req, res, 200, { ok: true, records: recordsList() });
        }
        case '/api/admin/wallpaper':
          return apiWallpaperUpload(req, res);
        default:
          return sendJson(req, res, 404, { error: 'NOT_FOUND' });
      }
    } catch (err) {
      (logger.error || console.error)('[app] 请求处理异常：', err && err.stack ? err.stack : err);
      if (!res.headersSent) {
        try {
          sendJson(req, res, 500, { error: 'INTERNAL', message: '服务器内部错误' });
        } catch {
          try { res.destroy(); } catch { /* ignore */ }
        }
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  }

  return { handler, assets, versions };
}

module.exports = { createApp };
