'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** 读取或生成 /data/secret.key（32 字节随机主密钥，十六进制保存，权限 600） */
function loadOrCreateSecret(dataDir) {
  const keyPath = path.join(dataDir, 'secret.key');
  try {
    const hex = fs.readFileSync(keyPath, 'utf8').trim();
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new Error('secret.key 内容无效（应为 64 位十六进制），请从备份恢复，不要删除该文件');
    }
    return Buffer.from(hex, 'hex');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const key = crypto.randomBytes(32);
    fs.writeFileSync(keyPath, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
    return key;
  }
}

/** 从主密钥派生加密子密钥与签名子密钥 */
function deriveKeys(master) {
  const encKey = Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from('glassdock:enc:v1'), 32));
  const macKey = Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from('glassdock:mac:v1'), 32));
  return { encKey, macKey };
}

/** AES-256-GCM 加密文本 */
function encryptText(plain, encKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
  };
}

/** AES-256-GCM 解密文本；失败返回 null（不抛出细节） */
function decryptText(obj, encKey) {
  if (!obj || typeof obj !== 'object') return null;
  try {
    const iv = Buffer.from(String(obj.iv || ''), 'base64');
    const tag = Buffer.from(String(obj.tag || ''), 'base64');
    const data = Buffer.from(String(obj.data || ''), 'base64');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** scrypt 哈希管理密码 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, SCRYPT_PARAMS);
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** 校验管理密码（常量时间比较） */
function verifyPassword(password, stored) {
  try {
    if (typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    if (N < 1024 || N > 1048576 || r < 1 || r > 32 || p < 1 || p > 16) return false;
    if (salt.length < 8 || expected.length < 16) return false;
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N, r, p, maxmem: Math.max(64 * 1024 * 1024, 128 * N * r * 2),
    });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 字符串常量时间比较 */
function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) {
    // 仍做一次比较，避免长度差异带来的时延差过小
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlDecode(str) {
  let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

/** 签发带 HMAC-SHA256 签名的 Cookie 载荷（不加密，不含敏感明文） */
function signPayload(obj, macKey) {
  const body = b64url(Buffer.from(JSON.stringify(obj), 'utf8'));
  const sig = b64url(crypto.createHmac('sha256', macKey).update(body).digest());
  return body + '.' + sig;
}

/** 校验签名载荷；失败返回 null */
function verifySigned(token, macKey) {
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!body || !sig || body.length > 2048 || sig.length > 128) return null;
  try {
    const expect = b64url(crypto.createHmac('sha256', macKey).update(body).digest());
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const obj = JSON.parse(b64urlDecode(body).toString('utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

/** 由密文计算短指纹（密文变化 = 指纹变化，用于使旧记住凭证失效） */
function fingerprint(macKey, label, value) {
  return crypto.createHmac('sha256', macKey)
    .update(label + '\u0000' + String(value || ''))
    .digest('hex')
    .slice(0, 24);
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function newId() {
  return 'b_' + crypto.randomBytes(4).toString('hex');
}

module.exports = {
  loadOrCreateSecret,
  deriveKeys,
  encryptText,
  decryptText,
  hashPassword,
  verifyPassword,
  safeEqualStr,
  signPayload,
  verifySigned,
  fingerprint,
  randomHex,
  newId,
};
