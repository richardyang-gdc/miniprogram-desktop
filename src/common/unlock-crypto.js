/**
 * 激活码加密核心（纯函数，零 wx、零云依赖，小程序 / 云函数双端可部署）
 *
 * 设计见 doc/系统重构/单机版支持改造.md §5.2 / §5.3 / §6：
 * - 非对称 ECDSA P-256：私钥只在云函数环境变量 / 管理员签发脚本，包里只放公钥。
 * - 一码多功能：payload 带多个 {scopeId, 到期天数}，各自独立判有效期。
 * - 验签覆盖整个 payload，改 uid / 功能 / 有效期都会失败。
 *
 * 本文件是小程序端实现（纯 JS BigInt 验签，约 2ms/次，不引 npm）。
 * 云函数侧用 cloudfunctions/queryEntitlement/unlock-crypto.js（Node crypto），
 * 共享同一 payload 结构 / Base64URL / uid 摘要算法，以测试向量一致为准（不要求字节相同）。
 */

'use strict';

// ── scopeId 映射（1 字节，新增受保护功能加一行；与 pay.config.js products[] 同步）──
var SCOPE_IDS = {
  'layout-tools': 1,
  'minimalist_timer': 2,
  'palette': 3,
  'idphoto': 4
};
var SCOPE_BY_ID = { 1: 'layout-tools', 2: 'minimalist_timer', 3: 'palette', 4: 'idphoto' };

var PAYLOAD_VERSION = 1;

// ── BigInt 可用性：无 BigInt 时 fail-safe（不放行，不误判有效）──
var HAS_BIGINT = typeof BigInt === 'function';

// ── Base64URL（纯 JS，Runtime 无关，不依赖 wx 的 arrayBufferToBase64）──
var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
var B64MAP = (function () {
  var m = {};
  for (var i = 0; i < B64.length; i++) m[B64.charAt(i)] = i;
  return m;
})();

function bytesToB64url(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var a = bytes[i];
    var b = i + 1 < bytes.length ? bytes[i + 1] : -1;
    var c = i + 2 < bytes.length ? bytes[i + 2] : -1;
    out += B64.charAt(a >> 2);
    out += B64.charAt(((a & 3) << 4) | (b < 0 ? 0 : b >> 4));
    if (b < 0) break;
    out += B64.charAt(((b & 15) << 2) | (c < 0 ? 0 : c >> 6));
    if (c < 0) break;
    out += B64.charAt(c & 63);
  }
  return out;
}

function b64urlToBytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i += 4) {
    var a = B64MAP[str.charAt(i)];
    var b = B64MAP[str.charAt(i + 1)];
    var c = B64MAP[str.charAt(i + 2)];
    var d = B64MAP[str.charAt(i + 3)];
    if (a === undefined || b === undefined) break;
    out.push(((a << 2) | (b >> 4)) & 255);
    if (c === undefined) break;
    out.push(((b << 4) | (c >> 2)) & 255);
    if (d === undefined) break;
    out.push(((c << 6) | d) & 255);
  }
  return new Uint8Array(out);
}

// ── SHA-256（纯 JS，标准实现）──
var K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
];
function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

function sha256(bytes) {
  var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  var bitLen = bytes.length * 8;
  var onePos = bytes.length + 1;
  var rem = onePos % 64;
  var paddedLen = onePos + ((rem <= 56) ? (56 - rem) : (64 + 56 - rem)) + 8;
  var msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  var dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
  var w = new Uint32Array(64);
  for (var i = 0; i < paddedLen; i += 64) {
    for (var t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4, false);
    for (var t2 = 16; t2 < 64; t2++) {
      var s0 = rotr(w[t2-15],7) ^ rotr(w[t2-15],18) ^ (w[t2-15] >>> 3);
      var s1 = rotr(w[t2-2],17) ^ rotr(w[t2-2],19) ^ (w[t2-2] >>> 10);
      w[t2] = (w[t2-16] + s0 + w[t2-7] + s1) >>> 0;
    }
    var a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (var t3 = 0; t3 < 64; t3++) {
      var S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
      var ch = (e & f) ^ (~e & g);
      var t1 = (h + S1 + ch + K[t3] + w[t3]) >>> 0;
      var S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2v = (S0 + maj) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2v)>>>0;
    }
    H[0]=(H[0]+a)>>>0; H[1]=(H[1]+b)>>>0; H[2]=(H[2]+c)>>>0; H[3]=(H[3]+d)>>>0;
    H[4]=(H[4]+e)>>>0; H[5]=(H[5]+f)>>>0; H[6]=(H[6]+g)>>>0; H[7]=(H[7]+h)>>>0;
  }
  var out = new Uint8Array(32);
  var odv = new DataView(out.buffer);
  for (var j = 0; j < 8; j++) odv.setUint32(j * 4, H[j], false);
  return out;
}

