/**
 * 激活码加密测试（P1）
 * 运行：node tests/unlock-crypto.test.js
 * 验证：小程序端纯 JS 验签 ↔ Node crypto 签发 双端一致；篡改/过期/错 uid/多功能独立到期。
 * 测试向量运行时生成（密钥对随机、到期天数相对今天），不会过期。
 */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const uc = require('../src/common/unlock-crypto.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  PASS  ' + name); }
  catch (e) { failed++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}
function b64url(buf) { return uc.bytesToB64url(new Uint8Array(buf)); }

console.log('unlock-crypto.test.js');

test('BigInt / SHA-256 基线：与 Node crypto 一致', function () {
  assert.strictEqual(uc.HAS_BIGINT, true, 'BigInt 必须可用');
  assert.strictEqual(
    Buffer.from(uc.sha256(new Uint8Array(Buffer.from('abc')))).toString('hex'),
    crypto.createHash('sha256').update('abc').digest('hex'), 'SHA256 abc');
  assert.strictEqual(
    Buffer.from(uc.sha256(new Uint8Array(Buffer.from('激活码')))).toString('hex'),
    crypto.createHash('sha256').update('激活码').digest('hex'), 'SHA256 中文');
});

test('uid 摘要双端一致：纯 JS = Node crypto', function () {
  ['test-user-A', 'o4BJexmFM42KxYMYjvDWqE-ZT5cw', '本机UUID-1234'].forEach(function (uid) {
    const mine = Buffer.from(uc.uidDigest(uid));
    const node = crypto.createHash('sha256').update(uid, 'utf8').digest().slice(0, 8);
    assert.strictEqual(mine.toString('hex'), node.toString('hex'), 'uid 摘要: ' + uid);
  });
});

test('Base64URL 与 payload 编解码往返一致', function () {
  const raw = new Uint8Array([0,1,2,253,254,255,10,20,30]);
  assert.deepStrictEqual(Array.from(uc.b64urlToBytes(uc.bytesToB64url(raw))), Array.from(raw));
  const today = uc.dayNumber(Date.now());
  const payload = { v: 1, uid: uc.uidDigest('u1'), grants: [{s:1,e:today+90},{s:3,e:today+30}], n: 12345 };
  const bytes = uc.encodePayload(payload);
  const dec = uc.decodePayload(bytes);
  assert.strictEqual(dec.v, 1);
  assert.strictEqual(dec.n, 12345);
  assert.strictEqual(dec.grants.length, 2);
  assert.strictEqual(dec.grants[0].s, 1); assert.strictEqual(dec.grants[0].e, today + 90);
  assert.strictEqual(dec.grants[1].s, 3); assert.strictEqual(dec.grants[1].e, today + 30);
  assert.deepStrictEqual(Array.from(dec.uid), Array.from(uc.uidDigest('u1')));
});

// 用 Node crypto 生成密钥对 + 签发（模拟云函数 / 管理工具），返回 token 与公钥
function makeToken(uid, grants, opts) {
  opts = opts || {};
  if (!makeToken.kp) makeToken.kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const priv = makeToken.kp.privateKey;
  const pubPoint = makeToken.kp.publicKey.export({ type: 'spki', format: 'der' }).slice(-65);
  const today = uc.dayNumber(Date.now());
  const payload = {
    v: 1,
    uid: uc.uidDigest(uid),
    grants: grants.map(function (g) { return { s: typeof g.s === 'number' ? g.s : uc.SCOPE_IDS[g.s], e: today + g.days }; }),
    n: opts.nonce || 999
  };
  const bytes = Buffer.from(uc.encodePayload(payload));
  const sig = crypto.sign('sha256', bytes, { key: priv, dsaEncoding: 'ieee-p1363' });
  return { token: b64url(bytes) + '.' + b64url(sig), pub: b64url(pubPoint) };
}

test('双端一致：Node 签发的正确码，小程序端验签通过', function () {
  const t = makeToken('user-A', [{ s: 'layout-tools', days: 90 }]);
  uc.setPublicKey(t.pub);
  const r = uc.verifyGrant(t.token, { uid: 'user-A', now: Date.now() });
  assert.strictEqual(r.valid, true, '正确码应有效: ' + r.reason);
  assert.strictEqual(r.reason, 'OK');
  assert.strictEqual(r.grants.length, 1);
  assert.strictEqual(r.grants[0].scope, 'layout-tools');
});

