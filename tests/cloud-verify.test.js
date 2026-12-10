/**
 * 云函数验签 + 双端一致性测试（P2）
 * 运行：node tests/cloud-verify.test.js
 *
 * 验证：小程序纯 JS 验签（src/common/unlock-crypto.js）与云函数 Node crypto 验签
 * （cloudfunctions/queryEntitlement/unlock-crypto.js）对同一组测试向量结果逐条一致（§5.3 / §10-5）。
 */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  PASS  ' + name); }
  catch (e) { failed++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}
function b64url(buf) { return require(path.join(ROOT, 'src/common/unlock-crypto.js')).bytesToB64url(new Uint8Array(buf)); }

console.log('cloud-verify.test.js');

const mini = require(path.join(ROOT, 'src/common/unlock-crypto.js'));
const cloud = require(path.join(ROOT, 'cloudfunctions/queryEntitlement/unlock-crypto.js'));

function setupKeys() {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubPem = kp.publicKey.export({ type: 'spki', format: 'pem' });
  const pubB64 = b64url(kp.publicKey.export({ type: 'spki', format: 'der' }).slice(-65));
  process.env.UNLOCK_PUBLIC_KEY = pubPem;
  mini.setPublicKey(pubB64);
  function makeToken(uid, scopeDays) {
    const today = mini.dayNumber(Date.now());
    const payload = {
      uid: mini.uidDigest(uid),
      grants: scopeDays.map(function (g) { return { s: mini.SCOPE_IDS[g.s], e: today + g.days }; }),
      n: 777
    };
    const bytes = Buffer.from(mini.encodePayload(payload));
    const sig = crypto.sign('sha256', bytes, { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
    return b64url(bytes) + '.' + b64url(sig);
  }
  return makeToken;
}

test('双端 uid 摘要一致', function () {
  ['openid-abc', 'o4BJexmFM42KxYMYjvDWqE-ZT5cw'].forEach(function (uid) {
    assert.strictEqual(
      Buffer.from(mini.uidDigest(uid)).toString('hex'),
      Buffer.from(cloud.uidDigest(uid)).toString('hex'), 'uid 摘要一致');
  });
});

test('双端验签同一 token 结果一致（正确 / 篡改 / 过期 / 错 uid）', function () {
  const makeToken = setupKeys();
  const uid = 'wx-openid-001';
  const good = makeToken(uid, [{ s: 'layout-tools', days: 90 }, { s: 'palette', days: 30 }]);
  const now = Date.now();
  const m1 = mini.verifyGrant(good, { uid: uid, now: now });
  const c1 = cloud.verifyGrant(good, { uid: uid, now: now });
  assert.strictEqual(m1.valid, c1.valid, '正确码两端一致');
  assert.strictEqual(m1.valid, true);
  assert.strictEqual(m1.grants.length, c1.grants.length, 'grant 数一致');
  assert.strictEqual(m1.grants[0].scope, c1.grants[0].scope, 'scope 映射一致');
  assert.strictEqual(m1.grants[0].e, c1.grants[0].e, '到期天数一致');

  // 篡改签名
  const dot = good.indexOf('.');
  const sb = Array.from(mini.b64urlToBytes(good.slice(dot + 1))); sb[3] ^= 0xff;
  const tampered = good.slice(0, dot + 1) + mini.bytesToB64url(new Uint8Array(sb));
  const m2 = mini.verifyGrant(tampered, { uid: uid, now: now });
  const c2 = cloud.verifyGrant(tampered, { uid: uid, now: now });
  assert.strictEqual(m2.valid, c2.valid, '篡改码两端一致（均 false）');
  assert.strictEqual(m2.valid, false);

  // 错 uid
  const m3 = mini.verifyGrant(good, { uid: 'other', now: now });
  const c3 = cloud.verifyGrant(good, { uid: 'other', now: now });
  assert.strictEqual(m3.reason, c3.reason, '错 uid 两端一致');
  assert.strictEqual(m3.reason, 'UID_MISMATCH');

  // 过期
  const expired = makeToken(uid, [{ s: 'layout-tools', days: -3 }]);
  const m4 = mini.verifyGrant(expired, { uid: uid, now: now });
  const c4 = cloud.verifyGrant(expired, { uid: uid, now: now });
  assert.strictEqual(m4.valid, c4.valid, '过期码两端一致（均 false）');
  assert.strictEqual(m4.reason, c4.reason);
});

test('云函数无公钥时 fail-safe（不影响白名单路径）', function () {
  delete process.env.UNLOCK_PUBLIC_KEY;
  const makeToken = setupKeys();
  const t = makeToken('u', [{ s: 'layout-tools', days: 10 }]);
  const c = cloud.verifyGrant(t, { uid: 'u' });
  // 注意 setupKeys 会重设公钥，这里单独删掉再验
  delete process.env.UNLOCK_PUBLIC_KEY;
  const c2 = cloud.verifyGrant(t, { uid: 'u' });
  assert.strictEqual(c2.valid, false, '无公钥拒绝');
  assert.strictEqual(c2.reason, 'NO_PUBLIC_KEY');
});

test('P2 源码断言：云函数白名单与 token 并行 + 前端带 token', function () {
  const fs = require('fs');
  const cf = fs.readFileSync(path.join(ROOT, 'cloudfunctions/queryEntitlement/index.js'), 'utf8');
  const payJs = fs.readFileSync(path.join(ROOT, 'src/modules/pay/index.js'), 'utf8');
  assert.ok(/vip: !!member \|\| tokenVip/.test(cf), '云函数 vip = 白名单 || token');
  assert.ok(/verifyGrant\(event\.token/.test(cf), '云函数用 openid 验签 token');
  assert.ok(/grants: tokenGrants/.test(cf), '云函数返回 grants');
  assert.ok(/ADMIN_OPENIDS/.test(cf) === false, '不读 ADMIN_OPENIDS（无管理员解锁特权）');
  assert.ok(/token: localToken\(\)/.test(payJs), '前端 queryEntitlement 带本机 token');
});

console.log('\n汇总: PASS=' + passed + '  FAIL=' + failed);
