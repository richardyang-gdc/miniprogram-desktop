/**
 * 单机版行为级端到端测试（P1）
 * 运行：node tests/standalone-e2e.test.js
 *
 * 用 require.cache 在加载前注入 standalone 版 runtime（不改产品代码、不引入项目外的开关），
 * 配内存 wx mock + Node crypto 签发，跑完整解锁链路：试用期 → 闸门 → 激活码 → 独立授权 → 时间回拨。
 */
'use strict';
const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..');

let passed = 0, failed = 0, pending = [];
function test(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') {
      pending.push(ret.then(function () { passed++; console.log('  PASS  ' + name); })
        .catch(function (e) { failed++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message ? e.message : e)); process.exitCode = 1; }));
    } else { passed++; console.log('  PASS  ' + name); }
  } catch (e) { failed++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}

// 每个测试独立的内存 storage
function freshStore() {
  const store = {};
  global.wx = {
    _store: store,
    getStorageSync: k => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: k => { delete store[k]; },
    setClipboardData: o => { store['_clip'] = o.data; },
    showToast: o => { store['_toast'] = o; },
    navigateTo: o => { store['_nav'] = o; },
    getRandomValues: o => { const a = []; for (let i = 0; i < o.length; i++) a[i] = Math.floor(Math.random() * 256); o.success({ randomValues: a }); },
    cloud: { callFunction: () => { throw new Error('单机版不应调用云函数'); } }
  };
  return store;
}

// 清空相关模块缓存，注入 standalone runtime，重新加载
function loadStandalone() {
  const rtPath = path.join(ROOT, 'src/config/runtime.js');
  require.cache[rtPath] = {
    id: rtPath, filename: rtPath, loaded: true,
    exports: { mode: 'standalone', isStandalone: () => true, cloudAllowed: () => false }
  };
  ['src/common/local-state.js', 'src/common/unlock-crypto.js', 'src/common/unlock-public-key.js',
   'src/modules/pay/index.js', 'src/modules/pay/gate-switch.js', 'src/modules/pay/cloud-client.js',
   'src/modules/pay/unlock-gate.js', 'src/modules/pay/member-state.js', 'src/features/pay.js',
   'src/services/storage.js', 'src/features/backup.js', 'src/services/icon-action.js'
  ].forEach(function (rel) { delete require.cache[path.join(ROOT, rel)]; });
  return {
    localState: require(path.join(ROOT, 'src/common/local-state.js')),
    uc: require(path.join(ROOT, 'src/common/unlock-crypto.js')),
    pay: require(path.join(ROOT, 'src/modules/pay/index.js')),
    backup: require(path.join(ROOT, 'src/features/backup.js')),
    iconAction: require(path.join(ROOT, 'src/services/icon-action.js')),
    cloudClient: require(path.join(ROOT, 'src/modules/pay/cloud-client.js'))
  };
}

function b64url(buf) { const B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; let o = ''; for (let i = 0; i < buf.length; i += 3) { const a = buf[i], b = buf[i+1], c = buf[i+2]; o += B[a>>2]; o += B[((a&3)<<4)|(b===undefined?0:b>>4)]; if (b===undefined) break; o += B[((b&15)<<2)|(c===undefined?0:c>>6)]; if (c===undefined) break; o += B[c&63]; } return o; }

console.log('standalone-e2e.test.js');

