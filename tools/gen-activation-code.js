#!/usr/bin/env node
/**
 * 激活码签发工具（管理员专用，私钥走环境变量，绝不进小程序包）
 *
 * 用法：
 *   UNLOCK_PRIVATE_KEY="$(cat private.pem)" node tools/gen-activation-code.js \
 *     --uid <openid或本机UUID> --grant layout-tools:90 palette:30 [--nonce 12345]
 *
 * 参数：
 *   --uid      必需，接收方 uid（线上=openid / 单机=本机 UUID），与激活窗复制值一致
 *   --grant    scope:天数，可多次（scope 见 src/common/unlock-crypto.js 的 SCOPE_IDS）
 *   --nonce    可选，随机nonce整数；不传用当前时间戳（让同 uid 同功能的码每次不同）
 *   --test     输出测试向量 JSON（供 tests/unlock-crypto.test.js 使用，需配 UNLOCK_TEST_PRIV）
 *
 * 私钥环境变量：UNLOCK_PRIVATE_KEY（PEM 内容或文件路径），也可用 UNLOCK_PRIVATE_KEY_FILE。
 * 与云函数 / 小程序端共享：payload 结构、Base64URL、uid 摘要（SHA256 前 8 字节）、ECDSA P-256。
 */
'use strict';
const crypto = require('crypto');

var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function b64url(buf) {
  var out = '';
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
function uidDigest(uidStr) {
  return crypto.createHash('sha256').update(String(uidStr || ''), 'utf8').digest().slice(0, 8);
}
function loadPrivateKey() {
  var pem = process.env.UNLOCK_PRIVATE_KEY;
  var file = process.env.UNLOCK_PRIVATE_KEY_FILE;
  if (file) pem = require('fs').readFileSync(file, 'utf8');
  if (!pem) throw new Error('请设置 UNLOCK_PRIVATE_KEY 或 UNLOCK_PRIVATE_KEY_FILE');
  return crypto.createPrivateKey(pem.includes('PRIVATE KEY') ? pem : '-----BEGIN EC PRIVATE KEY-----\n' + pem + '\n-----END EC PRIVATE KEY-----');
}
// 直接输出 IEEE P1363 raw (r||s, 各 32 字节)，Node 12+ 原生支持，避免手解析 DER
function sign(payloadBytes, priv) {
  return crypto.sign('sha256', Buffer.from(payloadBytes), { key: priv, dsaEncoding: 'ieee-p1363' });
}

// payload 编解码（与 src/common/unlock-crypto.js 逐字同构）
var SCOPE_IDS = { 'layout-tools':1, 'minimalist_timer':2, 'palette':3, 'idphoto':4 };
function encodePayload(p) {
  var grants = p.grants || [];
  if (grants.length > 12) throw new Error('grants too many');
  var bytes = Buffer.alloc(1 + 8 + 1 + grants.length * 3 + 4);
  var o = 0;
  bytes[o++] = 1;
  p.uid.copy(bytes, o); o += 8;
  bytes[o++] = grants.length;
  grants.forEach(function (g) {
    bytes[o++] = g.s;
    bytes[o++] = (g.e >> 8) & 255;
    bytes[o++] = g.e & 255;
  });
  var n = p.n || 0;
  bytes.writeUInt32BE(n >>> 0, o);
  return bytes;
}
function addGrant(out, spec) {
  var parts = String(spec).split(':');
  var sid = SCOPE_IDS[parts[0]];
  if (!sid) throw new Error('未知 scope: ' + parts[0]);
  var e = parseInt(parts[1], 10);
  if (isNaN(e)) throw new Error('scope ' + parts[0] + ' 缺有效天数');
  out.grants.push({ s: sid, e: e });
}
function parseArgs(argv) {
  var out = { grants: [] };
  for (var i = 0; i < argv.length; i++) {
    if (argv[i] === '--uid') out.uid = argv[++i];
    else if (argv[i] === '--grant') {
      // 一个 --grant 后可连续跟多个 scope:天数，也支持多次 --grant
      while (i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0 && argv[i + 1].indexOf(':') > 0) {
        addGrant(out, argv[++i]);
      }
    } else if (argv[i] === '--nonce') out.nonce = parseInt(argv[++i], 10);
    else if (argv[i] === '--test') out.test = true;
  }
  return out;
}
function dayCap(days) { return Math.max(0, Math.min(65535, days | 0)); }

function main() {
  var args = parseArgs(process.argv.slice(2));
  if (!args.uid) throw new Error('缺 --uid');
  if (!args.grants.length) throw new Error('缺 --grant');
  var priv = loadPrivateKey();
  var uid = uidDigest(args.uid);
  var nonce = args.nonce != null && !isNaN(args.nonce) ? args.nonce : (Date.now() >>> 0);
  // 命令行传的是"从今天起 N 天有效"；payload 的 e 是绝对到期天数（距 Unix 纪元）
  var today = Math.floor(Date.now() / 86400000);
  var payload = {
    uid: uid,
    grants: args.grants.map(function (g) { return { s: g.s, e: dayCap(today + g.e) }; }),
    n: nonce
  };
  var payloadBytes = encodePayload(payload);
  var sig = sign(payloadBytes, priv);
  var token = b64url(payloadBytes) + '.' + b64url(sig);
  var pubPoint = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).slice(-65);
  console.log(JSON.stringify({
    token: token,
    uid: args.uid,
    grants: args.grants,
    nonce: nonce,
    publicKey: b64url(pubPoint),
    note: '请把 publicKey 写入 src/common/unlock-public-key.js（联机版同时配到云函数环境变量）'
  }, null, 2));
}
try { main(); } catch (e) { console.error('签发失败:', e.message); process.exitCode = 1; }