// ── payload 编解码 ──
// 结构: [v:1][uid:8][count:1][ (s:1, e:2大端) * count ][n:4]
function encodePayload(p) {
  var grants = p.grants || [];
  if (grants.length > 12) throw new Error('grants too many');
  var bytes = new Uint8Array(1 + 8 + 1 + grants.length * 3 + 4);
  var o = 0;
  bytes[o++] = PAYLOAD_VERSION;
  var uid = p.uid; // Uint8Array(8)
  for (var i = 0; i < 8; i++) bytes[o++] = uid[i] || 0;
  bytes[o++] = grants.length;
  grants.forEach(function (g) {
    var sid = typeof g.s === 'number' ? g.s : SCOPE_IDS[g.s];
    bytes[o++] = sid;
    bytes[o++] = (g.e >> 8) & 255;
    bytes[o++] = g.e & 255;
  });
  var n = p.n || 0;
  bytes[o++] = (n >>> 24) & 255;
  bytes[o++] = (n >>> 16) & 255;
  bytes[o++] = (n >>> 8) & 255;
  bytes[o++] = n & 255;
  return bytes;
}

function decodePayload(bytes) {
  if (bytes.length < 14) return null;
  var o = 0;
  var v = bytes[o++];
  if (v !== PAYLOAD_VERSION) return null;
  var uid = bytes.slice(o, o + 8); o += 8;
  var count = bytes[o++];
  if (bytes.length !== 14 + count * 3) return null;
  var grants = [];
  for (var i = 0; i < count; i++) {
    var sid = bytes[o++];
    var e = (bytes[o++] << 8) | bytes[o++];
    grants.push({ s: sid, e: e });
  }
  var n = ((bytes[o++] << 24) | (bytes[o++] << 16) | (bytes[o++] << 8) | bytes[o++]) >>> 0;
  return { v: v, uid: uid, grants: grants, n: n };
}

// uid 摘要：openid / local_uuid 字符串 → 8 字节（SHA256 前 8 字节）
// 小程序端用纯 JS sha256；云函数端用 Node crypto（见云函数副本，结果须一致）。
function uidDigest(uidStr) {
  var h = sha256(new Uint8Array(utf8Bytes(String(uidStr || ''))));
  return h.slice(0, 8);
}

function utf8Bytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) { out.push(0xc0 | (c >> 6)); out.push(0x80 | (c & 63)); }
    else { out.push(0xe0 | (c >> 12)); out.push(0x80 | ((c >> 6) & 63)); out.push(0x80 | (c & 63)); }
  }
  return out;
}

// 天数：距 Unix 纪元的天数（2 字节可到 2159 年）
function dayNumber(nowMs) { return Math.floor((nowMs || Date.now()) / 86400000); }

// ── P-256 验签（Jacobian 投影坐标，BigInt，约 2ms/次）──
var P  = BigInt('0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF');
var A  = BigInt('0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFC');
var N  = BigInt('0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551');
var Gx = BigInt('0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296');
var Gy = BigInt('0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5');

function mod(x, m) { var r = x % m; return r < 0n ? r + m : r; }
function inv(a, m) {
  if (a === 0n) return 0n;
  var old_r = mod(a, m), r = m, old_s = 1n, s = 0n;
  while (r !== 0n) {
    var q = old_r / r;
    var tr = r; r = old_r - q * r; old_r = tr;
    var ts = s; s = old_s - q * s; old_s = ts;
  }
  return mod(old_s, m);
}
function jacDouble(pt) {
  var X = pt[0], Y = pt[1], Z = pt[2];
  if (Z === 0n || Y === 0n) return [0n, 1n, 0n];
  var YY = mod(Y*Y, P), S = mod(4n*X*YY, P), M = mod(3n*X*X + A*mod(Z*Z*Z*Z, P), P);
  var X3 = mod(M*M - 2n*S, P);
  var Y3 = mod(M*(S - X3) - 8n*mod(YY*YY, P), P);
  var Z3 = mod(2n*Y*Z, P);
  return [X3, Y3, Z3];
}
function jacAdd(p1, p2) {
  var X1=p1[0],Y1=p1[1],Z1=p1[2], X2=p2[0],Y2=p2[1],Z2=p2[2];
  if (Z1===0n) return p2; if (Z2===0n) return p1;
  var Z1Z1=mod(Z1*Z1,P), Z2Z2=mod(Z2*Z2,P);
  var U1=mod(X1*Z2Z2,P), U2=mod(X2*Z1Z1,P);
  var S1=mod(Y1*Z2*Z2Z2,P), S2=mod(Y2*Z1*Z1Z1,P);
  if (U1===U2) { return (S1===S2) ? jacDouble(p1) : [0n,1n,0n]; }
  var H=mod(U2-U1,P), R=mod(S2-S1,P), HH=mod(H*H,P), HHH=mod(H*HH,P), V=mod(U1*HH,P);
  var X3=mod(R*R - HHH - 2n*V, P);
  var Y3=mod(R*(V-X3) - S1*HHH, P);
  var Z3=mod(H*Z1*Z2, P);
  return [X3, Y3, Z3];
}
function pointMul(k, pt) {
  var res=[0n,1n,0n], add=[pt[0],pt[1],1n], kk=k;
  while (kk > 0n) {
    if (kk & 1n) res = jacAdd(res, add);
    add = jacDouble(add);
    kk >>= 1n;
  }
  return res;
}
function jacToAffine(pt) {
  var X=pt[0],Y=pt[1],Z=pt[2]; if (Z===0n) return null;
  var zi=inv(Z,P), zi2=mod(zi*zi,P);
  return [mod(X*zi2,P), mod(Y*zi2*zi,P)];
}
function bytesToBigInt(b) { var x=0n; for (var i=0;i<b.length;i++) x=(x<<8n)|BigInt(b[i]); return x; }

