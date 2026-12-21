#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * GlassDock 浏览器端到端测试（Playwright + Chromium）。
 * 同时支持生成 docs/screenshots 下的正式截图。
 *
 * 用法：
 *   node tests/e2e.cjs                 # 仅跑 E2E 功能测试
 *   node tests/e2e.cjs --screenshots   # 跑 E2E 并生成正式截图
 *
 * 依赖：playwright（npm i -D playwright && npx playwright install chromium）、openssl
 *       （用于生成临时自签名证书，供本地 HTTPS 占位站点验证 302 跳转后的真实地址栏地址）
 * 说明：测试使用临时数据目录与随机端口，不会改动项目 data/ 目录。
 *       可用 E2E_WALLPAPER=/path/to.jpg 指定上传的自定义壁纸，E2E_BING=0 关闭 Bing 抓取。
 */
'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WANT_SHOTS = process.argv.includes('--screenshots');
const SHOTS_DIR = path.join(ROOT, 'docs', 'screenshots');
const WALLPAPER_SRC = process.env.E2E_WALLPAPER || path.join(ROOT, 'public', 'assets', 'wallpaper-demo.jpg');

const { chromium } = require('playwright');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function step(name) {
  console.log(`  \u2022 ${name}`);
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassdock-e2e-'));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const useBing = process.env.E2E_BING !== '0';
  let serverLog = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      BING_ENABLED: useBing ? 'true' : 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });

  let ready = false;
  for (let i = 0; i < 150; i++) {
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

  const consoleErrors = [];
  const attachWatch = (page, label) => {
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const loc = msg.location() || {};
      // 输错密码 / 锁定返回的 401/423 属预期业务响应，浏览器会记为资源加载失败，不计入错误
      if (/Failed to load resource: the server responded with a status of (401|423)/.test(text)
        && /\/api\/(verify|gate\/verify|admin\/login)$/.test(String(loc.url || '').replace(/^https?:\/\/[^/]+/, ''))) return;
      consoleErrors.push(`[${label}] console.error: ${text}`);
    });
    page.on('pageerror', (err) => consoleErrors.push(`[${label}] pageerror: ${err.message}`));
    page.on('requestfailed', (req) => {
      const u = req.url();
      if (!/example\.com/.test(u)) consoleErrors.push(`[${label}] requestfailed: ${u} ${req.failure() && req.failure().errorText}`);
    });
  };

  const stubRoute = (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    let host = '';
    try { host = new URL(u).hostname; } catch { /* ignore */ }
    if (/(^|\.)example\.com$/.test(host)) {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>stub</title><h1>Destination</h1>' });
    }
    return route.continue();
  };

  // 本地占位站点：302 跳转后的目标域名由 --host-resolver-rules 解析到 127.0.0.1，
  // 由本地 HTTP/HTTPS 桩服务返回占位页（Playwright 路由不会拦截重定向后的请求）。
  const stubHandler = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<!doctype html><title>stub</title><h1>Destination</h1>');
  };
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassdock-cert-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', path.join(certDir, 'key.pem'),
    '-out', path.join(certDir, 'cert.pem'),
    '-days', '2', '-subj', '/CN=*.example.com',
    '-addext', 'subjectAltName=DNS:*.example.com,DNS:example.com,IP:127.0.0.1',
  ], { stdio: 'ignore' });
  const stubHttp = http.createServer(stubHandler);
  const stubHttps = https.createServer({
    key: fs.readFileSync(path.join(certDir, 'key.pem')),
    cert: fs.readFileSync(path.join(certDir, 'cert.pem')),
  }, stubHandler);
  await new Promise((resolve) => stubHttp.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => stubHttps.listen(0, '127.0.0.1', resolve));
  const stubHttpPort = stubHttp.address().port;
  const stubHttpsPort = stubHttps.address().port;

  const launchOpts = {
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--force-device-scale-factor=1',
      '--ignore-certificate-errors',
      '--host-resolver-rules=MAP *.example.com 127.0.0.1',
    ],
  };
  if (fs.existsSync('/usr/bin/chromium')) launchOpts.executablePath = '/usr/bin/chromium';
  const browser = await chromium.launch(launchOpts);
  const report = [];
  const ok = (msg) => { report.push(msg); console.log(`  \u2713 ${msg}`); };

  try {
    // 等待 Bing 壁纸（用于 setup 截图更真实；失败也不影响测试）
    if (WANT_SHOTS && useBing) {
      for (let i = 0; i < 60; i++) {
        if (fs.readdirSync(dataDir).some((f) => /^wallpaper-bing-\d{8}\.jpg$/.test(f))) break;
        await sleep(150);
      }
    }

    /* ================= Phase 1: 真实 UI 端到端 ================= */
    step('Phase 1: 首次设置 → 管理设置 → 首页/PIN 弹窗/跳转/记住 → gate → 登录退出');

    const ctxAdmin = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    const admin = await ctxAdmin.newPage();
    attachWatch(admin, 'admin');

    // --- 首次访问 → /setup ---
    await admin.goto(base + '/');
    assert.ok(admin.url().endsWith('/setup'), `首次访问应跳转 /setup，实际 ${admin.url()}`);
    await admin.waitForSelector('#pw1');
    if (WANT_SHOTS) {
      fs.mkdirSync(SHOTS_DIR, { recursive: true });
      await admin.waitForLoadState('networkidle');
      await admin.waitForTimeout(400);
      await admin.screenshot({ path: path.join(SHOTS_DIR, 'setup.png') });
      ok('截图 setup.png');
    }
    // 前端校验
    await admin.fill('#pw1', '123');
    await admin.fill('#pw2', '123');
    await admin.click('#submitBtn');
    await admin.waitForSelector('#err.show');
    assert.match(await admin.locator('#err').textContent(), /至少 6 位/);
    await admin.fill('#pw1', 'Admin#2026');
    await admin.fill('#pw2', 'Admin#2027');
    await admin.click('#submitBtn');
    assert.match(await admin.locator('#err').textContent(), /不一致/);
    await admin.fill('#pw2', 'Admin#2026');
    await admin.click('#submitBtn');
    await admin.waitForURL('**/admin');
    await admin.waitForSelector('#btnRows .brow');
    ok('首次设置管理密码（前端校验 + 保存并进入管理页）');

    // --- 管理页：默认 4 个按钮 ---
    assert.equal(await admin.locator('#btnRows .brow').count(), 4);
    const rows = admin.locator('#btnRows .brow');
    const fillRow = async (i, name, url, pin) => {
      const row = rows.nth(i);
      await row.locator('.r-name').fill(name);
      await row.locator('.r-url').fill(url);
      if (pin) await row.locator('.r-pin').fill(pin);
    };
    const PAN_URL = `https://pan.example.com:${stubHttpsPort}/drive`;
    const DL_URL = `http://dl.example.com:${stubHttpPort}/qb`;
    await fillRow(0, '我的网盘', PAN_URL, '1234');
    await fillRow(1, '影音中心', `https://media.example.com:${stubHttpsPort}/`, '4321');
    await fillRow(2, '下载任务', DL_URL, '');
    await fillRow(3, '相册', `https://photos.example.com:${stubHttpsPort}/`);

    // PIN 显示/隐藏
    await rows.nth(0).locator('.r-show').click();
    assert.equal(await rows.nth(0).locator('.r-pin').getAttribute('type'), 'text');
    assert.equal(await rows.nth(0).locator('.r-show').textContent(), '隐藏');
    await rows.nth(0).locator('.r-show').click();
    assert.equal(await rows.nth(0).locator('.r-pin').getAttribute('type'), 'password');
    // PIN 清除 + 重填
    await rows.nth(1).locator('.r-clear').click();
    assert.equal(await rows.nth(1).locator('.r-pin').inputValue(), '');
    await rows.nth(1).locator('.r-pin').fill('4321');
    assert.ok(await rows.nth(1).locator('.r-clear').evaluate((el) => el.classList.contains('shown')));
    ok('按钮设置：填写名称/链接/PIN、显示/隐藏、清除');

    // 风格切换
    await admin.locator('.theme-card[data-theme="wood"]').click();
    assert.ok(await admin.locator('.theme-card[data-theme="wood"]').evaluate((el) => el.classList.contains('selected')));
    assert.ok(await admin.locator('.theme-radio[value="wood"]').isChecked());
    await admin.locator('.theme-card[data-theme="glass"]').click();
    assert.ok(await admin.locator('.theme-card[data-theme="glass"]').evaluate((el) => el.classList.contains('selected')));
    ok('按钮风格切换（玻璃 ↔ 胡桃木板）');

    // 壁纸：上传并启用
    assert.ok(fs.existsSync(WALLPAPER_SRC), `缺少测试壁纸 ${WALLPAPER_SRC}`);
    await admin.locator('#wpFile').setInputFiles(WALLPAPER_SRC);
    assert.ok((await admin.locator('#wpFileName').textContent()).includes(path.basename(WALLPAPER_SRC)), '应显示所选文件名');
    await admin.locator('#wpUpload').click();
    await admin.waitForFunction(() => document.getElementById('wpStatus').classList.contains('ok'), null, { timeout: 20000 });
    assert.match(await admin.locator('#wpStatus').textContent(), /已上传并启用/);
    await admin.waitForFunction(() => {
      const img = document.querySelector('#wpThumb img');
      return img && img.complete && img.naturalWidth > 0;
    });
    ok('壁纸上传并启用（真实文件上传 + 缩略图预览）');

    // 毛玻璃滑块
    await admin.locator('#blurRange').evaluate((el) => { el.value = '14'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await admin.locator('#shadeRange').evaluate((el) => { el.value = '26'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await admin.locator('#blurVal').textContent(), '14px');
    assert.equal(await admin.locator('#shadeVal').textContent(), '26%');
    ok('壁纸毛玻璃滑块联动（14px / 26%）');

    // 首页访问密码 UI 联动（开关本体视觉隐藏，点击可见的滑块）
    const toggleSwitch = async (id, on) => {
      const input = admin.locator('#' + id);
      if ((await input.isChecked()) !== on) {
        await admin.locator(`label.switch:has(#${id}) span`).click();
      }
      assert.equal(await input.isChecked(), on, `#${id} 应处于${on ? '开启' : '关闭'}状态`);
    };
    await toggleSwitch('gateSwitch', true);
    assert.ok(await admin.locator('#gatePinRow').isVisible());
    assert.ok(!(await admin.locator('#gateOffHint').isVisible()));
    await admin.locator('#gatePin').fill('2468');
    await admin.locator('#gatePinShow').click();
    assert.equal(await admin.locator('#gatePin').getAttribute('type'), 'text');
    await admin.locator('#gatePinShow').click();
    await admin.locator('#gatePinClear').click();
    assert.equal(await admin.locator('#gatePin').inputValue(), '');
    await admin.locator('#gatePin').fill('2468');
    await toggleSwitch('gateSwitch', false);
    assert.ok(await admin.locator('#gateOffHint').isVisible());
    assert.ok(!(await admin.locator('#gatePinRow').isVisible()));
    // 记住验证自定义天数联动
    await admin.locator('#rememberMode').selectOption('custom');
    assert.ok(await admin.locator('#customDaysWrap').isVisible());
    await admin.locator('#rememberCustomDays').fill('45');
    assert.match(await admin.locator('#rememberStatus').textContent(), /45 天/);
    await admin.locator('#rememberMode').selectOption('permanent');
    ok('首页访问密码与记住验证的界面联动');

    // 保存
    await admin.click('#saveBtn');
    await admin.waitForFunction(() => document.getElementById('saveStatus').classList.contains('ok'), null, { timeout: 10000 });
    assert.match(await admin.locator('#saveStatus').textContent(), /已保存/);
    ok('保存设置成功');

    // --- 首页（桌面匿名上下文） ---
    const ctxHome = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    await ctxHome.route('**/*', stubRoute);
    const home = await ctxHome.newPage();
    attachWatch(home, 'home');
    await home.goto(base + '/');
    await home.waitForLoadState('networkidle');
    assert.equal(await home.locator('.btn').count(), 4);
    assert.equal(await home.locator('.btn[data-pin="1"]').count(), 2);
    assert.equal(await home.locator('.btn .lock').count(), 2);
    assert.equal(await home.locator('.btn').nth(0).locator('.lbl').textContent(), '我的网盘');
    assert.equal(await home.evaluate(() => document.body.className), 'theme-glass');
    const bgStyle = await home.evaluate(() => getComputedStyle(document.getElementById('bg')).backgroundImage);
    assert.match(bgStyle, /\/wallpaper\?v=\d+/);
    const frostStyle = await home.evaluate(() => getComputedStyle(document.getElementById('frost')).backdropFilter || getComputedStyle(document.getElementById('frost')).webkitBackdropFilter);
    assert.match(frostStyle, /blur\(14px\)/);
    ok('首页渲染：按钮网格、锁角标、壁纸与毛玻璃参数生效');

    // 无密码按钮直接跳转
    await Promise.all([
      home.waitForURL(DL_URL),
      home.locator('.btn', { hasText: '下载任务' }).click(),
    ]);
    ok('无密码按钮点击直接跳转（302）');

    // 有密码按钮 → 弹窗 → 输错 → 输对 → 跳转
    await home.goto(base + '/');
    await home.locator('.btn', { hasText: '我的网盘' }).click();
    await home.waitForSelector('#modal.show');
    assert.equal(await home.locator('#mTitle').textContent(), '我的网盘');
    await sleep(150);
    await home.keyboard.type('0000');
    await home.waitForSelector('#mErr.show');
    assert.match(await home.locator('#mErr').textContent(), /还可尝试 4 次/);
    assert.equal(await home.locator('#mErr').evaluate((el) => getComputedStyle(el).display), 'block');
    await sleep(150);
    await home.keyboard.type('1234');
    await home.waitForURL(PAN_URL);
    ok('密码弹窗：输错提示剩余次数 → 输对立即跳转');

    // 记住验证：再次访问直接跳转，无弹窗
    await home.goto(base + '/');
    const panBtn = home.locator('.btn', { hasText: '我的网盘' });
    assert.equal(await panBtn.getAttribute('data-remembered'), '1');
    await Promise.all([
      home.waitForURL(PAN_URL),
      panBtn.click(),
    ]);
    const modalOpened = await home.evaluate(() => !!document.querySelector('#modal.show'));
    assert.equal(modalOpened, false);
    ok('记住验证：已记住的浏览器再次点击直接跳转');

    // 新浏览器：取消 / Esc 关闭弹窗
    const ctxOther = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    await ctxOther.route('**/*', stubRoute);
    const other = await ctxOther.newPage();
    attachWatch(other, 'other');
    await other.goto(base + '/');
    await other.locator('.btn', { hasText: '影音中心' }).click();
    await other.waitForSelector('#modal.show');
    await other.click('#mCancel');
    await other.waitForSelector('#modal', { state: 'hidden' });
    await other.locator('.btn', { hasText: '影音中心' }).click();
    await other.waitForSelector('#modal.show');
    await other.keyboard.press('Escape');
    await other.waitForSelector('#modal', { state: 'hidden' });
    ok('PIN 弹窗：取消按钮 / Esc 关闭');

    // 管理端修改密码 → 旧记住验证失效
    await admin.locator('#btnRows .brow').nth(0).locator('.r-pin').fill('5678');
    await admin.click('#saveBtn');
    await admin.waitForFunction(() => {
      const el = document.getElementById('saveStatus');
      return el.classList.contains('ok') && /已保存/.test(el.textContent);
    });
    await home.goto(base + '/');
    assert.equal(await home.locator('.btn', { hasText: '我的网盘' }).getAttribute('data-remembered'), '0');
    await home.locator('.btn', { hasText: '我的网盘' }).click();
    await home.waitForSelector('#modal.show');
    await sleep(150);
    await home.keyboard.type('5678');
    await home.waitForURL(PAN_URL);
    ok('修改按钮密码后旧免密记录失效，需重新验证');

    // --- 管理端开启首页访问密码 ---
    await toggleSwitch('gateSwitch', true);
    await admin.locator('#gatePin').fill('2468');
    await admin.click('#saveBtn');
    await admin.waitForFunction(() => {
      const el = document.getElementById('saveStatus');
      return el.classList.contains('ok') && /已保存/.test(el.textContent);
    });

    const ctxGate = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await ctxGate.route('**/*', stubRoute);
    const gatePage = await ctxGate.newPage();
    attachWatch(gatePage, 'gate');
    await gatePage.goto(base + '/');
    await gatePage.waitForSelector('#gate.show');
    assert.equal(await gatePage.locator('.btn').count(), 0);
    assert.equal(await gatePage.locator('#modal').count(), 0);
    assert.ok((await gatePage.evaluate(() => document.body.className)).includes('gate-mode'));
    await sleep(200);
    await gatePage.keyboard.type('0000');
    await gatePage.waitForSelector('#gErr.show');
    assert.match(await gatePage.locator('#gErr').textContent(), /还可尝试 4 次/);
    await sleep(150);
    await gatePage.keyboard.type('2468');
    await gatePage.waitForSelector('.btn');
    assert.equal(await gatePage.locator('.btn').count(), 4);
    assert.ok(!(await gatePage.evaluate(() => document.body.className)).includes('gate-mode'));
    await Promise.all([
      gatePage.waitForURL(DL_URL),
      gatePage.locator('.btn', { hasText: '下载任务' }).click(),
    ]);
    await gatePage.goto(base + '/');
    await gatePage.waitForSelector('.btn');
    ok('首页访问密码：错误提示剩余次数 → 正确后整页显示按钮并记住本浏览器');

    // 管理端关闭 gate
    await toggleSwitch('gateSwitch', false);
    await admin.click('#saveBtn');
    await admin.waitForFunction(() => {
      const el = document.getElementById('saveStatus');
      return el.classList.contains('ok') && /已保存/.test(el.textContent);
    });

    // --- 退出登录 / 登录页 ---
    await admin.click('#logoutBtn');
    await admin.waitForURL('**/login');
    await admin.waitForSelector('#pw');
    if (WANT_SHOTS) {
      await admin.waitForTimeout(300);
      await admin.screenshot({ path: path.join(SHOTS_DIR, 'login.png') });
      ok('截图 login.png');
    }
    await admin.fill('#pw', 'wrong-pass');
    await admin.click('#submitBtn');
    await admin.waitForSelector('#err.show');
    assert.match(await admin.locator('#err').textContent(), /还可尝试 9 次/);
    await admin.fill('#pw', 'Admin#2026');
    await admin.click('#submitBtn');
    await admin.waitForURL('**/admin');
    await admin.waitForSelector('#btnRows .brow');
    ok('退出登录 → 登录页错误提示剩余次数 → 正确密码重新进入');

    /* ================= Phase 2: 正式截图 ================= */
    if (WANT_SHOTS) {
      step('Phase 2: 通过真实服务与真实浏览器生成 docs/screenshots 正式截图');
      fs.mkdirSync(SHOTS_DIR, { recursive: true });

      const api = ctxAdmin.request;
      const apiGet = async (p) => {
        const r = await api.get(base + p);
        assert.equal(r.status(), 200, `GET ${p} -> ${r.status()}`);
        return r.json();
      };
      const apiPost = async (p, data) => {
        const r = await api.post(base + p, { data, headers: { 'X-GlassDock': '1' } });
        const j = await r.json();
        assert.equal(r.status(), 200, `POST ${p} -> ${r.status()} ${JSON.stringify(j)}`);
        return j;
      };
      const current = await apiGet('/api/admin/data');
      const baseFromCurrent = (over = {}) => {
        const data = {
          buttonCount: current.buttonCount,
          buttons: current.buttons.map((b) => ({ id: b.id, name: b.name, url: b.url, pin: b.pin })),
          theme: current.theme,
          wallpaper: { mode: current.wallpaper.mode },
          frost: { ...current.frost },
          access: { ...current.access },
          gate: { enabled: current.gate.enabled, pin: current.gate.pin },
          ...over,
        };
        return data;
      };
      const save = async (payload) => {
        const r = await apiPost('/api/admin/settings', payload);
        Object.assign(current, r.data);
        return r.data;
      };
      const setButtons = async (list, over = {}) => {
        const buttons = list.map(([name, url, pin], i) => ({
          id: current.buttons[i] ? current.buttons[i].id : '',
          name, url, pin: pin || '',
        }));
        if (buttons.length !== list.length) throw new Error('button length');
        return save(baseFromCurrent({ buttonCount: list.length, buttons, ...over }));
      };

      // 清理失败/锁定记录
      await apiPost('/api/admin/records/unlock', { all: true });

      const buttons10 = [
        ['我的网盘', 'https://pan.example.com/drive', '1234'],
        ['影音中心', 'https://media.example.com/', '4321'],
        ['下载任务', 'http://dl.example.com:8080/qb', ''],
        ['相册', 'https://photos.example.com/', ''],
        ['工作台', 'https://work.example.com/', '2468'],
        ['工具箱', 'https://tools.example.com/', ''],
        ['软路由', 'http://router.example.com/', ''],
        ['NAS 管理', 'https://nas.example.com/', ''],
        ['博客后台', 'https://blog.example.com/admin', ''],
        ['密码库', 'https://vault.example.com/', '9753'],
      ];

      const shotHome = async (file, { width, height, mobile = false, dsf = 1 }) => {
        const ctx = await browser.newContext({ ignoreHTTPSErrors: true,
          viewport: { width, height },
          deviceScaleFactor: dsf,
          isMobile: mobile,
          hasTouch: mobile,
        });
        const page = await ctx.newPage();
        attachWatch(page, file);
        await page.goto(base + '/');
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(450);
        await page.screenshot({ path: path.join(SHOTS_DIR, file) });
        await ctx.close();
        ok(`截图 ${file}`);
      };

      // 10 按钮 · 玻璃主题
      await setButtons(buttons10, {
        theme: 'glass',
        wallpaper: { mode: 'custom' },
        frost: { blur: 14, shade: 26 },
        gate: { enabled: false, pin: current.gate.pin || '2468' },
      });
      await shotHome('home-glass-desktop.png', { width: 1280, height: 800 });
      await shotHome('home-glass-mobile.png', { width: 390, height: 844, mobile: true, dsf: 2 });

      // PIN 弹窗（玻璃主题）
      for (const [file, opts] of [
        ['pin-modal-desktop.png', { width: 1280, height: 800 }],
        ['pin-modal-mobile.png', { width: 390, height: 844, mobile: true, dsf: 2 }],
      ]) {
        const ctx = await browser.newContext({ ignoreHTTPSErrors: true,
          viewport: { width: opts.width, height: opts.height },
          deviceScaleFactor: opts.dsf || 1,
          isMobile: !!opts.mobile,
          hasTouch: !!opts.mobile,
        });
        const page = await ctx.newPage();
        attachWatch(page, file);
        await page.goto(base + '/');
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(350);
        await page.locator('.btn', { hasText: '我的网盘' }).click();
        await page.waitForSelector('#modal.show');
        await sleep(150);
        await page.keyboard.type('12');
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(SHOTS_DIR, file) });
        await ctx.close();
        ok(`截图 ${file}`);
      }

      // 10 按钮 · 实木胡桃木板
      await save(baseFromCurrent({ theme: 'wood' }));
      await shotHome('home-wood-desktop.png', { width: 1280, height: 800 });
      await shotHome('home-wood-mobile.png', { width: 390, height: 844, mobile: true, dsf: 2 });

      // 首页访问密码（玻璃主题）
      await save(baseFromCurrent({ theme: 'glass', gate: { enabled: true, pin: '2468' } }));
      await shotHome('gate-desktop.png', { width: 1280, height: 800 });
      {
        const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
        const page = await ctx.newPage();
        attachWatch(page, 'gate-mobile.png');
        await page.goto(base + '/');
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(400);
        await page.keyboard.type('24');
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(SHOTS_DIR, 'gate-mobile.png') });
        await ctx.close();
        ok('截图 gate-mobile.png');
      }

      // 管理页截图：4 个按钮 + gate 关闭
      const buttons4 = buttons10.slice(0, 4);
      await save(baseFromCurrent({
        buttonCount: 4,
        buttons: buttons4.map(([name, url, pin], i) => ({ id: current.buttons[i].id, name, url, pin })),
        theme: 'glass',
        frost: { blur: 14, shade: 26 },
        gate: { enabled: false, pin: '2468' },
      }));

      const storage = await ctxAdmin.storageState();
      for (const [file, opts] of [
        ['admin-desktop.png', { width: 1280, height: 800, dsf: 1, mobile: false }],
        ['admin-mobile.png', { width: 390, height: 844, dsf: 2, mobile: true }],
      ]) {
        const ctx = await browser.newContext({ ignoreHTTPSErrors: true,
          viewport: { width: opts.width, height: opts.height },
          deviceScaleFactor: opts.dsf,
          isMobile: opts.mobile,
          hasTouch: opts.mobile,
          storageState: storage,
        });
        const page = await ctx.newPage();
        attachWatch(page, file);
        await page.goto(base + '/admin');
        await page.waitForSelector('#btnRows .brow');
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(SHOTS_DIR, file), fullPage: true });
        await ctx.close();
        ok(`截图 ${file}`);
      }
    }

    /* ================= 控制台错误检查 ================= */
    assert.deepEqual(consoleErrors, [], '浏览器不应出现任何 console error / CSP 违规 / 资源加载失败：\n' + consoleErrors.join('\n'));
    ok('全流程浏览器零 console error / 零 CSP 违规 / 零资源加载失败');

    console.log(`\nE2E 通过：${report.length} 项检查`);
    if (WANT_SHOTS) {
      console.log('\n截图文件：');
      for (const f of fs.readdirSync(SHOTS_DIR).sort()) {
        const st = fs.statSync(path.join(SHOTS_DIR, f));
        console.log(`  ${f}  ${(st.size / 1024).toFixed(0)} KB`);
      }
    }
  } catch (err) {
    console.error('\nE2E 失败：', err);
    if (consoleErrors.length) console.error('浏览器错误：\n' + consoleErrors.join('\n'));
    console.error('服务日志：\n' + serverLog.slice(-3000));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    await new Promise((resolve) => { stubHttp.close(() => resolve()); setTimeout(resolve, 500); });
    await new Promise((resolve) => { stubHttps.close(() => resolve()); setTimeout(resolve, 500); });
    try { fs.rmSync(certDir, { recursive: true, force: true }); } catch { /* ignore */ }
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(t); resolve(); });
      child.kill('SIGTERM');
    });
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