function withKeys(fn) {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = b64url(kp.publicKey.export({ type: 'spki', format: 'der' }).slice(-65));
  function makeToken(uid, scopeDays) {
    const uc = require(path.join(ROOT, 'src/common/unlock-crypto.js'));
    const today = uc.dayNumber(Date.now());
    const payload = { uid: uc.uidDigest(uid), grants: scopeDays.map(function (g) { return { s: uc.SCOPE_IDS[g.s], e: today + g.days }; }), n: 123 };
    const bytes = Buffer.from(uc.encodePayload(payload));
    const sig = crypto.sign('sha256', bytes, { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
    return b64url(bytes) + '.' + b64url(sig);
  }
  return fn(pub, makeToken);
}

test('单机首次启动写 5 个本地 key，试用期全功能直通、零云调用', function () {
  const store = freshStore();
  const m = loadStandalone();
  withKeys(function (pub) {
    m.uc.setPublicKey(pub);
    m.localState.initIfNeeded(true);
    assert.ok(store['local_install_time'] > 0, 'install_time');
    assert.ok(store['local_uid'].indexOf('local-') === 0, 'uid');
    assert.strictEqual(store['local_unlock_enabled'], true, '闸门预置');
    assert.ok(store['local_max_seen'] > 0, 'max_seen');
    assert.strictEqual(m.localState.isInTrial(), true);
    assert.strictEqual(m.pay.isGateEnabled(), false);
    assert.strictEqual(m.pay.hasAccess('layout-tools'), true);
    assert.strictEqual(m.pay.hasAccess('palette'), true);
    return m.pay.hasAccessAsync('idphoto').then(function (v) { assert.strictEqual(v, true, 'async 直通'); });
  });
});

test('单机复制 uid 走 local_uid，不调云函数', function () {
  const store = freshStore();
  const m = loadStandalone();
  m.localState.initIfNeeded(true);
  m.pay.copyMyOpenid().then(function () {});
  assert.strictEqual(store['_clip'], m.localState.getUid());
  return m.cloudClient.queryEntitlement('x').then(function (res) {
    assert.strictEqual(res.reason, 'CLOUD_UNAVAILABLE', '零云调用');
  });
});

test('第 31 天起闸门生效：无码被拦，恢复/导入入口当场拦', function () {
  const store = freshStore();
  const m = loadStandalone();
  m.localState.initIfNeeded(true);
  store['local_install_time'] = Date.now() - 31 * 24 * 3600 * 1000;
  assert.strictEqual(m.localState.isInTrial(), false);
  assert.strictEqual(m.pay.isGateEnabled(), true);
  assert.strictEqual(m.pay.hasAccess('layout-tools'), false);
  assert.strictEqual(m.backup.entryLocked(), true);
});

test('激活码解锁：本机 uid 的码放行对应 scope，其它 scope 仍锁，错 uid 不放行', function () {
  const store = freshStore();
  const m = loadStandalone();
  m.localState.initIfNeeded(true);
  store['local_install_time'] = Date.now() - 31 * 24 * 3600 * 1000;
  withKeys(function (pub, makeToken) {
    m.uc.setPublicKey(pub);
    const uid = m.localState.getUid();
    const good = makeToken(uid, [{ s: 'palette', days: 30 }]);
    const r = m.uc.verifyGrant(good, { uid: uid, now: Date.now() });
    assert.strictEqual(r.valid, true);
    m.localState.saveGrants({ uid: uid, token: good, grants: r.grants.map(function (g) { return { scope: g.scope, s: g.s, e: g.e }; }), verifiedAt: Date.now() });
    assert.strictEqual(m.pay.hasAccess('palette'), true, 'palette 解锁');
    assert.strictEqual(m.pay.hasAccess('idphoto'), false, 'idphoto 独立授权仍锁');
    const bad = makeToken('someone-else', [{ s: 'idphoto', days: 30 }]);
    m.localState.saveGrants({ uid: uid, token: bad, grants: [], verifiedAt: Date.now() });
    assert.strictEqual(m.pay.hasAccess('idphoto'), false, '错 uid 不放行');
  });
});

test('时间回拨不复活试用期（local_max_seen 高位）', function () {
  const store = freshStore();
  const m = loadStandalone();
  m.localState.initIfNeeded(true);
  m.localState.touchMaxSeen(Date.now() + 40 * 24 * 3600 * 1000); // 见过 40 天后
  store['local_install_time'] = Date.now() - 10 * 24 * 3600 * 1000; // 假装 10 天前装
  assert.strictEqual(m.localState.isInTrial(), false, '已过试用期，回拨不复活');
});

Promise.all(pending).then(function () {
  test('P1.5 统一闸门：受保护功能被拦、settings 不受影响、解锁后放行', function () {
  const store = freshStore();
  const m = loadStandalone();
  m.localState.initIfNeeded(true);
  store['local_install_time'] = Date.now() - 31 * 24 * 3600 * 1000; // 过试用期，闸门开
  const confirmCalls = [];
  const page = {
    data: {},
    setData: function (d) { Object.assign(this.data, d); if (d.confirmPanel) confirmCalls.push(d); },
    openThemePanel: function () {},
    openSetting: function () {},
    _beginJump: function () {}, _endJump: function () {},
    refreshVisible: function () {}, _touchRecent: function () {}, _clearTapDedup: function () {}
  };
  withKeys(function (pub, makeToken) {
    m.uc.setPublicKey(pub);
    // 无 grant：palette 被拦（异步补全返回 locked），走确认面板
    const locked = m.iconAction.activate(page, { id: 'palette', kind: 'system', name: '调色板' }, { container: 'desktop' });
    assert.ok(locked && typeof locked.then === 'function', '无权益返回异步补全');
    return locked.then(function (res) {
      assert.strictEqual(res.action, 'locked', 'palette 被解锁闸门拦截');
      assert.ok(confirmCalls.length > 0 && confirmCalls[0].confirmKind === 'locked', '弹未解锁面板');
      // settings 不参与解锁（scopeOfItem 为 null），同步返回 system
      const s = m.iconAction.activate(page, { id: 'settings', kind: 'system', name: '设置' }, { container: 'dock' });
      assert.strictEqual(s.action, 'system', 'settings 不受解锁闸门影响');
      // 给 palette 激活码后放行
      const uid = m.localState.getUid();
      const token = makeToken(uid, [{ s: 'palette', days: 30 }]);
      m.localState.saveGrants({ uid: uid, token: token, grants: [{ scope: 'palette', s: 3, e: m.uc.dayNumber(Date.now()) + 30 }], verifiedAt: Date.now() });
      const ok = m.iconAction.activate(page, { id: 'palette', kind: 'system', name: '调色板' }, { container: 'desktop' });
      assert.strictEqual(ok.action, 'system', '解锁后 palette 同步放行');
    });
  });
});

test('P1.5 OCP：products[] 4 scope + scopeOfItem 数据驱动，registry 零解锁引用', function () {
  const fs = require('fs');
  const m = loadStandalone();
  const cfg = require(path.join(ROOT, 'src/modules/pay/pay.config.js'));
  const scopes = cfg.products.map(function (p) { return p.scope; });
  ['layout-tools', 'minimalist_timer', 'palette', 'idphoto'].forEach(function (s) {
    assert.ok(scopes.indexOf(s) > -1, 'products 含 scope ' + s);
  });
  assert.strictEqual(m.pay.scopeOfItem('palette'), 'palette', 'scopeOfItem 按 featureId 查到');
  assert.strictEqual(m.pay.scopeOfItem('settings'), null, 'settings 不参与');
  assert.strictEqual(m.pay.scopeOfItem('system_admin'), null, 'system_admin 不参与');
  assert.strictEqual(m.pay.scopeOfItem('some_miniapp'), null, '普通小程序不参与');
  // registry 零解锁引用（OCP / 无循环依赖）
  const reg = fs.readFileSync(path.join(ROOT, 'src/registry/system-features.js'), 'utf8');
  assert.strictEqual(/hasAccess|require\(.*pay|unlock/i.test(reg), false, 'registry 无解锁/pay 引用');
});

console.log('\n汇总: PASS=' + passed + '  FAIL=' + failed);
});