function ecdsaVerify(digest, sigRaw, pubBytes) {
  if (sigRaw.length !== 64 || pubBytes.length !== 65 || pubBytes[0] !== 4) return false;
  var r = bytesToBigInt(sigRaw.slice(0,32));
  var s = bytesToBigInt(sigRaw.slice(32,64));
  if (r <= 0n || r >= N || s <= 0n || s >= N) return false;
  var Qx = bytesToBigInt(pubBytes.slice(1,33));
  var Qy = bytesToBigInt(pubBytes.slice(33,65));
  var z = bytesToBigInt(digest);
  var w = inv(s, N);
  var R = jacToAffine(jacAdd(pointMul(mod(z*w,N), [Gx,Gy]), pointMul(mod(r*w,N), [Qx,Qy])));
  if (R === null) return false;
  return mod(R[0], N) === r;
}

// ── 公钥：由 src/common/unlock-public-key.js 注入；可 setPublicKey 覆盖（测试用）──
var _publicKey = null; // Uint8Array(65) uncompressed
function setPublicKey(base64urlOrBytes) {
  if (typeof base64urlOrBytes === 'string') _publicKey = b64urlToBytes(base64urlOrBytes);
  else _publicKey = base64urlOrBytes;
  return _publicKey && _publicKey.length === 65;
}
function getPublicKey() { return _publicKey; }

/**
 * 验签激活码
 * @param token  base64url(payload) + '.' + base64url(sig)
 * @param opts   { uid: 期望 uid 字符串, now: 毫秒时间戳, key: 可选公钥(覆盖注入值) }
 * @return { valid, reason, grants:[{scope,s,e,expireDay}] }
 */
function verifyGrant(token, opts) {
  var o = opts || {};
  if (!HAS_BIGINT) return { valid: false, reason: 'NO_BIGINT', grants: [] };
  if (typeof token !== 'string') return { valid: false, reason: 'BAD_TOKEN', grants: [] };
  var dot = token.indexOf('.');
  if (dot < 1 || dot !== token.lastIndexOf('.')) return { valid: false, reason: 'BAD_TOKEN', grants: [] };
  var payloadBytes = b64urlToBytes(token.slice(0, dot));
  var sig = b64urlToBytes(token.slice(dot + 1));
  var payload = decodePayload(payloadBytes);
  if (!payload) return { valid: false, reason: 'BAD_PAYLOAD', grants: [] };
  // uid 绑定：码必须是发给这台设备的
  var expectUid = o.uid != null ? uidDigest(o.uid) : null;
  if (expectUid) {
    for (var i = 0; i < 8; i++) if (payload.uid[i] !== expectUid[i])
      return { valid: false, reason: 'UID_MISMATCH', grants: [] };
  }
  var pub = o.key || _publicKey;
  if (!pub || pub.length !== 65) return { valid: false, reason: 'NO_PUBLIC_KEY', grants: [] };
  // 验签覆盖整个 payload 字节
  if (!ecdsaVerify(sha256(payloadBytes), sig, pub))
    return { valid: false, reason: 'BAD_SIGNATURE', grants: [] };
  // 有效期：按各 scope 的到期天数独立判定（now 取 max(realNow, local_max_seen) 由调用方保证）
  var today = dayNumber(o.now);
  var out = [], anyValid = false;
  payload.grants.forEach(function (g) {
    var scope = SCOPE_BY_ID[g.s] || '';
    if (g.e > today) anyValid = true;
    out.push({ scope: scope, s: g.s, e: g.e, expireDay: g.e });
  });
  return { valid: anyValid, reason: anyValid ? 'OK' : 'EXPIRED', grants: out };
}

module.exports = {
  SCOPE_IDS: SCOPE_IDS,
  SCOPE_BY_ID: SCOPE_BY_ID,
  PAYLOAD_VERSION: PAYLOAD_VERSION,
  HAS_BIGINT: HAS_BIGINT,
  sha256: sha256,
  uidDigest: uidDigest,
  dayNumber: dayNumber,
  bytesToB64url: bytesToB64url,
  b64urlToBytes: b64urlToBytes,
  encodePayload: encodePayload,
  decodePayload: decodePayload,
  setPublicKey: setPublicKey,
  getPublicKey: getPublicKey,
  verifyGrant: verifyGrant
};
