/**
 * 状态层逻辑测试（阶段一填充）
 * 运行：node tests/state.test.js
 * 断言失败 → process.exitCode = 1。
 * 不引入 npm 依赖，只用 Node 内置 assert；wx 用内存 mock。
 */

'use strict';
const assert = require('assert');

// ---------- 极简测试运行器 ----------
let passed = 0;
let skipped = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS  ' + name);
  } catch (e) {
    failed++;
    console.error('  FAIL  ' + name + '\n        ' + (e && e.message ? e.message : e));
    process.exitCode = 1;
  }
}
function skip(name) {
  skipped++;
  console.log('  SKIP  ' + name + '  [待后续阶段填充]');
}

// ---------- wx storage 内存 mock ----------
function createWxMock(initial) {
  const store = Object.assign({}, initial || {});
  return {
    _store: store,
    getStorageSync: function (k) {
      return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : '';
    },
    setStorageSync: function (k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: function (k) { delete store[k]; }
  };
}
global.wx = createWxMock();

// 清空 storage 后重新加载模块（storage 本身不缓存 state，可复用同一实例）
function resetStore() {
  Object.keys(global.wx._store).forEach(function (k) { delete global.wx._store[k]; });
}

const storage = require('../src/services/storage.js');
const migrator = require('../src/services/migrator.js');

console.log('state.test.js');

test('测试骨架可运行：wx mock 读写正常', function () {
  global.wx.setStorageSync('__probe__', 42);
  assert.strictEqual(global.wx.getStorageSync('__probe__'), 42);
  global.wx.removeStorageSync('__probe__');
});

test('saveState → loadState 往返无损（pages/dock/recent/settings/features 全等）', function () {
  resetStore();
  const state = {
    version: 3,
    pages: [
      [
        { id: 'qqmusic', type: 'app', name: 'QQ音乐', link: '#小程序://QQ音乐/x', glyph: 'Q', from: '#5CC99A', to: '#2E9E6B', demo: false },
        { id: 'f1', type: 'folder', name: '工具', children: [
          { id: 'note', type: 'app', name: '便签', appid: 'wx0000000000000005', glyph: '签', demo: true }
        ] }
      ]
    ],
    dock: [
      { id: 'music', type: 'app', name: '网易云音乐', link: '#小程序://网易云音乐/y', glyph: '云', demo: false },
      { id: 'settings', type: 'app', name: '设置', icon: '/assets/icons/settings.png', glyph: '⚙', system: true }
    ],
    recent: [{ id: 'qqmusic', time: 111 }, { id: 'music', time: 222 }],
    settings: { theme: 'light' },
    features: { backup: { snapshots: [1, 2] } }
  };
  const saved = storage.saveState(state);
  assert.strictEqual(saved.version, 3);
  const loaded = storage.loadState();
  assert.deepStrictEqual(loaded.pages, state.pages);
  assert.deepStrictEqual(loaded.dock, state.dock);
  assert.deepStrictEqual(loaded.recent, state.recent);
  assert.strictEqual(loaded.settings.theme, 'light');
  assert.deepStrictEqual(loaded.features, state.features);
});

test('旧 key 双写完整：7 个 key 全部写入且 dock_ids_v1 一致', function () {
  resetStore();
  const state = storage.saveState({
    version: 3,
    pages: [[{ id: 'a', type: 'app', name: 'A' }]],
    dock: [{ id: 'b', type: 'app', name: 'B' }],
    recent: [{ id: 'a', time: 1 }],
    settings: { theme: 'dark' },
    features: {}
  });
  const keys = storage.LEGACY_KEYS;
  Object.keys(keys).forEach(function (alias) {
    assert.ok(Object.prototype.hasOwnProperty.call(global.wx._store, keys[alias]), '缺旧 key: ' + keys[alias]);
  });
  assert.deepStrictEqual(global.wx.getStorageSync(keys.dockIds), ['b']);
  assert.deepStrictEqual(global.wx.getStorageSync(keys.layout), state.pages[0]);
  assert.strictEqual(global.wx.getStorageSync(keys.theme), 'dark');
});

test('全局无重复 id / name（含文件夹 children 与 Dock）', function () {
  resetStore();
  const state = storage.loadState(); // 首次安装：默认数据 + 迁移
  const entries = [];
  state.pages.forEach(function (page) {
    page.forEach(function (item) {
      entries.push(item);
      if (item.type === 'folder') (item.children || []).forEach(function (c) { entries.push(c); });
    });
  });
  state.dock.forEach(function (it) { entries.push(it); });
  const ids = entries.map(function (e) { return e.id; });
  const names = entries.map(function (e) { return (e.name || '').trim().toLowerCase(); });
  assert.strictEqual(new Set(ids).size, ids.length, '存在重复 id');
  assert.strictEqual(new Set(names).size, names.length, '存在重复 name');
});

test('迁移链完整执行：v1→v2→v3，Dock 从旧 id 列表迁移且不重复桌面', function () {
  resetStore();
  const legacy = {
    version: 1,
    pages: [],
    legacyLayout: require('../src/utils/apps.js').defaultLayout(),
    dock: [],
    legacyDockIds: ['qqmusic', 'music', 'ledger', 'settings'],
    recent: [],
    settings: { theme: 'dark' },
    features: {},
    realAppsDone: false
  };
  const result = migrator.migrate(legacy);
  const desktopIds = [];
  result.pages.forEach(function (p) { p.forEach(function (i) { desktopIds.push(i.id); }); });
  const dockIds = result.dock.map(function (i) { return i.id; });
  assert.strictEqual(result.version, 3);
  assert.deepStrictEqual(dockIds, ['qqmusic', 'music', 'ledger', 'settings']);
  dockIds.forEach(function (id) {
    assert.strictEqual(desktopIds.indexOf(id), -1, 'Dock 图标 ' + id + ' 不应残留在桌面');
  });
  assert.strictEqual(desktopIds.indexOf('settings'), -1);
});

test('设置图标 4 种重复场景均全局恰好 1 个', function () {
  const S = { id: 'settings', type: 'app', name: '设置', icon: '/assets/icons/settings.png', glyph: '⚙', system: true };
  const scenarios = [
    // 1. 桌面和 Dock 都有
    { pages: [[Object.assign({}, S), { id: 'a', type: 'app', name: 'A' }]], dock: [Object.assign({}, S)] },
    // 2. 桌面文件夹里和 Dock 都有
    { pages: [[{ id: 'f', type: 'folder', name: 'F', children: [Object.assign({}, S)] }]], dock: [Object.assign({}, S)] },
    // 3. 桌面有多个、Dock 没有
    { pages: [[Object.assign({}, S), Object.assign({}, S)]], dock: [] },
    // 4. 全局都没有
    { pages: [[{ id: 'a', type: 'app', name: 'A' }]], dock: [] }
  ];
  scenarios.forEach(function (sc, i) {
    const result = migrator.migrate({
      version: 3, pages: sc.pages, dock: sc.dock, recent: [],
      settings: { theme: 'dark' }, features: {}
    });
    let count = 0;
    result.pages.forEach(function (page) {
      page.forEach(function (item) {
        if (item.id === 'settings') count++;
        if (item.type === 'folder') (item.children || []).forEach(function (c) { if (c.id === 'settings') count++; });
      });
    });
    result.dock.forEach(function (it) { if (it.id === 'settings') count++; });
    assert.strictEqual(count, 1, '场景 ' + (i + 1) + ' 设置图标数量=' + count);
  });
});

test('导入垃圾数据不改动现有 storage', function () {
  resetStore();
  storage.saveState({
    version: 3,
    pages: [[{ id: 'keep', type: 'app', name: '保留' }]],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  });
  const before = global.wx.getStorageSync(storage.STATE_KEY);
  ['not json', '{}', '{"state":{}}', '{"state":{"pages":"bad","dock":[]}}'].forEach(function (bad) {
    const result = storage.importState(bad, null);
    assert.strictEqual(result.ok, false, '垃圾数据不应导入成功: ' + bad);
  });
  assert.deepStrictEqual(global.wx.getStorageSync(storage.STATE_KEY), before, '导入失败不应改动权威 key');
});

test('导出 JSON 含 features 字段（含未知未来功能数据）', function () {
  resetStore();
  const state = {
    version: 3, pages: [[{ id: 'a', type: 'app', name: 'A' }]], dock: [], recent: [],
    settings: { theme: 'dark' },
    features: { futureClock: { city: 'Shenzhen', alarms: [1, 2, 3] } }
  };
  const json = storage.exportState(state);
  const payload = JSON.parse(json);
  assert.strictEqual(payload.app, 'miniprogram-manager');
  assert.strictEqual(payload.version, 3);
  assert.ok(payload.exportedAt);
  assert.deepStrictEqual(payload.state.features.futureClock, { city: 'Shenzhen', alarms: [1, 2, 3] });
  // 往返后未来功能数据不丢
  resetStore();
  const result = storage.importState(json, null);
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(result.state.features.futureClock, { city: 'Shenzhen', alarms: [1, 2, 3] });
});

test('存储优先级：权威 key 存在时以 home_state_v3 为准', function () {
  resetStore();
  const authoritative = {
    version: 3,
    pages: [[{ id: 'new', type: 'app', name: '权威项' }]],
    dock: [], recent: [], settings: { theme: 'light' }, features: {}
  };
  global.wx.setStorageSync(storage.STATE_KEY, authoritative);
  global.wx.setStorageSync(storage.LEGACY_KEYS.theme, 'dark');
  const loaded = storage.loadState();
  assert.strictEqual(loaded.pages[0][0].id, 'new');
  assert.strictEqual(loaded.settings.theme, 'light', '主题应以权威 key 为准');
});

skip('确认弹窗属 UI 行为，放入真机验收（导出/导入二次确认不在此测）');

console.log('\n汇总: PASS=' + passed + '  SKIP=' + skipped + '  FAIL=' + failed);
