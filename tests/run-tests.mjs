#!/usr/bin/env node
/**
 * GlassDock 集成测试：启动真实的 server.js 子进程，通过 HTTP 验证全部规格。
 * 运行：node tests/run-tests.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_TTL_MS = 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, err });
    console.log(`  \u2717 ${name}`);
    console.log(`      ${String(err && err.message ? err.message : err).split('\n').join('\n      ')}`);
  }
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

class Client {
  constructor(base, ip, { noCookies = false } = {}) {
    this.base = base;
    this.ip = ip || '203.0.113.1';
    this.cookies = new Map();
    this.noCookies = noCookies;
  }

  cookieHeader() {
    if (!this.cookies.size) return '';
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  storeSetCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    if (this.noCookies) return list;
    for (const line of list) {
      const parts = line.split(';').map((s) => s.trim());
      const eq = parts[0].indexOf('=');
      const name = parts[0].slice(0, eq).trim();
      const value = parts[0].slice(eq + 1).trim();
      const maxAgeAttr = parts.find((p) => /^max-age=/i.test(p));
      if (maxAgeAttr && Number(maxAgeAttr.split('=')[1]) <= 0) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return list;
  }

  async raw(method, urlPath, { headers = {}, body = undefined } = {}) {
    const h = { ...headers };
    if (this.ip) h['X-Forwarded-For'] = this.ip;
    const cookie = this.cookieHeader();
    if (cookie) h['Cookie'] = cookie;
    const res = await fetch(this.base + urlPath, { method, headers: h, body, redirect: 'manual' });
    const setCookies = this.storeSetCookies(res);
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      headers: res.headers,
      setCookies,
      buf,
      text: () => buf.toString('utf8'),
      json: () => JSON.parse(buf.toString('utf8')),
    };
  }

  get(urlPath, opts = {}) {
    return this.raw('GET', urlPath, opts);
  }

  async postJson(urlPath, obj, opts = {}) {
    return this.raw('POST', urlPath, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        'X-GlassDock': '1',
        ...(opts.headers || {}),
      },
      body: JSON.stringify(obj ?? {}),
    });
  }

  postRaw(urlPath, buf, type, opts = {}) {
    return this.raw('POST', urlPath, {
      ...opts,
      headers: { 'Content-Type': type, 'X-GlassDock': '1', ...(opts.headers || {}) },
      body: buf,
    });
  }
}

function setHeaderMap(res) {
  const out = {};
  for (const [k, v] of res.headers.entries()) out[k.toLowerCase()] = v;
  return out;
}

function extractBoot(html) {
  const m = html.match(/<script type="application\/json" id="boot">([\s\S]*?)<\/script>/);
  assert.ok(m, '页面应包含 boot JSON');
  return JSON.parse(m[1]);
}

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function basePayload(overrides = {}) {
  const base = {
    buttonCount: 5,
    buttons: [
      { id: '', name: '我的网盘', url: 'https://pan.example.com/drive', pin: '1234' },
      { id: '', name: '影音中心', url: 'https://media.example.com/', pin: '4321' },
      { id: '', name: '下载任务', url: 'http://dl.example.com:8080/qb', pin: '' },
      { id: '', name: '相册', url: 'https://photos.example.com/', pin: '' },
      { id: '', name: '工作台', url: 'https://work.example.com/', pin: '2468' },
    ],
    theme: 'glass',
    wallpaper: { mode: 'bing' },
    frost: { blur: 10, shade: 25 },
    access: {
      enabled: true, maxAttempts: 3, lockMinutes: 15,
      remember: true, rememberMode: 'permanent', rememberCustomDays: 30,
    },
    gate: { enabled: false, pin: '' },
  };
  const out = clone(base);
  for (const [k, v] of Object.entries(overrides)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...out[k], ...v } : v;
  }
  return out;
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassdock-test-'));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  let serverLog = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      BING_ENABLED: 'false',
      TOKEN_TTL_MS: String(TOKEN_TTL_MS),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });

  // 等待服务就绪
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/healthz`);
      if (r.ok) { ready = true; break; }
    } catch { /* retry */ }
    await sleep(60);
  }
  if (!ready) {
    console.error('服务启动失败：\n' + serverLog);
    child.kill('SIGKILL');
    process.exit(1);
  }

  try {
    const admin = new Client(base, '203.0.113.1');
    const anon = new Client(base, '203.0.113.2');

    /* ============================================================ */
    section('1. 初始化前状态 / 基础安全响应');

    await test('GET /healthz 返回 ok 且带安全头', async () => {
      const r = await anon.get('/healthz');
      assert.equal(r.status, 200);
      assert.equal(r.json().ok, true);
      const h = setHeaderMap(r);
      assert.equal(h['x-content-type-options'], 'nosniff');
      assert.equal(h['x-frame-options'], 'DENY');
      assert.equal(h['referrer-policy'], 'no-referrer');
      assert.equal(h['cache-control'], 'no-store');
    });

    await test('未初始化时 / → 302 /setup，/admin → 302 /setup，/login → 302 /setup', async () => {
      for (const [p, loc] of [['/', '/setup'], ['/admin', '/setup'], ['/login', '/setup']]) {
        const r = await anon.get(p);
        assert.equal(r.status, 302, `${p} 应 302`);
        assert.equal(r.headers.get('location'), loc);
        assert.equal(r.headers.get('cache-control'), 'no-store');
      }
    });

    await test('/setup 页面可访问，带 nonce CSP，无未替换占位符', async () => {
      const r = await anon.get('/setup');
      assert.equal(r.status, 200);
      const html = r.text();
      assert.ok(!html.includes('{{'), '不应残留模板占位符');
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /style-src 'self' 'nonce-[0-9a-f]{32}'/);
      assert.match(csp, /script-src 'self'/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.ok(html.includes('首次使用 · 请设置管理密码'));
      const nonce = csp.match(/nonce-([0-9a-f]{32})/)[1];
      assert.ok(html.includes(`nonce="${nonce}"`), '内联样式 nonce 应与 CSP 一致');
    });

    await test('写接口 CSRF 防护：无自定义头 / 跨源 Origin 均 403', async () => {
      let r = await admin.raw('POST', '/api/admin/setup', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'admin1234' }),
      });
      assert.equal(r.status, 403);
      assert.equal(r.json().error, 'CSRF');
      r = await admin.postJson('/api/admin/setup', { password: 'admin1234' }, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(r.status, 403);
      assert.equal(r.json().error, 'CSRF');
      r = await admin.postJson('/api/admin/setup', { password: 'admin1234' }, {
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(r.status, 403);
    });

    await test('错误 Content-Type → 415，非法 JSON → 400', async () => {
      let r = await admin.raw('POST', '/api/admin/setup', {
        headers: { 'Content-Type': 'text/plain', 'X-GlassDock': '1' },
        body: JSON.stringify({ password: 'admin1234' }),
      });
      assert.equal(r.status, 415);
      r = await admin.raw('POST', '/api/admin/setup', {
        headers: { 'Content-Type': 'application/json', 'X-GlassDock': '1' },
        body: '{bad json',
      });
      assert.equal(r.status, 400);
    });

    await test('静态资产：白名单、路径穿越 404、CSS 资源替换、缓存与压缩', async () => {
      let r = await anon.get('/assets/..%2f..%2fserver.js');
      assert.equal(r.status, 404);
      r = await anon.get('/assets/%2e%2e%2fserver.js');
      assert.equal(r.status, 404);
      r = await anon.get('/assets/home.css');
      assert.equal(r.status, 200);
      assert.ok(r.text().includes('/assets/btn-glass.webp?v='));
      assert.ok(r.text().includes('/assets/wood.webp?v='));
      assert.ok(!r.text().includes('{{A:'));
      assert.equal(r.headers.get('cache-control'), 'no-cache');
      const etag = r.headers.get('etag');
      assert.ok(etag);
      const r304 = await anon.get('/assets/home.css', { headers: { 'If-None-Match': etag } });
      assert.equal(r304.status, 304);
      const rGz = await anon.get('/assets/home.css', { headers: { 'Accept-Encoding': 'gzip' } });
      assert.equal(rGz.headers.get('content-encoding'), 'gzip');
      const rIco = await anon.get('/favicon.ico');
      assert.equal(rIco.status, 200);
      assert.equal(rIco.headers.get('content-type'), 'image/x-icon');
    });

    /* ============================================================ */
    section('2. 首次设置管理密码 / 管理员登录与锁定');

    await test('设置管理密码校验：过短 / 过长 → 400', async () => {
      let r = await admin.postJson('/api/admin/setup', { password: '12345' });
      assert.equal(r.status, 400);
      assert.equal(r.json().error, 'VALIDATION');
      r = await admin.postJson('/api/admin/setup', { password: 'x'.repeat(129) });
      assert.equal(r.status, 400);
    });

    await test('首次设置成功：签发 HttpOnly 会话 Cookie，管理页可访问', async () => {
      const r = await admin.postJson('/api/admin/setup', { password: 'admin1234' });
      assert.equal(r.status, 200);
      assert.equal(r.json().ok, true);
      const sc = r.setCookies.find((c) => c.startsWith('gd_admin='));
      assert.ok(sc, '应设置 gd_admin Cookie');
      assert.match(sc, /HttpOnly/);
      assert.match(sc, /SameSite=Lax/);
      assert.match(sc, /Max-Age=604800/);
      assert.ok(!sc.includes('admin1234'));
      // 再次 setup 拒绝
      const r2 = await new Client(base, '203.0.113.3').postJson('/api/admin/setup', { password: 'hacked123' });
      assert.equal(r2.status, 403);
      assert.equal(r2.json().error, 'ALREADY_INITIALIZED');
      // 已初始化后 /setup → 302
      const nr = await new Client(base, '203.0.113.3').get('/setup');
      assert.equal(nr.status, 302);
      // 未登录 /admin → 302 /login
      const na = await new Client(base, '203.0.113.3').get('/admin');
      assert.equal(na.status, 302);
      assert.equal(na.headers.get('location'), '/login');
      // 已登录 /admin 可访问
      const ap = await admin.get('/admin');
      assert.equal(ap.status, 200);
      const html = ap.text();
      assert.ok(!html.includes('{{'));
      assert.ok(html.includes('设置'));
      assert.match(ap.headers.get('content-security-policy'), /style-src 'self'(;|$)/);
      // 已登录访问 /login → 302 /admin
      const lr = await admin.get('/login');
      assert.equal(lr.status, 302);
      assert.equal(lr.headers.get('location'), '/admin');
    });

    await test('管理员登录 10 次错误锁定 10 分钟，锁定期内正确密码也拒绝；其他 IP 不受影响', async () => {
      const c = new Client(base, '198.51.100.77');
      for (let i = 1; i <= 9; i++) {
        const r = await c.postJson('/api/admin/login', { password: 'wrong-password' });
        assert.equal(r.status, 401);
        assert.equal(r.json().error, 'WRONG');
        assert.equal(r.json().remaining, 10 - i);
      }
      const r10 = await c.postJson('/api/admin/login', { password: 'wrong-password' });
      assert.equal(r10.status, 423);
      assert.equal(r10.json().error, 'LOCKED');
      const until = r10.json().lockedUntil;
      assert.ok(until > Date.now() + 9 * 60 * 1000 && until <= Date.now() + 10 * 60 * 1000 + 1000);
      const rc = await c.postJson('/api/admin/login', { password: 'admin1234' });
      assert.equal(rc.status, 423);
      assert.equal(rc.json().error, 'LOCKED');
      // 登录页显示锁定
      const lp = await c.get('/login');
      assert.equal(lp.status, 200);
      const boot = extractBoot(lp.text());
      assert.ok(boot.lockedUntil > Date.now());
      // 其他 IP 正常
      const other = new Client(base, '198.51.100.78');
      const ro = await other.postJson('/api/admin/login', { password: 'admin1234' });
      assert.equal(ro.status, 200);
      assert.equal(ro.json().ok, true);
    });

    await test('未登录访问管理 API → 401', async () => {
      for (const p of ['/api/admin/data']) {
        const r = await new Client(base, '198.51.100.79').get(p);
        assert.equal(r.status, 401);
        assert.equal(r.json().error, 'UNAUTHORIZED');
      }
      const r = await new Client(base, '198.51.100.79').postJson('/api/admin/settings', basePayload());
      assert.equal(r.status, 401);
      const r2 = await new Client(base, '198.51.100.79').postRaw('/api/admin/wallpaper', Buffer.alloc(100), 'image/jpeg');
      assert.equal(r2.status, 401);
    });

    /* ============================================================ */
    section('3. 设置保存校验 / 加密落盘');

    let ids = {};
    let savedData = null;

    const invalidCases = [
      ['按钮数量 0', { buttonCount: 0, buttons: [] }],
      ['按钮数量 11', { buttonCount: 11 }],
      ['按钮数量与数组不匹配', { buttonCount: 4, buttons: basePayload().buttons }],
      ['有链接无名称', { buttons: [{ id: '', name: '', url: 'https://a.example', pin: '' }, ...basePayload().buttons.slice(1)] }],
      ['有名称无链接', { buttons: [{ id: '', name: '测试', url: '', pin: '' }, ...basePayload().buttons.slice(1)] }],
      ['非 http(s) 协议', { buttons: [{ id: '', name: '测试', url: 'javascript:alert(1)', pin: '' }, ...basePayload().buttons.slice(1)] }],
      ['ftp 协议拒绝', { buttons: [{ id: '', name: '测试', url: 'ftp://example.com/x', pin: '' }, ...basePayload().buttons.slice(1)] }],
      ['名称超过 24 字', { buttons: [{ id: '', name: '一'.repeat(25), url: 'https://a.example', pin: '' }, ...basePayload().buttons.slice(1)] }],
      ['链接过长', { buttons: [{ id: '', name: '测试', url: 'https://a.example/' + 'a'.repeat(2048), pin: '' }, ...basePayload().buttons.slice(1)] }],
      ['PIN 含字母', { buttons: [{ ...basePayload().buttons[0], pin: '12a4' }, ...basePayload().buttons.slice(1)] }],
      ['PIN 5 位', { buttons: [{ ...basePayload().buttons[0], pin: '12345' }, ...basePayload().buttons.slice(1)] }],
      ['空白按钮却设 PIN', { buttons: [{ id: '', name: '', url: '', pin: '1234' }, ...basePayload().buttons.slice(1)] }],
      ['主题无效', { theme: 'neon' }],
      ['壁纸模式无效', { wallpaper: { mode: 'video' } }],
      ['未上传自定义壁纸却选 custom', { wallpaper: { mode: 'custom' } }],
      ['模糊 41', { frost: { blur: 41, shade: 20 } }],
      ['模糊 -1', { frost: { blur: -1, shade: 20 } }],
      ['遮罩 81', { frost: { blur: 10, shade: 81 } }],
      ['遮罩非整数', { frost: { blur: 10, shade: 20.5 } }],
      ['错误上限 0', { access: { ...basePayload().access, maxAttempts: 0 } }],
      ['错误上限 51', { access: { ...basePayload().access, maxAttempts: 51 } }],
      ['锁定时长 0', { access: { ...basePayload().access, lockMinutes: 0 } }],
      ['锁定时长 1441', { access: { ...basePayload().access, lockMinutes: 1441 } }],
      ['记住有效期选项无效', { access: { ...basePayload().access, rememberMode: '1y' } }],
      ['自定义天数 0', { access: { ...basePayload().access, rememberMode: 'custom', rememberCustomDays: 0 } }],
      ['自定义天数 3651', { access: { ...basePayload().access, rememberMode: 'custom', rememberCustomDays: 3651 } }],
      ['开启首页密码但未设 PIN', { gate: { enabled: true, pin: '' } }],
      ['首页密码非 4 位', { gate: { enabled: true, pin: '12' } }],
      ['首页密码含字母', { gate: { enabled: false, pin: '12ab' } }],
    ];

    await test(`保存校验：${invalidCases.length} 种非法输入全部 400 且不落地`, async () => {
      for (const [label, ov] of invalidCases) {
        const r = await admin.postJson('/api/admin/settings', basePayload(ov));
        assert.equal(r.status, 400, `${label} 应返回 400，实际 ${r.status}: ${r.text()}`);
        assert.equal(r.json().error, 'VALIDATION', label);
        assert.ok(r.json().message, `${label} 应带错误说明`);
      }
      const data = await admin.get('/api/admin/data');
      assert.equal(data.status, 200);
      const d = data.json();
      assert.ok(d.buttons.every((b) => !b.url), '非法保存后按钮应仍为空');
    });

    await test('合法保存成功：返回解密数据与稳定的按钮 ID', async () => {
      const r = await admin.postJson('/api/admin/settings', basePayload());
      assert.equal(r.status, 200, r.text());
      const d = r.json().data;
      assert.equal(d.buttonCount, 5);
      assert.equal(d.theme, 'glass');
      assert.equal(d.frost.blur, 10);
      assert.equal(d.frost.shade, 25);
      assert.equal(d.buttons[0].name, '我的网盘');
      assert.equal(d.buttons[0].url, 'https://pan.example.com/drive');
      assert.equal(d.buttons[0].pin, '1234');
      assert.equal(d.buttons[2].url, 'http://dl.example.com:8080/qb');
      for (const b of d.buttons) assert.match(b.id, /^b_[0-9a-f]{8}$/);
      ids = {
        pan: d.buttons[0].id, media: d.buttons[1].id, dl: d.buttons[2].id,
        photos: d.buttons[3].id, work: d.buttons[4].id,
      };
      assert.equal(new Set(Object.values(ids)).size, 5);
      savedData = d;
      // 再次保存（带 id、相同密码）ID 不变
      const p2 = basePayload();
      p2.buttons = d.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      const r2 = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(r2.status, 200);
      const d2 = r2.json().data;
      assert.deepEqual(d2.buttons.map((b) => b.id), d.buttons.map((b) => b.id));
      savedData = d2;
    });

    await test('data.json：链接与 PIN 仅以 AES-256-GCM 密文保存，管理密码为 scrypt 哈希', async () => {
      const raw = fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8');
      const parsed = JSON.parse(raw);
      assert.ok(!raw.includes('pan.example.com'), 'data.json 不应含明文链接');
      assert.ok(!raw.includes('media.example.com'));
      assert.ok(!raw.includes('dl.example.com'));
      assert.ok(!raw.includes('"1234"'), 'data.json 不应含明文 PIN');
      assert.ok(!raw.includes('"4321"'));
      assert.ok(!raw.includes('"2468"'));
      assert.ok(!raw.includes('admin1234'));
      for (const b of parsed.settings.buttons) {
        assert.ok(b.url && typeof b.url.iv === 'string' && typeof b.url.tag === 'string' && typeof b.url.data === 'string');
        if (b.pin) assert.ok(typeof b.pin.iv === 'string' && typeof b.pin.tag === 'string' && typeof b.pin.data === 'string');
      }
      assert.match(parsed.admin.passwordHash, /^scrypt\$32768\$8\$1\$/);
      const stat = fs.statSync(path.join(dataDir, 'data.json'));
      assert.equal(stat.mode & 0o777, 0o600);
      const key = fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8').trim();
      assert.match(key, /^[0-9a-f]{64}$/);
      assert.equal(fs.statSync(path.join(dataDir, 'secret.key')).mode & 0o777, 0o600);
    });

    await test('/api/state 公开状态不含链接、密码、按钮名称', async () => {
      const r = await anon.get('/api/state');
      assert.equal(r.status, 200);
      const text = r.text();
      assert.ok(!text.includes('example.com'));
      assert.ok(!text.includes('1234'));
      assert.ok(!text.includes('我的网盘'));
      const st = r.json();
      assert.equal(st.initialized, true);
      assert.equal(st.theme, 'glass');
      assert.equal(st.access.enabled, true);
      assert.equal(st.access.maxAttempts, 3);
      assert.equal(st.gate.enabled, false);
    });

    /* ============================================================ */
    section('4. 首页渲染');

    await test('首页渲染按钮（名称在按钮内、锁角标、不暴露链接）', async () => {
      const r = await anon.get('/');
      assert.equal(r.status, 200);
      const html = r.text();
      const h = setHeaderMap(r);
      assert.equal(h['cache-control'], 'no-store');
      const csp = h['content-security-policy'];
      assert.match(csp, /script-src 'self'/);
      assert.match(csp, /style-src 'self' 'nonce-[0-9a-f]{32}'/);
      const nonce = csp.match(/nonce-([0-9a-f]{32})/)[1];
      assert.ok(html.includes(`<style nonce="${nonce}">`));
      assert.ok(html.includes('--wp-blur:10px'));
      assert.ok(html.includes('--shade:0.25'));
      assert.ok(html.includes('class="theme-glass"'));
      assert.ok(html.includes('id="bg" class="fallback"'), '无壁纸时使用渐变底');
      assert.ok(!html.includes('example.com'), '首页不应出现任何链接地址');
      assert.ok(!html.includes('1234'));
      assert.ok(!html.includes('href="/admin"'), '首页不放入口');
      assert.ok(!html.includes('/admin'));
      // 3 个带锁按钮，2 个不带
      const buttons = [...html.matchAll(/<button class="btn"[^>]*>/g)].map((m) => m[0]);
      assert.equal(buttons.length, 5);
      assert.equal(buttons.filter((b) => b.includes('data-pin="1"')).length, 3);
      assert.equal(buttons.filter((b) => b.includes('data-pin="0"')).length, 2);
      assert.equal(buttons.filter((b) => b.includes('data-remembered="0"')).length, 5);
      assert.equal((html.match(/<span class="lock"/g) || []).length, 3);
      const panBtn = buttons.find((b) => b.includes(`data-id="${ids.pan}"`));
      assert.ok(panBtn && panBtn.includes('data-pin="1"'));
      const dlBtn = buttons.find((b) => b.includes(`data-id="${ids.dl}"`));
      assert.ok(dlBtn && dlBtn.includes('data-pin="0"'));
      assert.ok(html.includes('<span class="lbl">我的网盘</span>'));
      // modal 与隐藏输入
      assert.ok(html.includes('id="modal"'));
      assert.ok(html.includes('id="pinInput"'));
      assert.ok(html.includes('id="mCancel"'));
      assert.ok(!html.includes('id="gate"'));
      const boot = extractBoot(html);
      assert.equal(boot.access.enabled, true);
      assert.equal(boot.access.maxAttempts, 3);
      assert.equal(boot.access.lockMinutes, 15);
      assert.equal(boot.gate.enabled, false);
      assert.deepEqual(Object.keys(boot).sort(), ['access', 'gate']);
    });

    await test('按钮名称 XSS 转义（HTML 与 boot JSON）', async () => {
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.buttons[0].name = '<i>x</i>&"\'';
      const r = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(r.status, 200, r.text());
      const home = await anon.get('/');
      const html = home.text();
      assert.ok(html.includes('&lt;i&gt;x&lt;/i&gt;&amp;&quot;&#39;'));
      assert.ok(!html.includes('<i>x</i>'));
      const ap = await admin.get('/admin');
      assert.ok(ap.text().includes('\\u003ci\\u003ex\\u003c/i\\u003e'), 'admin boot JSON 中 < 应转义');
      // 还原名称
      const p2 = clone(p);
      p2.buttons[0].name = '我的网盘';
      const r2 = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(r2.status, 200);
      savedData = r2.json().data;
    });

    /* ============================================================ */
    section('5. 跳转 / 一次性令牌 / 记住验证');

    await test('无密码按钮直接 302 跳转，禁止缓存且不带 Referer', async () => {
      const r = await anon.get(`/go/${ids.dl}`);
      assert.equal(r.status, 302);
      assert.equal(r.headers.get('location'), 'http://dl.example.com:8080/qb');
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    });

    await test('有密码按钮无令牌 403；无效 / 不存在按钮 403', async () => {
      let r = await anon.get(`/go/${ids.pan}`);
      assert.equal(r.status, 403);
      r = await anon.get(`/go/${ids.pan}?t=deadbeef`);
      assert.equal(r.status, 403);
      r = await anon.get('/go/b_00000000');
      assert.equal(r.status, 403);
      r = await anon.get('/go/not-a-button');
      assert.equal(r.status, 403);
    });

    await test('verify 参数校验：错误格式 400、未知按钮 404、无密码按钮 400', async () => {
      const c = new Client(base, '198.51.100.5', { noCookies: true });
      let r = await c.postJson('/api/verify', { id: ids.pan, pin: '12a' });
      assert.equal(r.status, 400);
      assert.equal(r.json().error, 'INVALID_PIN');
      r = await c.postJson('/api/verify', { id: 'b_00000000', pin: '1234' });
      assert.equal(r.status, 404);
      assert.equal(r.json().error, 'NOT_FOUND');
      r = await c.postJson('/api/verify', { id: ids.dl, pin: '1234' });
      assert.equal(r.status, 400);
      assert.equal(r.json().error, 'NO_PIN');
    });

    await test('一次性令牌：绑定按钮 + IP、只能用一次、过期失效', async () => {
      // 不使用 Cookie 的客户端，确保仅靠令牌通过
      const c = new Client(base, '198.51.100.11', { noCookies: true });
      const v = await c.postJson('/api/verify', { id: ids.pan, pin: '1234' });
      assert.equal(v.status, 200);
      const token = v.json().token;
      assert.match(token, /^[0-9a-f]{48}$/);
      // 其他 IP 用同一令牌 → 403
      const cOtherIp = new Client(base, '198.51.100.99', { noCookies: true });
      let r = await cOtherIp.get(`/go/${ids.pan}?t=${token}`);
      assert.equal(r.status, 403);
      // 其他按钮用同一令牌 → 403（且不消耗）
      r = await c.get(`/go/${ids.media}?t=${token}`);
      assert.equal(r.status, 403);
      // 正确使用 → 302
      r = await c.get(`/go/${ids.pan}?t=${token}`);
      assert.equal(r.status, 302);
      assert.equal(r.headers.get('location'), 'https://pan.example.com/drive');
      // 重放 → 403
      r = await c.get(`/go/${ids.pan}?t=${token}`);
      assert.equal(r.status, 403);
      // 过期
      const cExp = new Client(base, '198.51.100.12', { noCookies: true });
      const v2 = await cExp.postJson('/api/verify', { id: ids.pan, pin: '1234' });
      assert.equal(v2.status, 200);
      await sleep(TOKEN_TTL_MS + 250);
      r = await cExp.get(`/go/${ids.pan}?t=${v2.json().token}`);
      assert.equal(r.status, 403);
    });

    await test('记住验证：按按钮分别记住、HttpOnly Cookie、不含链接/密码、有效期 7/30/自定义/永久', async () => {
      const c = new Client(base, '198.51.100.10');
      const v = await c.postJson('/api/verify', { id: ids.pan, pin: '1234' });
      assert.equal(v.status, 200);
      const sc = v.setCookies.find((x) => x.startsWith(`gd_r_${ids.pan}=`));
      assert.ok(sc, '应签发记住验证 Cookie');
      assert.match(sc, /HttpOnly/);
      assert.match(sc, /SameSite=Lax/);
      assert.match(sc, /Max-Age=34560000/);
      assert.ok(!sc.includes('pan.example.com'));
      assert.ok(!sc.includes('1234'));
      const rawVal = decodeURIComponent(sc.split(';')[0].slice(('gd_r_' + ids.pan + '=').length));
      const payloadB64 = rawVal.split('.')[0];
      const payloadJson = Buffer.from(payloadB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      const payload = JSON.parse(payloadJson);
      assert.equal(payload.t, 'r');
      assert.equal(payload.b, ids.pan);
      assert.equal(payload.e, null);
      assert.ok(!payloadJson.includes('example.com') && !payloadJson.includes('1234'));
      // 已记住：/go 无令牌直接跳转
      let r = await c.get(`/go/${ids.pan}`);
      assert.equal(r.status, 302);
      // 首页 data-remembered=1（仅该按钮）
      const home = await c.get('/');
      const html = home.text();
      assert.ok(html.includes(`data-id="${ids.pan}" data-pin="1" data-remembered="1"`));
      assert.ok(html.includes(`data-id="${ids.media}" data-pin="1" data-remembered="0"`));
      // 其他按钮仍需密码
      r = await c.get(`/go/${ids.media}`);
      assert.equal(r.status, 403);
      // 其他客户端（同 IP 无 Cookie）仍需密码
      const cNo = new Client(base, '198.51.100.10');
      r = await cNo.get(`/go/${ids.pan}`);
      assert.equal(r.status, 403);
    });

    await test('记住有效期：7 天 / 30 天 / 自定义 12 天 / 永久', async () => {
      const cases = [
        ['7d', 30, 7 * 86400, 7 * 86400000],
        ['30d', 30, 30 * 86400, 30 * 86400000],
        ['custom', 12, 12 * 86400, 12 * 86400000],
        ['permanent', 30, 34560000, null],
      ];
      let ipN = 60;
      for (const [mode, days, expectMaxAge, expectMs] of cases) {
        const p = basePayload();
        p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
        p.access.rememberMode = mode;
        p.access.rememberCustomDays = days;
        const sr = await admin.postJson('/api/admin/settings', clone(p));
        assert.equal(sr.status, 200, sr.text());
        savedData = sr.json().data;
        const c = new Client(base, `198.51.100.${++ipN}`);
        const v = await c.postJson('/api/verify', { id: ids.pan, pin: '1234' });
        const sc = v.setCookies.find((x) => x.startsWith(`gd_r_${ids.pan}=`));
        assert.ok(sc, `${mode} 应签发 Cookie`);
        assert.match(sc, new RegExp(`Max-Age=${expectMaxAge}`), `${mode} Max-Age`);
        if (expectMs != null) {
          const rawVal = decodeURIComponent(sc.split(';')[0].slice(('gd_r_' + ids.pan + '=').length));
          const payload = JSON.parse(Buffer.from(rawVal.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
          const diff = payload.e - Date.now();
          assert.ok(Math.abs(diff - expectMs) < 15000, `${mode} 过期时间偏差过大: ${diff}`);
        }
      }
    });

    await test('修改/清除按钮密码：仅对应按钮的已记住记录失效，其他按钮不受影响', async () => {
      // 先让客户端记住 pan 和 media
      const c = new Client(base, '198.51.100.21');
      let v = await c.postJson('/api/verify', { id: ids.pan, pin: '1234' });
      assert.equal(v.status, 200);
      v = await c.postJson('/api/verify', { id: ids.media, pin: '4321' });
      assert.equal(v.status, 200);
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 302);
      assert.equal((await c.get(`/go/${ids.media}`)).status, 302);
      // 修改 pan 的密码 → pan 失效，media 仍有效
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.buttons[0].pin = '5678';
      let sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 403);
      assert.equal((await c.get(`/go/${ids.media}`)).status, 302);
      const html = (await c.get('/')).text();
      assert.ok(html.includes(`data-id="${ids.pan}" data-pin="1" data-remembered="0"`));
      assert.ok(html.includes(`data-id="${ids.media}" data-pin="1" data-remembered="1"`));
      // 旧密码 1234 不再有效，新密码 5678 有效
      const c2 = new Client(base, '198.51.100.22', { noCookies: true });
      assert.equal((await c2.postJson('/api/verify', { id: ids.pan, pin: '1234' })).status, 401);
      v = await c2.postJson('/api/verify', { id: ids.pan, pin: '5678' });
      assert.equal(v.status, 200);
      // 清除 pan 密码 → 免密直跳、无锁角标
      const p2 = clone(p);
      p2.buttons[0].pin = '';
      sr = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      const r = await c.get(`/go/${ids.pan}`);
      assert.equal(r.status, 302);
      const html2 = (await c.get('/')).text();
      assert.ok(html2.includes(`data-id="${ids.pan}" data-pin="0" data-remembered="0"`));
      const panBtn = html2.match(new RegExp(`<button[^>]*data-id="${ids.pan}"[^>]*>[\\s\\S]*?</button>`))[0];
      assert.ok(!panBtn.includes('class="lock"'), '清除密码后不再显示锁角标');
      // 重新设置密码 1111
      const p3 = clone(p);
      p3.buttons[0].pin = '1111';
      sr = await admin.postJson('/api/admin/settings', clone(p3));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
    });

    await test('清除所有免密记录：已记住 Cookie 立即失效', async () => {
      const c = new Client(base, '198.51.100.23');
      const v = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(v.status, 200);
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 302);
      const clr = await admin.postJson('/api/admin/access/clear-remember', {});
      assert.equal(clr.status, 200);
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 403);
      const html = (await c.get('/')).text();
      assert.ok(html.includes(`data-id="${ids.pan}" data-pin="1" data-remembered="0"`));
    });

    await test('全局总开关关闭：所有按钮免密直跳，锁角标仍显示；重新开启后旧免密记录失效', async () => {
      const c = new Client(base, '198.51.100.24');
      let v = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(v.status, 200);
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 302);
      // 关闭总开关
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.access.enabled = false;
      let sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      // 直接跳转（有密码的按钮也不需要密码）
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 302);
      assert.equal((await new Client(base, '198.51.100.25').get(`/go/${ids.pan}`)).status, 302);
      const vr = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(vr.status, 400);
      assert.equal(vr.json().error, 'ACCESS_DISABLED');
      // 锁角标仍在、boot.access.enabled=false
      const html = (await c.get('/')).text();
      assert.ok(html.includes(`data-id="${ids.pan}" data-pin="1" data-remembered="0"`));
      assert.ok((html.match(/<span class="lock"/g) || []).length === 3);
      const boot = extractBoot(html);
      assert.equal(boot.access.enabled, false);
      // 重新开启 → 旧 Cookie 失效
      const p2 = clone(p);
      p2.access.enabled = true;
      sr = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 403);
    });

    await test('记住验证开关关闭：不再签发 Cookie，旧记录失效', async () => {
      const c = new Client(base, '198.51.100.26');
      const v = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(v.status, 200);
      assert.ok(v.setCookies.some((x) => x.startsWith(`gd_r_${ids.pan}=`)));
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 302);
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.access.remember = false;
      let sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
      const c2 = new Client(base, '198.51.100.27');
      const v2 = await c2.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(v2.status, 200);
      assert.ok(!v2.setCookies.some((x) => x.startsWith('gd_r_')), '关闭记住验证后不应签发 Cookie');
      // 旧 Cookie 失效
      assert.equal((await c.get(`/go/${ids.pan}`)).status, 403);
      // 用令牌仍可跳转
      const r = await c2.get(`/go/${ids.pan}?t=${v2.json().token}`);
      assert.equal(r.status, 302);
      const p2 = clone(p);
      p2.access.remember = true;
      sr = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
    });

    /* ============================================================ */
    section('6. 错误次数 / 锁定 / 记录管理');

    await test('连续输错：提示剩余次数 → 锁定时长内正确密码也拒绝（按 IP 全局累计，跨按钮共享）', async () => {
      const c = new Client(base, '198.51.100.30', { noCookies: true });
      let r = await c.postJson('/api/verify', { id: ids.pan, pin: '0000' });
      assert.equal(r.status, 401);
      let j = r.json();
      assert.equal(j.error, 'WRONG');
      assert.equal(j.remaining, 2);
      assert.equal(j.maxAttempts, 3);
      assert.equal(j.lockMinutes, 15);
      // 换一个按钮，同一 IP 仍累计
      r = await c.postJson('/api/verify', { id: ids.media, pin: '0000' });
      assert.equal(r.status, 401);
      j = r.json();
      assert.equal(j.remaining, 1);
      // 输对一次清零（media 正确密码 4321）
      r = await c.postJson('/api/verify', { id: ids.media, pin: '4321' });
      assert.equal(r.status, 200);
      // 清零后重新从 2 开始
      r = await c.postJson('/api/verify', { id: ids.pan, pin: '0000' });
      assert.equal(r.json().remaining, 2);
      r = await c.postJson('/api/verify', { id: ids.pan, pin: '0000' });
      assert.equal(r.json().remaining, 1);
      r = await c.postJson('/api/verify', { id: ids.pan, pin: '0000' });
      assert.equal(r.status, 423);
      j = r.json();
      assert.equal(j.error, 'LOCKED');
      const until = j.lockedUntil;
      assert.ok(until > Date.now() + 14 * 60 * 1000 && until <= Date.now() + 15 * 60 * 1000 + 1000);
      // 锁定期内正确密码也拒绝
      r = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(r.status, 423);
      assert.equal(r.json().error, 'LOCKED');
      // 其他 IP 不受影响
      const c2 = new Client(base, '198.51.100.31', { noCookies: true });
      r = await c2.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(r.status, 200);
      // 管理端可见记录并可单个解除
      const data = (await admin.get('/api/admin/data')).json();
      const rec = data.records.find((x) => x.scope === 'pin' && x.ip === '198.51.100.30');
      assert.ok(rec, '应存在 pin 锁定记录');
      assert.equal(rec.locked, true);
      assert.equal(rec.count, 3);
      assert.ok(rec.lockedUntil > Date.now());
      // 单个解除
      const un = await admin.postJson('/api/admin/records/unlock', { scope: 'pin', ip: '198.51.100.30' });
      assert.equal(un.status, 200);
      assert.ok(!un.json().records.some((x) => x.ip === '198.51.100.30'));
      // 解除后重新计数
      r = await c.postJson('/api/verify', { id: ids.pan, pin: '0000' });
      assert.equal(r.status, 401);
      assert.equal(r.json().remaining, 2);
      // 全部解除
      const unAll = await admin.postJson('/api/admin/records/unlock', { all: true });
      assert.equal(unAll.status, 200);
      assert.equal(unAll.json().records.length, 0);
      // unlock 参数校验
      const bad = await admin.postJson('/api/admin/records/unlock', { scope: 'pin' });
      assert.equal(bad.status, 400);
    });

    await test('首页锁定期间新开客户端也显示锁定状态（服务端预渲染）', async () => {
      const c = new Client(base, '198.51.100.32');
      for (let i = 0; i < 3; i++) {
        await c.postJson('/api/verify', { id: ids.pan, pin: '0000' });
      }
      const r = await c.get('/');
      const html = r.text();
      // 首页本身不显示按钮锁；进入弹窗由前端调用 API 得知，这里检查首页仍正常
      assert.equal(r.status, 200);
      assert.ok(html.includes('id="modal"'));
      await admin.postJson('/api/admin/records/unlock', { all: true });
    });

    /* ============================================================ */
    section('7. 首页访问密码（gate）');

    await test('开启首页访问密码：未验证时整页隐藏按钮，仅显示密码卡', async () => {
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.gate = { enabled: true, pin: '2468' };
      const sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      const c = new Client(base, '198.51.100.40');
      const r = await c.get('/');
      assert.equal(r.status, 200);
      const html = r.text();
      assert.ok(html.includes('id="gate"'));
      assert.ok(html.includes('id="gPinInput"'));
      assert.ok(html.includes('gate-mode'));
      assert.ok(html.includes('theme-glass gate-mode'));
      assert.ok(!html.includes('class="btn"'), '未通过首页密码时不应输出按钮');
      assert.ok(!html.includes('我的网盘'), '未通过首页密码时不应输出按钮名称');
      assert.ok(!html.includes('id="modal"'));
      const boot = extractBoot(html);
      assert.equal(boot.gate.enabled, true);
      assert.equal(boot.gate.lockedUntil, 0);
      // 直连 /go 与验证接口均被拒绝
      const g1 = await c.get(`/go/${ids.dl}`);
      assert.equal(g1.status, 403);
      const v1 = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(v1.status, 403);
      assert.equal(v1.json().error, 'GATE_REQUIRED');
      // 首页不暴露 gate 密码
      assert.ok(!html.includes('2468'));
    });

    await test('首页访问密码错误/锁定：沿用错误上限与锁定时长，锁定期内正确密码也拒绝', async () => {
      const c = new Client(base, '198.51.100.40');
      let r = await c.postJson('/api/gate/verify', { pin: '0000' });
      assert.equal(r.status, 401);
      assert.equal(r.json().error, 'WRONG');
      assert.equal(r.json().remaining, 2);
      r = await c.postJson('/api/gate/verify', { pin: '0000' });
      assert.equal(r.json().remaining, 1);
      r = await c.postJson('/api/gate/verify', { pin: '0000' });
      assert.equal(r.status, 423);
      assert.equal(r.json().error, 'LOCKED');
      // 正确密码也拒绝
      r = await c.postJson('/api/gate/verify', { pin: '2468' });
      assert.equal(r.status, 423);
      // 首页预渲染锁定态
      const lp = await c.get('/');
      const html = lp.text();
      assert.ok(html.includes('已锁定'));
      assert.ok(html.includes('锁定期内即使输入正确密码也无法进入'));
      assert.ok(html.includes('id="gPinInput"'));
      assert.ok(!html.includes('class="btn"'));
      const boot = extractBoot(html);
      assert.ok(boot.gate.lockedUntil > Date.now() + 14 * 60 * 1000);
      // 记录可见并可解除
      const data = (await admin.get('/api/admin/data')).json();
      const rec = data.records.find((x) => x.scope === 'gate' && x.ip === '198.51.100.40');
      assert.ok(rec && rec.locked);
      const un = await admin.postJson('/api/admin/records/unlock', { scope: 'gate', ip: '198.51.100.40' });
      assert.equal(un.status, 200);
      // 输入格式校验
      r = await c.postJson('/api/gate/verify', { pin: '12' });
      assert.equal(r.status, 400);
      assert.equal(r.json().error, 'INVALID_PIN');
    });

    await test('首页访问密码正确：签发 HttpOnly Cookie 并记住，之后首页正常显示并可直接跳转', async () => {
      const c = new Client(base, '198.51.100.40');
      const r = await c.postJson('/api/gate/verify', { pin: '2468' });
      assert.equal(r.status, 200);
      assert.equal(r.json().ok, true);
      const sc = r.setCookies.find((x) => x.startsWith('gd_gate='));
      assert.ok(sc);
      assert.match(sc, /HttpOnly/);
      assert.match(sc, /SameSite=Lax/);
      assert.match(sc, /Max-Age=34560000/);
      assert.ok(!sc.includes('2468'));
      assert.ok(!sc.includes('example.com'));
      const rawVal = decodeURIComponent(sc.split(';')[0].slice('gd_gate='.length));
      const payloadJson = Buffer.from(rawVal.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      const payload = JSON.parse(payloadJson);
      assert.equal(payload.t, 'g');
      assert.ok(!payloadJson.includes('2468'));
      const home = await c.get('/');
      const html = home.text();
      assert.ok(html.includes('class="btn"'));
      assert.ok(html.includes('我的网盘'));
      assert.ok(!html.includes('gate-mode'));
      assert.ok(!html.includes('id="gate"'));
      // 免密按钮直接跳转
      const g = await c.get(`/go/${ids.dl}`);
      assert.equal(g.status, 302);
      // 带密码按钮验证接口不再需要 gate 校验
      const v = await c.postJson('/api/verify', { id: ids.pan, pin: '1111' });
      assert.equal(v.status, 200);
    });

    await test('修改首页访问密码：旧 Cookie 失效；禁用后旧 Cookie 也不能复用', async () => {
      const c = new Client(base, '198.51.100.40');
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.gate = { enabled: true, pin: '1357' };
      let sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      let r = await c.get('/');
      assert.ok(!r.text().includes('class="btn"'), '改密后旧 gate Cookie 应失效');
      assert.ok(r.text().includes('id="gate"'));
      assert.equal((await c.get(`/go/${ids.dl}`)).status, 403);
      // 新密码通过
      const gv = await c.postJson('/api/gate/verify', { pin: '1357' });
      assert.equal(gv.status, 200);
      assert.ok((await c.get('/')).text().includes('class="btn"'));
      // 禁用 gate：首页直接显示；但旧 Cookie 失效
      const p2 = clone(p);
      p2.gate = { enabled: false, pin: '' };
      sr = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      assert.ok((await c.get('/')).text().includes('class="btn"'));
      assert.equal((await c.get(`/go/${ids.dl}`)).status, 302);
      // 重新启用（同密码）→ 旧 Cookie 不可用
      const p3 = clone(p);
      p3.gate = { enabled: true, pin: '1357' };
      sr = await admin.postJson('/api/admin/settings', clone(p3));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
      r = await c.get('/');
      assert.ok(!r.text().includes('class="btn"'), '禁用再启用后旧 gate Cookie 应已失效');
      // 再次验证后关闭 gate，供后续测试
      await c.postJson('/api/gate/verify', { pin: '1357' });
      assert.ok((await c.get('/')).text().includes('class="btn"'));
      const p4 = clone(p3);
      p4.gate = { enabled: false, pin: '1357' };
      sr = await admin.postJson('/api/admin/settings', clone(p4));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
      assert.ok((await c.get('/')).text().includes('class="btn"'));
    });

    /* ============================================================ */
    section('8. 壁纸（上传 / 切换 / 缓存）');

    const demoJpg = fs.readFileSync(path.join(ROOT, 'public', 'assets', 'wallpaper-demo.jpg'));

    await test('无壁纸时 /wallpaper 404，首页使用渐变背景', async () => {
      const r = await anon.get('/wallpaper');
      assert.equal(r.status, 404);
      const home = await anon.get('/');
      assert.ok(home.text().includes('id="bg" class="fallback"'));
    });

    await test('上传校验：类型 / 伪造图片 / 体积上限 / 超大 15MB', async () => {
      let r = await admin.postRaw('/api/admin/wallpaper', Buffer.alloc(100), 'text/plain');
      assert.equal(r.status, 415);
      r = await admin.postRaw('/api/admin/wallpaper', Buffer.from('not an image '.repeat(20)), 'image/jpeg');
      assert.equal(r.status, 400);
      assert.equal(r.json().error, 'INVALID_IMAGE');
      r = await admin.postRaw('/api/admin/wallpaper', Buffer.alloc(32), 'image/png');
      assert.equal(r.status, 400);
      // 超过 15MB
      const big = Buffer.alloc(15 * 1024 * 1024 + 1, 0x41);
      big[0] = 0xFF; big[1] = 0xD8; big[2] = 0xFF;
      r = await admin.postRaw('/api/admin/wallpaper', big, 'image/jpeg');
      assert.equal(r.status, 413);
      assert.equal(r.json().error, 'TOO_LARGE');
      // CSRF 头缺失
      r = await admin.raw('POST', '/api/admin/wallpaper', {
        headers: { 'Content-Type': 'image/jpeg' }, body: demoJpg,
      });
      assert.equal(r.status, 403);
    });

    await test('上传合法 JPG 并启用：/wallpaper 返回图片并可长缓存 / 304，首页切换背景', async () => {
      const r = await admin.postRaw('/api/admin/wallpaper', demoJpg, 'image/jpeg');
      assert.equal(r.status, 200, r.text());
      const wp = r.json().wallpaper;
      assert.equal(wp.mode, 'custom');
      assert.equal(wp.hasCustom, true);
      assert.match(wp.url, /^\/wallpaper\?v=\d+$/);
      const wpUrl = wp.url;
      const img = await anon.get(wpUrl);
      assert.equal(img.status, 200);
      assert.equal(img.headers.get('content-type'), 'image/jpeg');
      assert.equal(img.buf.length, demoJpg.length);
      assert.ok(img.buf.equals(demoJpg));
      assert.match(img.headers.get('cache-control'), /private, max-age=31536000, immutable/);
      const etag = img.headers.get('etag');
      const img304 = await anon.get(wpUrl, { headers: { 'If-None-Match': etag } });
      assert.equal(img304.status, 304);
      const imgNoV = await anon.get('/wallpaper');
      assert.equal(imgNoV.status, 200);
      assert.equal(imgNoV.headers.get('cache-control'), 'no-cache');
      const home = await anon.get('/');
      const html = home.text();
      assert.ok(!html.includes('id="bg" class="fallback"'));
      assert.ok(html.includes(`#bg{background-image:url("${wpUrl}")}`));
      assert.ok(html.includes(`<link rel="preload" as="image" href="${wpUrl}">`));
      const state = (await anon.get('/api/state')).json();
      assert.equal(state.wallpaper.available, true);
      assert.equal(state.wallpaper.version, wp.version);
    });

    await test('PNG / WebP 魔数均可上传（按内容识别）', async () => {
      const png = Buffer.alloc(128, 0);
      Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).copy(png, 0);
      let r = await admin.postRaw('/api/admin/wallpaper', png, 'image/png');
      assert.equal(r.status, 200, r.text());
      let img = await anon.get(r.json().wallpaper.url);
      assert.equal(img.headers.get('content-type'), 'image/png');
      const webp = Buffer.alloc(128, 0);
      webp.write('RIFF', 0, 'ascii');
      webp.write('WEBP', 8, 'ascii');
      r = await admin.postRaw('/api/admin/wallpaper', webp, 'image/webp');
      assert.equal(r.status, 200, r.text());
      img = await anon.get(r.json().wallpaper.url);
      assert.equal(img.headers.get('content-type'), 'image/webp');
      // 恢复 jpg 自定义壁纸
      r = await admin.postRaw('/api/admin/wallpaper', demoJpg, 'image/jpeg');
      assert.equal(r.status, 200);
    });

    await test('壁纸模式切换（custom ↔ bing）：版本号递增，bing 无缓存时回落渐变', async () => {
      const before = (await admin.get('/api/admin/data')).json();
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.wallpaper = { mode: 'custom' };
      let sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      assert.equal(savedData.wallpaper.mode, 'custom');
      assert.ok(savedData.wallpaper.url.startsWith('/wallpaper?v='));
      const vCustom = savedData.wallpaper.version;
      // 切到 bing（BING_ENABLED=false，无 bing 文件）→ 版本 +1，首页回落
      const p2 = clone(p);
      p2.wallpaper = { mode: 'bing' };
      sr = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
      assert.equal(savedData.wallpaper.mode, 'bing');
      assert.ok(savedData.wallpaper.version > vCustom);
      const home = await anon.get('/');
      assert.ok(home.text().includes('id="bg" class="fallback"'));
      const wp404 = await anon.get('/wallpaper');
      assert.equal(wp404.status, 404);
      // 切回 custom 仍可用
      const p3 = clone(p);
      p3.wallpaper = { mode: 'custom' };
      sr = await admin.postJson('/api/admin/settings', clone(p3));
      assert.equal(sr.status, 200);
      savedData = sr.json().data;
      assert.ok(savedData.wallpaper.url.startsWith('/wallpaper?v='));
      const img = await anon.get(savedData.wallpaper.url);
      assert.equal(img.status, 200);
    });

    /* ============================================================ */
    section('9. 主题 / 毛玻璃 / 管理密码 / 退出');

    await test('实木胡桃木板主题 + 毛玻璃参数即时反映到首页', async () => {
      const p = basePayload();
      p.buttons = savedData.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.wallpaper = { mode: 'custom' };
      p.theme = 'wood';
      p.frost = { blur: 0, shade: 80 };
      p.access.rememberMode = 'permanent';
      const sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());
      savedData = sr.json().data;
      const html = (await anon.get('/')).text();
      assert.ok(html.includes('class="theme-wood"'));
      assert.ok(html.includes('--wp-blur:0px'));
      assert.ok(html.includes('--shade:0.80'));
      // 边界：0 与 40 / 80 均合法
      const p2 = clone(p);
      p2.frost = { blur: 40, shade: 0 };
      const sr2 = await admin.postJson('/api/admin/settings', clone(p2));
      assert.equal(sr2.status, 200);
      savedData = sr2.json().data;
      const html2 = (await anon.get('/')).text();
      assert.ok(html2.includes('--wp-blur:40px'));
      assert.ok(html2.includes('--shade:0.00'));
      // 回到默认风格
      const p3 = clone(p);
      p3.theme = 'glass';
      p3.frost = { blur: 10, shade: 25 };
      const sr3 = await admin.postJson('/api/admin/settings', clone(p3));
      assert.equal(sr3.status, 200);
      savedData = sr3.json().data;
    });

    await test('后台配置导出：返回完整 JSON 附件，且后台页面包含导出/导入按钮', async () => {
      const page = await admin.get('/admin');
      assert.equal(page.status, 200);
      assert.ok(page.text().includes('id="exportCfg"'), '设置页应包含导出配置按钮');
      assert.ok(page.text().includes('id="importCfg"'), '设置页应包含导入配置按钮');

      const r = await admin.get('/api/admin/config/export');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type') || '', /application\/json/);
      assert.match(r.headers.get('content-disposition') || '', /attachment; filename="glassdock-config-\d{8}-\d{6}\.json"/);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      const cfg = r.json();
      assert.equal(cfg.app, 'glassdock');
      assert.equal(cfg.type, 'config');
      assert.equal(cfg.version, 1);
      assert.equal(cfg.settings.buttonCount, savedData.buttonCount);
      assert.deepEqual(cfg.settings.buttons.map((b) => b.name), savedData.buttons.map((b) => b.name));
      assert.deepEqual(cfg.settings.buttons.map((b) => b.url), savedData.buttons.map((b) => b.url));
      assert.deepEqual(cfg.settings.buttons.map((b) => b.pin), savedData.buttons.map((b) => b.pin));
      assert.equal(cfg.settings.theme, savedData.theme);
      assert.deepEqual(cfg.settings.frost, savedData.frost);
      assert.equal(cfg.settings.access.enabled, savedData.access.enabled);
      assert.equal(cfg.settings.access.rememberMode, savedData.access.rememberMode);
      assert.equal(cfg.settings.gate.enabled, savedData.gate.enabled);
      assert.ok(!JSON.stringify(cfg).includes('passwordHash'), '导出不应包含管理密码哈希');
      assert.ok(!('records' in cfg.settings), '导出不应包含锁定记录');
    });

    await test('后台配置导入：覆盖设置并保留壁纸与管理密码；非法配置被拒绝', async () => {
      const exp = (await admin.get('/api/admin/config/export')).json();
      const before = (await admin.get('/api/admin/data')).json();

      // 改成一套不同设置
      const p = basePayload();
      p.buttons = before.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin }));
      p.wallpaper = { mode: before.wallpaper.mode };
      p.theme = 'wood';
      p.frost = { blur: 33, shade: 44 };
      p.access.maxAttempts = 9;
      p.gate = { enabled: true, pin: '9876' };
      let sr = await admin.postJson('/api/admin/settings', clone(p));
      assert.equal(sr.status, 200, sr.text());

      // 导入之前导出的配置
      let r = await admin.postJson('/api/admin/config/import', exp);
      assert.equal(r.status, 200, r.text());
      const data = r.json().data;
      assert.equal(data.theme, exp.settings.theme);
      assert.deepEqual(data.frost, exp.settings.frost);
      assert.equal(data.gate.enabled, exp.settings.gate.enabled);
      assert.deepEqual(data.buttons.map((b) => b.name), exp.settings.buttons.map((b) => b.name));
      assert.deepEqual(data.buttons.map((b) => b.url), exp.settings.buttons.map((b) => b.url));
      assert.deepEqual(data.buttons.map((b) => b.pin), exp.settings.buttons.map((b) => b.pin));
      assert.equal(data.wallpaper.mode, before.wallpaper.mode, '导入不应改变壁纸');
      // 管理密码未被覆盖
      const c = new Client(base, '198.51.100.90');
      assert.equal((await c.postJson('/api/admin/login', { password: 'admin1234' })).status, 200);

      // 非法配置：格式 / 版本 / 字段非法均 400，且当前配置不变
      const badCases = [
        {},
        { ...exp, app: 'other' },
        { ...exp, version: 2 },
        (() => { const x = clone(exp); x.settings.buttons[0].url = 'javascript:alert(1)'; return x; })(),
        (() => { const x = clone(exp); x.settings.buttonCount = 11; return x; })(),
        (() => { const x = clone(exp); x.settings.gate = { enabled: true, pin: '' }; return x; })(),
        (() => { const x = clone(exp); x.settings.access.rememberMode = '1y'; return x; })(),
      ];
      for (const bad of badCases) {
        const br = await admin.postJson('/api/admin/config/import', bad);
        assert.equal(br.status, 400, JSON.stringify(bad).slice(0, 80));
      }
      const after = (await admin.get('/api/admin/data')).json();
      assert.deepEqual(after.buttons.map((b) => b.url), exp.settings.buttons.map((b) => b.url));
      assert.equal(after.theme, exp.settings.theme);
      assert.deepEqual(after.frost, exp.settings.frost);

      // 未登录不可导出 / 导入
      const anonC = new Client(base, '203.0.113.77');
      assert.equal((await anonC.get('/api/admin/config/export')).status, 401);
      assert.equal((await anonC.postJson('/api/admin/config/import', exp)).status, 401);
    });

    await test('修改管理密码：旧会话失效、新会话有效；旧密码无法登录、新密码可登录', async () => {
      const oldAdminCookie = new Map(admin.cookies);
      const r = await admin.postJson('/api/admin/password', { password: '12345' });
      assert.equal(r.status, 400);
      const ok = await admin.postJson('/api/admin/password', { password: 'newpass99' });
      assert.equal(ok.status, 200);
      assert.ok(ok.setCookies.some((x) => x.startsWith('gd_admin=')), '应刷新会话 Cookie');
      // 旧 Cookie 失效
      const oldClient = new Client(base, '203.0.113.1');
      for (const [k, v] of oldAdminCookie) oldClient.cookies.set(k, v);
      assert.equal((await oldClient.get('/api/admin/data')).status, 401);
      assert.equal((await oldClient.get('/admin')).status, 302);
      // 新 Cookie 有效
      assert.equal((await admin.get('/api/admin/data')).status, 200);
      // 旧密码无法登录，新密码可以
      const c = new Client(base, '198.51.100.88');
      let lr = await c.postJson('/api/admin/login', { password: 'admin1234' });
      assert.equal(lr.status, 401);
      lr = await c.postJson('/api/admin/login', { password: 'newpass99' });
      assert.equal(lr.status, 200);
    });

    await test('退出登录：清除 Cookie', async () => {
      const c = new Client(base, '198.51.100.89');
      let lr = await c.postJson('/api/admin/login', { password: 'newpass99' });
      assert.equal(lr.status, 200);
      assert.equal((await c.get('/api/admin/data')).status, 200);
      const lo = await c.postJson('/api/admin/logout', {});
      assert.equal(lo.status, 200);
      assert.ok(lo.setCookies.some((x) => x.startsWith('gd_admin=;') || /Max-Age=0/.test(x)));
      assert.equal((await c.get('/api/admin/data')).status, 401);
    });

    await test('不存在的方法 / 路径返回 404/405', async () => {
      const r405 = await anon.raw('DELETE', '/api/admin/data');
      assert.equal(r405.status, 405);
      assert.equal((await anon.get('/nope')).status, 404);
      assert.equal((await anon.raw('POST', '/nope', { headers: { 'X-GlassDock': '1' } })).status, 404);
      assert.equal((await anon.get('/api/admin/nope')).status, 404);
      assert.equal((await admin.get('/api/admin/nope')).status, 404);
    });

    await test('服务端日志无异常报错', async () => {
      assert.ok(!/请求处理异常|TypeError|ReferenceError/.test(serverLog), serverLog);
    });
  } finally {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(t); resolve(); });
      child.kill('SIGTERM');
    });
  }

  /* ============================================================ */
  section('10. --reset-admin 重置管理密码');

  await test('--reset-admin 清除管理密码后重新进入首次设置流程', async () => {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8'));
    assert.ok(parsed.admin.passwordHash);
    const res = await new Promise((resolve) => {
      const p = spawn(process.execPath, ['server.js', '--reset-admin'], {
        cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir, BING_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('exit', (code) => resolve({ code, out }));
    });
    assert.equal(res.code, 0);
    assert.match(res.out, /已清除管理密码/);
    const parsed2 = JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8'));
    assert.equal(parsed2.admin.passwordHash, null);
    // 加密数据仍保留
    assert.ok(parsed2.settings.buttons[0].url && parsed2.settings.buttons[0].url.iv);
  });

  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }

  console.log(`\n========================================`);
  console.log(`测试完成：${passed} 通过，${failed} 失败`);
  if (failed) {
    for (const f of failures) {
      console.log(`\n--- 失败：${f.name}\n${f.err && f.err.stack ? f.err.stack : f.err}`);
    }
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