test('一码多功能：各自有效期独立判定', function () {
  const t = makeToken('user-B', [
    { s: 'layout-tools', days: 90 },
    { s: 'minimalist_timer', days: 30 },
    { s: 'palette', days: 1 }
  ]);
  uc.setPublicKey(t.pub);
  const r = uc.verifyGrant(t.token, { uid: 'user-B', now: Date.now() });
  assert.strictEqual(r.valid, true);
  assert.strictEqual(r.grants.length, 3);
  assert.deepStrictEqual(r.grants.map(function (g) { return g.scope; }),
    ['layout-tools', 'minimalist_timer', 'palette']);
  assert.ok(r.grants[0].e > r.grants[1].e && r.grants[1].e > r.grants[2].e, '各自到期天数递减');
});

test('篡改防护：改 uid / 功能 / 有效期 / 签名均拒绝', function () {
  const t = makeToken('user-C', [{ s: 'layout-tools', days: 90 }]);
  uc.setPublicKey(t.pub);
  // 改 token payload 中的 uid 字节（解码→改→重编码→重签不了，直接改 payload 字节使签名不匹配）
  const dot = t.token.indexOf('.');
  const pb = Array.from(uc.b64urlToBytes(t.token.slice(0, dot)));
  const sig = t.token.slice(dot + 1);
  const p2 = pb.slice(); p2[2] ^= 0xff; // uid 第 2 字节
  assert.strictEqual(uc.verifyGrant(uc.bytesToB64url(new Uint8Array(p2)) + '.' + sig, { uid: 'user-C' }).valid,
    false, '篡改 uid 应拒绝');
  // 改 grant 到期天数
  const p3 = pb.slice(); p3[10] ^= 0x01;
  assert.strictEqual(uc.verifyGrant(uc.bytesToB64url(new Uint8Array(p3)) + '.' + sig, { uid: 'user-C' }).valid,
    false, '改有效期应拒绝');
  // 改签名
  const sb = Array.from(uc.b64urlToBytes(sig)); sb[5] ^= 0xff;
  assert.strictEqual(uc.verifyGrant(t.token.slice(0, dot + 1) + uc.bytesToB64url(new Uint8Array(sb)), { uid: 'user-C' }).valid,
    false, '篡改签名应拒绝');
});

test('错误 uid / 过期 / 无公钥均拒绝', function () {
  const t = makeToken('user-D', [{ s: 'layout-tools', days: 90 }]);
  uc.setPublicKey(t.pub);
  assert.strictEqual(uc.verifyGrant(t.token, { uid: 'other-user' }).reason, 'UID_MISMATCH', '错 uid 拒绝');
  uc.setPublicKey(null);
  assert.strictEqual(uc.verifyGrant(t.token, { uid: 'user-D' }).reason, 'NO_PUBLIC_KEY', '无公钥拒绝');
  uc.setPublicKey(t.pub);
  // 过期码：days = -1（今天已过）
  const expired = makeToken('user-D', [{ s: 'layout-tools', days: -1 }]);
  uc.setPublicKey(expired.pub);
  const r = uc.verifyGrant(expired.token, { uid: 'user-D', now: Date.now() });
  assert.strictEqual(r.valid, false, '过期码应无效');
  assert.strictEqual(r.reason, 'EXPIRED');
});

test('全过期 grant 的码整体无效（一码多功能只要有一个未过期即有效）', function () {
  const t = makeToken('user-E', [{ s: 'layout-tools', days: -5 }, { s: 'palette', days: 60 }]);
  uc.setPublicKey(t.pub);
  const r = uc.verifyGrant(t.token, { uid: 'user-E', now: Date.now() });
  assert.strictEqual(r.valid, true, '有未过期功能则整体有效');
  const expiredOnly = makeToken('user-E', [{ s: 'layout-tools', days: -5 }, { s: 'palette', days: -2 }]);
  uc.setPublicKey(expiredOnly.pub);
  assert.strictEqual(uc.verifyGrant(expiredOnly.token, { uid: 'user-E', now: Date.now() }).reason, 'EXPIRED');
});

test('scopeId 映射覆盖 products[] 全部 scope', function () {
  const payCfg = require('../src/modules/pay/pay.config.js');
  payCfg.products.forEach(function (p) {
    assert.ok(uc.SCOPE_IDS[p.scope] > 0, 'products 中 scope ' + p.scope + ' 必须有 scopeId');
  });
  Object.keys(uc.SCOPE_IDS).forEach(function (s) {
    assert.ok(uc.SCOPE_BY_ID[uc.SCOPE_IDS[s]] === s, 'scopeId 反查一致: ' + s);
  });
});

console.log('\n汇总: PASS=' + passed + '  FAIL=' + failed);
