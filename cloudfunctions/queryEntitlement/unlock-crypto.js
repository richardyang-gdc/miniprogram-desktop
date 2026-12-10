/**
 * 激活码验签核心（云函数侧，Node crypto 实现）
 *
 * 与 src/common/unlock-crypto.js（小程序纯 JS 实现）共享：
 *   - payload 结构 [v:1][uid:8][count:1][(s:1,e:2大端)*count][n:4]
 *   - Base64URL 编码、uid 摘要（SHA256 前 8 字节）、ECDSA P-256 签名覆盖整个 payload
 * 两端实现可不同，以测试向量逐条一致为准（设计 §5.3，工具 tools/gen-activation-code.js）。
 *
 * 密钥：公钥从环境变量 UNLOCK_PUBLIC_KEY（PEM SPKI）读取，私钥只在管理员签发工具。
 */
'use strict';
const crypto = require('crypto');

var SCOPE_IDS = { 'layout-tools':1, 'minimalist_timer':2, 'palette':3, 'idphoto':4 };
var SCOPE_BY_ID = { 1:'layout-tools', 2:'minimalist_timer', 3:'palette', 4:'idphoto' };
var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function bytesToB64url(bytes) {
  var buf = Buffer.from(bytes), out = '';
  for (var i = 0; i < buf.length; i += 3) {
    var a = buf[i], b = i + 1 < buf.length ? buf[i + 1] : -1, c = i + 2 < buf.length ? buf[i + 2] : -1;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b < 0 ? 0 : b >> 4)];
    if (b < 0) break;
    out += B64[((b & 15) << 2) | (c < 0 ? 0 : c >> 6)];
    if (c < 0) break;
    out += B64[c & 63];
  }
  return out;
}
function b64urlToBytes(str) {
  var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}
function uidDigest(uidStr) {
  return crypto.createHash('sha256').update(String(uidStr || ''), 'utf8').digest().slice(0, 8);
}
function dayNumber(nowMs) { return Math.floor((nowMs || Date.now()) / 86400000); }

function decodePayload(bytes) {
  if (bytes.length < 14) return null;
  var o = 0, v = bytes[o++];
  if (v !== 1) return null;
  var uid = bytes.slice(o, o + 8); o += 8;
  var count = bytes[o++];
  if (bytes.length !== 14 + count * 3) return null;
  var grants = [];
  for (var i = 0; i < count; i++) {
    var sid = bytes[o++], e = (bytes[o++] << 8) | bytes[o++];
    grants.push({ s: sid, e: e });
  }
  return { v: v, uid: new Uint8Array(uid), grants: grants };
}

function publicKey() {
  var pem = process.env.UNLOCK_PUBLIC_KEY;
  if (!pem) return null;
  try { return crypto.createPublicKey(pem.includes('PUBLIC KEY') ? pem : '-----BEGIN PUBLIC KEY-----\n' + pem + '\n-----END PUBLIC KEY-----'); }
  catch (e) { return null; }
}

/**
 * verifyGrant(token, { uid, now }) -> { valid, reason, grants }
 * grants: [{ scope, s, e }]，供前端缓存按 scope 判有效期（零网络）
 */
function verifyGrant(token, opts) {
  var o = opts || {};
  if (typeof token !== 'string') return { valid: false, reason: 'BAD_TOKEN', grants: [] };
  var dot = token.indexOf('.');
  if (dot < 1 || dot !== token.lastIndexOf('.')) return { valid: false, reason: 'BAD_TOKEN', grants: [] };
  var payloadBytes = b64urlToBytes(token.slice(0, dot));
  var sig = b64urlToBytes(token.slice(dot + 1));
  var payload = decodePayload(payloadBytes);
  if (!payload) return { valid: false, reason: 'BAD_PAYLOAD', grants: [] };
  // uid 绑定：云函数用真 openid 摘要，前端无法伪造
  if (o.uid != null) {
    var expect = uidDigest(o.uid);
    for (var i = 0; i < 8; i++) if (payload.uid[i] !== expect[i])
      return { valid: false, reason: 'UID_MISMATCH', grants: [] };
  }
  var pub = publicKey();
  if (!pub) return { valid: false, reason: 'NO_PUBLIC_KEY', grants: [] };
  // ECDSA P-256 验签（raw r||s，签名覆盖整个 payload 字节）
  try {
    var ok = crypto.verify('sha256', payloadBytes, { key: pub, dsaEncoding: 'ieee-p1363' }, sig);
    if (!ok) return { valid: false, reason: 'BAD_SIGNATURE', grants: [] };
  } catch (e) { return { valid: false, reason: 'BAD_SIGNATURE', grants: [] }; }
  var today = dayNumber(o.now);
  var out = [], anyValid = false;
  payload.grants.forEach(function (g) {
    var scope = SCOPE_BY_ID[g.s] || '';
    if (g.e > today) anyValid = true;
    out.push({ scope: scope, s: g.s, e: g.e });
  });
  return { valid: anyValid, reason: anyValid ? 'OK' : 'EXPIRED', grants: out };
}

module.exports = {
  SCOPE_IDS: SCOPE_IDS,
  SCOPE_BY_ID: SCOPE_BY_ID,
  uidDigest: uidDigest,
  dayNumber: dayNumber,
  bytesToB64url: bytesToB64url,
  b64urlToBytes: b64urlToBytes,
  decodePayload: decodePayload,
  verifyGrant: verifyGrant
};
