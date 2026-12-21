'use strict';

const fs = require('node:fs');
const path = require('node:path');

const UA = 'Mozilla/5.0 (compatible; GlassDock/1.0; +https://github.com/YTHJ/Glass-dock)';

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** 壁纸服务：Bing 每日壁纸抓取 + 本地缓存；自定义图片由管理端上传 */
class WallpaperService {
  constructor({ store, dataDir, log = console, env = process.env }) {
    this.store = store;
    this.dataDir = dataDir;
    this.log = log;
    this.enabled = !/^(0|false|no|off)$/i.test(env.BING_ENABLED ?? 'true');
    this.mkt = env.BING_MKT || 'zh-CN';
    this.base = env.BING_BASE || 'https://www.bing.com';
    this._busy = false;
    this._timer = null;
  }

  start() {
    if (!this.enabled) return;
    this._timer = setInterval(() => {
      this.ensure().catch(() => {});
    }, 60 * 60 * 1000);
    if (this._timer.unref) this._timer.unref();
    this.ensure().catch((err) => {
      this.log.warn('[wallpaper] 获取 Bing 每日壁纸失败（将使用上次缓存）:', err.message);
    });
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
  }

  todayStr() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }

  async ensure(force = false) {
    if (!this.enabled || this._busy) return;
    this._busy = true;
    try {
      const st = this.store.data.settings.wallpaper;
      if (!force && st.mode !== 'bing') return;
      const today = this.todayStr();
      if (!force && st.bing && st.bing.date === today && st.bing.file) {
        try {
          fs.accessSync(path.join(this.dataDir, st.bing.file), fs.constants.R_OK);
          return;
        } catch { /* 文件缺失则重新抓取 */ }
      }
      const metaUrl = `${this.base}/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=${encodeURIComponent(this.mkt)}`;
      const metaRes = await fetch(metaUrl, {
        signal: AbortSignal.timeout(15000),
        headers: { 'user-agent': UA, accept: 'application/json' },
      });
      if (!metaRes.ok) throw new Error(`Bing API HTTP ${metaRes.status}`);
      const json = await metaRes.json();
      const img = json && Array.isArray(json.images) ? json.images[0] : null;
      if (!img || typeof img.url !== 'string' || !img.url) throw new Error('Bing API 返回内容异常');

      let imgUrl = img.url.startsWith('/') ? `https://www.bing.com${img.url}` : img.url;
      const parsed = new URL(imgUrl);
      if (parsed.protocol !== 'https:' || !/(^|\.)bing\.com$/i.test(parsed.hostname)) {
        throw new Error('Bing 壁纸地址异常');
      }
      const imgRes = await fetch(parsed.toString(), {
        signal: AbortSignal.timeout(30000),
        headers: { 'user-agent': UA, accept: 'image/*' },
      });
      if (!imgRes.ok) throw new Error(`Bing 图片 HTTP ${imgRes.status}`);
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.length < 1024 || buf.length > 30 * 1024 * 1024) throw new Error('Bing 图片大小异常');
      if (!(buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF)) throw new Error('Bing 图片格式异常');

      const file = `wallpaper-bing-${/^\d{8}$/.test(img.startdate || '') ? img.startdate : today}.jpg`;
      const target = path.join(this.dataDir, file);
      fs.writeFileSync(target, buf, { mode: 0o600 });

      // 清理旧的 Bing 缓存文件
      let names = [];
      try { names = fs.readdirSync(this.dataDir); } catch {}
      for (const name of names) {
        if (/^wallpaper-bing-\d{8}\.jpg$/.test(name) && name !== file) {
          try { fs.unlinkSync(path.join(this.dataDir, name)); } catch {}
        }
      }

      st.bing = { date: today, file };
      st.version = (st.version || 1) + 1;
      this.store.saveNow();
      this.log.log(`[wallpaper] 已更新 Bing 每日壁纸（${today}）`);
    } finally {
      this._busy = false;
    }
  }

  /** 保存自定义壁纸并立即启用 */
  setCustom(buf, ext, mime) {
    const file = `wallpaper-custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${ext}`;
    fs.writeFileSync(path.join(this.dataDir, file), buf, { mode: 0o600 });
    const st = this.store.data.settings.wallpaper;
    if (st.custom && st.custom.file) {
      try { fs.unlinkSync(path.join(this.dataDir, st.custom.file)); } catch {}
    }
    st.custom = { file, mime };
    st.mode = 'custom';
    st.version = (st.version || 1) + 1;
    this.store.saveNow();
    return st;
  }

  /** 当前应展示的壁纸文件（不存在返回 null） */
  current() {
    const st = this.store.data.settings.wallpaper;
    let meta = null;
    if (st.mode === 'custom' && st.custom) meta = st.custom;
    else if (st.mode === 'bing' && st.bing) meta = st.bing;
    if (!meta || !meta.file) return null;
    const file = path.join(this.dataDir, meta.file);
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch {
      return null;
    }
    return {
      file,
      name: meta.file,
      version: st.version,
      mime: MIME_BY_EXT[path.extname(meta.file).toLowerCase()] || meta.mime || 'image/jpeg',
    };
  }
}

module.exports = { WallpaperService };
