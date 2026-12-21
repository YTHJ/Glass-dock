'use strict';

const zlib = require('node:zlib');

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function csp(nonce) {
  const style = nonce ? `style-src 'self' 'nonce-${nonce}'` : "style-src 'self'";
  return [
    "default-src 'self'",
    "script-src 'self'",
    style,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function setBaseHeaders(res) {
  for (const [k, v] of Object.entries(BASE_HEADERS)) {
    if (!res.hasHeader(k)) res.setHeader(k, v);
  }
}

function parseCookies(req) {
  const out = Object.create(null);
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of String(raw).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function serializeCookie(name, value, opts = {}) {
  let str = `${name}=${encodeURIComponent(value)}`;
  str += `; Path=${opts.path || '/'}`;
  if (opts.httpOnly !== false) str += '; HttpOnly';
  str += `; SameSite=${opts.sameSite || 'Lax'}`;
  if (typeof opts.maxAge === 'number') {
    str += `; Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`;
    if (opts.maxAge <= 0) str += '; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
  }
  if (opts.secure) str += '; Secure';
  return str;
}

function normalizeIp(ip) {
  if (!ip) return '';
  let s = String(ip).trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  // [IPv6]:port 形式
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) s = s.slice(1, end);
  }
  return s;
}

function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) {
      const first = xff.split(',')[0].trim();
      if (first) return normalizeIp(first);
    }
  }
  return normalizeIp(req.socket.remoteAddress || '');
}

function isSecureRequest(req, trustProxy) {
  if (req.socket && req.socket.encrypted) return true;
  if (trustProxy) {
    const proto = req.headers['x-forwarded-proto'];
    if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') return true;
  }
  return false;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    let tooLarge = false;
    const fail = (code) => {
      if (done) return;
      done = true;
      const err = new Error(code);
      err.code = code;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (tooLarge) return; // 超限后继续排空请求体，避免客户端收到 EPIPE，等 end 后统一拒绝
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      if (tooLarge) { fail('BODY_TOO_LARGE'); return; }
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => fail('BODY_ERROR'));
    req.on('aborted', () => fail('BODY_ABORTED'));
    req.on('close', () => {
      if (!done && !req.complete) fail('BODY_ABORTED');
    });
  });
}

async function readJson(req, limit = 256 * 1024) {
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (!type.startsWith('application/json')) {
    const err = new Error('UNSUPPORTED_MEDIA_TYPE');
    err.code = 'UNSUPPORTED_MEDIA_TYPE';
    throw err;
  }
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    const obj = JSON.parse(buf.toString('utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      const err = new Error('BAD_JSON');
      err.code = 'BAD_JSON';
      throw err;
    }
    return obj;
  } catch (e) {
    if (e.code === 'BAD_JSON') throw e;
    const err = new Error('BAD_JSON');
    err.code = 'BAD_JSON';
    throw err;
  }
}

function acceptsGzip(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  return /\bgzip\b/i.test(ae);
}

function sendBuffer(req, res, status, buf, headers) {
  let out = buf;
  const h = { ...headers };
  if (buf.length > 1024 && acceptsGzip(req)) {
    out = zlib.gzipSync(buf, { level: 6 });
    h['Content-Encoding'] = 'gzip';
    h['Vary'] = 'Accept-Encoding';
  } else if (buf.length > 1024) {
    h['Vary'] = 'Accept-Encoding';
  }
  h['Content-Length'] = out.length;
  setBaseHeaders(res);
  res.writeHead(status, h);
  if (req.method === 'HEAD') res.end();
  else res.end(out);
}

function sendJson(req, res, status, obj, headers = {}) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers };
  sendBuffer(req, res, status, buf, h);
}

function sendHtml(req, res, status, html, { nonce = null, noStore = true, autoFocus = false } = {}) {
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': csp(nonce),
  };
  headers['Cache-Control'] = noStore ? 'no-store' : 'no-cache';
  sendBuffer(req, res, status, Buffer.from(html, 'utf8'), headers);
}

function sendText(req, res, status, text, headers = {}) {
  const h = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers };
  sendBuffer(req, res, status, Buffer.from(String(text), 'utf8'), h);
}

function sendRedirect(req, res, location, status = 302, headers = {}) {
  setBaseHeaders(res);
  const h = {
    Location: location,
    'Cache-Control': 'no-store',
    'Content-Type': 'text/html; charset=utf-8',
    ...headers,
  };
  res.writeHead(status, h);
  res.end('<!doctype html><meta charset="utf-8"><title>Redirect</title>');
}

/** 写接口 CSRF 校验：要求自定义头 + 同源 Origin/Referer/Sec-Fetch-Site */
function sameOriginPost(req) {
  if (String(req.headers['x-glassdock'] || '') !== '1') return false;
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const host = String(req.headers.host || '');
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== host) return false;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer && !origin) {
    try {
      if (new URL(referer).host !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

module.exports = {
  csp,
  setBaseHeaders,
  parseCookies,
  serializeCookie,
  normalizeIp,
  clientIp,
  isSecureRequest,
  readBody,
  readJson,
  acceptsGzip,
  sendBuffer,
  sendJson,
  sendHtml,
  sendText,
  sendRedirect,
  sameOriginPost,
};
