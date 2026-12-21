#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { loadOrCreateSecret, deriveKeys } = require('./lib/crypto');
const { Store } = require('./lib/store');
const { WallpaperService } = require('./lib/bing');
const { createApp } = require('./lib/app');

const PORT = Number(process.env.PORT || 4004);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const TRUST_PROXY = !/^(0|false|no|off)$/i.test(process.env.TRUST_PROXY ?? 'true');

function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

  const args = process.argv.slice(2);
  const resetAdmin = args.includes('--reset-admin');

  const master = loadOrCreateSecret(DATA_DIR);
  const keys = deriveKeys(master);

  const store = new Store(DATA_DIR);
  store.load();

  if (resetAdmin) {
    if (!store.data.admin.passwordHash) {
      console.log('[glassdock] 当前尚未设置管理密码，无需重置。');
      return;
    }
    store.data.admin.passwordHash = null;
    store.data.admin.updatedAt = new Date().toISOString();
    store.data.runtime.adminLogin = {};
    store.saveNow();
    console.log('[glassdock] 已清除管理密码。重新启动后将进入首次设置流程（/setup）。');
    return;
  }

  const wallpaper = new WallpaperService({ store, dataDir: DATA_DIR });
  const tokenTtlMs = Number(process.env.TOKEN_TTL_MS) || undefined;
  const app = createApp({ dataDir: DATA_DIR, store, keys, wallpaper, trustProxy: TRUST_PROXY, tokenTtlMs });

  const server = http.createServer(app.handler);
  server.headersTimeout = 25000;
  server.requestTimeout = 120000;
  server.keepAliveTimeout = 65000;

  server.on('error', (err) => {
    console.error('[glassdock] 服务启动失败：', err.message);
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    console.log(`[glassdock] 已启动：监听 ${HOST}:${PORT}，数据目录 ${DATA_DIR}`);
    if (!TRUST_PROXY) console.log('[glassdock] 已关闭反向代理信任（TRUST_PROXY=0），将使用直连 IP');
    wallpaper.start();
  });

  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    try { store.flush(); } catch { /* ignore */ }
    try { wallpaper.stop(); } catch { /* ignore */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.on('unhandledRejection', (err) => {
    console.error('[glassdock] unhandledRejection:', err && err.message ? err.message : err);
  });
}

main();
