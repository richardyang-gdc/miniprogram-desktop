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
const systemFeatures = require('../src/registry/system-features.js');
const pageModel = require('../src/model/page.js');

// v4：pages 是 [{ id, name, items }]。测试输入仍可用旧二维数组（迁移会包成页对象），
// 但断言侧一律用 itemsOf 取值。
function itemsOf(page) { return pageModel.itemsOf(page); }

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
          // id 不在弃用清单：验证文件夹内图标往返无损（占位清理另有用例覆盖）
          { id: 'note_keep', type: 'app', name: '便签', appid: 'wx0000000000000005', glyph: '签', demo: true }
        ] }
      ]
    ],
    dock: [
      { id: 'music', type: 'app', name: '网易云音乐', link: '#小程序://网易云音乐/y', glyph: '云', demo: false },
      { id: 'settings', type: 'app', name: '设置', icon: '/assets/icons/settings.png', glyph: '⚙', system: true }
    ],
    recent: [{ id: 'qqmusic', time: 111 }, { id: 'music', time: 222 }],
    settings: { theme: 'light' },
    // 模拟已稳定运行的设备：出厂签名已应用、占位清理已完成，
    // loadState 不会补图标/建页，往返才严格无损。
    features: {
      backup: { snapshots: [1, 2] },
      'desktop-init': {
        signature: require('../src/model/manifest.js').load().signature,
        appliedIds: [], lastInitAt: 1
      },
      'placeholder-cleanup': { done: true, removed: [], at: 1 }
    }
  };
  const saved = storage.saveState(state);
  assert.strictEqual(saved.version, 4);
  const loaded = storage.loadState();
  // 系统功能由注册表保证必然存在（minimalist_timer 会补到桌面第一页），比对其余数据往返无损
  // 只比对页内内容（旧输入没有页级字段），页对象外壳由迁移补齐
  const stripSystem = function (list) {
    return JSON.parse(JSON.stringify(list)).map(function (page) {
      return itemsOf(page).filter(function (it) { return !systemFeatures.isSystem(it && it.id); });
    });
  };
  const dockNoSystem = function (list) {
    return JSON.parse(JSON.stringify(list)).filter(function (it) { return !systemFeatures.isSystem(it && it.id); });
  };
  assert.deepStrictEqual(stripSystem(loaded.pages), stripSystem(state.pages));
  assert.deepStrictEqual(dockNoSystem(loaded.dock), dockNoSystem(state.dock));
  assert.deepStrictEqual(loaded.recent, state.recent);
  assert.strictEqual(loaded.settings.theme, 'light');
  // 出厂基线会在 features 写入自己的签名标记（R1 新能力，属无损扩展）；
  // 与上面排除系统图标同理，排除该键后其余功能数据仍须与输入完全一致。
  const stripInit = function (features) {
    const out = Object.assign({}, features || {});
    delete out['desktop-init'];
    delete out['placeholder-cleanup']; // R2.5 一次性清理标记，同属无损扩展
    return out;
  };
  assert.deepStrictEqual(stripInit(loaded.features), stripInit(state.features));
  assert.ok(loaded.features['desktop-init'] &&
    typeof loaded.features['desktop-init'].signature === 'string',
  'loadState 应写入出厂基线签名标记');
});

test('旧 key 双写完整：7 个 key 全部写入且 dock_ids_v1 一致', function () {
  resetStore();
  const rawPages = [[{ id: 'a', type: 'app', name: 'A' }]];
  const pagesSnapshot = JSON.parse(JSON.stringify(rawPages)); // saveState 会原地 sync，先留快照
  storage.saveState({
    version: 3,
    pages: rawPages,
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
  assert.deepStrictEqual(global.wx.getStorageSync(keys.layout), pagesSnapshot[0], '旧 key 必须是 legacy 结构（无 kind/style/data）');
  assert.strictEqual(global.wx.getStorageSync(keys.theme), 'dark');
});

test('全局无重复 id / name（含文件夹 children 与 Dock）', function () {
  resetStore();
  const state = storage.loadState(); // 首次安装：默认数据 + 迁移
  const entries = [];
  state.pages.forEach(function (page) {
    itemsOf(page).forEach(function (item) {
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

test('迁移链完整执行：v1→v2→v3→v4，Dock 从旧 id 列表迁移且不重复桌面', function () {
  resetStore();
  const legacy = {
    version: 1,
    pages: [],
    legacyLayout: [
      { id: 'qqmusic', type: 'app', name: 'QQ音乐', link: '#小程序://QQ音乐/x', demo: false },
      { id: 'music', type: 'app', name: '网易云音乐', link: '#小程序://网易云音乐/y', demo: false },
      { id: 'ledger', type: 'app', name: '记账本', appid: 'wx0000000000000004', demo: true },
      { id: 'settings', type: 'app', name: '设置', system: true }
    ],
    dock: [],
    legacyDockIds: ['qqmusic', 'music', 'ledger', 'settings'],
    recent: [],
    settings: { theme: 'dark' },
    features: {},
    realAppsDone: false
  };
  const result = migrator.migrate(legacy);
  const desktopIds = [];
  result.pages.forEach(function (p) { itemsOf(p).forEach(function (i) { desktopIds.push(i.id); }); });
  const dockIds = result.dock.map(function (i) { return i.id; });
  assert.strictEqual(result.version, 4);
  assert.ok(result.pages.every(function (p) { return typeof p.id === 'string' && p.id; }), '每页都应有稳定 id');
  assert.deepStrictEqual(result.pages.map(function (p) { return p.name; }), ['桌面1'], '旧数据升级后应有默认名称');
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
      itemsOf(page).forEach(function (item) {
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
  assert.strictEqual(payload.version, 4);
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
  assert.ok(itemsOf(loaded.pages[0]).some(function (it) { return it.id === 'new'; }), '权威项应保留');
  assert.strictEqual(loaded.settings.theme, 'light', '主题应以权威 key 为准');
});

// ---------- 阶段二新增 ----------
const appItem = require('../src/model/app-item.js');
const names = require('../src/services/names.js');
const kinds = require('../src/registry/item-kinds.js');
const launcher = require('../src/services/launcher.js');
const iconAction = require('../src/services/icon-action.js');
const features = require('../src/registry/features.js');

test('阶段二：图标 fromLegacy→sync→toLegacy 往返无损（样本内联，不依赖默认清单）', function () {
  const apps = [
    { id: 'a', type: 'app', name: '便签', link: '#小程序://便签/x', appid: 'wx1', glyph: '签', from: '#A', to: '#B', demo: false },
    { id: 'b', type: 'app', name: '网易云音乐', link: '#小程序://网易云音乐/y', appid: 'wx2', glyph: '云', from: '#C', to: '#D', demo: false },
    { id: 'c', type: 'app', name: '占位', appid: 'wx0000000000000004', glyph: '占', from: '#E', to: '#F', demo: true }
  ];
  apps.forEach(function (raw) {
    const original = JSON.parse(JSON.stringify(raw));
    const roundTrip = appItem.toLegacy(appItem.sync(appItem.fromLegacy(raw)));
    assert.deepStrictEqual(roundTrip, original, '图标 ' + raw.id + ' 往返后字段不一致');
  });
});

test('阶段二：kind 判定正确（miniapp / folder / system / unknown）', function () {
  assert.strictEqual(appItem.detectKind({ id: 'a', type: 'app' }), 'miniapp');
  assert.strictEqual(appItem.detectKind({ id: 'f', type: 'folder', children: [] }), 'folder');
  assert.strictEqual(appItem.detectKind({ id: 'settings', system: true }), 'system');
  // 阶段 4：显式声明但未注册的 kind → unknown（不再静默当成小程序外跳）
  assert.strictEqual(appItem.detectKind({ id: 'x', kind: 'official' }), 'unknown', '显式未注册 kind 应判为 unknown');
  // 红线：没有 kind 字段的老数据仍按扁平字段推断、兜底 miniapp，不受阶段 4 影响
  assert.strictEqual(appItem.detectKind({ id: 'old', link: '#小程序://x' }), 'miniapp', '无 kind 老数据仍兜底 miniapp');
  assert.strictEqual(appItem.detectKind({ id: 'old2', system: true }), 'system', '无 kind 老数据仍识别系统功能');
  assert.strictEqual(appItem.detectKind({ id: 'old3', type: 'folder', children: [] }), 'folder', '无 kind 老数据仍识别文件夹');
  assert.strictEqual(appItem.detectKind(null), 'miniapp', '非对象仍兜底 miniapp');
});

test('阶段二：sync 生成镜像字段，旧 WXML 扁平字段保持可读', function () {
  const item = appItem.sync(appItem.fromLegacy({
    id: 'n', name: '便签', link: '#小程序://便签/x', appid: 'wx0000000000000005', glyph: '签', from: '#A', to: '#B', demo: true
  }));
  assert.strictEqual(item.kind, 'miniapp');
  assert.strictEqual(item.type, 'app');
  assert.strictEqual(item.link, '#小程序://便签/x');
  assert.strictEqual(item.appid, 'wx0000000000000005');
  assert.strictEqual(item.glyph, '签');
  assert.strictEqual(item.style.glyph, '签');
  assert.strictEqual(item.demo, true);
  assert.strictEqual(item.data.demo, true);
});

test('阶段二：sync 是权威→镜像，fromLegacy 重建权威，改 link 不被旧 data 覆盖', function () {
  const item = appItem.fromLegacy({ id: 'a', name: 'A', link: 'OLD', glyph: 'A', demo: false });
  // 模拟编辑后只改扁平 link，再 fromLegacy 重建权威
  item.link = 'NEW';
  const rebuilt = appItem.sync(appItem.fromLegacy(item));
  assert.strictEqual(rebuilt.data.link, 'NEW');
  assert.strictEqual(rebuilt.link, 'NEW');
});

test('阶段二：create(kind) 生成合法对象并填充 defaults', function () {
  const item = appItem.create('miniapp', { name: '测试', link: '#小程序://x' });
  assert.strictEqual(item.kind, 'miniapp');
  assert.ok(item.id && item.name === '测试');
  assert.strictEqual(item.link, '#小程序://x');
  assert.strictEqual(item.glyph, '应');
  const folder = appItem.create('folder', { name: '工具' });
  assert.strictEqual(folder.kind, 'folder');
  assert.deepStrictEqual(folder.children, []);
});

test('阶段二：folder children 的 kind 与镜像递归同步', function () {
  const folder = appItem.sync(appItem.fromLegacy({
    id: 'f', type: 'folder', name: '工具', children: [
      { id: 'c', name: '便签', glyph: '签', from: '#A', to: '#B' }
    ]
  }));
  assert.strictEqual(folder.kind, 'folder');
  assert.strictEqual(folder.children[0].kind, 'miniapp');
  assert.strictEqual(folder.children[0].type, 'app');
  const legacy = appItem.toLegacy(folder);
  assert.strictEqual(legacy.children[0].kind, undefined, 'toLegacy 应剥离权威字段');
});

test('阶段二：名称唯一覆盖桌面/文件夹递归/Dock，excludeId 排除自身', function () {
  const pages = [[
    { id: 'a', name: '同名' },
    { id: 'f', type: 'folder', name: '文件夹', children: [{ id: 'c', name: '内层' }] }
  ]];
  const dock = [{ id: 'd', name: 'Dock项' }];
  assert.strictEqual(names.exists('同名', null, pages, dock), true);
  assert.strictEqual(names.exists('内层', null, pages, dock), true);
  assert.strictEqual(names.exists('Dock项', null, pages, dock), true);
  assert.strictEqual(names.exists('同名', 'a', pages, dock), false, '重命名自身不算冲突');
  assert.strictEqual(names.exists('不存在', null, pages, dock), false);
});

test('阶段二：类型注册表覆盖 7 kind，未知 kind 显式注册空壳（阶段 2 迁移）', function () {
  ['miniapp', 'system', 'folder', 'article', 'widget', 'unknown'].forEach(function (k) {
    assert.strictEqual(kinds.has(k), true, '未注册 kind: ' + k);
    assert.ok(kinds.get(k).label);
    assert.ok(kinds.get(k).capabilities, k + ' 应声明 capabilities');
  });
  // 阶段 2：unknown 必须已注册（管线以它为兜底），且 capabilities 全 false、不可配置。
  const unknown = kinds.get('unknown');
  assert.strictEqual(unknown.capabilities.external, null);
  assert.strictEqual(unknown.capabilities.needsTapState, false);
  assert.strictEqual(unknown.capabilities.trackRecent, false);
  assert.strictEqual(unknown.validate({ name: 'x' }).ok, false, 'unknown 不可写入配置');
});

test('系统功能架构：注册表统一 launch 接口，minimalist_timer 不进新增、不可删除、清掉重建到桌面第一页', function () {
  // 系统功能均已声明，行为接口统一为 launch(page,item)
  assert.deepStrictEqual(systemFeatures.ids(), ['settings', 'minimalist_timer', 'palette', 'idphoto', 'system_admin']);
  systemFeatures.all().forEach(function (f) {
    assert.strictEqual(typeof f.launch, 'function', f.id + ' 必须提供 launch 抽象接口');
    assert.strictEqual(f.restore, f.id === 'minimalist_timer' ? 'rebuild' : 'keep');
  });
  // system_admin 默认隐藏：出厂配置未列出 → policy.visible=false；launch 跳系统管理页
  const mCfg = require('../src/model/manifest.js').load();
  assert.strictEqual(mCfg.systemPolicy.system_admin.visible, false, '普通用户 system_admin 应隐藏');
  let adminNav = null;
  const oldNav2 = global.wx.navigateTo;
  global.wx.navigateTo = function (o) { adminNav = o; };
  try {
    systemFeatures.get('system_admin').launch(null, null);
    assert.ok(adminNav && adminNav.url === '/pages/system-admin/index', 'system_admin 应跳系统管理页');
  } finally {
    global.wx.navigateTo = oldNav2;
  }
  assert.strictEqual(systemFeatures.get('minimalist_timer').name, '极简定时', 'minimalist_timer 名称应为极简定时');
  assert.strictEqual(systemFeatures.get('minimalist_timer').icon, '/assets/icons/clock.jpg');
  assert.strictEqual(systemFeatures.isSystem('minimalist_timer'), true);
  assert.strictEqual(systemFeatures.isSystem('unknown'), false);
  // 定时器已按新架构重构为系统功能：item-kinds 不再注册 timer kind（遗留兼容已清除）
  assert.strictEqual(kinds.has('timer'), false, 'timer kind 已删除，不再保留遗留兼容');
  assert.strictEqual(kinds.has('minimalist_timer'), false, '系统功能无需单独注册 kind');
  // 注册表 launch：settings 调 page.openThemePanel；minimalist_timer 走 wx.navigateTo
  let called = 0;
  systemFeatures.get('settings').launch({ openThemePanel: function () { called++; } }, null);
  assert.strictEqual(called, 1, 'settings launch 应调页面主题面板');
  let navigated = null;
  const oldNavigate = global.wx.navigateTo;
  global.wx.navigateTo = function (o) { navigated = o; };
  try {
    systemFeatures.get('minimalist_timer').launch(null, null);
    assert.ok(navigated && navigated.url === '/pages/minimalist_timer/index', '应跳定时器页面');
  } finally {
    global.wx.navigateTo = oldNavigate;
  }
  // 归一化：旧的 minimalist_timer 图标（散在桌面第二页/文件夹/Dock）全部清掉，重建到桌面第一页
  const pages = [[{ id: 'a', type: 'app' }], [{ id: 'minimalist_timer', type: 'app', name: '旧定时器' }], [
    { id: 'f', type: 'folder', children: [{ id: 'minimalist_timer', type: 'app', name: '旧定时器2' }] }
  ]];
  const dock = [{ id: 'minimalist_timer', type: 'app', name: '旧定时器3' }];
  const out = systemFeatures.normalizeSystemFeatures(pages, dock);
  let timerCount = 0;
  let timerAt = null;
  out.pages.forEach(function (page, pi) {
    (page || []).forEach(function (it, ii) {
      if (it && it.id === 'minimalist_timer') { timerCount++; timerAt = { page: pi, index: ii }; }
      if (it && it.type === 'folder') (it.children || []).forEach(function (c) { if (c && c.id === 'minimalist_timer') timerCount++; });
    });
  });
  out.dock.forEach(function (it) { if (it && it.id === 'minimalist_timer') timerCount++; });
  assert.strictEqual(timerCount, 1, '全局只应剩一个 minimalist_timer');
  assert.strictEqual(timerAt.page, 0, 'minimalist_timer 应重建在桌面第一页');
  assert.strictEqual(out.pages[0][timerAt.index].name, '极简定时', '重建后应为标准名称');
  assert.strictEqual(out.pages[0][timerAt.index].kind, 'system');
  // app.json 注册页面
  const appJson = JSON.parse(require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/app.json', 'utf8'));
  assert.strictEqual(appJson.pages.indexOf('pages/minimalist_timer/index') > -1, true, 'app.json 应注册 minimalist_timer 页面');
});

test('系统管理隐藏图标：普通用户不可见，管理员本机标记后 loadState 补到桌面1且配置签名不变', function () {
  const manifest = require('../src/model/manifest.js');
  function hasAdminIcon(st) {
    return (st.pages || []).some(function (p) {
      return pageModel.itemsOf(p).some(function (it) { return it.id === 'system_admin'; });
    }) || (st.dock || []).some(function (it) { return it.id === 'system_admin'; });
  }
  resetStore();
  // 普通用户：无管理员标记 → system_admin 不出现
  let st = storage.loadState();
  assert.strictEqual(hasAdminIcon(st), false, '普通用户不应看到 system_admin 图标');
  const sigBefore = manifest.load().signature;
  // 管理员：写入本机标记 → loadState 后补到桌面第一页
  global.wx.setStorageSync('pay_is_admin', true);
  st = storage.loadState();
  assert.strictEqual(hasAdminIcon(st), true, '管理员应看到 system_admin 图标');
  let atPage0 = false;
  const p0 = pageModel.itemsOf(st.pages[0]);
  p0.forEach(function (it) { if (it.id === 'system_admin') atPage0 = true; });
  assert.ok(atPage0, 'system_admin 应补到桌面第一页');
  assert.strictEqual(st.pages[0] && p0.filter(function (it) { return it.id === 'system_admin'; }).length, 1, '全局只应有一个 system_admin');
  // 配置签名不受影响（未改 desktop.init.js / 出厂配置）
  assert.strictEqual(manifest.load().signature, sigBefore, '管理员显隐不应改变配置签名');
  // 取消管理员标记：下次 loadState 图标被归一化删除
  global.wx.removeStorageSync('pay_is_admin');
  st = storage.loadState();
  assert.strictEqual(hasAdminIcon(st), false, '取消标记后 system_admin 应消失');
});

test('功能上架显隐：所有用户（含管理员）一律按目录显隐，管理员无未上架特权', function () {
  const manifest = require('../src/model/manifest.js');
  function hasIcon(st, id) {
    return (st.pages || []).some(function (p) {
      return pageModel.itemsOf(p).some(function (it) { return it.id === id; });
    }) || (st.dock || []).some(function (it) { return it.id === id; });
  }

  // 方案 A 出厂基线：4 图标全列出（settings + 3 内置功能）；云端目录可达时仍按 published 覆盖。
  const mCfg = manifest.load();
  assert.strictEqual(mCfg.systemPolicy.settings.visible, true, '设置固定显示');
  assert.strictEqual(mCfg.systemPolicy.minimalist_timer.visible, true, '极简定时出厂预置（方案 A）');
  assert.strictEqual(mCfg.systemPolicy.palette.visible, true, '调色板出厂预置（方案 A）');
  assert.strictEqual(mCfg.systemPolicy.idphoto.visible, true, '证件照出厂预置（方案 A）');

  // launch 占位：点击弹「开发中...」，不加载页面
  let toast = null;
  const oldToast = global.wx.showToast;
  global.wx.showToast = function (o) { toast = o; };
  try {
    systemFeatures.get('palette').launch(null, null);
    assert.ok(toast && toast.title === '开发中...', '调色板点击应弹「开发中...」');
    toast = null;
    systemFeatures.get('idphoto').launch(null, null);
    assert.ok(toast && toast.title === '开发中...', '证件照点击应弹「开发中...」');
  } finally {
    global.wx.showToast = oldToast;
  }

  // 构造老用户已有权威 state（fresh=false → sync 模式，不重建系统图标），
  // 否则 full 模式会全量铺桌面覆盖 catalog 显隐（真实新用户首次安装无缓存，走出厂基线，不受影响）。
  resetStore();
  const seeded = storage.defaultState();
  global.wx.setStorageSync('home_state_v3', seeded);
  // 普通用户：按本机 catalog 显隐（目录由冷启动从云端同步）
  global.wx.setStorageSync('pay_catalog_cache', [
    { featureId: 'minimalist_timer', published: false },
    { featureId: 'palette', published: true },
    { featureId: 'idphoto', published: false }
  ]);
  let st = storage.loadState();
  assert.strictEqual(hasIcon(st, 'minimalist_timer'), false, '普通用户：目录标记下架的极简定时应隐藏');
  assert.strictEqual(hasIcon(st, 'palette'), true, '普通用户：目录标记上架的调色板应出现');
  assert.strictEqual(hasIcon(st, 'idphoto'), false, '普通用户：未上架的证件照隐藏');

  // 管理员：同样目录，显隐与普通用户完全一致（无「未上架额外可见」特权）
  // —— 管理员要测试未上架功能，先把功能上架，再靠白名单会员身份使用
  global.wx.setStorageSync('pay_is_admin', true);
  st = storage.loadState();
  assert.strictEqual(hasIcon(st, 'minimalist_timer'), false, '管理员：下架的极简定时也隐藏');
  assert.strictEqual(hasIcon(st, 'palette'), true, '管理员：上架的调色板可见');
  assert.strictEqual(hasIcon(st, 'idphoto'), false, '管理员：未上架的证件照也隐藏');
  // 管理员身份仍保留唯一特权：system_admin 入口可见（否则停用自己后进不去管理页，死锁）
  assert.strictEqual(
    (st.pages || []).some(function (p) {
      return pageModel.itemsOf(p).some(function (it) { return it.id === 'system_admin'; });
    }) || (st.dock || []).some(function (it) { return it.id === 'system_admin'; }),
    true, '管理员：system_admin 入口仍可见（唯一保留的特权）');
  global.wx.removeStorageSync('pay_is_admin');

  // 恢复上架极简定时 → 图标补回桌面（此时已无管理员标记）
  global.wx.setStorageSync('pay_catalog_cache', [
    { featureId: 'minimalist_timer', published: true },
    { featureId: 'palette', published: true }
  ]);
  st = storage.loadState();
  assert.strictEqual(hasIcon(st, 'minimalist_timer'), true, '普通用户：恢复上架后极简定时应补回');

  // 目录缓存缺失 → 回退方案 A 出厂基线（4 图标全可见，缺口 B 修复）
  resetStore();
  st = storage.loadState();
  assert.strictEqual(hasIcon(st, 'settings'), true, '无缓存：设置仍在 Dock');
  assert.strictEqual(hasIcon(st, 'minimalist_timer'), true, '无缓存：极简定时按出厂基线可见');
  assert.strictEqual(hasIcon(st, 'palette'), true, '无缓存：调色板按出厂基线可见');

  // 配置签名不受运行时上架显隐影响
  assert.strictEqual(manifest.load().signature, mCfg.signature, '上架显隐不应改变配置签名');

  // 清理本机标记
  global.wx.removeStorageSync('pay_is_admin');
  global.wx.removeStorageSync('pay_catalog_cache');
});

test('系统功能架构：settings 的 keep 策略保留用户拖好的位置，不挪动', function () {
  const pages = [[{ id: 'a', type: 'app' }, { id: 'settings', type: 'app', system: true }]];
  const dock = [{ id: 'dockapp', type: 'app' }];
  const out = systemFeatures.normalizeSystemFeatures(pages, dock);
  const order = out.pages[0].map(function (it) { return it.id; });
  assert.ok(order.indexOf('settings') > order.indexOf('a'), '设置应留在原来的 a 之后，不被挪动');
  assert.strictEqual(out.dock.some(function (it) { return it.id === 'settings'; }), false, '不应被挪回 Dock');
  assert.strictEqual(out.pages[0][order.indexOf('settings')].name, '设置', '字段应原地还原');
});

test('阶段四：article 注册 creatable/fields/launch 并校验必填字段', function () {
  ['article'].forEach(function (k) {
    const handler = kinds.get(k);
    assert.strictEqual(handler.creatable, true, k + ' 应可新增');
    assert.strictEqual(typeof handler.activate, 'function', k + ' 应提供 activate 直跳（阶段 2 迁移）');
    assert.strictEqual(handler.launch, undefined, '旧 launch 字段应删除');
    assert.strictEqual(handler.fields.length, 1, k + ' 应有 1 个扩展字段');
    assert.strictEqual(handler.fields[0].type, 'custom');
  });
  assert.strictEqual(kinds.get('official'), null, '公众号类型已删除');
  assert.strictEqual(kinds.get('article').validate({ name: '测试', url: '' }).ok, false);
  assert.strictEqual(kinds.get('article').validate({ name: '测试', url: 'https://mp.weixin.qq.com/s/x' }).ok, true);
});

test('阶段四：文章扩展字段写入权威 data 并往返无损', function () {
  const article = appItem.create('article', { name: '测试文', url: 'https://mp.weixin.qq.com/s/x' });
  assert.strictEqual(article.data.url, 'https://mp.weixin.qq.com/s/x');
  assert.strictEqual(article.url, 'https://mp.weixin.qq.com/s/x');
});

test('阶段四：文章字段带查找说明，小程序空链接提示必填', function () {
  const kinds = require('/Users/Richard/Projects/miniprogram-manager/src/registry/item-kinds.js');
  ['article'].forEach(function (kind) {
    const field = kinds.get(kind).fields[0];
    assert.strictEqual(field.type, 'custom');
    assert.strictEqual(typeof field.help, 'string');
    assert.strictEqual(Array.isArray(field.steps) && field.steps.length > 0, true);
  });
  assert.strictEqual(kinds.get('miniapp').validate({ name: 'x', link: '' }).error, '小程序链接不能为空');
  assert.strictEqual(kinds.get('miniapp').validate({ name: '', link: 'x' }).error, '名称不能为空');
  assert.strictEqual(kinds.get('article').validate({ name: '', url: 'x' }).error, '名称不能为空', '文章名称提示与小程序一致');
  // 必填提示统一由 validate 给出（页面不再写死分支），保存时统一走 appItem.validate
  const pageSrc = require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/pages/index/index.js', 'utf8');
  assert.strictEqual(/appItem\.validate\(Object\.assign\(\{\}, s, extra, \{ kind: kind \}\)\)/.test(pageSrc), true, '保存时名称与链接统一走 validate');
  assert.strictEqual(/showToast\(\{ title: valid\.error, icon: 'none' \}\)/.test(pageSrc), true, '校验失败应给出轻提示');
});

test('阶段四：文章链接带粘贴按钮、小程序占位去掉（必填），粘贴按字段写入', function () {
  const wxml = require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/pages/index/index.wxml', 'utf8');
  const js = require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/pages/index/index.js', 'utf8');
  assert.strictEqual(/placeholder="粘贴小程序链接"/.test(wxml), true, '小程序链接占位不应再带（必填）');
  assert.strictEqual(/粘贴小程序链接（必填）/.test(wxml), false);
  // 两处粘贴按钮：小程序 link 与文章自定义字段（item.key）
  assert.strictEqual(/data-field="link" catchtap="pasteAppid"/.test(wxml), true, '小程序粘贴按钮应带 data-field=link');
  assert.strictEqual(/data-field="\{\{item\.key\}\}" catchtap="pasteAppid"/.test(wxml), true, '文章粘贴按钮应带 data-field=item.key');
  // 文章链接 input 包进 setting-appid-row，与小程序同款布局
  assert.strictEqual(/setting-appid-row">\s*<input[\s\S]*?data-field="\{\{item\.key\}\}"[\s\S]*?pasteAppid/.test(wxml), true, '文章链接应与粘贴按钮同排');
  // pasteAppid 按 data-field 写入对应字段，不再写死 link
  assert.strictEqual(/dataset\.field\) \|\| 'link'/.test(js), true, '粘贴应按字段写入');
  assert.strictEqual(/patch\['setting\.' \+ field\] = text/.test(js), true);
});

test('阶段四：管线通过 article.activate 直跳文章（阶段 2 迁移）', function () {
  const calls = [];
  const oldArticle = global.wx.openOfficialAccountArticle;
  global.wx.openOfficialAccountArticle = function (o) { calls.push({ type: 'article', url: o.url }); o.success && o.success({}); };
  try {
    const page = { _beginJump: function () {}, _endJump: function () {}, _touchRecent: function () {} };
    const r = iconAction.activate(page, { kind: 'article', name: '测试文', url: 'https://mp.weixin.qq.com/s/x' }, { container: 'desktop' });
    assert.strictEqual(r.action, 'launched');
    assert.deepStrictEqual(calls, [
      { type: 'article', url: 'https://mp.weixin.qq.com/s/x' }
    ]);
  } finally {
    global.wx.openOfficialAccountArticle = oldArticle;
  }
});

test('阶段二：管线对 folder/system 返回 action，不执行跳转（阶段 2 迁移）', function () {
  const page = { setFolder: function () {}, openThemePanel: function () {} };
  assert.strictEqual(iconAction.activate(page, { kind: 'folder', id: 'f' }, { container: 'desktop' }).action, 'folder');
  assert.strictEqual(iconAction.activate(page, { kind: 'system', id: 'settings' }, { container: 'desktop' }).action, 'system');
  assert.strictEqual(iconAction.activate(page, null, { container: 'desktop' }).action, 'ignored');
});

test('修复：文章图标走纯 tap 分支，无 touchmove 兜底，直接跳转', function () {
  const js = require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/pages/index/index.js', 'utf8');
  const wxml = require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/pages/index/index.wxml', 'utf8');
  // 方案 A 的死代码已清理：不再有「请再轻触」提示与 fromFallback 参数
  assert.strictEqual(/请再轻触一次图标/.test(js), false);
  assert.strictEqual(/fromFallback/.test(js), false);
  // 三处纯 tap 分支：桌面/Dock 用 item.kind，文件夹用 child.kind
  assert.strictEqual((wxml.match(/item\.kind === 'article'/g) || []).length, 2);
  assert.strictEqual((wxml.match(/child\.kind === 'article'/g) || []).length, 1);
  // 纯 tap 分支只绑轻量 touchstart/touchend（长按用），无 touchmove 兜底
  assert.strictEqual(/bindtouchstart="onLinkTouchStart"/.test(wxml), true);
  assert.strictEqual(/bindtouchstart="onFolderLinkTouchStart"/.test(wxml), true);
  assert.strictEqual(/bindtouchend="onLinkTouchEnd"/.test(wxml), true);
  // 新增的长按入口确实存在且只做长按启停，不调兜底跳转
  assert.strictEqual(/onLinkTouchStart\(e\) \{/.test(js), true);
  assert.strictEqual(/onFolderLinkTouchStart\(e\) \{/.test(js), true);
  // 其它类型的完整手势分支仍保留，普通图标行为不变
  assert.strictEqual(/bindtouchmove="onItemTouchMove"/.test(wxml), true);
  assert.strictEqual(/catchtouchmove="onFolderItemTouchMove"/.test(wxml), true);
});

test('点击修复：桌面图标用 bind 而非 catch（swiper 内 catch 会吞掉 tap）', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const start = wxml.indexOf('class="grid page-grid"');
  // 只截取桌面 grid 段落：搜索页仍用 catchtap（不在 swiper 内，不受影响）
  const end = wxml.indexOf('class="grid search-grid"');
  assert.ok(start > -1 && end > start, '应能定位桌面 grid 段落');
  const desk = wxml.slice(start, end);
  assert.strictEqual(/catchtap="onItemTap"/.test(desk), false,
    '桌面图标 tap 不得用 catch：swiper 内 catch 会打断触摸序列，tap 不派发');
  assert.strictEqual(/catchtouchstart="onItemTouchStart"/.test(desk), false,
    '桌面图标 touchstart 不得用 catch（与 Dock 能点开的 bind 形态保持一致）');
  assert.strictEqual(/bindtap="onItemTap"/.test(desk), true, '桌面图标 tap 应为 bind');
  assert.strictEqual(/bindtouchstart="onItemTouchStart"/.test(desk), true, '桌面图标 touchstart 应为 bind');

  // 改 bind 后冒泡必须被守卫，否则 grid 的空白长按/退出编辑会被误触发
  const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
  assert.ok(/onHomeTouchStart\(e\) \{[\s\S]{0,400}?if \(this\._touchStart\) return;/.test(js),
    'onHomeTouchStart 需拦截来自图标的冒泡，避免取消图标长按');
  assert.ok(/onGridTap\(\) \{\s*\n\s*if \(this\._tapHandledInTouch\) return;/.test(js),
    'onGridTap 需跳过已由图标处理的 tap');
  // 空白 touchstart 必须在编辑态 return 之前重置触摸周期，
  // 否则上一次点图标留下的标记会让「点空白退不出编辑」
  assert.ok(/if \(this\._touchStart\) return;[\s\S]{0,300}?gesture\.resetGestureGuard\(this\);[\s\S]{0,300}?this\.data\.editing/.test(js),
    '空白 touchstart 需在编辑态 return 前重置触摸周期');
});

test('修复：miniapp 图标走真实跳转，不被误判为不支持类型', function () {
  const calls = [];
  const oldNavigate = global.wx.navigateToMiniProgram;
  const oldModal = global.wx.showModal;
  global.wx.navigateToMiniProgram = function (o) {
    calls.push({ type: 'navigate', shortLink: o.shortLink });
    o.success && o.success();
  };
  global.wx.showModal = function (o) { calls.push({ type: 'modal', title: o.title }); };
  try {
    const result = iconAction.activate({ _beginJump: function () {}, _endJump: function () {} },
      { id: 'qq', name: 'QQ音乐', kind: 'miniapp', link: '#小程序://QQ音乐/x' }, { container: 'desktop' });
    assert.strictEqual(result.action, 'launched');
    assert.deepStrictEqual(calls, [{ type: 'navigate', shortLink: '#小程序://QQ音乐/x' }]);
  } finally {
    global.wx.navigateToMiniProgram = oldNavigate;
    global.wx.showModal = oldModal;
  }
});

test('点击提速：navigateToMiniProgram 被判非用户点击时清去重标记，允许真实 tap 补跳', function () {
  const oldNavigate = global.wx.navigateToMiniProgram;
  const oldModal = global.wx.showModal;
  let modalShown = false;
  global.wx.navigateToMiniProgram = function (o) { if (o.fail) o.fail({ errMsg: 'navigateToMiniProgram:fail can only be invoked by user TAP gesture' }); };
  global.wx.showModal = function () { modalShown = true; };
  try {
    let cleared = 0;
    const page = { _clearTapDedup: function () { cleared++; }, _beginJump: function () {}, _endJump: function () {} };
    const r = iconAction.activate(page, { id: 'qq', name: 'QQ音乐', kind: 'miniapp', link: '#小程序://QQ音乐/x' }, { container: 'desktop' });
    assert.strictEqual(r.action, 'launched');
    assert.strictEqual(cleared, 1, 'TAP gesture 拒绝应清去重标记');
    assert.strictEqual(modalShown, false, '此类拒绝应静默，不弹错误框');
  } finally {
    global.wx.navigateToMiniProgram = oldNavigate;
    global.wx.showModal = oldModal;
  }
});

test('点击提速：用户主动取消跳转不清去重标记、不弹错误框', function () {
  const oldNavigate = global.wx.navigateToMiniProgram;
  const oldModal = global.wx.showModal;
  let modalShown = false;
  global.wx.navigateToMiniProgram = function (o) { if (o.fail) o.fail({ errMsg: 'navigateToMiniProgram:fail cancel' }); };
  global.wx.showModal = function () { modalShown = true; };
  try {
    let cleared = 0;
    const page = { _clearTapDedup: function () { cleared++; }, _beginJump: function () {}, _endJump: function () {} };
    iconAction.activate(page, { id: 'qq', name: 'QQ音乐', kind: 'miniapp', link: '#小程序://QQ音乐/x' }, { container: 'desktop' });
    assert.strictEqual(cleared, 0, '用户取消不应清标记');
    assert.strictEqual(modalShown, false, '用户取消保持静默');
  } finally {
    global.wx.navigateToMiniProgram = oldNavigate;
    global.wx.showModal = oldModal;
  }
});

test('点击修复：touchend 不同步跳转，tap 优先、兜底延后', function () {
  const fs = require('fs');
  const dragSrc = fs.readFileSync('src/services/drag.js', 'utf8');
  const desk = dragSrc.match(/if \(!start \|\| !start\.moved\) \{[\s\S]*?\n  \}/);
  const folder = dragSrc.match(/if \(!s \|\| !s\.moved\) \{[\s\S]*?\n  \}/);
  assert.ok(desk && folder, '应有桌面/文件夹轻触分支');
  // 兜底必须延后（setTimeout），不能同步补发——同步会抢在 tap 之前跳转
  assert.ok(/setTimeout\(function \(\) \{[\s\S]*?_handleTouchTapFallback/.test(desk[0]),
    '桌面兜底必须延后到 tap 之后');
  assert.ok(/setTimeout\(function \(\) \{[\s\S]*?_handleFolderTapFallback/.test(folder[0]),
    '文件夹兜底必须延后到 tap 之后');
  // 延后回调里必须先判断 tap 已处理，避免重复跳转
  assert.ok(/_tapHandledInTouch/.test(desk[0]) && /_tapHandledInTouch/.test(folder[0]),
    '延后兜底必须先查本次 tap 是否已处理');

  // 行为验证：轻触松手只做状态复位，同步不跳转
  const drag = require('../src/services/drag.js');
  const item = { id: 'a', kind: 'miniapp', name: 'A', link: '#小程序://x' };
  const p = {
    data: {
      dragging: false, editing: false, searchOpen: false, dockApps: [],
      pages: [{ id: 'p1', name: '桌面1', items: [item] }],
      dockDrop: false, dropIndex: -1
    },
    _touchStart: {
      source: 'grid', index: 0, id: 'a', page: 0, x: 100, y: 200, time: Date.now(),
      moved: false, targetPage: 0, switchX: 100, lastSwitchAt: 0, edgeArmed: false
    },
    _dockRect: null,
    _calcHomeHeight: function () { return 600; },
    _pointInRect: function () { return false; },
    _cancelLongPress: function () {},
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); },
    launchApp: function () { this._launched = (this._launched || 0) + 1; }
  };
  drag.onItemTouchEnd(p, { changedTouches: [{ clientX: 100, clientY: 200 }] });
  assert.strictEqual(p._launched || 0, 0, 'touchend 同步阶段不得跳转');
  assert.strictEqual(p.data.dragging, false, '复位后 dragging 应为 false');

  // tap 到达后由 tap 处理，延后兜底不得再重复跳转
  p._tapHandledInTouch = true;
  assert.strictEqual(p._launched || 0, 0, '未进入 tap 前不得跳转');
});

test('阶段二：theme Feature 已注册，settingsRows 提供 choice 行', function () {
  assert.ok(features.getAction('theme', 'openTheme'), 'theme 的 openTheme action 未注册');
  const rows = features.getSettingsRows().filter(function (r) { return r.type === 'choice' && r.group === 'theme'; });
  assert.strictEqual(rows.length, 2, '主题选项应为深色/浅色两行');
  assert.deepStrictEqual(rows.map(function (r) { return r.value; }), ['dark', 'light']);
  // hidden action 不出现在渲染按钮列表
  assert.strictEqual(features.getActions().some(function (a) { return a.id === 'openTheme'; }), false);
});

test('阶段四 4.3：backup Feature 已注册，actions 提供备份/恢复两个入口', function () {
  const backupFeature = require('../src/features/backup.js');
  assert.strictEqual(backupFeature.id, 'backup');
  assert.strictEqual(backupFeature.MAX_SNAPSHOTS, 5);
  const ids = features.getActions().map(function (a) { return a.id; });
  assert.strictEqual(ids.indexOf('backupSave') > -1, true, '备份按钮未注册');
  assert.strictEqual(ids.indexOf('backupRestore') > -1, true, '恢复按钮未注册');
  // 重置按钮接在「恢复」之后
  assert.strictEqual(ids.indexOf('factoryReset'), ids.indexOf('backupRestore') + 1, '重置须紧随恢复按钮');
  const factoryReset = backupFeature.actions.find(function (a) { return a.id === 'factoryReset'; });
  assert.ok(factoryReset && factoryReset.title === '重置');
  assert.strictEqual(typeof factoryReset.run, 'function');
  // hidden 的 openTheme 仍不渲染
  assert.strictEqual(ids.indexOf('openTheme'), -1);
});

test('导出布局：隐藏 action 不占备份恢复行，导出文本含完整桌面且排除备份快照', function () {
  const backupFeature = require('../src/features/backup.js');
  const ids = features.getActions().map(function (a) { return a.id; });
  assert.strictEqual(ids.indexOf('exportLayout'), -1, '导出按钮不应出现在备份恢复三键行');
  const action = features.getAction('backup', 'exportLayout');
  assert.ok(action && action.hidden === true && action.title === '导出');
  assert.strictEqual(typeof action.run, 'function');

  const state = {
    version: 4,
    pages: [{
      id: 'p1', name: '工作', key: 1,
      items: [
        { id: 'a', kind: 'miniapp', name: 'A', link: '#小程序://A/x', glyph: 'A', from: '#ffffff', to: '#000000' },
        { id: 'f', kind: 'folder', name: '文件夹', children: [
          { id: 'b', kind: 'miniapp', name: 'B', appid: 'wx32431e4d2e38cc7b' }
        ] }
      ]
    }],
    dock: [{ id: 'settings', kind: 'system', name: '设置', system: true }],
    recent: [], settings: { theme: 'dark' },
    features: { backup: { snapshots: [{ id: 'bk1', text: 'SHOULD_NOT_APPEAR' }] } }
  };
  const payload = JSON.parse(backupFeature.buildExportText(state));
  assert.strictEqual(payload.app, 'miniprogram-manager');
  assert.strictEqual(payload.version, 4);
  assert.strictEqual(payload.state.pages.length, 1);
  assert.strictEqual(payload.state.pages[0].name, '工作');
  assert.strictEqual(payload.state.pages[0].key, 1);
  assert.strictEqual(payload.state.pages[0].items[0].link, '#小程序://A/x');
  assert.strictEqual(payload.state.pages[0].items[0].glyph, 'A');
  assert.strictEqual(payload.state.pages[0].items[1].children[0].appid, 'wx32431e4d2e38cc7b');
  assert.strictEqual(payload.state.dock[0].id, 'settings');
  assert.strictEqual(payload.state.features.backup, undefined, '导出文件不得嵌套备份快照');
  assert.strictEqual(payload.customIcons, undefined, '无自定义图标时不应产生 customIcons 字段');
});

test('导出布局：wxfile:// 自定义图标（含文件夹子项与 Dock）随 customIcons 带走且去重', function () {
  const backupFeature = require('../src/features/backup.js');
  const state = {
    version: 4,
    pages: [{ id: 'p1', name: '工作', items: [
      { id: 'a', kind: 'miniapp', name: 'A', icon: 'wxfile://usr/icon_a.png' },
      { id: 'f', kind: 'folder', name: '文件夹', children: [
        { id: 'b', kind: 'miniapp', name: 'B', icon: 'wxfile://usr/icon_a.png' },
        { id: 'c', kind: 'miniapp', name: 'C', icon: 'wxfile://usr/icon_c.png' }
      ] }
    ] }],
    dock: [
      { id: 'q', kind: 'miniapp', name: 'Q', icon: 'wxfile://usr/icon_q.png' },
      { id: 'd', kind: 'miniapp', name: 'D', icon: '/assets/icons/settings.png' }
    ],
    recent: [], settings: {}, features: {}
  };
  const paths = backupFeature.collectCustomIconPaths(state);
  assert.deepStrictEqual(paths.sort(),
    ['wxfile://usr/icon_a.png', 'wxfile://usr/icon_c.png', 'wxfile://usr/icon_q.png'],
    '应收集全部 wxfile 路径（含文件夹子项与 Dock）并去重');
  const assets = {};
  paths.forEach(function (p) { assets[p] = 'QkFTRTY0'; });
  const payload = JSON.parse(backupFeature.buildExportText(state, assets));
  assert.strictEqual(payload.customIcons['wxfile://usr/icon_q.png'], 'QkFTRTY0');
  assert.strictEqual(Object.keys(payload.customIcons).length, 3);
  assert.strictEqual(payload.state.pages[0].items[0].icon, 'wxfile://usr/icon_a.png',
    'state 内保留原路径，转换工具按路径匹配替换');
});

test('阶段四 4.3：addSnapshot 最多保留 5 条、最新在前、数据写入 features.backup', function () {
  const backupFeature = require('../src/features/backup.js');
  const base = { version: 3, pages: [[{ id: 'a', type: 'app', name: 'A' }]], dock: [], recent: [], settings: { theme: 'dark' }, features: {} };
  let state = Object.assign({}, base, { features: {} });
  for (let i = 1; i <= 7; i++) {
    const next = backupFeature.addSnapshot(state, 1700000000000 + i * 1000);
    state = Object.assign({}, state, { features: Object.assign({}, state.features, { backup: next }) });
  }
  const list = state.features.backup.snapshots;
  assert.strictEqual(list.length, 5, '最多保留 5 条快照');
  assert.ok(list[0].time > list[1].time, '最新快照排在最前');
  assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(list[0].label), '备份标签用完整年-月-日');
  // 快照文本排除 backup 自身，避免嵌套膨胀
  const payload = JSON.parse(list[0].text);
  assert.strictEqual(payload.state.features.backup, undefined, '快照不应嵌套 backup 列表');
});

test('导入前自动备份：标签用完整日期时间，恢复菜单不重复补「的布局」', function () {
  const backupFeature = require('../src/features/backup.js');
  const ts = new Date(2026, 11, 5, 21, 0, 34).getTime();
  const snapped = backupFeature.addSnapshot({}, ts, '导入前自动备份的布局');
  const expected = '2026-12-05 21:00:34 导入前自动备份的布局';
  assert.strictEqual(snapped.snapshots[0].label, expected, '标签按用户给定格式');

  let items = null;
  const oldSheet = global.wx.showActionSheet;
  const oldModal = global.wx.showModal;
  try {
    global.wx.showActionSheet = function (o) { items = o.itemList; };
    global.wx.showModal = function () {};
    features.getAction('backup', 'backupRestore').run({
      _state: { features: { backup: snapped } }
    });
  } finally {
    global.wx.showActionSheet = oldSheet;
    global.wx.showModal = oldModal;
  }
  assert.deepStrictEqual(items, [expected], '恢复菜单不重复补后缀');
});

test('阶段四 4.3：快照列表随 storage 序列化完整往返', function () {
  resetStore();
  const backupFeature = require('../src/features/backup.js');
  const base = { version: 3, pages: [[{ id: 'a', type: 'app', name: 'A' }]], dock: [], recent: [], settings: { theme: 'dark' }, features: {} };
  const snap = backupFeature.addSnapshot(base, 1700000000000);
  const state = Object.assign({}, base, { features: Object.assign({}, base.features, { backup: snap }) });
  const saved = storage.saveState(state);
  const text = storage.exportState(saved);
  const imported = storage.importState(text, null);
  assert.strictEqual(imported.ok, true);
  assert.strictEqual(imported.state.features.backup.snapshots.length, 1);
  assert.strictEqual(imported.state.features.backup.snapshots[0].text, snap.snapshots[0].text);
});

skip('确认弹窗属 UI 行为，放入真机验收（仅导出命名确认；导入已取消二次确认）');

// 回归（2026-12-02）：文件夹 children 的增删改必须能落盘。
// 旧实现里 sync() 用 data.children 重建 item.children，而页面/拖拽改的是 children，
// 结果「从文件夹拖出图标」下次保存时子项又被塞回文件夹，桌面出现同名重复图标。
test('回归：文件夹内 children 的删除 / 排序 / 新增都应保留，且不产生同名重复', function () {
  resetStore();
  const appItem = require('../src/model/app-item.js');
  const base = {
    version: 3,
    pages: [[
      { id: 'f1', type: 'folder', name: '工具', children: [
        { id: 'a1', type: 'app', name: '便签', appid: 'wx1', demo: true },
        { id: 'a2', type: 'app', name: '日历', appid: 'wx2', demo: true },
        { id: 'a3', type: 'app', name: '天气', appid: 'wx3', demo: true }
      ] },
      { id: 'x1', type: 'app', name: '计算器', appid: 'wx4', demo: true }
    ]],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  };
  // 先落一次盘：此时 items 同时有 children 与 data.children 两套
  const state = storage.saveState(base);
  const folder = itemsOf(state.pages[0]).filter(function (it) { return it.type === 'folder'; })[0];

  // ① 删除
  folder.children.splice(1, 1);
  let saved = storage.saveState(state);
  let f = itemsOf(saved.pages[0]).filter(function (it) { return it.type === 'folder'; })[0];
  assert.deepStrictEqual(f.children.map(function (c) { return c.name; }), ['便签', '天气'], '删除应保留');

  // ② 排序
  f.children.reverse();
  saved = storage.saveState(saved);
  f = itemsOf(saved.pages[0]).filter(function (it) { return it.type === 'folder'; })[0];
  assert.deepStrictEqual(f.children.map(function (c) { return c.name; }), ['天气', '便签'], '排序应保留');

  // ③ 新增（模拟把桌面图标拖进文件夹：页面上摘掉 + 放进 children）
  const pageItems = itemsOf(saved.pages[0]);
  const calc = pageItems.filter(function (it) { return it.id === 'x1'; })[0];
  saved.pages[0].items = pageItems.filter(function (it) { return it.id !== 'x1'; });
  f.children = f.children.concat([calc]);
  saved = storage.saveState(saved);
  f = itemsOf(saved.pages[0]).filter(function (it) { return it.type === 'folder'; })[0];
  assert.deepStrictEqual(f.children.map(function (c) { return c.name; }), ['天气', '便签', '计算器'], '新增应保留');

  // ④ 名称唯一：桌面 + 文件夹展开后不得重名
  const flat = [];
  saved.pages.forEach(function (page) {
    itemsOf(page).forEach(function (it) {
      if (it.type === 'folder') (it.children || []).forEach(function (c) { flat.push(c.name); });
      else flat.push(it.name);
    });
  });
  const dup = flat.filter(function (n, i) { return flat.indexOf(n) !== i; });
  assert.deepStrictEqual(dup, [], '不应出现同名图标');

  // ⑤ 权威字段与镜像字段应共用同一数组，避免以后再分叉
  assert.strictEqual(f.children, f.data.children, 'children 与 data.children 应为同一引用');
});

// ---------- v4：桌面名称 ----------

test('v4 迁移：旧二维数组升级为页对象，补稳定 id 与「桌面N」名称', function () {
  resetStore();
  const migrated = migrator.migrate({
    version: 3,
    pages: [
      [{ id: 'a', type: 'app', name: 'A' }],
      [{ id: 'b', type: 'app', name: 'B' }]
    ],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  });
  assert.strictEqual(migrated.version, 4);
  assert.strictEqual(migrated.pages.length, 2);
  assert.deepStrictEqual(migrated.pages.map(function (p) { return p.name; }), ['桌面1', '桌面2']);
  const ids = migrated.pages.map(function (p) { return p.id; });
  assert.ok(ids[0] && ids[1] && ids[0] !== ids[1], '每页应有唯一稳定 id');
  assert.deepStrictEqual(itemsOf(migrated.pages[1]).map(function (i) { return i.id; }), ['b']);
});

test('v4 迁移幂等：重复迁移不改动已有页 id 与名称（含空名）', function () {
  resetStore();
  const first = migrator.migrate({
    version: 3, pages: [[{ id: 'a', type: 'app', name: 'A' }]],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  });
  first.pages[0].name = '';            // 用户清空名称
  first.pages.push(pageModel.create([{ id: 'b', type: 'app', name: 'B' }], { name: '工作' }));
  const second = migrator.migrate(first);
  assert.strictEqual(second.pages.length, 2);
  assert.strictEqual(second.pages[0].id, first.pages[0].id, 'id 不应改变');
  assert.strictEqual(second.pages[0].name, '', '空名不应被回填');
  assert.strictEqual(second.pages[1].name, '工作', '自定义名不应被覆盖');
});

test('桌面名称随页走：删掉中间页后，后面的页带着自己的名字上移', function () {
  resetStore();
  const state = {
    version: 4,
    pages: [
      pageModel.create([{ id: 'a', type: 'app', name: 'A' }], { name: '第一屏' }),
      pageModel.create([{ id: 'b', type: 'app', name: 'B' }], { name: '第二屏' }),
      pageModel.create([{ id: 'c', type: 'app', name: 'C' }], { name: '第三屏' })
    ],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  };
  // 模拟“桌面清空后自动移除该页”：删掉中间页
  state.pages.splice(1, 1);
  const saved = storage.saveState(state);
  assert.deepStrictEqual(saved.pages.map(function (p) { return p.name; }), ['第一屏', '第三屏']);
  assert.deepStrictEqual(itemsOf(saved.pages[1]).map(function (i) { return i.id; }), ['c'], '名称应跟着自己的页走');
});

test('桌面名称唯一：重名判冲突、排除自身、空名不参与校验', function () {
  const pages = [
    pageModel.create([], { name: '桌面1' }),
    pageModel.create([], { name: '工作' }),
    pageModel.create([], { name: '' })
  ];
  assert.strictEqual(names.pageNameExists('桌面1', null, pages), true);
  assert.strictEqual(names.pageNameExists('工作', pages[1].id, pages), false, '改自己不算冲突');
  assert.strictEqual(names.pageNameExists('不存在', null, pages), false);
  assert.strictEqual(names.pageNameExists('', null, pages), false, '空名不参与唯一性校验');
  assert.strictEqual(names.pageNameExists('   ', null, pages), false, '纯空格按空名处理');
});

test('桌面名称随导出/导入（备份恢复）往返不丢', function () {
  resetStore();
  const state = {
    version: 4,
    pages: [
      pageModel.create([{ id: 'a', type: 'app', name: 'A' }], { name: '工作' }),
      pageModel.create([{ id: 'b', type: 'app', name: 'B' }], { name: '' })
    ],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  };
  const saved = storage.saveState(state);
  const text = storage.exportState(saved);
  resetStore();
  const imported = storage.importState(text, null);
  assert.strictEqual(imported.ok, true);
  assert.deepStrictEqual(imported.state.pages.map(function (p) { return p.name; }), ['工作', '']);
  assert.strictEqual(imported.state.pages[0].id, saved.pages[0].id, '恢复后页 id 不变');
});

test('v4 兼容：旧版本代码读到的旧 key 仍是二维数组（回退不炸）', function () {
  resetStore();
  storage.saveState({
    version: 4,
    pages: [pageModel.create([{ id: 'a', type: 'app', name: 'A' }], { name: '工作' })],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  });
  const legacyPages = global.wx.getStorageSync(storage.LEGACY_KEYS.pages);
  assert.ok(Array.isArray(legacyPages) && Array.isArray(legacyPages[0]), '旧 key 应为二维数组');
  assert.strictEqual(legacyPages[0][0].id, 'a');
});

// ---------- R1：出厂基线配置化 ----------
const manifest = require('../src/model/manifest.js');
const desktopInit = require('../src/services/desktop-init.js');

function v4State(pages, dock, extra) {
  return Object.assign({
    version: 4, pages: pages, dock: dock, recent: [],
    settings: { theme: 'dark' }, features: {}
  }, extra || {});
}

// systemPolicyOf 接收的是已归一化的配置；合成样本先过 validate 再取策略
function policyOf(cfg) {
  const v = manifest.validate(cfg);
  assert.strictEqual(v.ok, true, v.error || '合成配置应合法');
  return manifest.systemPolicyOf(v.config);
}

test('R1 出厂配置：结构合法、无 demo 占位，桌面数量与图标类型由配置决定', function () {
  const m = manifest.load();
  assert.strictEqual(m.ok, true, '当前配置必须校验通过：' + m.error);
  assert.ok(m.desktops.length >= 1, '至少一个桌面');
  const desktopIds = m.desktops.map(function (d) { return d.id; });
  assert.strictEqual(new Set(desktopIds).size, desktopIds.length, '桌面ID 不得重复');
  // 不要求当前配置必须包含某种图标：维护者按手机布局决定类型与数量，
  // 四种类型可混排的能力由下面的独立合成用例覆盖。
  m.icons.forEach(function (i) { assert.strictEqual(i.demo, false, i.id + ' 出厂不得是 demo'); });
  m.icons.filter(function (i) { return i.kind === 'miniapp'; }).forEach(function (i) {
    assert.ok(i.link || i.appid, i.id + ' 必须有有效链接或 AppID');
  });
  m.icons.filter(function (i) { return i.kind === 'article'; }).forEach(function (i) {
    assert.ok((i.url || '').trim(), i.id + ' 文章图标必须有 url');
  });
  m.icons.filter(function (i) { return i.kind === 'folder'; }).forEach(function (i) {
    assert.ok(Array.isArray(i.children), i.id + ' 文件夹必须有 children');
    i.children.forEach(function (c) {
      assert.strictEqual(c.placement.type, 'child', c.id + ' 子图标位置随父文件夹');
      assert.ok(c.link || c.appid || c.url, c.id + ' 子图标必须有有效目标');
    });
  });
  m.icons.filter(function (i) { return i.kind === 'system'; }).forEach(function (i) {
    assert.strictEqual(i.link, '', i.id + ' 系统图标不需要链接');
  });
  assert.ok(typeof m.signature === 'string' && m.signature.length > 0);
});

test('R1 出厂配置能力：miniapp / system / article / folder 可写在同一数组', function () {
  const mixed = {
    desktops: [{ id: 1, name: '桌面1' }],
    icons: [
      { id: 'app1', kind: 'miniapp', name: '应用', desktop: 1, link: '#小程序://x/1' },
      { id: 'minimalist_timer', kind: 'system', name: '极简定时', desktop: 1 },
      { id: 'art1', kind: 'article', name: '文章', desktop: 1, url: 'https://mp.weixin.qq.com/s/x' },
      { id: 'f1', kind: 'folder', name: '文件夹', desktop: 1, children: [
        { id: 'kid1', kind: 'miniapp', name: '子应用', link: '#小程序://x/kid' }
      ] }
    ]
  };
  const r = manifest.validate(mixed);
  assert.strictEqual(r.ok, true, r.error || '四种类型应可混排');
  assert.deepStrictEqual(r.config.icons.map(function (i) { return i.kind; }),
    ['miniapp', 'system', 'article', 'folder']);
});

test('R1 出厂配置：内容签名可复现，改任意字段即变化', function () {
  const m = manifest.load();
  assert.strictEqual(manifest.signatureOf(m.config), m.signature, '同内容签名须一致');
  const c = JSON.parse(JSON.stringify(m.config));
  if (c.icons.length) {
    c.icons[0].name = '改个名';
  } else {
    c.desktops[0].name = '改个名';
  }
  assert.notStrictEqual(manifest.signatureOf(c), m.signature, '改名后签名须变化');
});

test('R1 出厂配置：非法配置逐项被拦截（零副作用前提）', function () {
  // 固定合成样本：校验规则与维护者当前发布的桌面布局无关
  function base() {
    return {
      desktops: [{ id: 1, name: '桌面1' }],
      icons: [
        { id: 'app1', kind: 'miniapp', name: '应用一', desktop: 1, link: '#小程序://x/1' },
        { id: 'app2', kind: 'miniapp', name: '应用二', desktop: 1, link: '#小程序://x/2' }
      ]
    };
  }
  function validateBase(mutate) {
    const c = base();
    mutate(c);
    return manifest.validate(c);
  }
  const cases = [
    ['未注册系统功能不能凭空新增', function (c) {
      c.icons.push({ id: 'ghost', kind: 'system', name: '幽灵', desktop: 1 });
    }],
    ['settings 不允许隐藏', function (c) {
      c.icons.push({ id: 'settings', kind: 'system', name: '设置', visible: false });
    }],
    ['miniapp 必须有 link', function (c) {
      delete c.icons[0].link;
    }],
    ['禁止 demo 字段', function (c) {
      c.icons[0].demo = false;
    }],
    ['全局 id 唯一', function (c) { c.icons[1].id = c.icons[0].id; }],
    ['全局名称唯一（大小写不敏感）', function (c) { c.icons[1].name = c.icons[0].name.toUpperCase(); }],
    ['桌面ID 必须已声明', function (c) { c.icons[0].desktop = 99; }],
    ['归属必须三选一且只能一个', function (c) { c.icons[0].dock = true; }],
    ['未指定归属', function (c) { delete c.icons[0].desktop; }],
    ['Dock 最多 4 个', function (c) {
      c.desktops = [{ id: 1, name: '桌面1' }];
      c.icons = [];
      for (let i = 0; i < 5; i++) {
        c.icons.push({ id: 'd' + i, kind: 'miniapp', name: 'D' + i, dock: true, link: '#小程序://x/' + i });
      }
    }],
    ['每页最多 24 个', function (c) {
      c.desktops = [{ id: 1, name: '桌面1' }];
      c.icons = [];
      for (let i = 0; i < 25; i++) {
        c.icons.push({ id: 'p' + i, kind: 'miniapp', name: 'P' + i, desktop: 1, link: '#小程序://x/' + i });
      }
    }],
    ['系统图标未指定归属', function (c) {
      c.icons.push({ id: 'minimalist_timer', kind: 'system', name: '极简定时' });
    }],
    ['未知 kind', function (c) { c.icons[0].kind = 'widget'; }]
  ];
  cases.forEach(function (pair) {
    const r = validateBase(pair[1]);
    assert.strictEqual(r.ok, false, pair[0] + ' 应校验失败');
    assert.ok(typeof r.error === 'string' && r.error.length > 0, pair[0] + ' 应给出明确错误');
  });
});

test('R1 出厂配置：article 与 folder 的字段校验、子图标归属与签名覆盖', function () {
  const base = {
    desktops: [{ id: 1, name: '桌面1' }],
    icons: [
      { id: 'art1', kind: 'article', name: '文章', desktop: 1, url: 'https://mp.weixin.qq.com/s/x' },
      { id: 'f1', kind: 'folder', name: '文件夹', desktop: 1, children: [
        { id: 'kid1', kind: 'miniapp', name: '子应用', link: '#小程序://子/x' }
      ] }
    ]
  };
  const ok = manifest.validate(base);
  assert.strictEqual(ok.ok, true, ok.error || '');
  assert.strictEqual(ok.config.icons[0].url, 'https://mp.weixin.qq.com/s/x');
  assert.strictEqual(ok.config.icons[1].children[0].placement.type, 'child');
  assert.strictEqual(ok.config.icons[1].children[0].placement.parentId, 'f1');
  const c1 = JSON.parse(JSON.stringify(base));
  c1.icons[0].url = '';
  assert.strictEqual(manifest.validate(c1).ok, false, '文章缺 url 应拦截');
  const c2 = JSON.parse(JSON.stringify(base));
  c2.icons[1].children[0].desktop = 1;
  assert.strictEqual(manifest.validate(c2).ok, false, '子图标不得自带归属');
  const c3 = JSON.parse(JSON.stringify(base));
  c3.icons[1].children[0].id = 'art1';
  assert.strictEqual(manifest.validate(c3).ok, false, '子图标 id 也要全局唯一');
  const c4 = JSON.parse(JSON.stringify(base));
  c4.icons[1].children[0].name = '文章';
  assert.strictEqual(manifest.validate(c4).ok, false, '子图标名称也要全局唯一');
  const c5 = JSON.parse(JSON.stringify(base));
  c5.icons[1].children[0].link = '#小程序://改过/x';
  assert.notStrictEqual(manifest.signatureOf(c5), manifest.signatureOf(base), '签名须覆盖文件夹子元素');
});

test('R1 systemPolicy：settings 强制可见，配置未列出的功能隐藏，归属按配置', function () {
  const m = manifest.load();
  assert.strictEqual(m.systemPolicy.settings.visible, true);
  assert.strictEqual(m.systemPolicy.settings.home, 'dock');
  // 系统功能是否发布由配置决定；发布了就跟随配置的归属与桌面，没发布就隐藏
  const timerCfg = m.config.icons.filter(function (i) { return i.id === 'minimalist_timer'; })[0];
  if (timerCfg) {
    assert.strictEqual(m.systemPolicy.minimalist_timer.visible, true);
    if (timerCfg.placement.type === 'desktop') {
      const timerIdx = m.config.desktops.map(function (d) { return d.id; })
        .indexOf(timerCfg.placement.desktopId);
      assert.strictEqual(m.systemPolicy.minimalist_timer.desktopIndex, timerIdx, '桌面索引应跟随配置');
    } else {
      assert.strictEqual(m.systemPolicy.minimalist_timer.home, 'dock', 'Dock 归属应跟随配置');
    }
  } else {
    assert.strictEqual(m.systemPolicy.minimalist_timer.visible, false, '配置未发布的系统功能应隐藏');
  }
  // 配置里删掉 minimalist_timer → 该功能不发布；settings 仍硬保证可见
  const c = JSON.parse(JSON.stringify(m.config));
  c.icons = c.icons.filter(function (i) { return i.id !== 'minimalist_timer'; });
  const p = manifest.systemPolicyOf(c);
  assert.strictEqual(p.minimalist_timer.visible, false, '发布配置未列出的系统功能应隐藏');
  assert.strictEqual(p.settings.visible, true, 'settings 永不隐藏');
});

test('R1 full：清缓存后按配置全量建桌面（key/name/归属/无 demo）', function () {
  resetStore();
  const s = storage.loadState();
  const m = manifest.load();
  assert.strictEqual(s.pages.length, m.desktops.length, '应按配置建全部桌面');
  assert.deepStrictEqual(s.pages.map(function (p) { return p.key; }), m.desktops.map(function (d) { return d.id; }));
  assert.deepStrictEqual(s.pages.map(function (p) { return p.name; }), m.desktops.map(function (d) { return d.name; }));
  m.icons.filter(function (i) { return i.placement.type === 'desktop'; }).forEach(function (cfg) {
    const idx = m.desktops.map(function (d) { return d.id; }).indexOf(cfg.placement.desktopId);
    assert.ok(itemsOf(s.pages[idx]).some(function (i) { return i.id === cfg.id; }),
      cfg.id + ' 应落在配置声明的桌面');
  });
  // 上面按 placement 遍历已覆盖所有图标（含系统图标），不再单独写死 minimalist_timer
  assert.ok(s.dock.some(function (i) { return i.id === 'settings'; }), 'settings 应在 Dock');
  const all = [];
  function walk(list) {
    list.forEach(function (i) {
      all.push(i);
      if (i.kind === 'folder' && Array.isArray(i.children)) walk(i.children);
    });
  }
  s.pages.forEach(function (p) { walk(itemsOf(p)); });
  walk(s.dock);
  all.filter(function (i) { return !systemFeatures.isSystem(i.id); }).forEach(function (i) {
    assert.notStrictEqual(i.demo, true, i.id + ' 不应是 demo 无效图标');
    if (i.kind === 'article') {
      assert.ok((i.url || '').trim(), i.id + ' 文章图标应有 url');
    } else if (i.kind !== 'folder') {
      assert.ok((i.link || '').trim() || (i.appid || '').trim(), i.id + ' 不应是空链接');
    }
  });
  // 代码里写死的 8 个占位/空链接图标不应出现在出厂桌面
  ['read', 'video', 'ledger', 'note', 'calendar', 'calc', 'weather', 'album'].forEach(function (id) {
    assert.strictEqual(all.some(function (i) { return i.id === id; }), false,
      '占位图标不应出现: ' + id);
  });
  assert.strictEqual(s.features['desktop-init'].signature, m.signature);
  const expectedIds = [];
  m.icons.forEach(function (c) {
    expectedIds.push(c.id);
    (c.children || []).forEach(function (k) { expectedIds.push(k.id); });
  });
  assert.deepStrictEqual(s.features['desktop-init'].appliedIds.slice().sort(),
    expectedIds.sort());
});

test('R1 full/article+folder：新类型按配置构造，子图标应用 appliedIds 防补回', function () {
  const cfg = {
    desktops: [{ id: 1, name: '桌面1' }],
    icons: [
      { id: 'a1', kind: 'article', name: '文章', desktop: 1, url: 'https://mp.weixin.qq.com/s/a', glyph: '文', from: '#A6BBD0', to: '#718FA8' },
      { id: 'f1', kind: 'folder', name: '文件夹', desktop: 1, children: [
        { id: 'k1', kind: 'miniapp', name: '子应用', link: '#小程序://子/x' }
      ] }
    ]
  };
  const v = manifest.validate(cfg);
  assert.strictEqual(v.ok, true, v.error || '');
  const m = {
    ok: true,
    desktops: v.config.desktops,
    icons: v.config.icons,
    signature: manifest.signatureOf(v.config)
  };
  const state = { version: 4, pages: [], dock: [], recent: [], settings: { theme: 'dark' }, features: {} };
  const out = desktopInit.apply(state, m, { mode: 'full', signature: m.signature });
  const built = itemsOf(out.state.pages[0]);
  assert.strictEqual(built[0].kind, 'article');
  assert.strictEqual(built[0].url, cfg.icons[0].url);
  assert.strictEqual(built[1].kind, 'folder');
  assert.strictEqual(built[1].children.length, 1);
  assert.strictEqual(built[1].children[0].id, 'k1');
  assert.ok(out.state.features['desktop-init'].appliedIds.indexOf('k1') > -1, '子图标 id 应进入 appliedIds');
  built[1].children = [];
  desktopInit.apply(out.state, m, { mode: 'sync', signature: 'changed' });
  assert.strictEqual(built[1].children.length, 0, '用户删掉的子图标不得被补回');
});

test('R1 full 后旧 key 仍全部双写，real_apps_v1 保持 true', function () {
  resetStore();
  storage.loadState();
  const keys = storage.LEGACY_KEYS;
  Object.keys(keys).forEach(function (alias) {
    assert.ok(Object.prototype.hasOwnProperty.call(global.wx._store, keys[alias]), '缺旧 key: ' + keys[alias]);
  });
  assert.strictEqual(global.wx.getStorageSync(keys.realApps), true);
  const legacyPages = global.wx.getStorageSync(keys.pages);
  assert.ok(Array.isArray(legacyPages) && Array.isArray(legacyPages[0]), '旧 key 应是二维数组');
});

test('R1 sync：老 v4 页无 key 按序号兼容、不重排、不改名称、不挪系统图标、不覆盖手填链接', function () {
  resetStore();
  const old = v4State([
    pageModel.create([
      { id: 'qqmusic', type: 'app', name: '我的QQ音乐', link: '#小程序://手填/abc', demo: false },
      { id: 'minimalist_timer', type: 'app', name: '极简定时', system: true },
      { id: 'note', type: 'app', name: '便签', link: '#小程序://便签/x', demo: false }
    ], { name: '自定义桌面' })
  ], [
    { id: 'settings', type: 'app', name: '设置', system: true }
  ]);
  storage.saveState(old);
  const s = storage.loadState();
  // 配置声明了多个桌面，sync 会按需追加页；但已有页不得被重排或删除
  const m = manifest.load();
  const cfgIds = m.icons.filter(function (i) { return i.kind !== 'system'; }).map(function (i) { return i.id; });
  assert.ok(s.pages.length >= 1, '已有页不得被删除');
  if (s.pages.length > 1) {
    const extraIds = s.pages.slice(1).reduce(function (acc, p) {
      return acc.concat(itemsOf(p).map(function (i) { return i.id; }));
    }, []);
    assert.ok(extraIds.every(function (id) { return cfgIds.indexOf(id) > -1; }),
      '新增页只能来自配置里的普通图标，不是系统图标补位');
  }
  assert.strictEqual(s.pages[0].name, '自定义桌面', '名称不得被配置覆盖');
  const ids = itemsOf(s.pages[0]).map(function (i) { return i.id; });
  if (m.systemPolicy.minimalist_timer.visible) {
    assert.strictEqual(ids[1], 'minimalist_timer', 'minimalist_timer 应留在用户放置的位置，不被 rebuild 到首位');
  } else {
    assert.strictEqual(ids.indexOf('minimalist_timer'), -1, '配置未发布的系统图标不应出现');
  }
  assert.ok(s.dock.some(function (i) { return i.id === 'settings'; }), 'settings 应留在 Dock 原位');
  const qq = itemsOf(s.pages[0]).filter(function (i) { return i.id === 'qqmusic'; })[0];
  assert.strictEqual(qq.link, '#小程序://手填/abc', '用户手填链接不得被覆盖');
  assert.strictEqual(qq.name, '我的QQ音乐', '用户自定义名称不得被覆盖');
  const cfgNormalIds = [];
  m.icons.forEach(function (i) {
    if (i.kind !== 'system') cfgNormalIds.push(i.id);
    (i.children || []).forEach(function (k) { cfgNormalIds.push(k.id); });
  });
  const oldIds = allIds(old);
  const newIds = cfgNormalIds.filter(function (id) { return oldIds.indexOf(id) === -1; });
  const nowIds = allIds(s);
  assert.ok(newIds.length === 0 || newIds.some(function (id) { return nowIds.indexOf(id) > -1; }),
    '配置里新增的普通图标应补齐（含文件夹子图标）');
  assert.ok(ids.indexOf('note') > -1, '用户已有图标不得被删除');
});

test('R1 sync：appliedIds 防补回用户主动删掉的图标', function () {
  const m = manifest.load();
  const victim = m.icons.filter(function (i) {
    return i.kind !== 'system' && i.placement.type === 'desktop';
  })[0];
  if (!victim) return; // 配置未发布桌面普通图标时本用例不适用
  const victimId = victim.id;
  resetStore();
  const first = storage.loadState(); // full，appliedIds 记录全部
  first.pages.forEach(function (p) {
    p.items = itemsOf(p).filter(function (i) { return i.id !== victimId; });
  });
  first.features['desktop-init'].signature = 'stale'; // 模拟配置改版触发 sync
  storage.saveState(first);
  const second = storage.loadState();
  const ids = [];
  second.pages.forEach(function (p) { itemsOf(p).forEach(function (i) { ids.push(i.id); }); });
  second.dock.forEach(function (i) { ids.push(i.id); });
  assert.strictEqual(ids.indexOf(victimId), -1, 'appliedIds 已记录的图标不应补回');
  assert.strictEqual(second.features['desktop-init'].signature, m.signature);
});

test('R1 sync：签名一致时引擎跳过，不改动数据也不刷新初始化标记', function () {
  resetStore();
  const first = storage.loadState();
  const before = JSON.stringify(first.features['desktop-init']);
  const second = storage.loadState();
  assert.strictEqual(JSON.stringify(second.features['desktop-init']), before,
    '同签名冷启动不应重复初始化');
  // 既有空页清理可能收拢无图标的桌面（配置声明的桌面数不强制补齐），
  // 但保留下来的页名称不得被改动。
  assert.ok(second.pages.length <= first.pages.length, '不应新增页');
  for (let i = 0; i < second.pages.length; i++) {
    assert.strictEqual(second.pages[i].name, first.pages[i].name);
  }
});

test('R1 位置保持：原来在 Dock 就 Dock、桌面就桌面，系统图标不被挪动', function () {
  // 用固定合成配置，策略行为不随维护者当前发布的布局变化
  const policy = policyOf({
    desktops: [{ id: 1, name: '桌面1' }],
    icons: [
      { id: 'settings', kind: 'system', name: '设置', dock: true },
      { id: 'minimalist_timer', kind: 'system', name: '极简定时', dock: true }
    ]
  });
  const pages = [[
    { id: 'a', type: 'app' },
    { id: 'settings', type: 'app', system: true },
    { id: 'b', type: 'app' }
  ]];
  const dock = [{ id: 'minimalist_timer', type: 'app', system: true }];
  const out = systemFeatures.normalizeSystemFeatures(pages, dock, policy);
  assert.strictEqual(out.pages[0].map(function (i) { return i.id; }).indexOf('settings'), 1,
    'settings 应留在桌面原位，不被挪回 Dock');
  assert.ok(out.dock.some(function (i) { return i.id === 'minimalist_timer'; }), 'minimalist_timer 应留在 Dock 原位');
  assert.strictEqual(out.pages.length, 1, '不应新建桌面页');
});

test('R1 系统图标显隐：visible:false 连老桌面已有那份一并删除，settings 永不隐藏', function () {
  const c = {
    desktops: [{ id: 1, name: '桌面1' }],
    icons: [
      { id: 'minimalist_timer', kind: 'system', name: '极简定时', visible: false },
      { id: 'settings', kind: 'system', name: '设置', dock: true }
    ]
  };
  const policy = policyOf(c);
  assert.strictEqual(policy.minimalist_timer.visible, false);
  const pages = [
    [{ id: 'a', type: 'app' }],
    [{ id: 'minimalist_timer', type: 'app', system: true }, { id: 'b', type: 'app' }]
  ];
  const dock = [
    { id: 'minimalist_timer', type: 'app', system: true },
    { id: 'settings', type: 'app', system: true }
  ];
  const out = systemFeatures.normalizeSystemFeatures(pages, dock, policy);
  let timerCount = 0;
  out.pages.forEach(function (p) { (p || []).forEach(function (i) { if (i && i.id === 'minimalist_timer') timerCount++; }); });
  out.dock.forEach(function (i) { if (i && i.id === 'minimalist_timer') timerCount++; });
  assert.strictEqual(timerCount, 0, '隐藏的系统图标应全部删除（含老桌面已有那份）');
  assert.ok(out.dock.some(function (i) { return i.id === 'settings'; }), 'settings 必须保留');
  assert.ok(out.pages[1].some(function (i) { return i.id === 'b'; }), '其他图标不受影响');
});

test('R1 系统图标缺失补位：只落到已有页，不新建桌面页', function () {
  const policy = policyOf({
    desktops: [{ id: 1, name: '桌面1' }],
    icons: [
      { id: 'settings', kind: 'system', name: '设置', dock: true },
      { id: 'minimalist_timer', kind: 'system', name: '极简定时', desktop: 1 }
    ]
  });
  const pages = [[{ id: 'a', type: 'app' }]]; // 只有 1 页，但配置声明了 2 个桌面
  const out = systemFeatures.normalizeSystemFeatures(pages, [], policy);
  assert.strictEqual(out.pages.length, 1, '不应为补系统图标新建桌面页');
  const all = [];
  out.pages.forEach(function (p) { p.forEach(function (i) { all.push(i.id); }); });
  out.dock.forEach(function (i) { all.push(i.id); });
  assert.ok(all.indexOf('settings') > -1);
  assert.ok(all.indexOf('minimalist_timer') > -1, '缺失的 minimalist_timer 应补到已有页');
});

test('R1 零副作用：不传 policy 时归一化与迁移链保持原有行为', function () {
  const out = systemFeatures.normalizeSystemFeatures([[{ id: 'a', type: 'app' }]], []);
  const all = [];
  out.pages.forEach(function (p) { p.forEach(function (i) { all.push(i.id); }); });
  out.dock.forEach(function (i) { all.push(i.id); });
  assert.ok(all.indexOf('settings') > -1 && all.indexOf('minimalist_timer') > -1,
    '原行为（含 minimalist_timer rebuild 补位）须逐字保留');
  const migrated = migrator.migrate({
    version: 3, pages: [[{ id: 'z', type: 'app' }]], dock: [], recent: [],
    settings: {}, features: {}
  });
  assert.strictEqual(migrated.version, 4);
});

test('R1 回归：系统功能不再每次冷启动 rebuild 回第一页（发布后位置稳定）', function () {
  resetStore();
  const first = storage.loadState();
  // 从配置发布的桌面或 Dock 找 minimalist_timer，不写死页序号与归属
  let timer = null;
  first.pages.forEach(function (p) {
    const hit = itemsOf(p).filter(function (i) { return i.id === 'minimalist_timer'; })[0];
    if (hit) timer = hit;
  });
  if (!timer) timer = first.dock.filter(function (i) { return i.id === 'minimalist_timer'; })[0];
  if (!timer) return; // 配置未发布 minimalist_timer 时本用例不适用
  // 把 minimalist_timer 从原位置摘掉，插到第 1 页中间，模拟用户拖放
  first.pages.forEach(function (p) {
    p.items = itemsOf(p).filter(function (i) { return i.id !== 'minimalist_timer'; });
  });
  first.dock = first.dock.filter(function (i) { return i.id !== 'minimalist_timer'; });
  // 插入位置随当前页图标数取「中间」，配置只发布一个图标时退到首位
  const insertAt = Math.min(1, first.pages[0].items.length);
  first.pages[0].items.splice(insertAt, 0, timer);
  storage.saveState(first);
  const second = storage.loadState();
  assert.strictEqual(itemsOf(second.pages[0]).map(function (i) { return i.id; })[insertAt], 'minimalist_timer',
    'minimalist_timer 应停在用户拖放后的位置');
});

test('R1 备份恢复：desktop-init 数据随导出导入往返，恢复后签名提升为当前值', function () {
  resetStore();
  const state = storage.loadState();
  const payload = JSON.parse(storage.exportState(state));
  assert.ok(payload.state.features['desktop-init'], '快照应含出厂基线数据');
  payload.state.features['desktop-init'].signature = 'old-signature'; // 模拟历史快照
  resetStore();
  const result = storage.importState(JSON.stringify(payload), null);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.state.features['desktop-init'].signature, manifest.load().signature,
    '恢复后签名应提升为当前配置，避免下次冷启动追加图标');
  // 空页可能被既有清理逻辑收拢，按实际保留下来的页数断言名称与 key 往返
  const beforeNames = payload.state.pages.map(function (p) { return p.name; });
  const beforeKeys = payload.state.pages.map(function (p) { return p.key; });
  assert.deepStrictEqual(result.state.pages.map(function (p) { return p.name; }),
    beforeNames.slice(0, result.state.pages.length), '页名称应随导出导入往返保留');
  assert.deepStrictEqual(result.state.pages.map(function (p) { return p.key; }),
    beforeKeys.slice(0, result.state.pages.length), '页 key 应随导出导入往返保留');
});

test('R1 桌面名称 v4：sync 不改用户自定义名称与页 id', function () {
  resetStore();
  const p1 = pageModel.create([{ id: 'a', type: 'app', name: 'A' }], { name: '工作' });
  const p2 = pageModel.create([{ id: 'b', type: 'app', name: 'B' }], { name: '' });
  storage.saveState(v4State([p1, p2], []));
  const loaded = storage.loadState();
  assert.strictEqual(loaded.pages[0].name, '工作');
  assert.strictEqual(loaded.pages[1].name, '', '空名不应被回填');
  assert.strictEqual(loaded.pages[0].id, p1.id);
  assert.strictEqual(loaded.pages[1].id, p2.id);
});

test('R1 Feature 注册：desktop-init 无 actions / settingsRows，设置面板仅保留备份/恢复/重置三按钮', function () {
  // 重置为用户明确授权新增（2026-12-03），接在「恢复」之后；desktop-init 本身仍不新增按钮
  assert.deepStrictEqual(features.getActions().map(function (a) { return a.id; }),
    ['backupSave', 'backupRestore', 'factoryReset']);
  const initFeature = require('../src/features/desktop-init.js');
  assert.strictEqual(initFeature.id, 'desktop-init');
  assert.deepStrictEqual(initFeature.actions, []);
  assert.deepStrictEqual(initFeature.settingsRows, []);
  assert.ok(features.all().some(function (f) { return f.id === 'desktop-init'; }));
});

test('R1 Feature hook：onStateLoad 防御规整 features 数据', function () {
  const initFeature = require('../src/features/desktop-init.js');
  const state = { features: { 'desktop-init': { signature: 123, appliedIds: ['a', 3, ''], lastInitAt: 'x' } } };
  initFeature.hooks.onStateLoad(state);
  assert.strictEqual(state.features['desktop-init'].signature, '');
  assert.deepStrictEqual(state.features['desktop-init'].appliedIds, ['a']);
  assert.strictEqual(state.features['desktop-init'].lastInitAt, 0);
});

test('R1 sync：配置新增其它桌面图标时只追加页，已有页顺序与内容不动', function () {
  const custom = {
    ok: true,
    signature: 'sig-new-desktop',
    desktops: [{ id: 1, name: '桌面1' }, { id: 2, name: '桌面2' }],
    icons: [{
      id: 'brandnew', kind: 'miniapp', name: '新应用',
      placement: { type: 'desktop', desktopId: 2 },
      link: '#小程序://新应用/x', appid: '', icon: '',
      glyph: '新', from: '#A9C6B4', to: '#779F85', demo: false
    }]
  };
  const state = v4State([
    pageModel.create([{ id: 'old', type: 'app', name: '老图标' }], { name: '我的桌面' })
  ], []);
  const before = JSON.stringify(itemsOf(state.pages[0]));
  const out = desktopInit.apply(state, custom, { mode: 'sync', signature: custom.signature });
  assert.strictEqual(out.state.pages.length, 2, '应为配置声明的桌面2 追加一页');
  assert.strictEqual(out.state.pages[0].name, '我的桌面', '已有页名称不动');
  assert.strictEqual(JSON.stringify(itemsOf(out.state.pages[0])), before, '已有页内容不动');
  assert.ok(itemsOf(out.state.pages[1]).some(function (i) { return i.id === 'brandnew'; }));
});

test('R1 端到端：老设备缺系统图标时经 loadState 补齐，且不新建桌面页', function () {
  resetStore();
  // 模拟一台从未铺过系统图标的老 v4 设备（只有普通图标，1 个桌面）
  storage.saveState(v4State([
    pageModel.create([{ id: 'only', type: 'app', name: '仅有', link: '#小程序://x', demo: false }],
      { name: '老桌面' })
  ], []));
  const s = storage.loadState();
  // 系统图标补位本身不新建页；若出现额外页，只能来自配置里声明的普通图标
  const m = manifest.load();
  const cfgIds = m.icons.filter(function (i) { return i.kind !== 'system'; }).map(function (i) { return i.id; });
  assert.ok(s.pages.slice(1).every(function (p) {
    return itemsOf(p).every(function (i) { return cfgIds.indexOf(i.id) > -1; });
  }), '系统图标补位不得新建桌面页');
  assert.strictEqual(s.pages[0].name, '老桌面');
  const all = [];
  s.pages.forEach(function (p) { itemsOf(p).forEach(function (i) { all.push(i.id); }); });
  s.dock.forEach(function (i) { all.push(i.id); });
  assert.ok(all.indexOf('settings') > -1, 'settings 必须补齐且不可隐藏');
  if (m.systemPolicy.minimalist_timer.visible) {
    assert.ok(all.indexOf('minimalist_timer') > -1, '配置发布的系统功能应补齐');
  } else {
    assert.strictEqual(all.indexOf('minimalist_timer'), -1, '配置未发布的系统功能不应出现');
  }
  const globalIds = allIds(s);
  const cfgNormalIds = [];
  m.icons.forEach(function (i) {
    if (i.kind !== 'system') cfgNormalIds.push(i.id);
    (i.children || []).forEach(function (k) { cfgNormalIds.push(k.id); });
  });
  assert.ok(cfgNormalIds.length === 0 || cfgNormalIds.some(function (id) { return globalIds.indexOf(id) > -1; }),
    '配置普通图标应补齐（含文件夹子图标）');
  assert.ok(globalIds.indexOf('only') > -1, '用户原有图标不得丢失');
});

test('R1 配置校验失败零副作用：policy 为空时引擎不启动、migrate 走原行为', function () {
  const r = manifest.validate({ desktops: [], icons: [] });
  assert.strictEqual(r.ok, false);
  // 引擎对 ok:false 的 manifest 直接跳过，state 原样返回
  const state = v4State([pageModel.create([{ id: 'a', type: 'app', name: 'A' }])], []);
  const out = desktopInit.apply(state, { ok: false }, { mode: 'full', signature: 'x' });
  assert.strictEqual(out.changed, false);
  assert.strictEqual(out.state, state, '校验失败不应改动 state');
  assert.strictEqual(state.features['desktop-init'], undefined);
});

// ---------- R2：清理无效图标与过期代码 ----------

test('R2 清理：apps.js 不再持有默认清单、占位图标与持久化函数', function () {
  const apps = require('../src/utils/apps.js');
  ['APPS', 'DOCK_IDS', 'REAL_APPS', 'REAL_APPS_KEY', 'defaultLayout', 'defaultPages',
    'loadLayout', 'saveLayout', 'loadPages', 'savePages', 'loadDock', 'saveDock',
    'loadDockItems', 'saveDockItems', 'normalizeSettings', 'normalizeSystemApps',
    'upgradeRealApps', 'touchRecent', 'recentApps', 'collectApps', 'collectAll',
    'dockApps'].forEach(function (k) {
    assert.strictEqual(apps[k], undefined, '不应再导出 ' + k);
  });
  // 页面 / drag 仍在使用的纯计算函数必须保留，避免删断依赖
  ['HOME_PAGE_SIZE', 'chunk', 'flatten', 'detachItem', 'loadRecent'].forEach(function (k) {
    assert.ok(apps[k] !== undefined, '应保留 ' + k);
  });
});

test('R2 清理：migrator 与页面不再引用已删除的占位/升级符号', function () {
  const fs = require('fs');
  const path = require('path');
  const mig = fs.readFileSync(path.join(__dirname, '../src/services/migrator.js'), 'utf8');
  assert.strictEqual(mig.indexOf('REAL_APPS'), -1, 'migrator 不应再写死真实链接清单');
  assert.strictEqual(mig.indexOf('upgradeRealApps'), -1, 'migrator 不应再执行一次性升级');
  const idx = fs.readFileSync(path.join(__dirname, '../src/pages/index/index.js'), 'utf8');
  const head = idx.slice(0, idx.indexOf("const storage = require"));
  ['defaultPages', 'loadPages', 'savePages', 'loadDockItems', 'saveDockItems',
    'normalizeSettings', 'loadDock', 'saveDock'].forEach(function (k) {
    assert.strictEqual(head.indexOf(k), -1, '页面 require 不应再引入 ' + k);
  });
});

test('技术债清理：app.json 跳转白名单已删除（只走短链）', function () {
  const cfg = require('../src/app.json');
  const list = cfg.navigateToMiniProgramAppIdList || [];
  assert.strictEqual(list.length, 0, '白名单应为空——appid 兼容分支已清理');
});

test('R2 首次安装：无旧 key 时仍按出厂配置铺桌面，且无占位图标', function () {
  resetStore();
  const s = storage.loadState();
  const all = allIds(s);
  ['read', 'video', 'ledger', 'note', 'calendar', 'calc', 'weather', 'album'].forEach(function (id) {
    assert.strictEqual(all.indexOf(id), -1, '占位图标不应出现: ' + id);
  });
  const m = manifest.load();
  const realIds = [];
  m.icons.forEach(function (i) {
    if (i.kind !== 'system') realIds.push(i.id);
    (i.children || []).forEach(function (k) { realIds.push(k.id); });
  });
  assert.ok(realIds.length === 0 || realIds.some(function (id) { return all.indexOf(id) > -1; }),
    '配置的普通图标应铺好');
  assert.ok(all.indexOf('settings') > -1, '设置图标必须存在');
});

test('R2 迁移链：v1 空数据不再由迁移链写死插入 qqmusic', function () {
  const out = migrator.migrate({
    version: 1, pages: [], legacyLayout: [], dock: [], legacyDockIds: [],
    recent: [], settings: { theme: 'dark' }, features: {}, realAppsDone: false
  });
  const ids = [];
  out.pages.forEach(function (p) { itemsOf(p).forEach(function (i) { ids.push(i.id); }); });
  out.dock.forEach(function (i) { ids.push(i.id); });
  assert.strictEqual(ids.indexOf('qqmusic'), -1, '初始图标交由出厂配置，迁移链不再写入');
  assert.ok(ids.indexOf('settings') > -1, '系统图标归一化仍生效');
});

test('R2 resetToManifest：按配置重建桌面，并在重建前自动留一份备份快照', function () {
  resetStore();
  const first = storage.loadState();
  first.pages[0].name = '被改过的名字';
  first.pages[0].items.push({ id: 'custom', type: 'app', name: '我加的', link: '#小程序://x', demo: false });
  storage.saveState(first);
  const saved = storage.resetToManifest(first);
  assert.ok(saved, '配置合法时应返回落盘结果');
  assert.notStrictEqual(saved.pages[0].name, '被改过的名字', 'reset 应按配置重建页面名称');
  const list = saved.features && saved.features.backup && saved.features.backup.snapshots;
  assert.ok(Array.isArray(list) && list.length > 0, '重建前应自动留一份快照');
  assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 重置前自动备份$/.test(list[0].label),
    '重置快照标签应为「完整时间 + 重置前自动备份」且无多余空格');
  const snap = JSON.parse(list[0].text);
  assert.strictEqual(snap.state.pages[0].name, '被改过的名字', '快照应保留重建前的桌面');
  assert.ok(snap.state.pages[0].items.some(function (i) { return i.id === 'custom'; }),
    '快照应包含用户自己加的图标，可一键恢复');
});

test('R2 清理后旧 key 仍全部双写，real_apps_v1 保持 true', function () {
  resetStore();
  storage.loadState();
  const keys = storage.LEGACY_KEYS;
  Object.keys(keys).forEach(function (alias) {
    assert.ok(Object.prototype.hasOwnProperty.call(global.wx._store, keys[alias]), '缺旧 key: ' + keys[alias]);
  });
  assert.strictEqual(global.wx.getStorageSync(keys.realApps), true, '回退保护标记必须继续双写');
});

// ---------- R2.5：数据层占位清理 + 桌面2 WorkBuddy ----------

const cleanup = require('../src/services/placeholder-cleanup.js');

function stale(id, name, appid) {
  return { id: id, type: 'app', name: name, appid: appid, demo: true };
}

function allIds(state) {
  const ids = [];
  (state.pages || []).forEach(function (p) {
    itemsOf(p).forEach(function (i) {
      ids.push(i.id);
      if (i.type === 'folder' && Array.isArray(i.children)) {
        i.children.forEach(function (c) { ids.push(c.id); });
      }
    });
  });
  (state.dock || []).forEach(function (i) { ids.push(i.id); });
  return ids;
}

test('R2.5 数据层清理：顶层 / 文件夹 / Dock 的占位图标被删，其余图标完好', function () {
  resetStore();
  storage.saveState(v4State([
    pageModel.create([
      stale('read', '微信读书', 'wx0000000000000001'),
      stale('video', '腾讯视频', 'wx0000000000000002'),
      { id: 'keep', type: 'app', name: '我的图标', link: '#小程序://x', demo: false },
      { id: 'f', type: 'folder', name: '工具', children: [
        stale('note', '便签', 'wx0000000000000005'),
        { id: 'child_keep', type: 'app', name: '留着', link: '#小程序://y', demo: false }
      ] }
    ], { name: '老桌面' })
  ], [stale('ledger', '记账本', 'wx0000000000000004')]));
  const s = storage.loadState();
  const ids = allIds(s);
  ['read', 'video', 'ledger', 'note'].forEach(function (id) {
    assert.strictEqual(ids.indexOf(id), -1, '占位图标应删除: ' + id);
  });
  assert.ok(ids.indexOf('keep') > -1 && ids.indexOf('child_keep') > -1, '普通图标不得误删');
  assert.ok(ids.indexOf('f') > -1, '还有内容的文件夹不得被删');
  assert.strictEqual(cleanup.isDone(s), true, '应写入一次性标记');
  assert.ok(s.features['placeholder-cleanup'].removed.indexOf('read') > -1);
});

test('R2.5 清理保护：改名 / 真实短链 / 系统图标 / 非清单 id 一律保留', function () {
  const keep = [
    { id: 'read', name: '我改过名', demo: true },
    { id: 'video', name: '腾讯视频', link: '#小程序://真链接/x', demo: false },
    { id: 'calendar', name: '日历', link: '#小程序://日历/x', demo: false },
    { id: 'settings', name: '设置', system: true },
    { id: 'minimalist_timer', name: '极简定时', system: true },
    { id: 'other', name: '计算器', demo: true },
    { id: 'f', type: 'folder', name: '便签', children: [] }
  ];
  keep.forEach(function (it) {
    assert.strictEqual(cleanup.isStale(it), false, '不应判定为占位: ' + it.id);
  });
  assert.strictEqual(cleanup.isStale(stale('calc', '计算器', 'wx0000000000000007')), true);
  assert.strictEqual(cleanup.isStale({ id: 'album', name: '相册', link: '', appid: '', demo: true }), true,
    '空链接 + 原名也应清理');
});

test('R2.5 清理前自动留快照，且只跑一次', function () {
  resetStore();
  storage.saveState(v4State([
    pageModel.create([stale('weather', '天气', 'wx0000000000000008')], { name: '老桌面' })
  ], []));
  const s = storage.loadState();
  const snaps = s.features.backup && s.features.backup.snapshots;
  assert.ok(Array.isArray(snaps) && snaps.length === 1, '清理前应留 1 份自动快照');
  assert.ok(/清理无效图标前自动备份/.test(snaps[0].label));
  const snapshotState = JSON.parse(snaps[0].text).state;
  assert.ok(JSON.stringify(snapshotState).indexOf('weather') > -1, '快照应含清理前的数据，可一键还原');
  const second = storage.loadState();
  assert.strictEqual(second.features.backup.snapshots.length, 1, '不应重复留快照');
  assert.strictEqual(allIds(second).indexOf('weather'), -1, '不应重复清理');
});

test('R2.5 恢复备份后不重复清理（所见即所得）', function () {
  resetStore();
  storage.saveState(v4State([
    pageModel.create([stale('album', '相册', 'wx0000000000000009')], { name: '老桌面' })
  ], []));
  const first = storage.loadState();
  const r = storage.importState(first.features.backup.snapshots[0].text);
  assert.strictEqual(r.ok, true);
  assert.ok(allIds(r.state).indexOf('album') > -1, '恢复后应还原清理前的占位图标');
  assert.strictEqual(cleanup.isDone(r.state), true, '恢复后标记应提升为 done');
  assert.ok(allIds(storage.loadState()).indexOf('album') > -1, '下次冷启动不应再清掉恢复的图标');
});

test('R2.5 首次安装：不触发数据层清理，配置图标全部铺出且链接有效', function () {
  resetStore();
  const s = storage.loadState();
  const m = manifest.load();
  assert.strictEqual(s.pages.length, m.desktops.length, '配置声明的桌面应都铺出');
  const ids = allIds(s);
  m.icons.forEach(function (c) {
    assert.ok(ids.indexOf(c.id) > -1, c.id + ' 应铺出');
    (c.children || []).forEach(function (k) {
      assert.ok(ids.indexOf(k.id) > -1, k.id + ' 文件夹子图标应铺出');
    });
  });
  assert.strictEqual(JSON.stringify(s).indexOf('wxfile://'), -1, '出厂配置不得带本机图片路径');
  assert.strictEqual(s.features.backup, undefined, '首次安装不应产生清理快照');
  assert.strictEqual(cleanup.isDone(s), false, '首次安装不跑数据层清理');
});

test('R2.5 sync：老设备升级后补齐其它桌面图标，已有页不重排', function () {
  resetStore();
  storage.saveState(v4State([
    pageModel.create([{ id: 'mine', type: 'app', name: '我的', link: '#小程序://x', demo: false }],
      { name: '我的桌面' })
  ], []));
  const s = storage.loadState();
  const m = manifest.load();
  assert.ok(s.pages.length >= m.desktops.length, '应为配置里其它桌面追加页');
  assert.strictEqual(s.pages[0].name, '我的桌面', '已有页名称不得被覆盖');
  m.desktops.slice(1).forEach(function (d, idx) {
    const page = s.pages[idx + 1];
    assert.ok(page, '桌面 ' + d.id + ' 应追加页');
    const got = itemsOf(page).map(function (i) { return i.id; });
    m.icons.filter(function (c) {
      return c.placement.type === 'desktop' && c.placement.desktopId === d.id;
    }).forEach(function (c) {
      assert.ok(got.indexOf(c.id) > -1, c.id + ' 应出现在新增页');
    });
  });
});

// ---------- 手势滑动后长按守卫 ----------
const gesture = require('../src/services/gesture.js');

function makeGesturePage() {
  return {
    _gestureSwipedInTouch: undefined,
    _cancelCount: 0,
    _cancelLongPress: function () { this._cancelCount++; },
    _startLongPress: function () { this._cancelLongPress(); },
    data: {
      currentPage: 0,
      pages: [[{ id: 'a', type: 'app', name: 'A' }, { id: 'b', type: 'app', name: 'B' }]],
      dock: [], folder: null, folderPages: [], folderCurrent: 0,
      searchOpen: false, dragging: false
    },
    measureRects: function () {},
    _flashDots: function () {},
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); }
  };
}

test('手势守卫：reset 清标记、mark 置标记并取消长按', function () {
  const p = makeGesturePage();
  gesture.markGestureSwiped(p);
  assert.strictEqual(gesture.isGestureSwiped(p), true, 'mark 后应为已滑动');
  assert.strictEqual(p._cancelCount, 1, 'mark 应取消长按定时器');
  p._tapHandledInTouch = true;
  p._itemDidLongPress = true;
  gesture.resetGestureGuard(p);
  assert.strictEqual(gesture.isGestureSwiped(p), false, 'reset 后应为未滑动');
  assert.strictEqual(p._tapHandledInTouch, false, 'reset 应开启新的点击周期');
  assert.strictEqual(p._itemDidLongPress, false, 'reset 应清掉上一轮长按标记');
  assert.strictEqual(p._cancelCount, 1, 'reset 不应取消定时器');
});

test('手势守卫：桌面图标横滑翻页置位标记，随后长按被拦', function () {
  const p = makeGesturePage();
  gesture.onItemTouchStart(p, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  assert.strictEqual(gesture.isGestureSwiped(p), false, 'touchstart 不应置位');
  // 横向滑动超阈值 → 翻页手势
  gesture.onItemTouchMove(p, { touches: [{ clientX: 160, clientY: 200 }] });
  assert.strictEqual(gesture.isGestureSwiped(p), true, '横滑后应置位');
  assert.strictEqual(gesture.onItemTouchMove(p, { touches: [{ clientX: 161, clientY: 200 }] }), 'none');
  // 长按触发前查标记：已滑动则跳过
  let entered = false;
  if (!gesture.isGestureSwiped(p)) entered = true;
  assert.strictEqual(entered, false, '滑动后不应进入编辑态');
});

test('手势守卫：专门长按（无滑动）不置位，可正常进入编辑态', function () {
  const p = makeGesturePage();
  gesture.onItemTouchStart(p, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  // 仅微小抖动，未达阈值
  gesture.onItemTouchMove(p, { touches: [{ clientX: 101, clientY: 201 }] });
  assert.strictEqual(gesture.isGestureSwiped(p), false, '微小抖动不应置位');
  let entered = false;
  if (!gesture.isGestureSwiped(p)) entered = true;
  assert.strictEqual(entered, true, '专门长按应可进入编辑态');
});

test('手势修复：非编辑态轻移不启动拖动，长按后才可拖', function () {
  const p = makeGesturePage();
  p.data.editing = false;
  gesture.onItemTouchStart(p, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  p._touchStart.time = Date.now() - 500; // 超过原 160ms 时间门槛
  // 横滑阈值降到 12px：轻移改为 5px，仍低于翻页阈值，不得启动拖动
  const r = gesture.onItemTouchMove(p, { touches: [{ clientX: 105, clientY: 202 }] });
  assert.strictEqual(r, 'none', '未长按的轻移不得启动拖动');
  assert.strictEqual(p._touchStart.moved, false, '轻移不得把本次触摸标记成拖动');
  assert.strictEqual(p.data.editing, false, '轻移不得进入编辑态');
  // 长按标记置位后，同一距离即可拖动
  p._itemDidLongPress = true;
  const r2 = gesture.onItemTouchMove(p, { touches: [{ clientX: 105, clientY: 202 }] });
  assert.strictEqual(r2, 'drag', '长按后应可拖动');
});

test('翻页单源：swiper 原生手势驱动，编辑态图标动态 catch、非编辑态图标 bind，change 同步 currentPage', function () {
  const fs = require('fs');
  const path = require('path');
  const js = fs.readFileSync(path.join(__dirname, '../src/pages/index/index.js'), 'utf8');
  const wxml = fs.readFileSync(path.join(__dirname, '../src/pages/index/index.wxml'), 'utf8');
  const swiper = wxml.slice(wxml.indexOf('class="home-swiper"'), wxml.indexOf('</swiper>'));
  // 原生手势开启：仅拖拽中禁用，保证跟手滑动、松手吸附；编辑态图标本身截停冒泡，不靠禁 swiper。
  assert.ok(/disable-touch="\{\{dragging\}\}"/.test(swiper),
    'swiper 原生手势应仅在拖拽中禁用，空白区与图标原生翻页保持可用');
  assert.ok(swiper.indexOf('current="{{currentPage}}"') > -1, 'swiper 视图绑定 currentPage');
  const desk = wxml.slice(wxml.indexOf('class="grid page-grid"'), wxml.indexOf('class="grid search-grid"'));
  assert.ok(/bindtouchmove="onItemTouchMove"/.test(desk),
    '图标 touchmove 走 bind：非编辑态冒泡给 swiper 原生手势，编辑态仍要驱动拖拽');
  // 关键：编辑态拦截冒泡不能靠 editing 分支替换节点（长按那次触摸进行中会丢 touchmove/touchend），
  // 也不能与 bindtouchmove 写在同一节点（同节点 bind+catch 会互相覆盖导致监听丢失）。
  // 做法：图标节点保持不变，外层 .app-cell 用动态 catchtouchmove 开关（空串=不拦截，noop=截停）。
  assert.ok(/class="app-cell"[\s\S]{0,80}catchtouchmove="\{\{editing \? 'noop' : ''\}\}"/.test(desk),
    '图标外壳需动态 catchtouchmove：编辑态截停冒泡，避免 swiper 抢触摸拖走整页');
  assert.ok(/wx:if="\{\{item\.kind === 'article' && !editing\}\}"/.test(desk),
    '文章纯 tap 分支，保住微信点击态与长按进编辑');
  assert.ok(!/wx:elif="\{\{editing && editCatch\}\}"/.test(desk),
    '不得再用 editing && editCatch 分支替换节点');
  assert.ok(!/editCatch/.test(wxml) && !/editCatch/.test(js) && !/swipeLock/.test(wxml) && !/swipeLock/.test(js),
    'editCatch/swipeLock 过渡状态应已移除');
  assert.ok(/bindtouchmove="onHomeTouchMove"/.test(desk), '空白区横滑仍走原生 swiper 翻页（编辑态也保留）');
  const dots = wxml.slice(wxml.indexOf('class="page-dots home-dots'));
  assert.ok(dots.indexOf('dotIndex === currentPage') > -1, '指示点与 swiper 共用 currentPage');
  // onSwiperChange 必须回写 currentPage（原生翻页后同步视图页码），但拖拽时忽略
  const oc = js.slice(js.indexOf('onSwiperChange(e) {'), js.indexOf('onPageNameBlur'));
  assert.ok(/setData\(\{\s*currentPage/.test(oc),
    'onSwiperChange 必须把原生页码同步回 currentPage，保证指示点与桌面对应');
  assert.ok(/if \(this\.data\.dragging\) return;/.test(oc),
    '拖拽切页时忽略原生 change，避免动画中间值把已切过的页拉回');
  assert.ok(/this\._programmaticPageAt/.test(oc),
    '拖拽程序切页后需在动画窗口内忽略原生 change 回声，避免页面回弹抖动');
});

test('编辑态手势：横滑/上滑/下滑都进入图标拖拽，不再触发翻页或搜索', function () {
  const p = makeGesturePage();
  p.data.editing = true;
  gesture.resetGestureGuard(p);
  gesture.onItemTouchStart(p, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  // 编辑态横滑 14px：旧实现按横滑翻页返回 none，swiper 把整页拖走
  assert.strictEqual(gesture.onItemTouchMove(p, { touches: [{ clientX: 114, clientY: 200 }] }), 'drag',
    '编辑态横向移动应立即进入拖拽，而不是翻页手势');
  assert.strictEqual(p._touchStart.moved, true, '应标记为已拖动');
  assert.strictEqual(p.data.currentPage, 0, '手势层不改 currentPage');

  // 编辑态向上：不应被吞成上滑手势
  const up = makeGesturePage();
  up.data.editing = true;
  gesture.resetGestureGuard(up);
  gesture.onItemTouchStart(up, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  assert.strictEqual(gesture.onItemTouchMove(up, { touches: [{ clientX: 100, clientY: 168 }] }), 'drag',
    '编辑态上移应拖图标，不应返回 swallow');

  // 编辑态向下：不应触发搜索
  const down = makeGesturePage();
  down.data.editing = true;
  gesture.resetGestureGuard(down);
  gesture.onItemTouchStart(down, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  assert.strictEqual(gesture.onItemTouchMove(down, { touches: [{ clientX: 100, clientY: 232 }] }), 'drag',
    '编辑态下移应拖图标，不应返回 search');
});

test('编辑态进入：长按只置 editing（动态 catchtouchmove 立即生效），不再切节点/禁 swiper', function () {
  const oldPage = global.Page;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
  }
  assert.ok(cfg && typeof cfg.onItemLongPress === 'function');
  const make = function (source) {
    return {
      data: { editing: false, searchOpen: false, dragging: false },
      _touchStart: { source: source },
      _calcHomeHeight: function () { return 520; },
      measureRects: function () {},
      setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); }
    };
  };
  // 桌面图标长按（触摸仍在进行）：只置 editing，图标节点不重建；外壳 catch 由 editing 动态开启
  const grid = make('grid');
  cfg.onItemLongPress.call(grid);
  assert.strictEqual(grid.data.editing, true);
  assert.strictEqual(grid.data.editCatch, undefined, '不再依赖 editCatch 延迟切分支');
  assert.strictEqual(grid.data.swipeLock, undefined, '不再依赖 swipeLock 禁用 swiper 原生触摸');
  assert.strictEqual(typeof cfg._settleEditCatch, 'undefined', '收尾方法应随过渡方案一并移除');

  // Dock 长按同一条路径
  const dock = make('dock');
  cfg.onItemLongPress.call(dock);
  assert.strictEqual(dock.data.editing, true);
  assert.strictEqual(dock.data.editCatch, undefined);
  assert.strictEqual(dock.data.swipeLock, undefined);
});

test('拖拽切页稳定性：边缘停留 380ms 才切页、离开边缘重新计时、不连续抖动切页', function () {
  const drag = require('../src/services/drag.js');
  const pageModel = require('../src/model/page.js');
  const realNow = Date.now;
  let t = 100000;
  Date.now = function () { return t; };
  try {
    const page = {
      data: {
        pages: [
          pageModel.create([{ id: 'a', type: 'app', name: 'A', link: 'LA' }], { name: '1' }),
          pageModel.create([{ id: 'b', type: 'app', name: 'B', link: 'LB' }], { name: '2' })
        ],
        dockApps: [],
        currentPage: 0,
        previewPage: null,
        previewDock: null,
        dragIndex: -1,
        dragging: false,
        editing: true,
        folderEditing: true,
        dragItem: null,
        dragX: 0,
        dragY: 0,
        dropIndex: -1,
        hitIndex: -1,
        dockDrop: false,
        dockDropIndex: -1,
        dockReplaceIndex: -1,
        edgeHint: false,
        homeHeight: 520,
        searchOpen: false
      },
      _windowWidth: 375,
      _dockRect: null,
      _dockItemRects: [],
      _rects: [],
      _previewBase: [],
      _previewSlot: -1,
      _dockBase: null,
      _dockSlot: -1,
      _calcHomeHeight: function () { return 520; },
      _pointInRect: function () { return false; },
      _dockIndexAt: function () { return -1; },
      _judgePoint: function (x, y) { return { x: x, y: y }; },
      _findCoverIndex: function () { return -1; },
      _findDropIndex: function () { return -1; },
      _findDockDropIndex: function () { return -1; },
      measureRects: function () {},
      _flashDots: function () {},
      setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); }
    };
    page._previewBase = page.data.pages[0].items.slice();
    page._touchStart = {
      source: 'grid', index: 0, id: 'a', page: 0, x: 200, y: 210, time: t,
      moved: true, swiped: false, targetPage: 0, switchX: 200,
      lastSwitchAt: 0, edgeArmed: false, edgeSide: 0, edgeSince: 0
    };
    const move = function (x) { drag.onItemTouchMove(page, { touches: [{ clientX: x, clientY: 210 }] }); };

    move(200); // 桌面中部：激活边缘检测
    move(372); // 进入右边缘：开始计时，不立即切页
    assert.strictEqual(page.data.currentPage, 0, '刚进入边缘不得立即切页');
    t += 200; move(372);
    assert.strictEqual(page.data.currentPage, 0, '停留不足 380ms 不切页');
    t += 200; move(372); // 累计 400ms → 切到第 2 桌面
    assert.strictEqual(page.data.currentPage, 1, '停留足够后切到下一桌面');
    assert.strictEqual(page._touchStart.targetPage, 1);
    // 继续按在边缘：未满间隔不得连续连切
    t += 100; move(372);
    assert.strictEqual(page._touchStart.targetPage, 1, '连续切页需满足间隔，防止高频抖动');
    // 离开边缘再回来：重新计时
    t += 100; move(200);
    t += 50; move(372);
    t += 200; move(372);
    assert.strictEqual(page._touchStart.targetPage, 1, '离开边缘后需重新停留计时');
    t += 200; move(372);
    assert.strictEqual(page._touchStart.targetPage, 2, '再次停留足够才继续切页');
    assert.strictEqual(page.data.edgeHint, true, '越过最后一页应提示新建桌面');
  } finally {
    Date.now = realNow;
  }
});

test('图标横滑：JS 不翻页（交给原生），但置位手势标记拦住长按', function () {
  const p = makeGesturePage();
  p.data.pages = [
    pageModel.create([{ id: 'a', type: 'app', name: 'A' }], { name: '1' }),
    pageModel.create([{ id: 'b', type: 'app', name: 'B' }], { name: '2' })
  ];
  gesture.resetGestureGuard(p);
  gesture.onItemTouchStart(p, {
    currentTarget: { dataset: { index: 0, id: 'a' } },
    touches: [{ clientX: 100, clientY: 200 }]
  });
  assert.strictEqual(gesture.onItemTouchMove(p, { touches: [{ clientX: 88, clientY: 208 }] }), 'none',
    '横滑返回 none，让 touchmove 冒泡给 swiper 原生手势');
  assert.strictEqual(p.data.currentPage, 0, 'JS 不在 touchmove 里翻页，避免手指没松就跳页');
  assert.strictEqual(gesture.isGestureSwiped(p), true, '横滑置位守卫，拦住随后溯带的长按/点击');
});

test('空白区横滑：JS 不翻页（交给原生），只标记已滑动', function () {
  const p = makeGesturePage();
  p.data.pages = [
    pageModel.create([], { name: '1' }),
    pageModel.create([], { name: '2' }),
    pageModel.create([], { name: '3' })
  ];
  gesture.resetGestureGuard(p);
  p._homeSwipe = { x: 200, y: 400, time: Date.now() };
  assert.strictEqual(gesture.onHomeTouchMove(p, { touches: [{ clientX: 188, clientY: 400 }] }), 'swiped',
    '空白区只标记已滑动，翻页由 swiper 原生完成');
  assert.strictEqual(p.data.currentPage, 0, 'JS 不改 currentPage');
  assert.strictEqual(gesture.onHomeTouchMove(p, { touches: [{ clientX: 150, clientY: 400 }] }), 'none',
    '同一次触摸不重复标记');
  assert.strictEqual(p.data.currentPage, 0);
});

test('点击修复：同一触摸只处理一次，新触摸重置；旧时间窗不再吞点击', function () {
  const oldPage = global.Page;
  const oldGetApp = global.getApp;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  global.getApp = function () { return { globalData: {} }; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
    global.getApp = oldGetApp;
  }
  assert.ok(cfg && cfg._handleItemTap, '应能捕获首页 Page 配置');

  const item = { id: 'a', kind: 'miniapp', name: 'A', link: '#小程序://x' };
  // 阶段 2：_handleItemTap 直接调管线 → launcher → wx.navigateToMiniProgram。
  // 用真实 wx mock 计数替代旧 launchApp 桩，同时提供管线所需的 io 回调方法。
  let launched = 0;
  const oldNavDedup = global.wx.navigateToMiniProgram;
  global.wx.navigateToMiniProgram = function (o) {
    launched++;
    // cancel 失败回调会触发管线 endJump 解锁，让同一测试内的多次点击互不阻塞
    if (o.fail) o.fail({ errMsg: 'navigateToMiniProgram:fail cancel' });
  };
  const p = Object.assign({}, cfg, {
    data: Object.assign({}, cfg.data, {
      dragging: false,
      editing: false,
      dockApps: [],
      pages: [{ id: 'p1', name: '桌面1', items: [item] }]
    }),
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); },
    measureRects: function () {},
    _beginJump: function () {},
    _endJump: function () {},
    _touchRecent: function () {},
    refreshVisible: function () {},
    _clearTapDedup: function () {},
    // 用闭包读取计数，避免 Object.assign 把 getter 求值成固定值
    getLaunched: function () { return launched; }
  });
  Object.defineProperty(p, '_launched', { get: function () { return launched; } });
  try {

  p._handleItemTap('a');
  p._handleItemTap('a');
  assert.strictEqual(p._launched, 1, '同一触摸的兜底 + tap 只能处理一次');

  gesture.resetGestureGuard(p);
  p._handleItemTap('a');
  assert.strictEqual(p._launched, 2, '新触摸应立即可再次点击，不受上一轮影响');

  // 旧实现会因 _itemSwipedAt 的 300ms 时间窗直接 return；现在只看本次触摸
  gesture.resetGestureGuard(p);
  p._itemSwipedAt = Date.now();
  p.onItemTap({ currentTarget: { dataset: { id: 'a' } } });
  assert.strictEqual(p._launched, 3, '旧的 300ms 时间窗不应再吞点击');

  gesture.resetGestureGuard(p);
  gesture.markGestureSwiped(p);
  p.onItemTap({ currentTarget: { dataset: { id: 'a' } } });
  assert.strictEqual(p._launched, 3, '本次触摸确实滑动过时仍应拦截 tap');

  // id 暂时找不到时不能提前占掉本次点击标记，否则随后重试会被误吞
  gesture.resetGestureGuard(p);
  p.data.pages[0].items = [];
  p._handleItemTap('a');
  assert.strictEqual(p._launched, 3, '找不到图标时不应触发跳转');
  p.data.pages[0].items = [item];
  p._handleItemTap('a');
  assert.strictEqual(p._launched, 4, '同一触摸内找到图标后仍应能处理');
  } finally {
    global.wx.navigateToMiniProgram = oldNavDedup;
  }
});

test('手势守卫：文件夹内图标横滑翻页也置位标记', function () {
  const p = makeGesturePage();
  p.data.folder = { id: 'f', name: '文件夹', children: [{ id: 'a', type: 'app' }] };
  p.data.folderPages = [[{ id: 'a', type: 'app', name: 'A' }]];
  p._folderDrag = { id: 'a', x: 100, y: 200, time: Date.now(), moved: false };
  gesture.resetGestureGuard(p);
  gesture.onFolderItemTouchMove(p, { touches: [{ clientX: 170, clientY: 200 }] });
  assert.strictEqual(gesture.isGestureSwiped(p), true, '文件夹内横滑后应置位');
});

test('detachItem：多 v4 桌面摘图标只清理空页，其余桌面不丢（拖拽移入 Dock 回归）', function () {
  const apps = require('../src/utils/apps.js');
  // 3 个桌面各有多枚图标，从第 2 桌面摘走一枚 → 3 个桌面都应保留
  const pages = [
    pageModel.create([{ id: 'a', type: 'app', name: 'A' }, { id: 'a2', type: 'app', name: 'A2' }], { name: '桌面1' }),
    pageModel.create([{ id: 'b', type: 'app', name: 'B' }, { id: 'b2', type: 'app', name: 'B2' }], { name: '桌面2' }),
    pageModel.create([{ id: 'c', type: 'app', name: 'C' }], { name: '桌面3' })
  ];
  const removed = apps.detachItem(pages, 'b');
  assert.strictEqual(removed && removed.id, 'b', '应返回被摘除的图标');
  assert.strictEqual(pages.length, 3, '非空桌面不得被误删');
  assert.deepStrictEqual(pages.map(function (p) { return p.name; }), ['桌面1', '桌面2', '桌面3']);
  assert.strictEqual(pageModel.itemsOf(pages[1]).length, 1, '桌面2 只剩 1 枚图标');
});

test('detachItem：摘空单个 v4 桌面仅删该空页；v3 裸数组行为不变', function () {
  const apps = require('../src/utils/apps.js');
  // v4：摘走桌面2 唯一图标 → 只删这个空页，其余保留
  const v4 = [
    pageModel.create([{ id: 'a', type: 'app', name: 'A' }], { name: '桌面1' }),
    pageModel.create([{ id: 'b', type: 'app', name: 'B' }], { name: '桌面2' }),
    pageModel.create([{ id: 'c', type: 'app', name: 'C' }], { name: '桌面3' })
  ];
  apps.detachItem(v4, 'b');
  assert.strictEqual(v4.length, 2, '只删被摘空的页面');
  assert.deepStrictEqual(v4.map(function (p) { return p.name; }), ['桌面1', '桌面3']);
  // v3 裸数组：行为与旧版一致（空页清理）
  const v3 = [
    [{ id: 'a', type: 'app', name: 'A' }],
    [{ id: 'b', type: 'app', name: 'B' }],
    [{ id: 'c', type: 'app', name: 'C' }]
  ];
  apps.detachItem(v3, 'b');
  assert.strictEqual(v3.length, 2, 'v3 裸数组空页清理行为不变');
});

// ---------- 跳转闸门：页面层丢弃「上一跳未结束时」的重复点击 ----------
function loadIndexConfigForJump() {
  const oldPage = global.Page;
  const oldGetApp = global.getApp;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  global.getApp = function () { return { globalData: {} }; };
  try {
    const p = require.resolve('../src/pages/index/index.js');
    delete require.cache[p];
    require(p);
  } finally {
    global.Page = oldPage;
    global.getApp = oldGetApp;
  }
  return cfg;
}

test('跳转闸门：上一跳未结束时第二次点击不发请求、不弹窗', function () {
  const cfg = loadIndexConfigForJump();
  assert.ok(cfg && cfg.launchApp && cfg._isJumping, '应能捕获首页 Page 配置');

  const itemB = { id: 'b', kind: 'miniapp', name: 'B', link: '#小程序://b' };
  const itemC = { id: 'c', kind: 'miniapp', name: 'C', link: '#小程序://c' };
  const p = Object.assign({}, cfg, {
    data: Object.assign({}, cfg.data, {
      dragging: false, editing: false, dockApps: [],
      pages: [{ id: 'p1', name: '桌面1', items: [itemB, itemC] }]
    }),
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); }
  });

  const calls = [];
  const oldNav = global.wx.navigateToMiniProgram;
  const oldModal = global.wx.showModal;
  // 模拟「跳转请求已发出、尚未有任何回调」：确认框还开着的最危险窗口
  global.wx.navigateToMiniProgram = function (o) { calls.push({ type: 'nav', o: o }); };
  global.wx.showModal = function (o) { calls.push({ type: 'modal', title: o.title }); };
  try {
    const r1 = p.launchApp(itemB);
    assert.strictEqual(r1.action, 'launched', '第一次点击应正常发起');
    assert.strictEqual(calls.length, 1, '第一次只发一个请求');
    assert.strictEqual(p._isJumping(), true, '发起后闸门应置位');

    const r2 = p.launchApp(itemC);
    assert.strictEqual(r2.action, 'busy', '第二次点击应被闸门丢弃');
    assert.strictEqual(calls.length, 1, '第二次不得发出跳转请求');
    assert.strictEqual(calls.filter(function (c) { return c.type === 'modal'; }).length, 0,
      '第二次不得弹任何提示');

    // 跳转失败 / 返回本页后解锁，下一次点击应立刻恢复
    p._endJump();
    assert.strictEqual(p._isJumping(), false, '_endJump 后应解锁');
    const r3 = p.launchApp(itemC);
    assert.strictEqual(r3.action, 'launched', '解锁后应能立即点开另一个图标');
    assert.strictEqual(calls.length, 2, '解锁后应正常发出第二个请求');
  } finally {
    global.wx.navigateToMiniProgram = oldNav;
    global.wx.showModal = oldModal;
  }
});

test('跳转闸门：3 秒兜底自动解锁，不会永久点不动', function () {
  const cfg = loadIndexConfigForJump();
  const p = Object.assign({}, cfg, { data: Object.assign({}, cfg.data) });
  assert.strictEqual(p._isJumping(), false, '初始不应上锁');
  p._beginJump();
  assert.strictEqual(p._isJumping(), true, '刚发起应上锁');
  p._jumpAt = Date.now() - 4000; // 模拟 success/fail/onShow 全都没回调
  assert.strictEqual(p._isJumping(), false, '超过 3 秒应自动解锁');
  assert.strictEqual(p._jumpAt, 0, '自动解锁应清零时间戳');
  // onShow 解锁是幂等的
  p._endJump();
  p._endJump();
  assert.strictEqual(p._isJumping(), false);
});

test('跳转闸门：管线唯一主人——发起前上锁，fail 解锁，本地提示立即解锁（阶段 2 迁移）', function () {
  const events = [];
  const page = {
    _beginJump: function () { events.push('begin'); },
    _endJump: function () { events.push('end'); },
    _isJumping: function () { return false; }
  };
  const oldNav = global.wx.navigateToMiniProgram;
  const oldModal = global.wx.showModal;
  global.wx.showModal = function (o) { events.push('modal:' + o.title); };
  try {
    // 真实业务错误：管线发起前上锁、fail 后解锁、真实错误仍弹窗
    global.wx.navigateToMiniProgram = function (o) {
      events.push('nav');
      o.fail && o.fail({ errMsg: 'navigateToMiniProgram:fail 目标小程序不可用' });
    };
    iconAction.activate(page, { id: 'x', kind: 'miniapp', name: 'X', link: '#小程序://x' }, { container: 'desktop' });
    assert.deepStrictEqual(events, ['begin', 'nav', 'end', 'modal:打开失败：X'],
      '管线唯一置位：发起前上锁、失败后解锁、真实错误仍弹窗');

    // 用户取消：同样解锁，但不弹窗
    events.length = 0;
    global.wx.navigateToMiniProgram = function (o) {
      events.push('nav');
      o.fail && o.fail({ errMsg: 'navigateToMiniProgram:fail cancel' });
    };
    iconAction.activate(page, { id: 'y', kind: 'miniapp', name: 'Y', link: '#小程序://y' }, { container: 'desktop' });
    assert.deepStrictEqual(events, ['begin', 'nav', 'end'], '取消时解锁且静默');

    // 未配置链接：本地提示返回 invalid，管线立即解锁，不锁满 3 秒
    events.length = 0;
    const r = iconAction.activate(page, { id: 'z', kind: 'miniapp', name: 'Z', link: '' }, { container: 'desktop' });
    assert.strictEqual(r.action, 'invalid', '无链接应返回 invalid');
    assert.deepStrictEqual(events, ['begin', 'modal:未配置小程序链接：Z', 'end'], '本地提示应立即解锁');

    // launcher 本身不再置位：直接调 launchMiniProgram 不产生 begin/end
    events.length = 0;
    launcher.launchMiniProgram({ id: 'w', name: 'W', link: '#小程序://w' }, {});
    assert.strictEqual(events.indexOf('begin'), -1, 'launcher 不得再直接置位闸门');
  } finally {
    global.wx.navigateToMiniProgram = oldNav;
    global.wx.showModal = oldModal;
  }
});

// ---------- 阶段 0：图标事件行为矩阵（重构安全网） ----------
// 锁定重构前的真实行为；阶段 1-4 后这些断言必须继续全绿。
// 已知缺陷用 skip 占位，阶段 2 修复后再启用——绝不把 bug 固化成「期望」。
// 覆盖维度：7 类图标 × 4 容器 × 编辑态/非编辑态；连点/取消/失败/无配置/长按/
// 拖拽/兜底由本文件已有测试覆盖（见「点击修复」「手势守卫」「跳转闸门」各节）。

function matrixSig(c) {
  if (c === 'wx:miniapp') return 'miniapp';
  if (c === 'wx:article') return 'article';
  if (c.indexOf('wx:navigate:') === 0) return 'system-minimalist_timer';
  if (c.indexOf('wx:modal:') === 0) return 'modal';
  if (c === 'page:openThemePanel') return 'system-settings';
  if (c === 'page:setFolder') return 'folder';
  if (c === 'page:openSetting') return 'settings';
  if (c === 'page:recent') return 'recent';
  return c;
}

function matrixRun(cfg, item, container, editing) {
  const calls = [];
  const data = Object.assign({}, cfg.data, {
    dragging: false, editing: !!editing, folderEditing: !!editing,
    dockApps: [], pages: [{ id: 'p1', name: '桌面1', items: [] }], folder: null
  });
  if (container === 'dock') data.dockApps = [item];
  else if (container === 'folder') {
    data.folder = { id: 'f1', kind: 'folder', name: '文件夹', children: [item] };
  } else data.pages[0].items = [item]; // desktop / search 共用 _handleItemTap 路径

  const p = Object.assign({}, cfg, {
    data: data,
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); },
    setFolder: function () { calls.push('page:setFolder'); },
    openSetting: function () { calls.push('page:openSetting'); },
    openThemePanel: function () { calls.push('page:openThemePanel'); },
    _touchRecent: function () { calls.push('page:recent'); },
    refreshVisible: function () {},
    _clearTapDedup: function () {}
  });

  const old = {
    nmp: global.wx.navigateToMiniProgram,
    art: global.wx.openOfficialAccountArticle,
    nav: global.wx.navigateTo,
    modal: global.wx.showModal
  };
  global.wx.navigateToMiniProgram = function (o) {
    calls.push('wx:miniapp'); if (o.success) o.success({});
  };
  global.wx.openOfficialAccountArticle = function (o) {
    calls.push('wx:article'); if (o.success) o.success({});
  };
  global.wx.navigateTo = function (o) {
    calls.push('wx:navigate:' + o.url); if (o.success) o.success({});
  };
  global.wx.showModal = function (o) { calls.push('wx:modal:' + o.title); };
  try {
    if (container === 'folder') p._handleFolderItemTap(item.id);
    else p._handleItemTap(item.id);
  } finally {
    global.wx.navigateToMiniProgram = old.nmp;
    global.wx.openOfficialAccountArticle = old.art;
    global.wx.navigateTo = old.nav;
    global.wx.showModal = old.modal;
  }
  return calls.map(matrixSig);
}

const MATRIX_ITEMS = {
  miniapp: { id: 'm', kind: 'miniapp', name: 'M', link: '#小程序://M/x' },
  article: { id: 'r', kind: 'article', name: 'R', url: 'https://mp.weixin.qq.com/s/x' },
  settings: { id: 'settings', kind: 'system', name: '设置', system: true },
  minimalist_timer: { id: 'minimalist_timer', kind: 'system', name: '定时', system: true },
  folder: { id: 'f', kind: 'folder', name: '文件夹', children: [] },
  widget: { id: 'w', kind: 'widget', name: '组件' },
  unknown: { id: 'u', kind: 'official', name: '未知', link: '#小程序://U/x' }
};
const MATRIX_CONTAINERS = ['desktop', 'search', 'dock', 'folder'];

function matrixExpected(key, container, editing) {
  if (editing) {
    if (key === 'settings') return ['system-settings'];
    if (key === 'minimalist_timer') return ['system-minimalist_timer'];
    if (key === 'folder') return container === 'folder' ? ['settings'] : ['folder'];
    return ['settings']; // miniapp / article / widget / unknown
  }
  if (key === 'miniapp') return ['miniapp', 'recent'];
  if (key === 'article') return ['article', 'recent'];
  if (key === 'settings') return ['system-settings'];
  if (key === 'minimalist_timer') return ['system-minimalist_timer'];
  if (key === 'folder') return container === 'folder' ? [] : ['folder'];
  // 阶段 4：unknown 样本（kind='official' 显式未注册）判为 unknown → 友好提示，不外跳。
  // 编辑态分支上面已覆盖（unknown 的 editBehavior==='settings'，返回 settings）。
  if (key === 'unknown') return ['modal'];
  return ['modal']; // widget：友好提示，不白屏
}

test('行为矩阵：非编辑态 7 类图标 × 4 容器分派正确（28 组合）', function () {
  const cfg = loadIndexConfigForJump();
  let n = 0;
  Object.keys(MATRIX_ITEMS).forEach(function (key) {
    MATRIX_CONTAINERS.forEach(function (container) {
      const got = matrixRun(cfg, MATRIX_ITEMS[key], container, false);
      assert.deepStrictEqual(got, matrixExpected(key, container, false),
        key + '/' + container + ' 非编辑态行为不符，实际 ' + JSON.stringify(got));
      n++;
    });
  });
  assert.strictEqual(n, 28, '应覆盖 28 个非编辑态组合');
});

test('行为矩阵：编辑态 7 类图标 × 4 容器分派正确（28 组合）', function () {
  const cfg = loadIndexConfigForJump();
  let n = 0;
  Object.keys(MATRIX_ITEMS).forEach(function (key) {
    MATRIX_CONTAINERS.forEach(function (container) {
      const got = matrixRun(cfg, MATRIX_ITEMS[key], container, true);
      assert.deepStrictEqual(got, matrixExpected(key, container, true),
        key + '/' + container + ' 编辑态行为不符，实际 ' + JSON.stringify(got));
      n++;
    });
  });
  assert.strictEqual(n, 28, '应覆盖 28 个编辑态组合');
});

test('行为矩阵：文件夹内 folder 子项保持原入口顺序差异', function () {
  const cfg = loadIndexConfigForJump();
  // 非编辑态：launcher 返回 folder 但页面不处理 → 无行为
  assert.deepStrictEqual(matrixRun(cfg, MATRIX_ITEMS.folder, 'folder', false), []);
  // 编辑态：打开设置面板（与 _handleFolderItemTap 的 folderEditing 分支一致）
  assert.deepStrictEqual(matrixRun(cfg, MATRIX_ITEMS.folder, 'folder', true), ['settings']);
  // 桌面同款 folder 仍打开文件夹面板，两种情况必须不同
  assert.deepStrictEqual(matrixRun(cfg, MATRIX_ITEMS.folder, 'desktop', false), ['folder']);
});

// ---------- 阶段 2：连点闸门修复（原阶段 0 的 3 条 skip 在此启用）----------
// 用带真实 _jumpAt 的 page 验证：文章/小程序外跳都经管线唯一闸门，第二次连点被丢弃。
function makeGatePage() {
  return {
    _jumpAt: 0,
    _isJumping: function () {
      if (!this._jumpAt) return false;
      if (Date.now() - this._jumpAt > 3000) { this._jumpAt = 0; return false; }
      return true;
    },
    _beginJump: function () { this._jumpAt = Date.now(); },
    _endJump: function () { this._jumpAt = 0; },
    _touchRecent: function () {},
    refreshVisible: function () {},
    _clearTapDedup: function () {},
    openSetting: function () {}
  };
}

test('行为矩阵：文章图标连点只响应第一个（阶段 2 启用）', function () {
  const calls = [];
  const oldArt = global.wx.openOfficialAccountArticle;
  global.wx.openOfficialAccountArticle = function (o) { calls.push(o.url); };
  try {
    const p = makeGatePage();
    const a = { id: 'r1', kind: 'article', name: '文1', url: 'https://mp.weixin.qq.com/s/1' };
    const b = { id: 'r2', kind: 'article', name: '文2', url: 'https://mp.weixin.qq.com/s/2' };
    const r1 = iconAction.activate(p, a, { container: 'desktop' });
    const r2 = iconAction.activate(p, b, { container: 'desktop' });
    assert.strictEqual(r1.action, 'launched', '第一次文章应发起');
    assert.strictEqual(r2.action, 'busy', '第二次文章连点应被闸门丢弃');
    assert.deepStrictEqual(calls, ['https://mp.weixin.qq.com/s/1'], '只发一次 openOfficialAccountArticle');
  } finally {
    global.wx.openOfficialAccountArticle = oldArt;
  }
});

test('行为矩阵：文章+小程序混点只响应第一个（阶段 2 启用）', function () {
  const calls = [];
  const oldArt = global.wx.openOfficialAccountArticle;
  const oldNav = global.wx.navigateToMiniProgram;
  global.wx.openOfficialAccountArticle = function (o) { calls.push('article:' + o.url); };
  global.wx.navigateToMiniProgram = function (o) { calls.push('miniapp:' + o.shortLink); };
  try {
    const p = makeGatePage();
    const article = { id: 'r', kind: 'article', name: '文', url: 'https://mp.weixin.qq.com/s/1' };
    const mini = { id: 'm', kind: 'miniapp', name: '程', link: '#小程序://m/x' };
    const r1 = iconAction.activate(p, article, { container: 'desktop' });
    const r2 = iconAction.activate(p, mini, { container: 'desktop' });
    assert.strictEqual(r1.action, 'launched');
    assert.strictEqual(r2.action, 'busy', '跨类型连点也应被同一闸门拦截');
    assert.strictEqual(calls.length, 1, '混点只发一次请求');
    assert.ok(calls[0].indexOf('article:') === 0, '第一次是文章请求');
  } finally {
    global.wx.openOfficialAccountArticle = oldArt;
    global.wx.navigateToMiniProgram = oldNav;
  }
});

test('行为矩阵：文章打开失败 errMsg 含 cancel 时静默且解锁（阶段 2 启用）', function () {
  const calls = [];
  const oldArt = global.wx.openOfficialAccountArticle;
  const oldModal = global.wx.showModal;
  global.wx.openOfficialAccountArticle = function (o) {
    if (o.fail) o.fail({ errMsg: 'openOfficialAccountArticle:fail cancel' });
  };
  global.wx.showModal = function (x) { calls.push(x.title); };
  try {
    const p = makeGatePage();
    const article = { id: 'r', kind: 'article', name: '文', url: 'https://mp.weixin.qq.com/s/1' };
    iconAction.activate(p, article, { container: 'desktop' });
    assert.strictEqual(calls.length, 0, 'cancel 时不得弹打开失败框');
    assert.strictEqual(p._isJumping(), false, 'cancel 后应立即解锁，可点下一个图标');
    // 解锁后第二次点击应能正常发起
    global.wx.openOfficialAccountArticle = function () {};
    const r2 = iconAction.activate(p, article, { container: 'desktop' });
    assert.strictEqual(r2.action, 'launched', '解锁后可再次打开');
  } finally {
    global.wx.openOfficialAccountArticle = oldArt;
    global.wx.showModal = oldModal;
  }
});

// ---------- Dock 内置功能↔外跳混点修复（gateMs 短闸门）----------
// 根因：内置功能 system/minimalist_timer 声明 external:null，原先既不检查 busy 也不置闸门，
// 导致「先内置后小程序」「先小程序后内置」两次点击都响应。修复后所有可激活图标
// 共用同一闸门：外跳用长闸门、内置用短闸门（gateMs），先点谁都只响应第一个。

test('Dock 混点：先小程序后内置，内置被闸门丢弃（只响应第一个）', function () {
  const effects = [];
  const oldNav = global.wx.navigateToMiniProgram;
  global.wx.navigateToMiniProgram = function (o) { effects.push('miniapp'); if (o.success) o.success({}); };
  try {
    const p = makeGatePage();
    p.openThemePanel = function () { effects.push('settings'); };
    const mini = { id: 'm', kind: 'miniapp', name: '程', link: '#小程序://m/x' };
    const settings = { id: 'settings', kind: 'system', name: '设置', system: true };
    const timer = { id: 'minimalist_timer', kind: 'system', name: '定时', system: true };
    const r1 = iconAction.activate(p, mini, { container: 'dock' });
    const r2 = iconAction.activate(p, settings, { container: 'dock' });
    const r3 = iconAction.activate(p, timer, { container: 'dock' });
    assert.strictEqual(r1.action, 'launched', '小程序先点应发起');
    assert.strictEqual(r2.action, 'busy', '外跳后点设置应被丢弃');
    assert.strictEqual(r3.action, 'busy', '外跳后点定时应被丢弃');
    assert.deepStrictEqual(effects, ['miniapp'], '只发出一次外跳，两个内置面板都不弹');
  } finally {
    global.wx.navigateToMiniProgram = oldNav;
  }
});

test('Dock 混点：先内置后小程序，小程序被短闸门丢弃（只响应第一个）', function () {
  const effects = [];
  const oldNav = global.wx.navigateToMiniProgram;
  const oldNavTimer = global.wx.navigateTo;
  global.wx.navigateToMiniProgram = function (o) { effects.push('miniapp'); if (o.success) o.success({}); };
  global.wx.navigateTo = function (o) { effects.push('minimalist_timer'); if (o.success) o.success({}); };
  try {
    // 先设置（短闸门）后小程序
    const p1 = makeGatePage();
    p1.openThemePanel = function () { effects.push('settings'); };
    const mini = { id: 'm', kind: 'miniapp', name: '程', link: '#小程序://m/x' };
    const settings = { id: 'settings', kind: 'system', name: '设置', system: true };
    const timer = { id: 'minimalist_timer', kind: 'system', name: '定时', system: true };
    const a1 = iconAction.activate(p1, settings, { container: 'dock' });
    const a2 = iconAction.activate(p1, mini, { container: 'dock' });
    assert.strictEqual(a1.action, 'system', '设置先点应打开');
    assert.strictEqual(a2.action, 'busy', '设置后点小程序应被短闸门丢弃');
    assert.deepStrictEqual(effects, ['settings'], '只弹设置面板，不外跳');
    assert.strictEqual(p1._isJumping(), true, '短闸门置位后应处于 busy');

    // 先定时（短闸门）后小程序
    effects.length = 0;
    const p2 = makeGatePage();
    const b1 = iconAction.activate(p2, timer, { container: 'dock' });
    const b2 = iconAction.activate(p2, mini, { container: 'dock' });
    assert.strictEqual(b1.action, 'system', '定时先点应打开');
    assert.strictEqual(b2.action, 'busy', '定时后点小程序应被短闸门丢弃');
    assert.deepStrictEqual(effects, ['minimalist_timer'], '只进定时器，不外跳');
  } finally {
    global.wx.navigateToMiniProgram = oldNav;
    global.wx.navigateTo = oldNavTimer;
  }
});

test('短闸门：到期自动解锁，且 owner 比对防止误解除后续长闸门', function () {
  const jumpGate = require('../src/services/jump-gate.js');
  const oldST = global.setTimeout;
  let captured = null;
  global.setTimeout = function (fn, ms) { captured = { fn: fn, ms: ms }; return 1; };
  try {
    const p = makeGatePage();
    // 短闸门置位 → 捕获到期回调，确认延迟是 gateMs
    jumpGate.beginShort(p, 600);
    assert.strictEqual(p._isJumping(), true, '短闸门应立即上锁');
    assert.ok(captured && captured.ms === 600, '延迟应为传入的 gateMs');

    // 期间被另一次置位（模拟用户随后点了外跳）：时间戳变了
    const firstToken = p._jumpAt;
    p._jumpAt = firstToken + 1;
    captured.fn(); // 旧短闸门到期
    assert.strictEqual(p._isJumping(), true, 'owner 不符时不得误解除后续闸门');

    // 正常到期：owner 一致才解锁
    jumpGate.beginShort(p, 600);
    captured.fn();
    assert.strictEqual(p._isJumping(), false, 'owner 一致时到期应自动解锁');
  } finally {
    global.setTimeout = oldST;
  }
});

// ---------- 编辑态 Dock 连点修复（编辑态 settings 分支不得绕过闸门）----------
// 根因：icon-action 的编辑态 editBehavior==='settings' 分支过去在闸门检查前直接 return，
// miniapp/article 点击不检查 busy 也不置闸门，与 system（走闸门）混点时第二次照样生效。
// 修复：闸门检查前移到所有 return 之前；编辑态 settings 用短闸门（本地面板，600ms 自动解锁）。
test('编辑态 Dock 连点：内置 + 小程序两个顺序都只响应第一个（不双弹）', function () {
  const effects = [];
  const oldNav = global.wx.navigateToMiniProgram;
  global.wx.navigateToMiniProgram = function (o) { effects.push('miniapp'); if (o.success) o.success({}); };
  const oldST = global.setTimeout;
  // 拦截短闸门定时器，避免测试进程挂起；到期回调按需手动触发
  const timers = [];
  global.setTimeout = function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; };
  try {
    const mini = { id: 'm', kind: 'miniapp', name: '程', link: '#小程序://m/x' };
    const settings = { id: 'settings', kind: 'system', name: '设置', system: true };

    function mkEditPage() {
      const p = makeGatePage();
      p.data = { editing: true };
      p.openSetting = function () { effects.push('openSetting'); };
      p.openThemePanel = function () { effects.push('openThemePanel'); };
      return p;
    }

    // 顺序一：先内置（system 短闸门）后小程序 → 小程序被拦
    const p1 = mkEditPage();
    const a1 = iconAction.activate(p1, settings, { container: 'dock', editing: true });
    const a2 = iconAction.activate(p1, mini, { container: 'dock', editing: true });
    assert.strictEqual(a1.action, 'system', '编辑态设置先点应打开');
    assert.strictEqual(a2.action, 'busy', '编辑态设置后点小程序应被闸门丢弃');
    assert.deepStrictEqual(effects, ['openThemePanel'], '只弹主题面板，不开图标设置面板');

    // 顺序二：先小程序（编辑态 settings 短闸门）后内置 → 内置被拦
    effects.length = 0;
    const p2 = mkEditPage();
    const b1 = iconAction.activate(p2, mini, { container: 'dock', editing: true });
    const b2 = iconAction.activate(p2, settings, { container: 'dock', editing: true });
    assert.strictEqual(b1.action, 'settings', '编辑态小程序先点应打开图标设置面板');
    assert.strictEqual(b2.action, 'busy', '编辑态小程序后点设置应被闸门丢弃');
    assert.deepStrictEqual(effects, ['openSetting'], '只开图标设置面板，不弹主题面板');

    // 编辑态 settings 上的是 600ms 短闸门：到期后应能正常编辑下一个（不永久锁死）
    assert.ok(timers.some(function (t) { return t.ms === 600; }), '编辑态 settings 应上 600ms 短闸门');
    timers.forEach(function (t) { t.fn(); });
    assert.strictEqual(p2._isJumping(), false, '短闸门到期后应解锁，正常编辑下一个图标不受影响');
    const b3 = iconAction.activate(p2, settings, { container: 'dock', editing: true });
    assert.strictEqual(b3.action, 'system', '到期后应能再次正常激活');
  } finally {
    global.wx.navigateToMiniProgram = oldNav;
    global.setTimeout = oldST;
  }
});

// ---------- 阶段 4：未知类型显式化（三类数据源）----------
test('阶段4：显式未注册 kind 判 unknown；老数据/导入/出厂三类来源不受影响', function () {
  const manifest = require('../src/model/manifest.js');

  // 1. 老数据（无 kind 字段）：按扁平字段推断，兜底 miniapp —— 红线不变
  const legacy = [
    { id: 'l1', type: 'app', link: '#小程序://x' },
    { id: 'l2', type: 'app', system: true },
    { id: 'l3', type: 'folder', children: [] }
  ];
  assert.strictEqual(appItem.detectKind(legacy[0]), 'miniapp');
  assert.strictEqual(appItem.detectKind(legacy[1]), 'system');
  assert.strictEqual(appItem.detectKind(legacy[2]), 'folder');
  // 老数据经过 fromLegacy → sync 往返仍无损（不把无 kind 数据改写成 unknown）
  legacy.forEach(function (raw) {
    const original = JSON.parse(JSON.stringify(raw));
    const out = appItem.toLegacy(appItem.sync(appItem.fromLegacy(raw)));
    assert.deepStrictEqual(out, original, '老数据 ' + raw.id + ' 往返不应被阶段4改写');
  });

  // 2. 导入数据（带显式 kind）：已注册原样用，未注册显式 unknown（不再静默 miniapp 外跳）
  assert.strictEqual(appItem.detectKind({ id: 'i1', kind: 'miniapp', link: '#小程序://x' }), 'miniapp');
  assert.strictEqual(appItem.detectKind({ id: 'i2', kind: 'article', url: 'https://mp.weixin.qq.com/s/x' }), 'article');
  assert.strictEqual(appItem.detectKind({ id: 'i3', kind: 'official', link: '#小程序://x' }), 'unknown',
    '导入数据里显式未注册 kind 必须显式化，不得静默当小程序');
  // 显式未注册 kind 校验应被拒绝，不白屏
  assert.strictEqual(appItem.validate({ id: 'i3', kind: 'official', name: 'X' }).ok, false,
    '显式未注册 kind 不得通过校验');

  // 3. 出厂配置：合法四种 kind 原样识别，widget 等非法 kind 仍被 manifest 拒绝
  const m = manifest.load();
  assert.strictEqual(m.ok, true, '出厂配置应合法');
  m.config.icons.forEach(function (it) {
    assert.strictEqual(appItem.detectKind(it), it.kind, '出厂图标 ' + it.id + ' 的 kind 应被原样识别');
  });
  assert.strictEqual(manifest.validate({
    desktops: [{ id: 1, name: 'D' }],
    icons: [{ id: 'w', kind: 'widget', name: 'W', desktop: 1 }]
  }).ok, false, 'widget 仍不得写入出厂配置');
});

// ---------- 阶段 3：入口合并 + 容器精确化 ----------
test('阶段3：_activateItem 合并两入口差异，container 按来源精确化，长按标记透传', function () {
  const oldPage = global.Page;
  const oldGetApp = global.getApp;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  global.getApp = function () { return { globalData: {} }; };
  const ip = require.resolve('../src/pages/index/index.js');
  delete require.cache[ip];
  try {
    require(ip);
  } finally {
    global.Page = oldPage;
    global.getApp = oldGetApp;
  }
  assert.ok(cfg && typeof cfg._activateItem === 'function', '应有统一激活入口');
  assert.ok(typeof cfg._handleItemTap === 'function' && typeof cfg._handleFolderItemTap === 'function',
    '两入口应保留为薄封装');

  const app = { id: 'a', kind: 'miniapp', name: 'A', link: '#小程序://x' };
  function mkPage(extra) {
    return Object.assign({}, cfg, {
      data: Object.assign({}, cfg.data, {
        dragging: false, editing: false, folderEditing: false,
        searchOpen: false, dockApps: [], pages: []
      }, extra || {}),
      setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); }
    });
  }

  let captured = null;
  const oldActivate = iconAction.activate;
  iconAction.activate = function (page, item, ctx) { captured = ctx; return { action: 'x' }; };
  try {
    // 桌面 onItemTap → desktop
    const desk = mkPage({ pages: [{ id: 'p', name: 'D', items: [app] }] });
    desk.onItemTap({ currentTarget: { dataset: { id: 'a' } } });
    assert.strictEqual(captured.container, 'desktop', '桌面点击应传 desktop');
    assert.strictEqual(captured.editing, false);

    // 搜索 onItemTap（searchOpen）→ search
    gesture.resetGestureGuard(desk);
    desk.data.searchOpen = true;
    desk.onItemTap({ currentTarget: { dataset: { id: 'a' } } });
    assert.strictEqual(captured.container, 'search', '搜索点击应传 search');

    // Dock onDockTap → dock
    const dock = mkPage({ dockApps: [app] });
    dock.onDockTap({ currentTarget: { dataset: { id: 'a' } } });
    assert.strictEqual(captured.container, 'dock', 'Dock 点击应传 dock');

    // 文件夹薄封装 → folder + folderEditing
    const folder = mkPage({ folder: { id: 'f', children: [app] }, folderEditing: true });
    folder._handleFolderItemTap('a');
    assert.strictEqual(captured.container, 'folder', '文件夹内点击应传 folder');
    assert.strictEqual(captured.editing, true, '文件夹内 editing 应取 folderEditing');

    // 长按标记的守卫在入口层生效，不进管线
    const lp = mkPage({ pages: [{ id: 'p', name: 'D', items: [app] }] });
    lp._itemDidLongPress = true;
    captured = null;
    lp._handleItemTap('a');
    assert.strictEqual(captured, null, '长按松手补发的 tap 应被入口吞掉');

    // longPressed 作为 ctx 显式透传（守卫通过后）
    const lp2 = mkPage({ pages: [{ id: 'p', name: 'D', items: [app] }] });
    lp2._activateItem('a', 'desktop', false);
    assert.strictEqual(captured.longPressed, false, 'longPressed 应透传给管线');
  } finally {
    iconAction.activate = oldActivate;
  }
});

// ---------- 阶段 5：manifest 注册表化（等价重构）----------
test('阶段5：manifest 零 kind 硬编码，规则全部来自 item-kinds 的 manifestRule', function () {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '../src/model/manifest.js'), 'utf8');
  // 通用层不得再出现 kind 白名单或 kind 分支（systemPolicyOf 的 kind==='system' 是系统策略，非校验分支）
  assert.strictEqual(src.indexOf('ALLOWED_KINDS'), -1, 'manifest 不应再有 ALLOWED_KINDS');
  assert.strictEqual(src.indexOf("it.kind === 'miniapp'"), -1, 'manifest 不应再硬编码 miniapp 分支');
  assert.strictEqual(src.indexOf("it.kind === 'article'"), -1, 'manifest 不应再硬编码 article 分支');
  assert.strictEqual(src.indexOf("it.kind === 'folder'"), -1, 'manifest 不应再硬编码 folder 分支');
  assert.ok(src.indexOf('manifestRule') > -1, 'manifest 应改读 manifestRule');

  const kinds = require('../src/registry/item-kinds.js');
  ['miniapp', 'article', 'folder', 'system'].forEach(function (k) {
    assert.strictEqual(kinds.get(k).manifestRule.allow, true, k + ' 应允许写入出厂配置');
  });
  ['widget', 'unknown'].forEach(function (k) {
    assert.strictEqual(kinds.get(k).manifestRule.allow, false, k + ' 不应写入出厂配置');
  });
  assert.strictEqual(kinds.get('folder').manifestRule.inFolder, true, '文件夹允许嵌套，防回归');
  assert.strictEqual(kinds.get('system').manifestRule.inFolder, false, '系统功能不得入文件夹');
});

test('阶段5：注册表驱动——新增一个 kind 只改 item-kinds 即可被 manifest 接受', function () {
  const kinds = require('../src/registry/item-kinds.js');
  const m = require('../src/model/manifest.js');
  const fakeKind = 'probe_kind_s5';
  const fakeHandler = {
    id: fakeKind,
    manifestRule: {
      allow: true,
      inFolder: true,
      hidden: false,
      hiddenError: function (index) { return 'icons[' + index + '] 探针不支持 visible:false'; },
      normalize: function (it, h) {
        const invisible = h.requireVisible();
        if (invisible) return invisible;
        return { url: it.url, glyph: '探', from: '#000000', to: '#FFFFFF' };
      }
    }
  };
  kinds.HANDLERS[fakeKind] = fakeHandler;
  try {
    const cfg = {
      desktops: [{ id: 1, name: 'D' }],
      icons: [{ id: 'p', kind: fakeKind, name: '探针', desktop: 1, url: 'https://example.com' }]
    };
    const r = m.validate(cfg);
    assert.strictEqual(r.ok, true, r.error || '新 kind 应在 manifest 零改动下被接受');
    assert.strictEqual(r.config.icons[0].glyph, '探');
    assert.strictEqual(r.config.icons[0].kind, fakeKind);
    // 注册表里撤销后，同样配置立刻被拒（证明合法性确实来自注册表）
    delete kinds.HANDLERS[fakeKind];
    const r2 = m.validate(JSON.parse(JSON.stringify(cfg)));
    assert.strictEqual(r2.ok, false, '撤销注册后应恢复拒绝');
    assert.strictEqual(r2.error, 'icons[0].kind 仅支持 miniapp / system / article / folder');
  } finally {
    delete kinds.HANDLERS[fakeKind];
  }
});

test('阶段5：错误文案逐字不变（与重构前基线一致）', function () {
  const m = require('../src/model/manifest.js');
  function base() {
    return { desktops: [{ id: 1, name: 'D' }], icons: [{ id: 'a', kind: 'miniapp', name: 'A', desktop: 1, link: '#小程序://x' }] };
  }
  function errOf(mutate) { const c = base(); mutate(c); return m.validate(c).error; }
  function hidden(kind, extra) {
    return function (c) {
      c.icons[0].kind = kind; delete c.icons[0].desktop; c.icons[0].visible = false;
      Object.assign(c.icons[0], extra || {});
    };
  }
  assert.strictEqual(errOf(function (c) { c.icons[0].kind = 'widget'; }),
    'icons[0].kind 仅支持 miniapp / system / article / folder');
  assert.strictEqual(errOf(function (c) { delete c.icons[0].link; }),
    'icons[0] 小程序图标必须有 link');
  assert.strictEqual(errOf(hidden('miniapp', { link: '#小程序://x' })),
    'icons[0] 小程序图标不支持 visible:false（不发布请直接删掉该行）');
  assert.strictEqual(errOf(function (c) { c.icons[0].kind = 'article'; }),
    'icons[0] 文章图标必须有 url');
  assert.strictEqual(errOf(hidden('article', { url: 'https://mp.weixin.qq.com/s/x' })),
    'icons[0] 文章图标不支持 visible:false（不发布请直接删掉该行）');
  assert.strictEqual(errOf(hidden('folder', { children: [] })),
    'icons[0] 文件夹不支持 visible:false');
  assert.strictEqual(errOf(function (c) {
    c.icons[0].kind = 'folder';
    c.icons[0].children = [{ id: 's', kind: 'system', name: 'S' }];
  }), 'icons[0.children[0]] 系统功能不能放在文件夹内');
  assert.strictEqual(errOf(function (c) { c.icons[0].kind = 'system'; }),
    'icons[0] 系统功能 a 未在代码中注册，不能凭空新增');
  assert.strictEqual(errOf(hidden('system', { id: 'settings' })),
    'settings 不允许隐藏（设置面板唯一入口）');
});

test('阶段5：归一化结果与签名固定（方案 A 出厂 4 图标基线签名 m1gbmb4）', function () {
  const m = require('../src/model/manifest.js');
  const loaded = m.load();
  assert.strictEqual(loaded.ok, true, loaded.error || '');
  // 出厂配置 id 全部改 GUID 字面量（2026-12-05）签名 m902tls→my5wgt4；
  // 内置 timer 改名 minimalist_timer 后 mtg16s3（2026-12-05）；
  // 2026-12-06 提审版清空 12 个第三方小程序 + 5 篇文章、只留桌面1，签名 mydyn68；
  // 2026-12-08 出厂默认改为只留 settings（内置功能全由云端目录决定），签名 m8meky7；
  // 2026-12-10 方案 A：出厂补全极简定时/调色板/证件照 3 个系统功能（4 图标），签名 m1gbmb4。
  assert.strictEqual(loaded.signature, 'm1gbmb4', '签名应逐字保持当前出厂基线值');
  assert.strictEqual(m.signatureOf(loaded.config), loaded.signature);

  // 文件夹嵌套仍合法（folder.inFolder=true 的防回归探针）
  const nested = {
    desktops: [{ id: 1, name: 'D' }],
    icons: [{
      id: 'f1', kind: 'folder', name: 'F1', desktop: 1,
      children: [{
        id: 'f2', kind: 'folder', name: 'F2',
        children: [{ id: 'kid', kind: 'miniapp', name: 'Kid', link: '#小程序://kid' }]
      }]
    }]
  };
  const r = m.validate(nested);
  assert.strictEqual(r.ok, true, r.error || '文件夹嵌套应保持合法');
  assert.strictEqual(r.config.icons[0].children[0].children[0].placement.type, 'child');
  assert.strictEqual(r.config.icons[0].children[0].children[0].placement.parentId, 'f2');
});

// ---------- 新增功能：程序坞应用名称显隐 ----------
test('Dock 名称开关：默认不显示，旧数据与缺省都规范化为 false', function () {
  global.wx = createWxMock();
  const saved = storage.saveState({
    pages: [], dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  });
  assert.strictEqual(saved.settings.dockShowName, false, 'saveState 应补默认 false');
  const loaded = storage.loadState();
  assert.strictEqual(loaded.settings.dockShowName, false, 'loadState 缺省应为 false');
});

test('Dock 名称开关：开启状态 saveState → loadState 往返保留', function () {
  global.wx = createWxMock();
  storage.saveState({
    pages: [], dock: [], recent: [], settings: { theme: 'dark', dockShowName: true }, features: {}
  });
  const loaded = storage.loadState();
  assert.strictEqual(loaded.settings.dockShowName, true, '开启状态应往返保留');
});

test('Dock 名称开关：备份/恢复后保持已开启', function () {
  global.wx = createWxMock();
  const saved = storage.saveState({
    pages: [], dock: [], recent: [], settings: { theme: 'dark', dockShowName: true }, features: {}
  });
  const r = storage.importState(storage.exportState(saved), null);
  assert.strictEqual(r.ok, true, r.error || '恢复应成功');
  assert.strictEqual(r.state.settings.dockShowName, true, '恢复后应保持开启');
});

test('Dock 名称开关：WXML 条件渲染与 WXSS 高度自适应就位', function () {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const wxml = fs.readFileSync(path.join(root, 'src/pages/index/index.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(root, 'src/pages/index/index.wxss'), 'utf8');
  assert.strictEqual((wxml.match(/wx:if="{{dockShowName}}" class="dock-name"/g) || []).length, 2, 'Dock 两处名称都应条件渲染');
  assert.ok(wxml.indexOf('catchtap="toggleDockName"') > -1, '设置面板应有开关入口');
  const dockRow = wxml.slice(wxml.indexOf('程序坞：'), wxml.indexOf('备份恢复：'));
  assert.ok(dockRow.indexOf('class="setting-chip {{dockShowName ? \'setting-chip-active\' : \'\'}}"') > -1,
    '程序坞开关改用主题设置 chip');
  assert.ok(dockRow.indexOf('>✓</text>') > -1 && dockRow.indexOf('显示应用名称') > -1,
    '选中打勾与文案保留');
  assert.strictEqual(wxss.indexOf('.setting-checkbox'), -1, '旧方形 checkbox 样式已移除');
  assert.ok(/\.dock\s*\{[^}]*height:\s*auto/.test(wxss), 'Dock 高度应自适应');
});

// ---------- 粘贴链接自动提取名称 ----------
console.log('\n[粘贴链接自动提取名称]');
{
  const linkName = require('../src/utils/link-name.js');
  const fs = require('fs');
  const path = require('path');
  const root = '/Users/Richard/Projects/miniprogram-manager';

  test('小程序短链 #小程序://名称/xxx 提取名称', function () {
    assert.strictEqual(linkName.extractName('#小程序://腾讯文档/d9H9xhdlPgkYuVD'), '腾讯文档');
    assert.strictEqual(linkName.extractName('小程序://网易云音乐听歌/OmQUwB4mHH166eH'), '网易云音乐听歌');
  });

  test('无尾部路径/带参数的小程序链接也能提取', function () {
    assert.strictEqual(linkName.extractName('#小程序://跑步记录助手'), '跑步记录助手');
    assert.strictEqual(linkName.extractName('#小程序://智惠充电/lqyuuoqaEpss9tH?x=1'), '智惠充电');
  });

  test('URL 编码的名称会解码', function () {
    assert.strictEqual(linkName.extractName('#小程序://%E8%85%BE%E8%AE%AF%E6%96%87%E6%A1%A3/abc'), '腾讯文档');
  });

  test('文章短链、纯 appid、空串不提取（返回空）', function () {
    assert.strictEqual(linkName.extractName('https://mp.weixin.qq.com/s/_kKrIOTVTgrV6TT8Mf8MiQ'), '');
    assert.strictEqual(linkName.extractName('wx32431e4d2e38cc7b'), '');
    assert.strictEqual(linkName.extractName(''), '');
    assert.strictEqual(linkName.extractName(null), '');
    assert.strictEqual(linkName.extractName('   '), '');
  });

  test('带 name/title 查询参数的链接提取参数值', function () {
    assert.strictEqual(linkName.extractName('https://mp.weixin.qq.com/s/abc?title=%E9%92%A2%E7%90%B4'), '钢琴');
  });

  test('不完整的 % 转义不会抛错', function () {
    assert.strictEqual(linkName.extractName('#小程序://abc%/def'), 'abc%');
  });

  test('pasteAppid 仅在名称为空时填入提取的名称，不清空已有名称', function () {
    const pageSrc = fs.readFileSync(path.join(root, 'src/pages/index/index.js'), 'utf8');
    assert.ok(/linkName\.extractName\(text\)/.test(pageSrc), '粘贴逻辑应调用提取函数');
    assert.ok(/const current = that\.data\.setting && that\.data\.setting\.name/.test(pageSrc), '应读取当前名称判断是否为空');
    assert.ok(/extracted && !\(current && String\(current\)\.trim\(\)\)/.test(pageSrc), '仅名称为空时填入');
    assert.ok(!/patch\['setting\.name'\] = extracted;\s*\n\s*patch\.settingNameError = false; \/\/ 名称被自动替换/.test(pageSrc), '不应再无条件覆盖');
  });

  test('WXML 中小程序链接与文章链接都位于名称块之前', function () {
    const wxml = fs.readFileSync(path.join(root, 'src/pages/index/index.wxml'), 'utf8');
    const miniIdx = wxml.indexOf('<view class="setting-label">小程序链接</view>');
    const articleIdx = wxml.indexOf('<view class="setting-label">{{item.label}}</view>');
    const nameIdx = wxml.indexOf('<view class="setting-label">名称</view>');
    assert.ok(miniIdx > -1 && articleIdx > -1 && nameIdx > -1, '三处标签都应存在');
    assert.ok(miniIdx < nameIdx, '小程序链接应在名称之前');
    assert.ok(articleIdx < nameIdx, '文章链接应在名称之前');
  });
}

// ---------- 技术债清理：GUID 生成器 ----------
{
  const idUtil = require('../src/utils/id.js');
  test('makeItemId 前缀正确且三段式结构（app_/folder_）', function () {
    const a = idUtil.makeItemId('app');
    const f = idUtil.makeItemId('folder');
    assert.ok(/^app_[0-9a-z]+_[0-9a-z]+_[0-9a-z]+$/.test(a), 'app id 格式: ' + a);
    assert.ok(/^folder_[0-9a-z]+_[0-9a-z]+_[0-9a-z]+$/.test(f), 'folder id 格式: ' + f);
  });
  test('makeItemId 连续 200 次无重复（含同毫秒）', function () {
    const seen = {};
    for (let i = 0; i < 200; i++) {
      const v = idUtil.makeItemId('app');
      assert.ok(!seen[v], '重复 id: ' + v);
      seen[v] = true;
    }
  });
  test('makeItemId 缺省前缀为 app_', function () {
    assert.ok(/^app_/.test(idUtil.makeItemId()), '缺省应为 app_ 前缀');
  });
}

// ---------- 阶段 1：微信文件导入 · 纯函数层 ----------
{
  const li = require('../src/services/layout-import.js');
  const idUtil = require('../src/utils/id.js');
  const placeholderCleanup = require('../src/services/placeholder-cleanup.js');

  const IMPORT_IDS = {
    settings: 'sys_7f34f3ac-53f1-495b-a9ee-551ccfef9758',
    minimalist_timer: 'sys_993fd31a-cbf4-42b0-8fc5-e9305e6ad34b'
  };
  let n = 0;
  function item(name, link, extra) {
    n++;
    return Object.assign({
      id: 'x' + n, kind: 'miniapp', name: name, link: link, icon: '', type: 'app', demo: false
    }, extra || {});
  }
  function folder(name, children) {
    n++;
    return { id: 'f' + n, kind: 'folder', type: 'folder', name: name, children: children || [] };
  }
  function stateOf(pages, dock, extra) {
    return Object.assign({
      version: 4, pages: pages || [], dock: dock || [], recent: [],
      settings: { theme: 'dark' }, features: {}
    }, extra || {});
  }

  // === 内置 importId 固化值逐字断言 ===
  test('阶段1：内置功能 importId 出厂固化值逐字固定，注册表与图标对象都带', function () {
    assert.strictEqual(systemFeatures.get('settings').importId, IMPORT_IDS.settings);
    assert.strictEqual(systemFeatures.get('minimalist_timer').importId, IMPORT_IDS.minimalist_timer);
    ['settings', 'minimalist_timer'].forEach(function (id) {
      const def = systemFeatures.get(id);
      const made = appItem.sync(appItem.fromLegacy(systemFeatures.makeItem(def)));
      assert.strictEqual(made.importId, IMPORT_IDS[id], id + ' 的图标对象应带固化 importId');
    });
    assert.strictEqual(manifest.load().signature, 'm1gbmb4', '方案 A 出厂 4 图标基线签名');
  });

  test('阶段1：importKey 注册表——6 个 handler 全声明，各类型键规则正确', function () {
    kinds.all().forEach(function (h) {
      assert.strictEqual(typeof h.importKey, 'function', h.id + ' 必须声明 importKey');
    });
    assert.strictEqual(li.keyOf(item('A', '  LINK_A  ')), 'miniapp:LINK_A', '小程序按 link trim');
    assert.strictEqual(li.keyOf(item('A', '', { data: { link: 'DL' } })), 'miniapp:DL', '小程序 data.link 兜底');
    assert.strictEqual(li.keyOf({ id: 'a', kind: 'article', name: '文', url: '  U  ' }), 'article:U');
    assert.strictEqual(li.keyOf({ id: 'a', kind: 'article', name: '文', data: { url: 'DU' } }), 'article:DU');
    assert.strictEqual(li.keyOf({ id: 'settings', kind: 'system', name: '设置' }), 'system:' + IMPORT_IDS.settings,
      '系统按固化 importId，不用本机 id');
    assert.strictEqual(li.keyOf({ id: 'whatever', kind: 'system', name: 'X', importId: 'sys_X' }), 'system:sys_X');
    assert.strictEqual(li.keyOf(folder('X')), null, '文件夹不参与判重');
    assert.strictEqual(li.keyOf({ id: 'w', kind: 'widget' }), null, 'widget 跳过');
    assert.strictEqual(li.keyOf({ id: 'u', kind: 'unknown' }), null, 'unknown 跳过');
  });

  // === buildKeySet ===
  test('阶段1：buildKeySet 全量扫描桌面/文件夹递归/Dock，文件夹不进集合', function () {
    const s = stateOf(
      [pageModel.create([
        item('A', 'LA'),
        folder('FX', [item('C', 'LC'), folder('FY', [item('D', 'LD')])])
      ], { name: '桌面1' })],
      [item('A', 'LA'), item('B', 'LB')]
    );
    const keys = li.buildKeySet(s);
    assert.deepStrictEqual(keys, {
      'miniapp:LA': true, 'miniapp:LC': true, 'miniapp:LD': true, 'miniapp:LB': true
    });
  });

  // === 图标驱动增量 ===
  test('阶段1：增量——命中跳过（含不同 id 同链）、未命中追加到对应桌面末尾', function () {
    const cur = stateOf([pageModel.create([
      item('A', 'LA'), item('OLD', 'LOLD')
    ], { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create([
      item('A2', 'LA'), item('B', 'LB')
    ], { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.added.length, 1, '只追加 1 个新链接');
    assert.strictEqual(itemsOf(r.state.pages[0])[2].name, 'B', '追加到末尾');
    assert.strictEqual(itemsOf(r.state.pages[0])[0].name, 'A', '本机原图标不动');
    assert.ok(r.skipped.some(function (x) { return x.name === 'A2'; }), '同链不同 id 命中跳过');
  });

  test('阶段1：增量——桌面按名称对应，本机无该名则新建（key/name 取导入文件），Dock 来源进第一个桌面', function () {
    const cur = stateOf([pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' })]);
    const inc = stateOf([
      pageModel.create([item('B', 'LB')], { key: 1, name: '桌面1' }),
      pageModel.create([item('C', 'LC')], { key: 2, name: '工作' })
    ], [item('DB', 'LDB')]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.state.pages.length, 2, '新建桌面2');
    assert.strictEqual(r.state.pages[1].key, 2, 'key 取导入文件');
    assert.strictEqual(r.state.pages[1].name, '工作', 'name 取导入文件');
    assert.strictEqual(itemsOf(r.state.pages[1])[0].name, 'C');
    assert.strictEqual(itemsOf(r.state.pages[0])[1].name, 'B', '导入桌面1的B进桌面1');
    assert.strictEqual(itemsOf(r.state.pages[0])[2].name, 'DB', 'Dock 来源进桌面1末尾');
  });

  test('阶段1：增量——缺中间桌面时逐页按自身序号取 name/key，不复用末页信息', function () {
    const cur = stateOf([pageModel.create([], { key: 1, name: '桌面1' })]);
    const inc = stateOf([
      pageModel.create([], { key: 1, name: '桌面1' }),
      pageModel.create([item('B', 'LB')], { key: 2, name: '桌面2' }),
      pageModel.create([item('C', 'LC')], { key: 3, name: '桌面3' })
    ]);
    const r = li.mergeIncremental(cur, inc);
    assert.deepStrictEqual(r.state.pages.map(function (p) { return p.name; }), ['桌面1', '桌面2', '桌面3']);
    assert.deepStrictEqual(r.state.pages.map(function (p) { return p.key; }), [1, 2, 3]);
    assert.strictEqual(itemsOf(r.state.pages[1])[0].name, 'B');
    assert.strictEqual(itemsOf(r.state.pages[2])[0].name, 'C');
  });

  // === 文件夹落位 ===
  test('阶段1：增量——同名文件夹命中追加 children，本机原有 children 不动；嵌套递归新建', function () {
    const cur = stateOf([pageModel.create([
      folder('FX', [item('OLD', 'LOLD')])
    ], { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create([
      folder('FX', [
        item('NEW', 'LNEW'),
        folder('FY', [item('DEEP', 'LDEEP')])
      ])
    ], { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    const fx = itemsOf(r.state.pages[0]).filter(function (x) { return x.name === 'FX'; })[0];
    assert.strictEqual(fx.children.length, 3, 'FX 追加 NEW 与嵌套文件夹 FY 后共 3 个');
    assert.strictEqual(fx.children[0].name, 'OLD', '原有 children 不动');
    assert.strictEqual(fx.children[1].name, 'NEW');
    const fy = fx.children.filter(function (x) { return x.name === 'FY'; })[0];
    assert.ok(fy && fy.children[0].name === 'DEEP', '嵌套文件夹递归新建');
  });

  test('阶段1：增量——图标全命中时不新建任何文件夹（幂等来源）', function () {
    const cur = stateOf([pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create([
      item('A2', 'LA'), folder('GHOST', [item('A3', 'LA')])
    ], { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.added.length, 0);
    assert.strictEqual(r.createdFolders.length, 0, '不该为全命中的图标创建文件夹');
    assert.strictEqual(itemsOf(r.state.pages[0]).length, 1);
  });

  test('阶段1：连续两次导入同一文件——第二次全跳过、不建文件夹、不改名', function () {
    const cur = stateOf([pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create([
      item('B', 'LB'), folder('FX', [item('C', 'LC')])
    ], { key: 1, name: '桌面1' })]);
    const r1 = li.mergeIncremental(cur, inc);
    const before = JSON.stringify(r1.state.pages.map(function (p) { return p.name + ':' + p.items.map(function (x) { return x.name; }); }));
    const r2 = li.mergeIncremental(r1.state, inc);
    assert.strictEqual(r2.added.length, 0, '二次 added 为 0');
    assert.strictEqual(r2.createdFolders.length, 0, '二次不建文件夹');
    assert.strictEqual(r2.renamed.length, 0, '二次不改名');
    assert.strictEqual(JSON.stringify(r2.state.pages.map(function (p) { return p.name + ':' + p.items.map(function (x) { return x.name; }); })), before,
      '二次导入后布局逐字不变');
  });

  // === 重名方案 A ===
  test('阶段1：重名方案A——同名不同链图标追加改名「（导入）」，占用递增，名称不参与判重', function () {
    const cur = stateOf([pageModel.create([
      item('A', 'LA'), item('A（导入）', 'LX')
    ], { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create([item('A', 'LNEW')], { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    const added = r.added[0];
    assert.strictEqual(added.name, 'A（导入2）', '占用递增');
    assert.ok(r.renamed.some(function (x) { return x.type === 'item' && x.to === 'A（导入2）'; }));
    assert.strictEqual(itemsOf(r.state.pages[0])[0].name, 'A', '本机原图标不改');
  });

  test('阶段1：重名方案A——桌面重名新建改名，文件夹跨桌面重名新建「（导入）」', function () {
    const cur = stateOf([
      pageModel.create([folder('FX', [item('OLD', 'LOLD')])], { key: 1, name: '桌面1' })
    ]);
    const inc = stateOf([
      pageModel.create([], { key: 1, name: '桌面1' }),
      pageModel.create([folder('FX', [item('NEW', 'LNEW')])], { key: 2, name: '桌面1' })
    ]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.state.pages[1].name, '桌面1（导入）', '桌面重名加后缀');
    assert.ok(r.renamed.some(function (x) { return x.type === 'page' && x.to === '桌面1（导入）'; }));
    assert.strictEqual(itemsOf(r.state.pages[0])[0].name, 'FX', '本机原文件夹不改');
    assert.strictEqual(itemsOf(r.state.pages[1])[0].name, 'FX（导入）', '跨桌面同名文件夹加后缀');
    assert.ok(r.renamed.some(function (x) { return x.type === 'folder' && x.to === 'FX（导入）'; }));
  });

  test('阶段1：widget / unknown 图标不追加；内置图标按 importId 判重命中跳过', function () {
    const cur = stateOf([pageModel.create([
      { id: 'settings', kind: 'system', name: '设置', system: true, type: 'app', importId: IMPORT_IDS.settings }
    ], { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create([
      { id: 'another', kind: 'system', name: '设置', system: true, type: 'app', importId: IMPORT_IDS.settings },
      { id: 'w', kind: 'widget', name: 'W', type: 'app' },
      { id: 'u', kind: 'unknown', name: 'U', type: 'app' }
    ], { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.added.length, 0, '内置命中 + widget/unknown 跳过 → 全不追加');
    assert.strictEqual(itemsOf(r.state.pages[0]).length, 1);
  });

  // === 解析提升链 ===
  test('阶段1：parseImportText 解析校验 + 出厂签名/清理标记提升，不落盘', function () {
    resetStore();
    const s = stateOf([pageModel.create([item('A', 'LA')], { name: '桌面1' })]);
    const parsed = li.parseImportText(storage.exportState(s));
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.state.features[manifest.FEATURE_KEY].signature, 'm1gbmb4');
    assert.strictEqual(parsed.state.features[placeholderCleanup.CLEANUP_KEY].done, true);
    assert.strictEqual(parsed.state.version, 4);
    assert.strictEqual(global.wx.getStorageSync(storage.STATE_KEY), '', '不落盘');
  });

  test('阶段1：parseImportText 非法 JSON / 缺字段 → ok:false 且不抛错', function () {
    assert.strictEqual(li.parseImportText('{bad').ok, false);
    assert.strictEqual(li.parseImportText('{}').ok, false);
    assert.strictEqual(li.parseImportText(JSON.stringify({ state: { pages: [] } })).ok, false);
  });

  // === 路径重映射 ===
  test('阶段1：remapIconPaths 生成新文件名保留扩展名、不覆盖原路径、state.icon 同步改写', function () {
    const old = 'wxfile://usr/icon_123.png';
    const s = stateOf([pageModel.create([
      item('IMG', 'LIMG', { icon: old }), folder('FX', [item('IMG2', 'LIMG2', { icon: old })])
    ], { name: '桌面1' })]);
    const r = li.remapIconPaths(s, { 'wxfile://usr/icon_123.png': 'BASE64DATA' });
    assert.strictEqual(r.writes.length, 1, '同路径只写一次');
    assert.strictEqual(r.writes[0].path.indexOf('wxfile://'), 0);
    assert.ok(/\.png$/.test(r.writes[0].path), '扩展名保留');
    assert.notStrictEqual(r.writes[0].path, old, '不覆盖原路径');
    assert.strictEqual(itemsOf(r.state.pages[0])[0].icon, r.writes[0].path, 'state.icon 改写');
    assert.strictEqual(itemsOf(r.state.pages[0])[1].children[0].icon, r.writes[0].path, '文件夹子项 icon 同步改写');
  });

  test('阶段1：remapIconPaths 无 customIcons 命中时 writes 为空、state 不变', function () {
    const s = stateOf([pageModel.create([item('A', 'LA', { icon: 'wxfile://usr/x.png' })], { name: '桌面1' })]);
    const r = li.remapIconPaths(s, {});
    assert.strictEqual(r.writes.length, 0);
    assert.strictEqual(itemsOf(r.state.pages[0])[0].icon, 'wxfile://usr/x.png');
  });

  // === 桌面按名称匹配 + 按导出顺序重排（2026-12-05 真机 bug 回归）===
  test('阶段1回归：本机删掉桌面2后导入——桌面2重建、图标不串到桌面3、顺序按导出', function () {
    const cur = stateOf([
      pageModel.create([item('本机A', 'LA')], { key: 1, name: '桌面1' }),
      pageModel.create([item('本机C', 'LC')], { key: 3, name: '桌面3' })
    ]);
    const inc = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' }),
      pageModel.create([item('B', 'LB')], { key: 2, name: '桌面2' }),
      pageModel.create([item('C', 'LC')], { key: 3, name: '桌面3' })
    ]);
    const r = li.mergeIncremental(cur, inc);
    assert.deepStrictEqual(r.state.pages.map(function (p) { return p.name; }), ['桌面1', '桌面2', '桌面3'],
      '桌面顺序严格按导出文件');
    assert.strictEqual(r.state.pages[1].key, 2, '重建的桌面2 取导出 key');
    assert.strictEqual(itemsOf(r.state.pages[1])[0].name, 'B', 'B 进重建的桌面2');
    assert.deepStrictEqual(itemsOf(r.state.pages[2]).map(function (i) { return i.name; }), ['本机C'],
      '桌面3 只有本机原图标，不再串入 B');
    const r2 = li.mergeIncremental(r.state, inc);
    assert.strictEqual(r2.added.length, 0, '二次导入幂等');
  });

  test('阶段1回归：完全按导出顺序——本机已有桌面会被重排（用户已知代价）', function () {
    const cur = stateOf([
      pageModel.create([item('C', 'LC')], { key: 3, name: '桌面3' }),
      pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' })
    ]);
    const inc = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' }),
      pageModel.create([item('C', 'LC')], { key: 3, name: '桌面3' })
    ]);
    const r = li.mergeIncremental(cur, inc);
    assert.deepStrictEqual(r.state.pages.map(function (p) { return p.name; }), ['桌面1', '桌面3']);
    assert.strictEqual(r.added.length, 0, '只是重排，不新增图标');
  });

  test('阶段1回归：桌面名不存在则新建——key 相同但名字不同不得误命中', function () {
    const cur = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' }),
      pageModel.create([item('X', 'LX')], { key: 2, name: '自定义' })
    ]);
    const inc = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' }),
      pageModel.create([item('Y', 'LY')], { key: 2, name: '桌面2' })
    ]);
    const r = li.mergeIncremental(cur, inc);
    const p2 = r.state.pages.filter(function (p) { return p.name === '桌面2'; })[0];
    assert.ok(p2, '桌面2 必须新建，不能复用 key=2 的「自定义」');
    assert.strictEqual(p2.key, undefined, 'key 冲突时不写 key，避免下次 sync 塞错桌面');
    assert.strictEqual(itemsOf(p2)[0].name, 'Y');
    assert.ok(r.state.pages.some(function (p) { return p.name === '自定义'; }), '本机原有桌面保留');
  });

  test('阶段1回归：空名桌面按 key 兜底，多个空名页不互相合并', function () {
    const cur = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '' }),
      pageModel.create([item('B', 'LB')], { key: 2, name: '' })
    ]);
    const inc = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '' }),
      pageModel.create([item('B', 'LB')], { key: 2, name: '' })
    ]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.state.pages.length, 2, '两个空名页各自独立');
    assert.deepStrictEqual(itemsOf(r.state.pages[0]).map(function (i) { return i.name; }), ['A']);
    assert.deepStrictEqual(itemsOf(r.state.pages[1]).map(function (i) { return i.name; }), ['B']);
  });

  test('阶段1回归：本机额外桌面保留并置后，不丢数据', function () {
    const cur = stateOf([
      pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' }),
      pageModel.create([item('Z', 'LZ')], { key: 9, name: '我的空间' })
    ]);
    const inc = stateOf([pageModel.create([item('A', 'LA')], { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    assert.deepStrictEqual(r.state.pages.map(function (p) { return p.name; }), ['桌面1', '我的空间']);
    assert.strictEqual(itemsOf(r.state.pages[1])[0].name, 'Z');
  });

  test('阶段1回归：桌面满 24 个图标时新建承接页，图标不丢失', function () {
    const full = [];
    for (let i = 0; i < 24; i++) full.push(item('P' + i, 'LP' + i));
    const cur = stateOf([pageModel.create(full, { key: 1, name: '桌面1' })]);
    const inc = stateOf([pageModel.create(full.concat([item('NEW', 'LNEW')]), { key: 1, name: '桌面1' })]);
    const r = li.mergeIncremental(cur, inc);
    assert.strictEqual(r.state.pages.length, 2, '满页后新建承接页');
    assert.strictEqual(itemsOf(r.state.pages[1])[0].name, 'NEW', '新图标进承接页');
    assert.strictEqual(itemsOf(r.state.pages[0]).length, 24, '原页 24 个不动');
  });
}

// ---------- 阶段 2：微信文件导入 · 流水线与 UI 接线 ----------
{
  const fs = require('fs');
  const backupFeature = require('../src/features/backup.js');
  const featureRegistry = require('../src/registry/features.js');

  // 临时替换 wx 方法，测试后还原（测试框架为同步，异步 API 用同步回调桩）
  function withWx(overrides, fn) {
    const saved = {};
    Object.keys(overrides).forEach(function (k) { saved[k] = global.wx[k]; global.wx[k] = overrides[k]; });
    try { fn(); } finally {
      Object.keys(saved).forEach(function (k) {
        if (saved[k] === undefined) delete global.wx[k]; else global.wx[k] = saved[k];
      });
    }
  }
  function mkPage() {
    return {
      _state: null,
      reloaded: 0,
      data: {},
      setData: function (o) { Object.assign(this.data, o); },
      reloadFromStorage: function () { this.reloaded++; }
    };
  }
  let n2 = 0;
  function it2(name, link, extra) {
    n2++;
    return Object.assign({ id: 'x' + n2, kind: 'miniapp', name: name, link: link, icon: '', type: 'app' }, extra || {});
  }
  function st2(pages, features) {
    return {
      version: 4, pages: pages || [], dock: [], recent: [], settings: { theme: 'dark' },
      features: features || {}
    };
  }
  const parsed = function (state, assets) {
    return { ok: true, state: state, customIcons: assets || {} };
  };

  // === 增量流水线：快照并入落盘 state、保留本机备份历史、只写新增图标图片 ===
  test('阶段2：applyImport 增量——快照并入落盘 state、保留本机备份历史、toast 汇总', function () {
    resetStore();
    const oldSnap = { id: 'old1', time: 111, label: '旧备份', text: 'OLDPAYLOAD' };
    const current = st2([pageModel.create([it2('A', 'LA')], { name: 'D1' })], {
      backup: { snapshots: [oldSnap] }
    });
    const incoming = st2([pageModel.create([it2('A', 'LA'), it2('B', 'LB')], { name: 'D1' })]);
    const page = mkPage();
    const wrote = [];
    const toasted = [];
    withWx({
      showToast: function (o) { toasted.push(o); },
      getFileSystemManager: function () {
        return { writeFileSync: function (p, d, e) { wrote.push({ p: p, d: d, e: e }); } };
      }
    }, function () {
      const r = backupFeature.applyImport(page, current, 'incremental', parsed(incoming));
      assert.ok(r, '落盘成功');
      assert.strictEqual(r.result.added.length, 1, '只追加新图标 B');
      assert.strictEqual(r.result.skipped.length, 1, 'A 命中跳过');
      assert.strictEqual(page.reloaded, 1, 'reloadFromStorage 调用一次');
      assert.strictEqual(page._state.pages.length, 1);
      const snaps = page._state.features.backup.snapshots;
      assert.strictEqual(snaps.length, 2, '新快照 + 本机原有备份历史');
      assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 导入前自动备份的布局$/.test(snaps[0].label),
        '导入前自动备份标签用完整日期 + 半角冒号');
      assert.strictEqual(snaps[1].id, 'old1', '旧备份仍在');
      assert.ok(snaps[0].text.indexOf('"state"') > -1, '新快照文本为 exportState 结构');
      assert.strictEqual(toasted.length, 1);
      assert.ok(/已导入1项/.test(toasted[0].title));
      assert.strictEqual(wrote.length, 0, '无自定义图标时不写图片');
    });
  });

  test('阶段2：applyImport 增量——自定义图标只写新增项，跳过项图片不被覆盖', function () {
    resetStore();
    const samePath = 'wxfile://usr/same.png';
    const current = st2([pageModel.create([it2('OLD', 'LOLD', { icon: samePath })], { name: 'D1' })]);
    const incoming = st2([pageModel.create([
      it2('OLD', 'LOLD', { icon: samePath }), // 命中跳过，图片不应改写
      it2('NEW', 'LNEW', { icon: samePath })  // 新增，图片写回新路径
    ], { name: 'D1' })]);
    const page = mkPage();
    const wrote = [];
    withWx({
      showToast: function () {},
      getFileSystemManager: function () {
        return { writeFileSync: function (p, d, e) { wrote.push({ p: p, d: d, e: e }); } };
      }
    }, function () {
      const r = backupFeature.applyImport(page, current, 'incremental', parsed(incoming, { [samePath]: 'BASE64' }));
      assert.ok(r);
      assert.strictEqual(wrote.length, 1, '只写 1 张新图标图片');
      assert.strictEqual(wrote[0].e, 'base64', '以 base64 写回');
      const items = itemsOf(page._state.pages[0]);
      assert.strictEqual(items[0].icon, samePath, '跳过项 OLD 图片路径不变');
      assert.ok(items[1].icon.indexOf('import_') > -1, '新增项 NEW 图片改写到新路径');
    });
  });

  // === 覆盖流水线：全量替换、备份历史保留、快照可回退 ===
  test('阶段2：applyImport 覆盖——全量替换 + 备份历史保留 + 快照可回退', function () {
    resetStore();
    const oldSnap = { id: 'bk1', time: 222, label: '旧', text: 'PAYLOAD1' };
    const current = st2([
      pageModel.create([it2('OLD1', 'L1'), it2('OLD2', 'L2')], { key: 1, name: '旧桌面1' }),
      pageModel.create([it2('OLD3', 'L3')], { key: 2, name: '旧桌面2' })
    ], { backup: { snapshots: [oldSnap] } });
    const incoming = st2([pageModel.create([it2('FRESH', 'LF')], { key: 9, name: '新桌面' })]);
    const page = mkPage();
    withWx({
      showToast: function () {},
      getFileSystemManager: function () { return { writeFileSync: function () {} }; }
    }, function () {
      const r = backupFeature.applyImport(page, current, 'overwrite', parsed(incoming));
      assert.ok(r);
      assert.strictEqual(page._state.pages.length, 1, '覆盖后只剩导入文件的桌面');
      assert.strictEqual(itemsOf(page._state.pages[0])[0].name, 'FRESH');
      const snaps = page._state.features.backup.snapshots;
      assert.strictEqual(snaps.length, 2, '新快照 + 旧备份历史');
      // 快照可回退：用新快照文本恢复，应回到操作前的两个桌面
      const restored = storage.importState(snaps[0].text, null);
      assert.strictEqual(restored.ok, true, '快照文本可被 importState 恢复');
      assert.strictEqual(restored.state.pages.length, 2, '回退到操作前布局');
    });
  });

  test('阶段2：applyImport 写图失败——不落盘、page._state 不变', function () {
    resetStore();
    const current = st2([pageModel.create([it2('A', 'LA')], { name: 'D1' })]);
    const incoming = st2([pageModel.create([it2('B', 'LB', { icon: 'wxfile://usr/x.png' })], { name: 'D1' })]);
    const page = mkPage();
    page._state = current;
    let modalShown = false;
    withWx({
      showToast: function () {},
      showModal: function () { modalShown = true; },
      getFileSystemManager: function () {
        return { writeFileSync: function () { throw new Error('disk full'); } };
      }
    }, function () {
      const r = backupFeature.applyImport(page, current, 'incremental', parsed(incoming, { 'wxfile://usr/x.png': 'B64' }));
      assert.strictEqual(r, null, '写图失败返回 null');
      assert.strictEqual(modalShown, true, '明确 modal 提示');
      assert.strictEqual(page.reloaded, 0, '不 reload');
      assert.strictEqual(page._state, current, 'page._state 未被污染');
      assert.strictEqual(itemsOf(page._state.pages[0])[0].name, 'A', '操作前数据未变');
    });
  });

  // === 模式选择（自定义底部面板：上方说明 + 选中即导入，无二次确认）===
  test('阶段2：selectMode 滑出面板选中即回调、无二次确认；取消静默不回调', function () {
    let modalShown = false;
    withWx({ showModal: function () { modalShown = true; } }, function () {
      const page = mkPage();
      let mode = null;
      backupFeature.selectMode(page, function (m) { mode = m; });
      assert.strictEqual(page.data.importPanel, true, '导入模式面板滑出');
      assert.strictEqual(mode, null, '未选中不回调');
      featureRegistry.getAction('backup', 'importIncremental').run(page);
      assert.strictEqual(mode, 'incremental');
      assert.strictEqual(page.data.importPanel, false, '选中后收起面板');

      mode = null;
      backupFeature.selectMode(page, function (m) { mode = m; });
      featureRegistry.getAction('backup', 'importOverwrite').run(page);
      assert.strictEqual(mode, 'overwrite');
      assert.strictEqual(modalShown, false, '两种模式均不再弹二次确认窗口');

      let called = false;
      backupFeature.selectMode(page, function () { called = true; });
      featureRegistry.getAction('backup', 'importCancel').run(page);
      assert.strictEqual(called, false, '取消模式选择不回调');
      assert.strictEqual(page.data.importPanel, false, '取消只收起面板');
    });
  });

  test('阶段2：pickAndReadFile 大文件超限明确提示、取消选文件静默', function () {
    let cbCalled = false;
    let modalTitle = null;
    withWx({
      chooseMessageFile: function (o) {
        o.success({ tempFiles: [{ path: '/tmp/x.json', size: backupFeature.MAX_IMPORT_BYTES + 1 }] });
      },
      showModal: function (o) { modalTitle = o.title; }
    }, function () {
      backupFeature.pickAndReadFile(function () { cbCalled = true; });
    });
    assert.strictEqual(cbCalled, false, '超限不读');
    assert.strictEqual(modalTitle, '文件过大');

    // 取消：不提示、不回调
    modalTitle = null;
    withWx({ chooseMessageFile: function (o) { o.fail(); }, showModal: function (o) { modalTitle = o.title; } }, function () {
      backupFeature.pickAndReadFile(function () { cbCalled = true; });
    });
    assert.strictEqual(cbCalled, false);
    assert.strictEqual(modalTitle, null, '取消静默');
  });

  test('阶段2：doImport 全流程——选文件→读取→选择增量→直接落盘（无二次确认）', function () {
    resetStore();
    const current = st2([pageModel.create([it2('A', 'LA')], { name: 'D1' })]);
    // 真实导出文件带当前出厂签名（migrator 不会当首次安装补图标）
    const m = require('../src/model/manifest.js');
    const incoming = st2([pageModel.create([it2('A', 'LA'), it2('B', 'LB')], { name: 'D1' })], {
      'desktop-init': { signature: m.load().signature, appliedIds: [], lastInitAt: 1 }
    });
    const exportText = backupFeature.buildExportText(incoming);
    const page = mkPage();
    page._state = current; // 真实场景 page._state 已由 onLoad 加载
    let confirmModalShown = false;
    withWx({
      chooseMessageFile: function (o) { o.success({ tempFiles: [{ path: '/tmp/x.json', size: 200 }] }); },
      showModal: function (o) {
        if (o.confirmText === '导入') { confirmModalShown = true; o.success({ confirm: true }); }
      },
      showToast: function () {},
      getFileSystemManager: function () {
        return {
          readFile: function (o) { o.success({ data: exportText }); },
          writeFileSync: function () {}
        };
      }
    }, function () {
      backupFeature.doImport(page);
      assert.strictEqual(page.data.importPanel, true, '读取文件后滑出导入模式面板');
      featureRegistry.getAction('backup', 'importIncremental').run(page);
      assert.strictEqual(confirmModalShown, false, '选中模式后直接导入，不再弹二次确认');
      assert.strictEqual(page.reloaded, 1, '全流程落盘并 reload');
      const names2 = itemsOf(page._state.pages[0]).map(function (x) { return x.name; });
      assert.strictEqual(names2.filter(function (x) { return x === 'A'; }).length, 1, 'A 只出现一次（判重命中）');
      assert.strictEqual(names2.filter(function (x) { return x === 'B'; }).length, 1, '新增 B 落盘一次');
    });
  });

  // === 导出命名：时间戳默认名 + 自定义名弹层 ===
  function exportPage(name, targets) {
    const share = !targets || targets.share !== false;
    const favorite = !!(targets && targets.favorite === true);
    return {
      data: {
        exportPanel: true,
        exportName: name,
        exportShareChat: share,
        exportSaveFavorite: favorite,
        exportTargetsValid: share || favorite
      },
      _state: st2([pageModel.create([it2('A', 'LA')], { name: 'D1' })]),
      setData: function (o) { Object.assign(this.data, o); }
    };
  }

  test('导出命名：默认名格式 wedeskbackup-YYMMDDhhmmss（本地时间）', function () {
    const ts = new Date(2026, 11, 5, 19, 10, 23).getTime();
    assert.strictEqual(backupFeature.defaultExportName(ts), 'wedeskbackup-261205191023');
    assert.ok(/^wedeskbackup-\d{12}$/.test(backupFeature.defaultExportName()));
  });

  test('导出命名：自定义名补 .json / 过滤非法字符 / 空名回退默认 / 过长截断', function () {
    const ts = new Date(2026, 11, 5, 19, 10, 23).getTime();
    assert.strictEqual(backupFeature.normalizeExportName('我的备份.json', ts), '我的备份');
    assert.strictEqual(backupFeature.normalizeExportName('a/b:c*d?e"f<g>h|i', ts), 'abcdefghi');
    assert.strictEqual(backupFeature.normalizeExportName('   ', ts), 'wedeskbackup-261205191023');
    assert.strictEqual(backupFeature.normalizeExportName(null, ts), 'wedeskbackup-261205191023');
    assert.strictEqual(backupFeature.normalizeExportName('x'.repeat(80), ts).length, 60);
  });

  test('导出命名：点导出先滑出菜单并预填默认名，取消只收起不写文件', function () {
    const page = { data: { exportPanel: false, exportName: '' }, setData: function (o) { Object.assign(this.data, o); } };
    let shared = 0;
    withWx({ shareFileMessage: function () { shared++; } }, function () {
      featureRegistry.getAction('backup', 'exportLayout').run(page);
      assert.strictEqual(page.data.exportPanel, true);
      assert.ok(/^wedeskbackup-\d{12}$/.test(page.data.exportName));
      assert.strictEqual(page.data.exportShareChat, true, '分享到聊天默认勾选，保持原行为');
      assert.strictEqual(page.data.exportSaveFavorite, true, '备份到微信收藏默认勾选');
      assert.strictEqual(page.data.exportTargetsValid, true, '默认至少选一项，确认可用');
      featureRegistry.getAction('backup', 'exportCancel').run(page);
      assert.strictEqual(page.data.exportPanel, false);
      assert.strictEqual(shared, 0, '取消不转发文件');
    });
  });

  test('导出命名：键盘完成只收键盘并提示点确认，不写文件不转发', function () {
    const page = exportPage('我的布局');
    let shared = 0;
    let written = 0;
    let hidden = 0;
    let toast = null;
    withWx({
      env: { USER_DATA_PATH: '/usr' },
      hideKeyboard: function () { hidden++; },
      shareFileMessage: function () { shared++; },
      showToast: function (o) { toast = o; },
      getFileSystemManager: function () { return { writeFileSync: function () { written++; } }; }
    }, function () {
      featureRegistry.getAction('backup', 'exportDone').run(page);
    });
    assert.strictEqual(hidden, 1, '收起键盘');
    assert.ok(toast && toast.title === '请点「确认」导出', '提示用户点面板确认');
    assert.strictEqual(shared, 0, '键盘完成不转发文件（无 tap 点击态）');
    assert.strictEqual(written, 0, '键盘完成不写文件');
    assert.strictEqual(page.data.exportPanel, true, '面板保持打开，方便点确认');
    assert.strictEqual(page.data.exportName, '我的布局', '已输入的文件名保留');
  });

  test('导出命名：确认用自定义名写文件并转发，扩展名只补一次', function () {
    const page = exportPage('我的布局.json');
    let written = null;
    let shared = null;
    withWx({
      env: { USER_DATA_PATH: '/usr' },
      shareFileMessage: function (o) { shared = o; o.success(); },
      showToast: function () {},
      getFileSystemManager: function () {
        return { writeFileSync: function (p, text) { written = { path: p, text: text }; } };
      }
    }, function () {
      featureRegistry.getAction('backup', 'exportConfirm').run(page);
    });
    assert.strictEqual(page.data.exportPanel, false, '确认后收起滑出菜单');
    assert.ok(written && written.path.indexOf('/usr/我的布局.json') > -1, '写入自定义文件名');
    assert.strictEqual(shared.fileName, '我的布局.json', '转发文件名只带一个 .json');
    assert.strictEqual(JSON.parse(written.text).version, 4);
  });

  test('导出命名：空名确认回退时间戳文件名，非法字符被过滤', function () {
    const page = exportPage('   ');
    let shared = null;
    withWx({
      env: { USER_DATA_PATH: '/usr' },
      shareFileMessage: function (o) { shared = o; },
      showToast: function () {},
      getFileSystemManager: function () { return { writeFileSync: function () {} }; }
    }, function () {
      backupFeature.confirmExport(page);
    });
    assert.ok(/^wedeskbackup-\d{12}\.json$/.test(shared.fileName));

    const dirty = exportPage('a/b:c');
    withWx({
      env: { USER_DATA_PATH: '/usr' },
      shareFileMessage: function (o) { shared = o; },
      showToast: function () {},
      getFileSystemManager: function () { return { writeFileSync: function () {} }; }
    }, function () {
      backupFeature.confirmExport(dirty);
    });
    assert.strictEqual(shared.fileName, 'abc.json');
  });

  test('导出方式：归一化保持历史调用只分享，显式勾选才收藏', function () {
    assert.deepStrictEqual(backupFeature.normalizeExportTargets(), { share: true, favorite: false });
    assert.deepStrictEqual(backupFeature.normalizeExportTargets({ share: false, favorite: true }),
      { share: false, favorite: true });
    assert.deepStrictEqual(backupFeature.normalizeExportTargets({ share: false, favorite: false }),
      { share: false, favorite: false });
  });

  test('导出方式：两项都勾选时同一次点击先静默收藏再分享，文件名仍取输入框', function () {
    const page = exportPage('桌面分享', { share: true, favorite: true });
    let written = null;
    let favorite = null;
    let shared = null;
    let order = [];
    withWx({
      env: { USER_DATA_PATH: '/usr' },
      getFileSystemManager: function () {
        return { writeFileSync: function (p, text) { written = { path: p, text: text }; } };
      },
      addFileToFavorites: function (o) { favorite = o; order.push('favorite'); o.success(); },
      shareFileMessage: function (o) { shared = o; order.push('share'); o.success(); },
      showToast: function () {}
    }, function () {
      featureRegistry.getAction('backup', 'exportConfirm').run(page);
    });
    assert.strictEqual(order.join(','), 'favorite,share', '收藏静默先行，再弹已有的分享面板');
    assert.ok(written && written.path.indexOf('/usr/桌面分享.json') > -1, '文件名仍来自输入框');
    assert.strictEqual(page.data.exportName, '桌面分享', '输入框内容未被改写');
    assert.strictEqual(favorite.fileName, '桌面分享.json', '收藏使用同一文件名');
    assert.strictEqual(favorite.filePath, written.path, '收藏与分享共用同一份本地文件');
    assert.strictEqual(shared.filePath, favorite.filePath);
    assert.strictEqual(shared.fileName, favorite.fileName);
    assert.strictEqual(JSON.parse(written.text).version, 4);
  });

  test('导出方式：只收藏不分享；两项都不选则确认无效且不写文件', function () {
    const page = exportPage('只收藏', { share: false, favorite: true });
    let favorite = null;
    let shared = 0;
    withWx({
      env: { USER_DATA_PATH: '/usr' },
      getFileSystemManager: function () { return { writeFileSync: function () {} }; },
      addFileToFavorites: function (o) { favorite = o; o.success(); },
      shareFileMessage: function () { shared++; },
      showToast: function () {}
    }, function () {
      featureRegistry.getAction('backup', 'exportConfirm').run(page);
    });
    assert.ok(favorite, '只收藏时调用官方收藏接口');
    assert.strictEqual(shared, 0, '只收藏时不弹分享面板');

    const empty = exportPage('空选', { share: false, favorite: false });
    let toast = null;
    let written = 0;
    withWx({
      showToast: function (o) { toast = o; },
      getFileSystemManager: function () { return { writeFileSync: function () { written++; } }; },
      addFileToFavorites: function () { throw new Error('不应收藏'); },
      shareFileMessage: function () { throw new Error('不应分享'); }
    }, function () {
      featureRegistry.getAction('backup', 'exportConfirm').run(empty);
    });
    assert.ok(toast && toast.title === '请至少选择一种方式', '至少选一项才有可用确认');
    assert.strictEqual(written, 0, '未选中任何方式不写文件');
    assert.strictEqual(empty.data.exportPanel, true, '面板保持打开供重新勾选');
  });

  // === UI 接线静态断言 ===
  test('阶段2：importLayout action 注册为 hidden，getActions 不渲染', function () {
    const action = featureRegistry.getAction('backup', 'importLayout');
    assert.ok(action, 'hidden action 可被内部按 id 取到');
    assert.strictEqual(action.hidden, true);
    const rendered = featureRegistry.getActions().filter(function (a) { return a.id === 'importLayout'; });
    assert.strictEqual(rendered.length, 0, 'hidden 不占 chip 位');
  });

  test('阶段2：WXML 导入 chip + index.js onImportLayout 接线就位', function () {
    const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
    const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
    assert.ok(/catchtap="onImportLayout"/.test(wxml), 'WXML 有 onImportLayout');
    assert.ok(/catchtap="onExportLayout"/.test(wxml), 'WXML 保留 onExportLayout');
    assert.ok(/onImportLayout\(\)/.test(js), 'index.js 定义 onImportLayout');
    assert.ok(/getAction\('backup', 'importLayout'\)/.test(js), '按 id 取 hidden action');
  });

  test('导出命名：复用通用底部滑出面板组件 + confirm/cancel/done hidden action', function () {
    const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
    const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
    const wxss = fs.readFileSync('src/pages/index/index.wxss', 'utf8');
    const pageJson = JSON.parse(fs.readFileSync('src/pages/index/index.json', 'utf8'));
    const compJson = JSON.parse(fs.readFileSync('src/components/bottom-sheet/index.json', 'utf8'));
    const compWxml = fs.readFileSync('src/components/bottom-sheet/index.wxml', 'utf8');
    const compWxss = fs.readFileSync('src/components/bottom-sheet/index.wxss', 'utf8');
    const compJs = fs.readFileSync('src/components/bottom-sheet/index.js', 'utf8');

    assert.strictEqual(compJson.component, true, '组件声明');
    assert.strictEqual(pageJson.usingComponents['bottom-sheet'], '/components/bottom-sheet/index', '页面注册组件');
    assert.ok(/<bottom-sheet show="{{exportPanel}}" theme="{{theme}}" bind:close="onExportCancel">/.test(wxml), '导出面板复用组件');
    assert.strictEqual(wxml.indexOf('export-sheet-mask'), -1, '页面不再写外壳遮罩');
    const exportSheet = wxml.slice(wxml.indexOf('<bottom-sheet'));
    assert.ok(/class="export-sheet-input"[^>]*value="{{exportName}}"/.test(exportSheet), '输入框预填默认名');
    assert.ok(/bindconfirm="onExportDone"/.test(exportSheet) && /bindconfirm="onExportConfirm"/.test(exportSheet) === false,
      '键盘完成走收键盘，不再触发导出');
    assert.ok(exportSheet.indexOf('>文件名：</text>') > -1 &&
      exportSheet.indexOf('>文件名：</text>') < exportSheet.indexOf('class="export-sheet-input"'), '文件名标签在输入框前');
    const actions = exportSheet.slice(exportSheet.indexOf('class="export-sheet-actions"'));
    assert.ok(actions.indexOf('class="export-sheet-cancel"') > -1 &&
      actions.indexOf('class="export-sheet-cancel"') < actions.indexOf('class="export-sheet-item '), '按钮横向排列，左取消右确认');
    assert.ok(/catchtap="onExportConfirm"[^>]*>确认/.test(exportSheet) &&
      /catchtap="onExportCancel"[^>]*>取消/.test(exportSheet), '确认/取消按钮就位');
    assert.ok(exportSheet.indexOf('export-sheet-item-disabled') > -1, '未勾选任何方式时确认显示禁用态');

    assert.ok(compWxml.indexOf('<slot />') > -1, '组件提供内容插槽');
    assert.strictEqual(compWxml.indexOf('wx:if'), -1, '组件不用 wx:if 销毁节点，保证退出动画');
    assert.ok(compWxml.indexOf("{{show ? 'sheet-show' : 'sheet-hide'}}") > -1, 'show 控制进出场');
    assert.ok(compWxss.indexOf('transform: translateY(100%)') > -1 &&
      compWxss.indexOf('transform: translateY(0)') > -1 &&
      compWxss.indexOf('border-radius: 24rpx 24rpx 0 0') > -1 &&
      compWxss.indexOf('padding-bottom: env(safe-area-inset-bottom)') > -1, '组件外壳含真实滑出动画与上圆角贴底');
    assert.ok(compJs.indexOf("triggerEvent('close')") > -1, '点遮罩向页面回传 close');

    assert.strictEqual(wxss.indexOf('.export-sheet-mask'), -1, '页面 wxss 不再有外壳遮罩');
    assert.strictEqual(wxss.indexOf('.export-sheet {'), -1, '页面 wxss 不再有外壳面板');
    assert.ok(wxss.indexOf('.export-sheet-label') > -1 && wxss.indexOf('.export-sheet-actions') > -1 &&
      wxss.indexOf('.export-sheet-gap') === -1, 'slot 内容样式留在页面');
    assert.ok(/onExportNameInput\(e\)/.test(js) && /getAction\('backup', 'exportConfirm'\)/.test(js) &&
      /onExportDone\(\)/.test(js) && /getAction\('backup', 'exportDone'\)/.test(js), '页面薄接线含键盘完成');
    ['exportConfirm', 'exportCancel', 'exportDone'].forEach(function (id) {
      const action = featureRegistry.getAction('backup', id);
      assert.ok(action && action.hidden === true, id + ' 是 hidden action');
      assert.strictEqual(featureRegistry.getActions().filter(function (a) { return a.id === id; }).length, 0);
    });
  });
}

test('删除确认：文案为「图标名」，用直角引号包住，空名有回退', function () {
  const oldPage = global.Page;
  const oldGetApp = global.getApp;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  global.getApp = function () { return { globalData: {} }; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
    global.getApp = oldGetApp;
  }
  assert.ok(cfg && typeof cfg.confirmDelete === 'function', '捕获到首页 Page 配置');

  // 删除确认改用通用 confirm-sheet：填面板参数，不再直接 wx.showModal
  function mkPage() {
    return { data: {}, _confirmHandler: null, setData: function (o) { Object.assign(this.data, o); } };
  }
  const p1 = mkPage();
  cfg.confirmDelete.call(p1, '天气', function () {});
  assert.strictEqual(p1.data.confirmKind, 'delete', '删除场景填 confirmKind');
  assert.strictEqual(p1.data.confirmTitle, '删除');
  assert.strictEqual(p1.data.confirmContent, '确认删除「天气」吗？', '图标名用直角引号包住');
  assert.strictEqual(p1.data.confirmDanger, true, '删除为危险操作，确认按钮红色');
  assert.strictEqual(typeof p1._confirmHandler, 'function', '确认回调暂存页面');
  const p2 = mkPage();
  cfg.confirmDelete.call(p2, '', function () {});
  assert.strictEqual(p2.data.confirmContent, '确认删除「该图标」吗？', '空名回退，不出现空引号');
});

test('设置面板文案：布局互传改桌面分享，导出按钮改分享', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  assert.ok(wxml.indexOf('<text class="setting-row-label">桌面分享：</text>') > -1, '行标签改为桌面分享');
  assert.strictEqual(wxml.indexOf('布局互传'), -1, '不再出现旧标签');
  assert.ok(/catchtap="onExportLayout">\s*<text class="setting-chip-name">分享<\/text>/.test(wxml),
    '导出 chip 文本改为分享，点击接线不变');
  assert.ok(/catchtap="onImportLayout">\s*<text class="setting-chip-name">导入<\/text>/.test(wxml),
    '导入 chip 保持原样');
});

test('导入模式面板：选项上方说明「导入前会自动备份」，样式与接线就位', function () {
  const fs = require('fs');
  const featureRegistry = require('../src/registry/features.js');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const wxss = fs.readFileSync('src/pages/index/index.wxss', 'utf8');
  const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
  const panel = wxml.slice(wxml.indexOf('<bottom-sheet show="{{importPanel}}"'));
  assert.ok(panel.indexOf('<bottom-sheet show="{{importPanel}}"') === 0, '导入模式复用通用底部面板');
  assert.ok(panel.indexOf('导入前会自动备份当前布局') > -1, '有说明小字');
  assert.ok(panel.indexOf('导入前会自动备份当前布局') < panel.indexOf('>增量导入</view>'), '说明在选项上方');
  assert.ok(/catchtap="onImportIncremental">增量导入/.test(panel) &&
    /catchtap="onImportOverwrite">覆盖导入/.test(panel), '两个模式选项保留原交互');
  assert.ok(wxss.indexOf('.import-sheet-tip') > -1 && wxss.indexOf('.import-sheet-item') > -1, '面板内容样式就位');
  assert.ok(/importPanel: false/.test(js) && /onImportIncremental\(\)/.test(js) &&
    /onImportOverwrite\(\)/.test(js) && /onImportModeCancel\(\)/.test(js), '页面薄接线就位');
  ['importIncremental', 'importOverwrite', 'importCancel'].forEach(function (id) {
    const action = featureRegistry.getAction('backup', id);
    assert.ok(action && action.hidden === true, id + ' 是 hidden action');
  });
});

test('导出方式面板：两个选项与主题设置同款 chip，未选任一项时确认禁用', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const wxss = fs.readFileSync('src/pages/index/index.wxss', 'utf8');
  const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
  const panel = wxml.slice(wxml.indexOf('<bottom-sheet show="{{exportPanel}}"'), wxml.indexOf('<bottom-sheet show="{{importPanel}}"'));
  assert.ok(panel.indexOf('<view class="export-sheet-targets">') > -1, '文件名下方是选项行');
  assert.strictEqual(panel.indexOf('<checkbox'), -1, '不再使用原生 checkbox 组件');
  assert.ok(panel.indexOf('class="export-sheet-input-row"') < panel.indexOf('class="export-sheet-targets"') &&
    panel.indexOf('class="export-sheet-targets"') < panel.indexOf('class="export-sheet-actions"'),
    '选项行位于文件名与按钮之间');
  assert.strictEqual((panel.match(/class="setting-chip export-sheet-target/g) || []).length, 2,
    '两个选项都复用主题设置 chip 外观');
  assert.ok(panel.indexOf('exportShareChat ? \'setting-chip-active\' : \'\'') > -1 &&
    panel.indexOf('exportSaveFavorite ? \'setting-chip-active\' : \'\'') > -1, '选中态与主题设置一致');
  assert.ok(panel.indexOf('>分享到聊天</text>') > -1 && panel.indexOf('>备份到微信收藏</text>') > -1,
    '两个选项文案保留');
  assert.ok((panel.match(/class="setting-chip-check">✓<\/text>/g) || []).length === 2, '选中项显示绿色勾');
  assert.ok(panel.indexOf('exportTargetsValid ? \'\' : \'export-sheet-item-disabled\'') > -1,
    '确认按钮按勾选状态切换禁用样式');
  assert.ok(wxss.indexOf('.export-sheet-targets') > -1 && wxss.indexOf('.export-sheet-target') > -1 &&
    wxss.indexOf('.export-sheet-item-disabled') > -1 && wxss.indexOf('.setting-chip-active') > -1,
    '面板内容与 chip 样式就位');
  assert.strictEqual(wxss.indexOf('.setting-checkbox'), -1, '旧方形 checkbox 样式已统一移除');
  assert.ok(/onExportTargetToggle\(e\)/.test(js) && /exportShareChat: true/.test(js) &&
    /exportSaveFavorite: true/.test(js) && /exportTargetsValid: true/.test(js), '页面数据默认均勾选');

  const oldPage = global.Page;
  const oldGetApp = global.getApp;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  global.getApp = function () { return { globalData: {} }; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
    global.getApp = oldGetApp;
  }
  assert.ok(cfg && typeof cfg.onExportTargetToggle === 'function', '页面捕获到 chip 接线');
  const page = {
    data: { exportShareChat: true, exportSaveFavorite: true, exportTargetsValid: true },
    setData: function (o) { Object.assign(this.data, o); }
  };
  cfg.onExportTargetToggle.call(page, { currentTarget: { dataset: { target: 'chat' } } });
  assert.strictEqual(page.data.exportShareChat, false);
  assert.strictEqual(page.data.exportSaveFavorite, true);
  assert.strictEqual(page.data.exportTargetsValid, true, '只收藏也可确认');
  cfg.onExportTargetToggle.call(page, { currentTarget: { dataset: { target: 'favorite' } } });
  assert.strictEqual(page.data.exportSaveFavorite, false);
  assert.strictEqual(page.data.exportTargetsValid, false, '两项都不选时确认不可用');
  cfg.onExportTargetToggle.call(page, { currentTarget: { dataset: { target: 'chat' } } });
  assert.strictEqual(page.data.exportShareChat, true);
  assert.strictEqual(page.data.exportTargetsValid, true, '再次点选恢复可用');
});

test('用户可见文案统一：Dock 改为程序坞', function () {
  const fs = require('fs');
  const files = [
    'src/features/backup.js',
    'src/pages/index/index.js',
    'src/services/storage.js',
    'src/services/layout-import.js',
    'src/model/manifest.js'
  ];
  const backup = fs.readFileSync('src/features/backup.js', 'utf8');
  const page = fs.readFileSync('src/pages/index/index.js', 'utf8');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const storage = fs.readFileSync('src/services/storage.js', 'utf8');
  const importer = fs.readFileSync('src/services/layout-import.js', 'utf8');
  const manifest = fs.readFileSync('src/model/manifest.js', 'utf8');
  assert.ok(backup.indexOf('全部桌面、程序坞与设置') > -1 && backup.indexOf('全部桌面、Dock 与设置') === -1,
    '恢复确认框使用程序坞');
  assert.ok(backup.indexOf('全部桌面与程序坞') > -1 && backup.indexOf('全部桌面与 Dock') === -1 &&
    wxml.indexOf('全部桌面与 Dock') === -1 && page.indexOf('全部桌面与 Dock') === -1,
    '重置确认面板使用程序坞（文案已移入通用面板填参）');
  assert.ok(storage.indexOf('配置缺少桌面或程序坞数据') > -1 && storage.indexOf('桌面或 Dock 数据') === -1,
    '存储层导入失败提示使用程序坞');
  assert.ok(importer.indexOf('配置缺少桌面或程序坞数据') > -1 && importer.indexOf('桌面或 Dock 数据') === -1,
    '导入流水线失败提示使用程序坞');
  assert.ok(manifest.indexOf('程序坞图标数超过') > -1 && manifest.indexOf('Dock 图标数超过') === -1,
    '出厂配置校验提示使用程序坞');
  assert.strictEqual(files.length, 5, '覆盖全部用户可见文案文件');
});

test('桌面拖入程序坞：悬停目标写入 dockReplaceIndex，松手走替换而非插入', function () {
  const drag = require('../src/services/drag.js');
  const pageModel = require('../src/model/page.js');
  const dragged = { id: 'g', type: 'app', name: 'G', link: 'LG' };
  const dock = [
    { id: 'd1', type: 'app', name: 'D1', link: 'L1' },
    { id: 'd2', type: 'app', name: 'D2', link: 'L2' },
    { id: 'd3', type: 'app', name: 'D3', link: 'L3' },
    { id: 'settings', type: 'app', name: '设置', system: true }
  ];
  const baseData = {
    pages: [pageModel.create([dragged], { name: '桌面1' })],
    dockApps: dock,
    dockIds: dock.map(function (it) { return it.id; }),
    currentPage: 0,
    previewPage: null,
    previewDock: null,
    dragIndex: -1,
    dragging: false,
    editing: true,
    folderEditing: false,
    dockDrop: false,
    dockDropIndex: -1,
    dockReplaceIndex: -1,
    dropIndex: -1,
    hitIndex: -1,
    edgeHint: false,
    homeHeight: 520,
    searchOpen: false
  };

  // 悬停计算：桌面来源落在第 2 格 → 记录替换目标，不再使用原来的放大高亮
  const hover = {
    data: Object.assign({}, baseData),
    _touchStart: {
      source: 'grid', index: 0, id: 'g', page: 0, x: 100, y: 200, time: Date.now(),
      moved: true, targetPage: 0, switchX: 100, lastSwitchAt: 0, edgeArmed: false
    },
    _dockRect: { left: 0, right: 375, top: 700, bottom: 800 },
    _dockItemRects: [],
    _rects: [],
    _windowWidth: 375,
    _previewBase: [],
    _previewSlot: -1,
    _dockBase: null,
    _dockSlot: -1,
    _calcHomeHeight: function () { return 600; },
    _pointInRect: function () { return true; },
    _dockIndexAt: function () { return 1; },
    _judgePoint: function (x, y) { return { x: x, y: y }; },
    _findCoverIndex: function () { return -1; },
    _findDropIndex: function () { return -1; },
    _findDockDropIndex: function () { return -1; },
    measureRects: function () {},
    _flashDots: function () {},
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); }
  };
  drag.onItemTouchMove(hover, { touches: [{ clientX: 120, clientY: 730 }] });
  assert.strictEqual(hover.data.dockReplaceIndex, 1, '悬停第 2 格应记录替换目标');
  assert.strictEqual(hover.data.dockDropIndex, -1, '桌面来源不再使用 Dock 内放大高亮');

  // 松手结算：优先用悬停目标替换，不能退回插入逻辑
  const end = {
    data: Object.assign({}, baseData, { dragging: true, dockDrop: true, dockReplaceIndex: 1 }),
    _touchStart: {
      source: 'grid', index: 0, id: 'g', page: 0, x: 100, y: 700, time: Date.now(),
      moved: true, targetPage: 0, switchX: 100, lastSwitchAt: 0, edgeArmed: false
    },
    _lastDragPoint: { x: 120, y: 730 },
    _dockRect: { left: 0, right: 375, top: 700, bottom: 800 },
    _calcHomeHeight: function () { return 600; },
    _pointInRect: function () { return true; },
    _dockIndexAt: function () { return 1; },
    _cancelLongPress: function () {},
    setData: function (o, cb) { Object.assign(this.data, o); if (cb) cb(); },
    _replaceDockItem: function (item, index) { this.replaced = { id: item.id, index: index }; return true; },
    _addToDock: function () { this.added = true; return true; }
  };
  drag.onItemTouchEnd(end, { changedTouches: [{ clientX: 120, clientY: 730 }] });
  assert.deepStrictEqual(end.replaced, { id: 'g', index: 1 }, '松手应替换悬停格');
  assert.strictEqual(end.added, undefined, '不应再走原来的插入逻辑');
  assert.strictEqual(end.data.dockReplaceIndex, -1, '松手后替换目标复位');
});

test('程序坞替换数据层：新图标进 Dock，原图标追加桌面，设置图标不可替换', function () {
  const fs = require('fs');
  const pageModel = require('../src/model/page.js');
  const oldPage = global.Page;
  const oldGetApp = global.getApp;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  global.getApp = function () { return { globalData: {} }; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
    global.getApp = oldGetApp;
  }
  assert.ok(cfg && typeof cfg._replaceDockItem === 'function', '页面应提供替换数据方法');

  const dragged = { id: 'g', type: 'app', name: 'G', link: 'LG' };
  const dock = [
    { id: 'd1', type: 'app', name: 'D1', link: 'L1' },
    { id: 'd2', type: 'app', name: 'D2', link: 'L2' },
    { id: 'd3', type: 'app', name: 'D3', link: 'L3' },
    { id: 'settings', type: 'app', name: '设置', system: true }
  ];
  const mock = {
    data: {
      pages: [pageModel.create([dragged, { id: 'a', type: 'app', name: 'A', link: 'LA' }], { name: '桌面1' })],
      dockApps: dock,
      dockIds: dock.map(function (it) { return it.id; }),
      currentPage: 0
    },
    _newPage: function (items) { return pageModel.create(items || [], { name: '新桌面' }); },
    _commit: function (pages, nextDock, options) {
      this.committed = { pages: pages, dock: nextDock, options: options };
    }
  };
  assert.strictEqual(cfg._replaceDockItem.call(mock, dragged, 1), true);
  assert.deepStrictEqual(mock.committed.dock.map(function (it) { return it.id; }),
    ['d1', 'g', 'd3', 'settings'], '只替换目标格，其它格原位不动');
  assert.deepStrictEqual(pageModel.itemsOf(mock.committed.pages[0]).map(function (it) { return it.id; }),
    ['a', 'd2'], '原程序坞图标追加到桌面末尾，被拖图标从桌面摘除');
  assert.strictEqual(mock.committed.options.current, 0, '仍停留在当前桌面');

  const blocked = {
    data: {
      pages: [pageModel.create([{ id: 'x', type: 'app', name: 'X', link: 'LX' }], { name: '桌面1' })],
      dockApps: dock,
      dockIds: dock.map(function (it) { return it.id; }),
      currentPage: 0
    },
    _commit: function () { this.committed = true; }
  };
  assert.strictEqual(cfg._replaceDockItem.call(blocked, { id: 'x', type: 'app', name: 'X', link: 'LX' }, 3), false,
    '设置图标不能被替换');
  assert.strictEqual(blocked.committed, undefined, '拒绝替换时零副作用');

  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const wxss = fs.readFileSync('src/pages/index/index.wxss', 'utf8');
  assert.ok(wxml.indexOf('dockReplaceIndex === index && dragging') > -1, '目标格应绑定按压态 class');
  assert.ok(wxss.indexOf('.dock-replace-target .dock-icon') > -1 &&
    wxss.indexOf('inset 0 8rpx 16rpx rgba(0, 0, 0, 0.28)') > -1, '按压态应有内凹阴影');
});

test('备份成功 toast：显示已循环覆盖备份(x/5)，设置面板无冗余小字', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const wxss = fs.readFileSync('src/pages/index/index.wxss', 'utf8');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  assert.ok(/title: '已循环覆盖备份\(' \+ nextBackup\.snapshots\.length \+ '\/' \+ MAX_SNAPSHOTS \+ '\)'/.test(backupJs),
    '备份成功 toast 文案为「已循环覆盖备份(x/5)」');
  assert.strictEqual(wxml.indexOf('setting-tip'), -1, 'WXML 不应残留说明小字');
  assert.strictEqual(wxss.indexOf('.setting-tip'), -1, 'WXSS 不应残留说明小字样式');
});

test('主题注册表：单一数据源驱动 settingsRows / normalize / 背景色', function () {
  const fs = require('fs');
  const cfg = require('../src/config/themes.js');
  const themeFeature = require('../src/features/theme.js');
  assert.deepStrictEqual(cfg.THEMES.map(function (t) { return t.value; }), ['dark', 'light'], '注册表含深色/浅色');
  assert.strictEqual(cfg.normalize('light'), 'light');
  assert.strictEqual(cfg.normalize('dark'), 'dark');
  assert.strictEqual(cfg.normalize('unknown'), cfg.DEFAULT, '非法值回退默认主题');
  assert.ok(cfg.get('light').bg.backgroundColor === '#F6F3ED' &&
    cfg.get('dark').bg.backgroundColorTop === '#23252B', '背景色由注册表提供');
  const rows = themeFeature.settingsRows.map(function (r) { return r.value; });
  assert.deepStrictEqual(rows, ['dark', 'light'], 'settingsRows 由注册表生成');
  themeFeature.settingsRows.forEach(function (r) { assert.strictEqual(typeof r.apply, 'function'); });
  const themeJs = fs.readFileSync('src/features/theme.js', 'utf8');
  const storageJs = fs.readFileSync('src/services/storage.js', 'utf8');
  assert.ok(themeJs.indexOf("value === 'light' ? 'light' : 'dark'") === -1 &&
    storageJs.indexOf("=== 'light' ? 'light' : 'dark'") === -1, 'theme/storage 不再写死二值判断');
  assert.ok(themeJs.indexOf('themesConfig.normalize') > -1 &&
    storageJs.indexOf('themesConfig.normalize') > -1, '校验统一走注册表');
});

test('主题 class 透传：页面根与 bottom-sheet 按 theme 值拼 class，可扩展新主题', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const compWxml = fs.readFileSync('src/components/bottom-sheet/index.wxml', 'utf8');
  const compWxss = fs.readFileSync('src/components/bottom-sheet/index.wxss', 'utf8');
  assert.ok(/class="screen theme-\{\{theme\}\}"/.test(wxml), '页面根按 theme 值拼 class');
  assert.ok(wxml.indexOf("theme === 'light' ? 'theme-light'") === -1, '页面根不再写死二值判断');
  assert.ok(/sheet-\{\{theme\}\}/.test(compWxml), '组件按 theme 值拼 class');
  assert.ok(compWxml.indexOf("theme === 'light' ? 'sheet-light'") === -1, '组件不再写死二值判断');
  assert.ok(compWxss.indexOf('.sheet-dark .sheet-mask') > -1 &&
    compWxss.indexOf('.sheet-light .sheet-panel') > -1, '深浅主题外观规则就位');
});

test('重置确认：三处共用通用 confirm-sheet 面板，正文左对齐、标题居中，执行走 hidden action', function () {
  const fs = require('fs');
  const registry = require('../src/registry/features.js');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const compWxml = fs.readFileSync('src/components/confirm-sheet/index.wxml', 'utf8');
  const compWxss = fs.readFileSync('src/components/confirm-sheet/index.wxss', 'utf8');
  const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
  assert.ok(/<confirm-sheet[\s\S]*?show="\{\{confirmPanel\}\}"[\s\S]*?\/>/.test(wxml),
    '三处共用一个 confirm-sheet 实例');
  assert.ok(/bind:confirm="onConfirmOk"/.test(wxml) && /bind:cancel="onConfirmCancel"/.test(wxml),
    '确认/取消统一接线');
  assert.ok(compWxml.indexOf('<bottom-sheet') > -1, 'confirm-sheet 内部复用 bottom-sheet 空壳');
  assert.ok(/\.confirm-sheet-title\s*\{[^}]*text-align:\s*center/.test(compWxss), '标题居中');
  assert.ok(/\.confirm-sheet-body\s*\{[^}]*text-align:\s*left/.test(compWxss), '正文左对齐');
  assert.ok(compWxss.indexOf('.sheet-light .confirm-sheet-body') > -1, '浅色主题正文样式就位');
  assert.ok(/confirmPanel: false/.test(js) && /onConfirmOk\(\)/.test(js) && /onConfirmCancel\(\)/.test(js),
    '页面薄接线就位');
  ['resetOpen', 'resetConfirm', 'resetCancel', 'confirmOk', 'confirmCancel'].forEach(function (id) {
    const a = registry.getAction('backup', id);
    assert.ok(a && a.hidden === true, id + ' 是 hidden action');
  });
  // 执行链：resetConfirm 仍走 storage.resetToManifest
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  assert.ok(backupJs.indexOf('storage.resetToManifest(state)') > -1, '重置执行仍走原重建链');
});

test('恢复备份列表：复用 bottom-sheet 面板，选中走二次确认，取消静默', function () {
  const fs = require('fs');
  const registry = require('../src/registry/features.js');
  const backupFeature = require('../src/features/backup.js');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const js = fs.readFileSync('src/pages/index/index.js', 'utf8');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  assert.ok(/<bottom-sheet show="\{\{restorePanel\}\}" theme="\{\{theme\}\}" bind:close="onRestoreCancel">/.test(wxml),
    '恢复列表复用通用底部面板');
  const panel = wxml.slice(wxml.indexOf('<bottom-sheet show="{{restorePanel}}"'));
  assert.ok(/wx:for="\{\{restoreItems\}\}"[^>]*catchtap="onRestorePick"/.test(panel), '备份列表由数据驱动渲染');
  assert.ok(/catchtap="onRestoreCancel">取消/.test(panel), '取消按钮就位');
  assert.ok(/restorePanel: false/.test(js) && /onRestorePick\(e\)/.test(js) && /onRestoreCancel\(\)/.test(js),
    '页面薄接线就位');
  ['restorePick', 'restoreCancel'].forEach(function (id) {
    const a = registry.getAction('backup', id);
    assert.ok(a && a.hidden === true, id + ' 是 hidden action');
  });
  // 真实页面路径走面板，不再直接弹系统菜单
  let actionSheetCalled = false;
  const oldSheet = global.wx.showActionSheet;
  try {
    global.wx.showActionSheet = function () { actionSheetCalled = true; };
    const page = {
      data: {},
      _state: { features: { backup: backupFeature.addSnapshot({}, Date.now()) } },
      setData: function (o) { Object.assign(this.data, o); }
    };
    backupFeature.doRestore(page);
    assert.strictEqual(page.data.restorePanel, true, '有页面上下文时滑出面板');
    assert.ok(Array.isArray(page.data.restoreItems) && page.data.restoreItems.length === 1, '列表项进入页面 data');
    assert.strictEqual(actionSheetCalled, false, '真实页面不再弹系统菜单');
  } finally {
    global.wx.showActionSheet = oldSheet;
  }
  assert.ok(backupJs.indexOf('confirmRestore') > -1 &&
    backupJs.indexOf('confirmText: \'恢复\'') > -1, '选中后仍走二次确认');
});

test('通用确认面板：一个组件类三处复用，参数化标题/内容/按钮，confirmKind 分发', function () {
  const fs = require('fs');
  const registry = require('../src/registry/features.js');
  const backupFeature = require('../src/features/backup.js');
  const compJs = fs.readFileSync('src/components/confirm-sheet/index.js', 'utf8');
  const compWxml = fs.readFileSync('src/components/confirm-sheet/index.wxml', 'utf8');
  const pageJson = JSON.parse(fs.readFileSync('src/pages/index/index.json', 'utf8'));
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');

  // 组件对外参数齐全
  ['show', 'theme', 'maskClosable', 'title', 'content', 'confirmText', 'cancelText', 'showConfirm', 'showCancel', 'danger']
    .forEach(function (p) {
      assert.ok(new RegExp(p + ':\\s*\\{').test(compJs), '组件暴露参数 ' + p);
    });
  assert.ok(/triggerEvent\('confirm'\)/.test(compJs) && /triggerEvent\('cancel'\)/.test(compJs),
    '组件只抛 confirm/cancel 事件，不含业务');
  assert.ok(/showCancel \|\| !showConfirm/.test(compWxml) && /showConfirm \|\| !showCancel/.test(compWxml),
    '支持仅单个确认或单个取消按钮');
  assert.ok(pageJson.usingComponents['confirm-sheet'], '页面注册了 confirm-sheet 组件');
  assert.strictEqual((wxml.match(/<confirm-sheet[\s>]/g) || []).length, 1,
    '页面只有一个 confirm-sheet 实例，三处确认共用');

  function mkPage(kind) {
    return {
      data: { confirmKind: kind },
      _state: null,
      _confirmHandler: null,
      called: false,
      setData: function (o) { Object.assign(this.data, o); }
    };
  }

  // 删除场景：confirmOk 触发页面暂存的回调，并收起面板
  let deleted = false;
  const delPage = mkPage('delete');
  delPage._confirmHandler = function () { deleted = true; };
  registry.getAction('backup', 'confirmOk').run(delPage);
  assert.strictEqual(deleted, true, '删除确认触发回调');
  assert.strictEqual(delPage.data.confirmPanel, false, '确认后收起面板');
  assert.strictEqual(delPage._confirmHandler, null, '回调执行后清空');

  // 取消场景：三个场景共用 closeConfirmPanel，清 kind 且收起
  const cancelPage = mkPage('reset');
  cancelPage.data.confirmPanel = true;
  registry.getAction('backup', 'confirmCancel').run(cancelPage);
  assert.strictEqual(cancelPage.data.confirmPanel, false, '取消收起面板');
  assert.strictEqual(cancelPage.data.confirmKind, '', '取消清空 confirmKind');

  // 重置场景：openResetConfirm 填参完整，performReset 仍走恢复出厂链
  const resetPage = mkPage('');
  backupFeature.openResetConfirm(resetPage);
  assert.strictEqual(resetPage.data.confirmKind, 'reset');
  assert.strictEqual(resetPage.data.confirmTitle, '重置');
  assert.strictEqual(resetPage.data.confirmOkText, '重置');
  assert.ok(resetPage.data.confirmContent.indexOf('全部桌面与程序坞') > -1, '重置正文使用程序坞');
  assert.strictEqual(typeof backupFeature.performReset, 'function', '重置执行函数可独立测试');
});

test('通用确认面板：恢复二次确认选中走 confirmKind=restore，确认后仍 applyRestore', function () {
  const fs = require('fs');
  const registry = require('../src/registry/features.js');
  const backupFeature = require('../src/features/backup.js');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  // 恢复确认走统一填参 fillConfirm（kind/标题/按钮文案），不再各写一份 setData
  assert.ok(/kind:\s*'restore'/.test(backupJs), 'confirmRestore 填 kind=restore');
  assert.ok(/okText:\s*'恢复'/.test(backupJs), '确认按钮文案为恢复');

  // 有页面上下文：选中备份 → 二次确认面板填参 → confirmOk 执行
  const snapshots = backupFeature.addSnapshot({}, Date.now()).snapshots;
  const page = {
    data: { confirmKind: '' },
    _state: { features: { backup: { snapshots: snapshots } } },
    restored: false,
    setData: function (o) { Object.assign(this.data, o); },
    reloadFromStorage: function () { this.restored = true; },
    showToast: function () {}
  };
  const oldToast = global.wx.showToast;
  const oldModal = global.wx.showModal;
  let applyRestoreEntered = false;
  global.wx.showToast = function () {};
  // 测试快照内容极简，importState 会判失败并弹「恢复失败」——以此证明确实进入了 applyRestore
  global.wx.showModal = function (o) {
    if (o.title === '恢复失败') applyRestoreEntered = true;
  };
  try {
    backupFeature.doRestore(page);
    assert.strictEqual(page.data.restorePanel, true, '先滑出备份列表');
    page.data.restorePickIndex = 0;
    registry.getAction('backup', 'restorePick').run(page);
    assert.strictEqual(page.data.confirmPanel, true, '选中后走通用二次确认面板');
    assert.strictEqual(page.data.confirmKind, 'restore');
    assert.strictEqual(page.data.restorePanel, false, '列表收起');
    registry.getAction('backup', 'confirmOk').run(page);
    assert.strictEqual(page.data.confirmPanel, false, '确认后收起通用面板');
    assert.strictEqual(page.data.confirmKind, '');
    assert.strictEqual(applyRestoreEntered, true, '确认后分发到 applyRestore');
  } finally {
    global.wx.showToast = oldToast;
    global.wx.showModal = oldModal;
  }
});

test('所有滑窗点遮罩可取消：四面板均无 mask-closable=false，确认面板遮罩走 cancel 链', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const compWxml = fs.readFileSync('src/components/confirm-sheet/index.wxml', 'utf8');
  const shellJs = fs.readFileSync('src/components/bottom-sheet/index.js', 'utf8');
  const compJs = fs.readFileSync('src/components/confirm-sheet/index.js', 'utf8');

  assert.strictEqual(wxml.indexOf('mask-closable="{{false}}"'), -1, '页面没有任何面板禁用点遮罩取消');
  assert.ok(/maskClosable:\s*\{\s*type:\s*Boolean,\s*value:\s*true\s*\}/.test(shellJs),
    'bottom-sheet 默认 maskClosable=true');
  assert.ok(/maskClosable:\s*\{\s*type:\s*Boolean,\s*value:\s*true\s*\}/.test(compJs),
    'confirm-sheet 默认 maskClosable=true');
  assert.ok(/mask-closable="\{\{maskClosable\}\}"/.test(compWxml), 'confirm-sheet 透传遮罩开关到空壳');
  assert.ok(/onShellClose[\s\S]*triggerEvent\('cancel'\)/.test(compJs), '点遮罩触发 cancel 事件');
  assert.ok(/bind:cancel="onConfirmCancel"/.test(wxml), '确认面板取消接线到 confirmCancel');
});

test('恢复列表面板标题：文案「选择要恢复的备份」，居中风格与确认面板标题一致', function () {
  const fs = require('fs');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const wxss = fs.readFileSync('src/pages/index/index.wxss', 'utf8');
  const compWxss = fs.readFileSync('src/components/confirm-sheet/index.wxss', 'utf8');
  const restorePanel = wxml.slice(wxml.indexOf('<bottom-sheet show="{{restorePanel}}"'),
    wxml.indexOf('</bottom-sheet>', wxml.indexOf('<bottom-sheet show="{{restorePanel}}"')));
  assert.ok(restorePanel.indexOf('<view class="restore-sheet-title">选择要恢复的备份</view>') > -1,
    '恢复列表标题文案就位');
  assert.strictEqual(restorePanel.indexOf('恢复备份</view>'), -1, '不再用旧的裸文本标题');
  assert.ok(/\.restore-sheet-title\s*\{[^}]*text-align:\s*center[^}]*font-size:\s*32rpx[^}]*font-weight:\s*600/.test(wxss),
    '标题居中、字号字重与确认面板一致');
  assert.ok(wxss.indexOf('.screen.theme-light .restore-sheet-title') > -1, '浅色主题标题样式就位');
  const confirmTitleBlock = compWxss.slice(compWxss.indexOf('.confirm-sheet-title {'),
    compWxss.indexOf('}', compWxss.indexOf('.confirm-sheet-title {')));
  assert.ok(confirmTitleBlock.indexOf('text-align: center') > -1 &&
    confirmTitleBlock.indexOf('font-size: 32rpx') > -1 &&
    confirmTitleBlock.indexOf('font-weight: 600') > -1,
    '与确认面板标题样式同款');
});

test('闸门开关同步：admin.setConfig 成功后同步本机闸门 + 冷启动从云端校正（解决死锁）', function () {
  const fs = require('fs');
  const adminJs = fs.readFileSync('src/modules/admin/index.js', 'utf8');
  const payJs = fs.readFileSync('src/modules/pay/index.js', 'utf8');
  const payCfg = fs.readFileSync('src/modules/pay/pay.config.js', 'utf8');

  // admin.setConfig：unlock_enabled 成功后写本机缓存（同步快路径的来源）
  assert.ok(/require\('\.\.\/pay\/gate-switch\.js'\)/.test(adminJs), 'admin 模块引入 gate-switch');
  assert.ok(/key === 'unlock_enabled'/.test(adminJs), 'setConfig 识别总开关 key');
  assert.ok(/gateSwitch\.setEnabled\(value === true\)/.test(adminJs), '开闸成功后写本机 pay_gate_enabled');

  // pay.refreshFromCloud：一次云调用校正本机开关 + 返回目录（冷启动 miracle）
  assert.ok(/refreshFromCloud/.test(payJs) && /gateSwitch\.setEnabled\(channels\.enabled\)/.test(payJs),
    '冷启动用云端 channels.enabled 校正本机闸门');
  assert.ok(/refreshFromCloud: refreshFromCloud/.test(payJs), 'refreshFromCloud 已导出');

  // 首页 onLoad 调冷启动同步
  const pageJs = fs.readFileSync('src/pages/index/index.js', 'utf8');
  assert.ok(/this\._syncCloudState\(\)/.test(pageJs), '首页 onLoad 调用冷启动同步');
  assert.ok(/payFeature\.pay\.refreshFromCloud/.test(pageJs), '冷启动同步走 pay.refreshFromCloud');

  // 开关 key 无点号（上次 bug 的根因不再复发）
  assert.ok(payCfg.indexOf("'pay_gate_enabled'") > -1, '本机闸门 key 就位');
});

test('管理员无解锁特权：权益只认 members.active，ADMIN_OPENIDS 只给管理权限', function () {
  const fs = require('fs');
  const cf = fs.readFileSync('cloudfunctions/queryEntitlement/index.js', 'utf8');
  const adminCf = fs.readFileSync('cloudfunctions/adminConfig/index.js', 'utf8');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  const storageJs = fs.readFileSync('src/services/storage.js', 'utf8');

  // 权益判定：只查 members(openid+scope+active=true)，不看管理员环境变量
  assert.ok(/where\(\{ openid: openid, scope: scope, active: true \}\)/.test(cf), '权益只认 active=true 的会员记录');
  assert.strictEqual(/ADMIN_OPENIDS/.test(cf), false, 'queryEntitlement 不读 ADMIN_OPENIDS（管理员无解锁特权）');

  // ADMIN_OPENIDS 只用于 adminConfig 的管理权限校验，不写 members、不给 VIP
  assert.ok(/process\.env\.ADMIN_OPENIDS/.test(adminCf), 'adminConfig 才读 ADMIN_OPENIDS');
  assert.strictEqual(/vip/.test(adminCf), false, 'adminConfig 不产出 VIP 判定');

  // 恢复/导入闸门不看管理员身份：guardedAction 只认闸门开关，无 admin 分支
  const gateBody = backupJs.slice(backupJs.indexOf('function guardedAction'), backupJs.indexOf('function guardedAction') + 500);
  assert.strictEqual(/admin|isAdmin/i.test(gateBody), false, 'guardedAction 无管理员放行分支');

  // 图标显隐：管理员身份不再放大功能显隐
  assert.strictEqual(storageJs.indexOf('(row.published === true) || admin'), -1,
    '功能显隐不再给管理员开后门');
  assert.ok(/policy\[id\]\.visible = \(row\.published === true\);/.test(storageJs),
    '功能显隐只认 published');
  // 但 system_admin 入口保留给管理员（防止停用自己后进不去管理页）
  assert.ok(/if \(admin && policy\.system_admin\)/.test(storageJs), 'system_admin 入口仍按管理员标记显示');
});

test('停用即时生效：冷启动用云端 vip 校正本机 24 小时缓存 + 刷新面板显示', function () {
  const fs = require('fs');
  const payJs = fs.readFileSync('src/modules/pay/index.js', 'utf8');
  const pageJs = fs.readFileSync('src/pages/index/index.js', 'utf8');
  const payCfg = require('../src/modules/pay/pay.config.js');
  const memberJs = fs.readFileSync('src/modules/pay/member-state.js', 'utf8');

  // TTL 单一来源：24 小时，且 member-state 只读配置、不写死时长
  assert.strictEqual(payCfg.vipTTL, 24 * 3600, 'VIP 本机缓存窗口为 24 小时');
  assert.ok(/const TTL_MS = config\.vipTTL \* 1000/.test(memberJs), 'TTL 走配置，不在判定处写死');
  assert.strictEqual(/7 \* 24 \* 3600/.test(memberJs), false, '不再残留 7 天缓存');

  // refreshFromCloud 内做 VIP 校正：云端 vip 真 → set，假 → clear（停用后重新进入即失效）
  const body = payJs.slice(payJs.indexOf('async function refreshFromCloud'), payJs.indexOf('function getMemberState'));
  assert.ok(/if \(!res \|\| !res\.ok\) return/.test(body), '云端不可达直接返回，不动本机');
  assert.ok(/typeof res\.vip === 'boolean'/.test(body), '仅云端明确返回布尔 vip 才校正');
  assert.ok(/memberState\.set\(realScope, res\.source \|\| ''\)/.test(body), '云端 vip=true 刷新本机标记');
  assert.ok(/memberState\.clear\(realScope\)/.test(body), '云端 vip=false（含停用）清本机缓存');
  assert.ok(body.indexOf('memberState.clear') > body.indexOf('if (!res || !res.ok) return'),
    '清缓存发生在 ok 校验之后（云端不可达 fail-safe）');
  assert.ok(/res\.scope \|\| scope/.test(body), 'scope 以云端回传为准，避免本地缺省不一致');

  // 页面冷启动同步后刷新设置面板会员状态显示
  assert.ok(/payFeature\.refreshMemberState\(that\)/.test(pageJs), '冷启动校正 VIP 后刷新面板显示');
});

test('24 小时窗口行为：23 小时内免校验，超过 24 小时回云端续期', function () {
  const cfg = require('../src/modules/pay/pay.config.js');
  const memberState = require('../src/modules/pay/member-state.js');
  const scope = cfg.products[0].scope;
  const now = Date.now();
  try {
    const marker = function (hours) {
      const map = {};
      map[scope] = { vip: true, source: 'whitelist', syncedAt: now - hours * 3600 * 1000 };
      global.wx.setStorageSync(cfg.vipStorageKey, map);
    };
    marker(23);
    assert.strictEqual(memberState.isFresh(scope), true, '23 小时内命中本机缓存，零云调用');
    marker(25);
    assert.strictEqual(memberState.isFresh(scope), false, '超过 24 小时不再免校验，交回云端判定');
  } finally {
    global.wx.removeStorageSync(cfg.vipStorageKey);
  }
});

test('未解锁拦截前移：点「恢复」「导入」当场拦，不等到最后一步', function () {
  const fs = require('fs');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');

  // 入口同步预检：存在且只读本机标记，不联网、不走异步判定（保点击态）
  assert.ok(/function entryLocked\(\)/.test(backupJs), '存在入口同步预检 entryLocked');
  const entryBody = backupJs
    .slice(backupJs.indexOf('function entryLocked'), backupJs.indexOf('function guardedAction'))
    .split('\n').filter(function (line) { return line.trim().indexOf('//') !== 0; }).join('\n'); // 去掉注释，只断言真实代码
  // 缺口 A 修复（P1）：预检改调统一判定核心 hasAccess，不再直读 pay.memberState.get
  assert.ok(/pay\.hasAccess\(UNLOCK_SCOPE\)/.test(entryBody), '预检走统一判定核心 hasAccess');
  assert.strictEqual(/pay\.memberState\.get|pay\.isGateEnabled/.test(entryBody), false,
    '预检不再直读 VIP 标记 / 闸门开关（模式差异封装在判定核心内）');
  assert.strictEqual(/queryEntitlement|requireUnlock|await |\.then\(/.test(entryBody), false,
    '预检不联网、不异步（导入需保留点击态才能调 chooseMessageFile）');

  // 恢复：入口即拦，拦在读取备份列表之前
  const restoreBody = backupJs.slice(backupJs.indexOf('function doRestore'), backupJs.indexOf('function pickRestore'));
  assert.ok(/if \(entryLocked\(\)\) \{ showLocked\(page\); return; \}/.test(restoreBody), 'doRestore 入口拦截');
  assert.ok(restoreBody.indexOf('entryLocked()') < restoreBody.indexOf('backupState(state)'),
    '拦截发生在打开备份列表之前');

  // 导入：入口即拦，拦在唤选文件框之前（chooseMessageFile 在 pickAndReadFile 内）
  const importBody = backupJs.slice(backupJs.indexOf('function doImport'), backupJs.indexOf('const actions = ['));
  assert.ok(/if \(entryLocked\(\)\) \{ showLocked\(page\); return; \}/.test(importBody), 'doImport 入口拦截');
  assert.ok(importBody.indexOf('entryLocked()') < importBody.indexOf('pickAndReadFile'),
    '拦截发生在选文件框之前');

  // 末尾异步判定保留为第二道防线，改调统一判定核心 hasAccessAsync（第 14 项契约）
  assert.ok(/function guardedAction/.test(backupJs) && /pay\.hasAccessAsync\(UNLOCK_SCOPE/.test(backupJs),
    '末尾 async 兜底走 hasAccessAsync');
  // 缺口 A：backup.js 真实代码不再直读 pay.memberState.get（注释里的说明不算）
  const backupCode = backupJs.split('\n').filter(function (l) { return l.trim().indexOf('//') !== 0; }).join('\n');
  assert.strictEqual((backupCode.match(/pay\.memberState\.get/g) || []).length, 0,
    'backup.js 无 pay.memberState.get 直读（缺口 A）');
  // 文案统一「未解锁」，不再出现旧文案
  assert.strictEqual(backupJs.indexOf('尚未解锁'), -1, '旧文案「尚未解锁」已清掉');
});

test('未解锁提示复用 confirm-sheet：单按钮「知道了」，不另写弹窗', function () {
  const fs = require('fs');
  const backupFeature = require('../src/features/backup.js');
  const registry = require('../src/registry/features.js');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  const wxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const pageJs = fs.readFileSync('src/pages/index/index.js', 'utf8');

  // 页面把单/双按钮开关接到同一个 confirm-sheet 实例上（复用，不是新组件）
  assert.ok(/showConfirm="\{\{confirmShowConfirm\}\}"/.test(wxml), '页面绑定 showConfirm');
  assert.ok(/showCancel="\{\{confirmShowCancel\}\}"/.test(wxml), '页面绑定 showCancel');
  assert.strictEqual((wxml.match(/<confirm-sheet[\s>]/g) || []).length, 1,
    '仍然只有一个 confirm-sheet 实例（未解锁不另起组件）');
  assert.ok(/confirmShowConfirm: true/.test(pageJs) && /confirmShowCancel: true/.test(pageJs),
    '页面 data 默认双按钮，避免上一次参数残留');

  // 填参统一走 fillConfirm，三个场景都复用（不各写一份 setData 参数）
  assert.ok(/function fillConfirm\(page, opts\)/.test(backupJs), '统一填参入口 fillConfirm');
  assert.ok(/confirmShowCancel: o\.showCancel !== false/.test(backupJs), 'fillConfirm 每次重设按钮开关');

  // 闸门开 + 本机无权益 → 点恢复当场拦，走页面滑窗而非系统弹窗
  const cfg = require('../src/modules/pay/pay.config.js');
  const oldModal = global.wx.showModal;
  let modalCount = 0;
  global.wx.showModal = function () { modalCount++; };
  try {
    global.wx.setStorageSync(cfg.gateEnabledKey, true);
    global.wx.removeStorageSync(cfg.vipStorageKey);
    const page = { data: {}, _state: null, setData: function (o) { Object.assign(this.data, o); } };
    backupFeature.doRestore(page);
    assert.strictEqual(page.data.confirmPanel, true, '打开页面滑窗');
    assert.strictEqual(page.data.confirmKind, 'locked', 'kind=locked');
    assert.strictEqual(page.data.confirmTitle, '未解锁', '标题为「未解锁」');
    assert.strictEqual(page.data.confirmOkText, '知道了', '按钮文案「知道了」');
    assert.strictEqual(page.data.confirmShowConfirm, true, '有确认按钮');
    assert.strictEqual(page.data.confirmShowCancel, false, '无取消按钮（单按钮）');
    assert.strictEqual(modalCount, 0, '有页面上下文时不弹系统弹窗');

    // 点「知道了」只收起，不会落到默认的 performReset
    registry.getAction('backup', 'confirmOk').run(page);
    assert.strictEqual(page.data.confirmPanel, false, '点「知道了」收起面板');
    assert.strictEqual(page.data.confirmKind, '', 'kind 清空');
  } finally {
    global.wx.showModal = oldModal;
    global.wx.removeStorageSync('pay_gate_enabled');
  }
});

test('白名单管理：真删除 + 停用/启用开关（记录保留可反复切换）', function () {
  const fs = require('fs');
  const cf = fs.readFileSync('cloudfunctions/adminConfig/index.js', 'utf8');
  const adminJs = fs.readFileSync('src/modules/admin/index.js', 'utf8');
  const pageJs = fs.readFileSync('src/pages/system-admin/index.js', 'utf8');
  const pageWxml = fs.readFileSync('src/pages/system-admin/index.wxml', 'utf8');

  // 云函数：removeWhitelist 真删除（.remove() + stats.removed），不再写 active:false
  assert.ok(/case 'removeWhitelist'[\s\S]{0,600}\.remove\(\)/.test(cf), 'removeWhitelist 物理删除记录');
  assert.ok(/stats\s*\?\s*res\.stats\.removed/.test(cf), '删除成功数按 stats.removed 统计');
  assert.strictEqual(/case 'removeWhitelist'[\s\S]{0,600}active:\s*false/.test(cf), false,
    '删除分支不再写 active:false（那是旧软删除行为）');

  // 云函数：setMemberActive 显式传布尔值、只认 whitelist，付费记录不可改
  assert.ok(/case 'setMemberActive'/.test(cf), '新增 setMemberActive action');
  assert.ok(/typeof active !== 'boolean'/.test(cf), 'active 必须是布尔值');
  assert.ok(/source: 'whitelist' \}\)\s*\.update\(\{ data: patch \}\)/.test(cf),
    '启停只更新 source=whitelist 的记录');
  assert.ok(/reactivatedAt[\s\S]{0,120}revokedAt/.test(cf), '启用/停用分别留时间戳');

  // 云函数：重复添加时复用停用记录，避免同一 openid+scope 两条记录互相打架
  assert.ok(/case 'addWhitelist'[\s\S]{0,700}old\.active === true/.test(cf), '添加时识别已激活记录');
  assert.ok(/return ok\(\{ reactivated: true \}\)/.test(cf), '停用记录再添加走恢复激活');

  // admin 模块：暴露 setMemberActive
  assert.ok(/function setMemberActive\(openid, active, scope\)/.test(adminJs), 'admin 模块有 setMemberActive');
  assert.ok(/setMemberActive: setMemberActive/.test(adminJs), 'setMemberActive 已导出');

  // 管理页：确认文案强调不可恢复；启停按钮显式取反并 hint 云端结果
  assert.ok(/title: '删除会员'/.test(pageJs) && /不可恢复/.test(pageJs), '删除确认强调不可恢复');
  assert.ok(/onToggleMemberActive: function/.test(pageJs), '页面有启停处理函数');
  assert.ok(/admin\.setMemberActive\(oid, next, SCOPE\)/.test(pageJs), '启停调用 admin.setMemberActive');
  assert.ok(/!res\.updated/.test(pageJs), '云端未实际更新时提示失败');

  // WXML：所有白名单行都有「停用/启用」+「删除」两个按钮，付费行仍只读
  assert.ok(/data-active="\{\{item\.active\}\}" bindtap="onToggleMemberActive"/.test(pageWxml), '启停按钮绑定正确');
  assert.ok(/item\.active \? '停用' : '启用'/.test(pageWxml), '按钮文案随状态切换');
  assert.ok(/wx:if="\{\{item\.source === 'whitelist'\}\}" class="member-actions"/.test(pageWxml),
    '白名单行（含已停用）才显示操作按钮');
  assert.ok(/class="btn-danger" data-openid="\{\{item\.openid\}\}" bindtap="onRemoveMember">删除/.test(pageWxml),
    '「移除」已改为「删除」');
  assert.strictEqual(pageWxml.indexOf('>移除<'), -1, '页面不再有旧「移除」按钮');
  assert.ok(pageWxml.indexOf('已停用</text>') > -1, '停用徽标文案与按钮一致');
});

test('方案 A 出厂 4 图标：目录缺失时全可见，目录可达时按 published 覆盖', function () {
  const fs = require('fs');
  const cfgJs = fs.readFileSync('src/config/desktop.init.js', 'utf8');
  const payCfg = require('../src/modules/pay/pay.config.js');
  const m = manifest.load();

  assert.strictEqual(m.ok, true, m.error || '');
  assert.strictEqual(m.systemPolicy.settings.visible, true, '设置固定可见');
  ['minimalist_timer', 'palette', 'idphoto'].forEach(function (id) {
    assert.strictEqual(m.systemPolicy[id].visible, true, id + ' 出厂预置（方案 A，缺口 B 修复）');
  });
  assert.strictEqual((cfgJs.match(/kind: 'system'/g) || []).length, 4, '出厂配置 4 个系统图标');
  // catalogBaseline 的 published 只影响管理页列表默认视觉，不影响显隐回退（方案 A 靠出厂策略兜底）
  payCfg.catalogBaseline.forEach(function (row) {
    assert.strictEqual(row.published, false, row.featureId + ' 基线未上架（不参与显隐回退）');
  });

  function hasIcon(st, id) {
    return (st.pages || []).some(function (p) {
      return pageModel.itemsOf(p).some(function (it) { return it.id === id; });
    }) || (st.dock || []).some(function (it) { return it.id === id; });
  }
  // 缺口 B 核心：catalog 缺失（断网 / 未同步）时，新装按出厂策略 4 图标全可见
  resetStore();
  let st = storage.loadState();
  assert.strictEqual(hasIcon(st, 'settings'), true, '新装：设置在 Dock');
  assert.strictEqual(hasIcon(st, 'minimalist_timer'), true, '新装无目录：极简定时仍可见（缺口 B 修复）');
  assert.strictEqual(hasIcon(st, 'palette'), true, '新装无目录：调色板仍可见');
  assert.strictEqual(hasIcon(st, 'idphoto'), true, '新装无目录：证件照仍可见');

  // 目录可达时按 published 覆盖：下架的隐藏、上架的保留
  resetStore();
  global.wx.setStorageSync('home_state_v3', storage.defaultState());
  storage.saveCatalogCache([
    { featureId: 'minimalist_timer', published: false },
    { featureId: 'palette', published: true },
    { featureId: 'idphoto', published: false }
  ]);
  st = storage.loadState();
  assert.strictEqual(hasIcon(st, 'minimalist_timer'), false, '目录下架：极简定时隐藏');
  assert.strictEqual(hasIcon(st, 'palette'), true, '目录上架：调色板保留');
  assert.strictEqual(hasIcon(st, 'idphoto'), false, '目录下架：证件照隐藏');
});

test('重置路径：落盘前按上架目录归一化，不再靠页面 reload 二次删除', function () {
  const fs = require('fs');
  const storageJs = fs.readFileSync('src/services/storage.js', 'utf8');
  assert.ok(/const normalized = migrator\.migrate\(next, applyAdminPolicy\(m\.systemPolicy\)\)/.test(storageJs),
    'resetToManifest 落盘前做目录归一化');

  function hasIcon(st, id) {
    return (st.pages || []).some(function (p) {
      return pageModel.itemsOf(p).some(function (it) { return it.id === id; });
    }) || (st.dock || []).some(function (it) { return it.id === id; });
  }
  const catalog = [
    { featureId: 'minimalist_timer', published: true },
    { featureId: 'palette', published: false }
  ];
  resetStore();
  global.wx.setStorageSync('home_state_v3', storage.defaultState());
  storage.saveCatalogCache(catalog);
  const before = storage.loadState();
  const saved = storage.resetToManifest(before); // 不调用 page.reloadFromStorage
  assert.ok(saved, '重置应返回落盘 state');
  assert.strictEqual(hasIcon(saved, 'settings'), true, '重置后设置仍在');
  assert.strictEqual(hasIcon(saved, 'minimalist_timer'), true, '重置后已上架功能直接落盘');
  assert.strictEqual(hasIcon(saved, 'palette'), false, '重置后未上架功能不落盘');
  assert.ok(saved.features.backup && saved.features.backup.snapshots.length === 1, '重置前快照仍在');
  assert.deepStrictEqual(global.wx.getStorageSync('pay_catalog_cache'), catalog, '重置不动上架目录缓存');
});

test('导入路径：parseImportText 接当前上架策略，解析时就剔除下架图标', function () {
  const fs = require('fs');
  const li = require('../src/services/layout-import.js');
  const liJs = fs.readFileSync('src/services/layout-import.js', 'utf8');
  const backupJs = fs.readFileSync('src/features/backup.js', 'utf8');
  assert.ok(/function parseImportText\(text, policyOverride\)/.test(liJs), '解析函数接受策略覆盖');
  assert.ok(/const policy = policyOverride \|\| \(m\.ok \? m\.systemPolicy : undefined\)/.test(liJs),
    '有覆盖时用编排层策略，否则回退出厂策略');
  assert.ok(/layoutImport\.parseImportText\(text, storage\.currentSystemPolicy\(\)\)/.test(backupJs),
    '导入入口传入已应用上架目录的策略');

  function hasIcon(st, id) {
    return (st.pages || []).some(function (p) {
      return pageModel.itemsOf(p).some(function (it) { return it.id === id; });
    }) || (st.dock || []).some(function (it) { return it.id === id; });
  }
  resetStore();
  global.wx.setStorageSync('home_state_v3', storage.defaultState());
  storage.saveCatalogCache([{ featureId: 'minimalist_timer', published: true }]);
  const withTimer = storage.loadState();
  assert.strictEqual(hasIcon(withTimer, 'minimalist_timer'), true, '前置：构造含已上架图标的备份');

  storage.saveCatalogCache([{ featureId: 'minimalist_timer', published: false }]);
  const parsed = li.parseImportText(storage.exportState(withTimer), storage.currentSystemPolicy());
  assert.strictEqual(parsed.ok, true, '解析应成功');
  assert.strictEqual(hasIcon(parsed.state, 'minimalist_timer'), false,
    '解析阶段就剔除已下架图标，不靠后续 reload 二次删除');
});

test('P0 模式开关：runtime.js 唯一形态开关，无 reviewMode，默认联机', function () {
  const runtime = require('../src/config/runtime.js');
  assert.ok(runtime.mode === 'online' || runtime.mode === 'standalone', 'mode 只能是 online/standalone');
  assert.strictEqual(runtime.mode, 'online', '默认联机版（切单机需手工改一行发版）');
  assert.strictEqual(runtime.isStandalone(), runtime.mode === 'standalone', 'isStandalone 与 mode 一致');
  assert.strictEqual(runtime.cloudAllowed(), runtime.mode === 'online', 'cloudAllowed 与 mode 一致');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(runtime, 'reviewMode'), false,
    'reviewMode 已废弃（第六轮），不得复活');
  // app.js 单机跳过云初始化：源码里 wx.cloud.init 受 runtime.cloudAllowed() 守护
  const appJs = fsRead('src/app.js');
  assert.ok(/require\('\.\/config\/runtime\.js'\)/.test(appJs), 'app.js 引入 runtime');
  assert.ok(/runtime\.cloudAllowed\(\)[\s\S]{0,80}wx\.cloud\.init/.test(appJs),
    'wx.cloud.init 受 cloudAllowed 守护，单机版零云初始化');
  function fsRead(p) { return require('fs').readFileSync(p, 'utf8'); }
});

test('P1 统一判定核心：hasAccess/hasAccessAsync/isInTrial 单一实现，backup 不再直读权益', function () {
  const fs = require('fs');
  const payJs = fs.readFileSync('src/modules/pay/index.js', 'utf8');
  const gateJs = fs.readFileSync('src/modules/pay/gate-switch.js', 'utf8');
  const localJs = fs.readFileSync('src/common/local-state.js', 'utf8');
  const cloudJs = fs.readFileSync('src/modules/pay/cloud-client.js', 'utf8');
  const adminJs = fs.readFileSync('src/modules/admin/index.js', 'utf8');

  assert.ok(/function hasAccess\(scope\)/.test(payJs), 'hasAccess 同步快路径存在');
  assert.ok(/function hasAccessAsync\(scope\)/.test(payJs), 'hasAccessAsync 异步补全存在');
  assert.ok(/function isInTrial\(\)/.test(localJs), 'isInTrial 只在 local-state.js 定义一次');
  // 闸门层单机走 localState.isGateEnabled()（其内部调 isInTrial），不自算时间窗
  const gateCode = gateJs.split('\n').filter(function (l) { return l.trim().indexOf('*') !== 0 && l.trim().indexOf('//') !== 0; }).join('\n');
  assert.ok(/localState\.isGateEnabled\(\)/.test(gateCode), '闸门层单机委托 local-state.isGateEnabled');
  assert.strictEqual(/local_install_time|TRIAL_MS|Date\.now\(\)[\s\S]{0,60}install/.test(gateCode), false,
    '闸门层无第二处试用期时间窗计算（DRY，单一实现在 local-state）');
  assert.ok(/localState\.isInTrial\(\)/.test(payJs), '权益层调 isInTrial（两处共用单一实现）');
  // 单机零云调用硬闸门
  assert.ok(/runtime\.isStandalone\(\)[\s\S]{0,40}return false/.test(cloudJs), 'cloud-client 单机 available=false');
  assert.ok(/runtime\.isStandalone\(\)[\s\S]{0,60}noopResult|noopResult/.test(adminJs), 'admin 单机 no-op');
  // 5 个本地 key 齐全
  ['local_install_time','local_unlock_enabled','local_uid','local_grants','local_max_seen'].forEach(function (k) {
    assert.ok(localJs.indexOf(k) > -1, '本地 key ' + k + ' 存在');
  });
});

test('P1 三路分派 + 单机隐藏管理页 + 激活窗复用', function () {
  const fs = require('fs');
  const pageJs = fs.readFileSync('src/pages/index/index.js', 'utf8');
  const pageWxml = fs.readFileSync('src/pages/index/index.wxml', 'utf8');
  const payFeatureJs = fs.readFileSync('src/features/pay.js', 'utf8');

  assert.ok(/kind === 'openid'/.test(pageJs), '暗号1 分支');
  assert.ok(/kind === 'admin'/.test(pageJs), '暗号2 分支');
  assert.ok(/payFeature\.confirmToken\(text\)/.test(pageJs), '第三路 token 验签分支');
  assert.ok(/runtime\.isStandalone\(\)[\s\S]{0,80}return \{ handled: false/.test(payFeatureJs), '单机屏蔽暗号2');
  assert.ok(pageWxml.indexOf('activationPanel') > -1 && pageWxml.indexOf('bottom-sheet') > -1,
    '激活窗复用 bottom-sheet，两版共用');
  assert.ok(/wx:if="\{\{!standalone\}\}"/.test(pageWxml), '联机会员行按 standalone 隐藏');
  const wxmlCode = pageWxml.split('\n').filter(function (l) { return l.trim().indexOf('<!--') !== 0; }).join('\n');
  assert.strictEqual((wxmlCode.match(/解锁开关|本地解锁/g) || []).length, 0, '单机设置面板无解锁开关（真实代码）');
  // mode 与 app.json 一致性：当前默认 online 必须保留 system-admin 注册（切单机时才移除）
  const runtime = require('../src/config/runtime.js');
  const appJson = JSON.parse(fs.readFileSync('src/app.json', 'utf8'));
  const hasAdminPage = appJson.pages.indexOf('pages/system-admin/index') > -1;
  if (runtime.isStandalone()) {
    assert.strictEqual(hasAdminPage, false, '单机态 app.json 必须移除 system-admin（扫包）');
  } else {
    assert.strictEqual(hasAdminPage, true, '联机态 app.json 保留 system-admin');
  }
});

test('P1 评审修复：token 权益不依赖 VIP 记录 + grant 判定单一实现', function () {
  const fs = require('fs');
  const ms = require('../src/modules/pay/member-state.js');
  const payJs = fs.readFileSync('src/modules/pay/index.js', 'utf8');
  const gateJs = fs.readFileSync('src/modules/pay/unlock-gate.js', 'utf8');
  const localJs = fs.readFileSync('src/common/local-state.js', 'utf8');

  // Bug 2：token 用户无 pay_vip_state 记录时仍有效（hasTokenGrant 先于 entry 检查）
  resetStore();
  const futureDay = Math.floor(Date.now() / 86400000) + 30;
  global.wx.setStorageSync('pay_token_grants', { grants: [{ scope: 'layout-tools', e: futureDay }] });
  assert.strictEqual(ms.hasTokenGrant('layout-tools'), true, 'token grant 独立生效');
  assert.strictEqual(ms.isFresh('layout-tools'), true, '无 VIP 记录时 token 仍判有效（评审 bug 修复）');
  assert.strictEqual(ms.hasTokenGrant('palette'), false, '其它 scope 不误放行');
  global.wx.removeStorageSync('pay_token_grants');

  // grant 判定单一实现：local-state.grantValidFor 是唯一实现，两处都委托它
  assert.ok(/function grantValidFor\(scope\)/.test(localJs), 'grantValidFor 定义在 local-state');
  assert.ok(/localState\.grantValidFor\(scope\)/.test(payJs), 'pay.hasAccess 委托 grantValidFor');
  assert.ok(/localState\.grantValidFor\(scope\)/.test(gateJs), 'unlock-gate 委托 grantValidFor');
  assert.strictEqual((gateJs.match(/SCOPE_IDS|verifyGrant|getGrants/g) || []).length, 0,
    'unlock-gate 无自算 grant 逻辑（DRY）');

  // 占位公钥是合法 65 字节点（fail-safe 也不会因格式错误被忽略）
  const uc = require('../src/common/unlock-crypto.js');
  const pub = require('../src/common/unlock-public-key.js').PUBLIC_KEY_B64URL;
  assert.strictEqual(uc.b64urlToBytes(pub).length, 65, '占位公钥是合法 65 字节未压缩点');
});

test('P3 审核态双形态直通：联机云端关闸 / 单机新装试用期，所有 scope 点开即放行', function () {
  // 联机版（当前默认 online）：闸门关（pay_gate_enabled 缺省/false）→ hasAccess 全 true
  const runtime = require('../src/config/runtime.js');
  const pay = require('../src/modules/pay/index.js');
  resetStore();
  if (!runtime.isStandalone()) {
    assert.strictEqual(pay.isGateEnabled(), false, '联机默认闸关（提审前云端关闸同效）');
    ['layout-tools', 'minimalist_timer', 'palette', 'idphoto'].forEach(function (s) {
      assert.strictEqual(pay.hasAccess(s), true, '联机审核态 ' + s + ' 直通');
    });
    assert.strictEqual(pay.hasAccessAsync('palette') instanceof Promise, true, '异步补全返回 Promise');
  }
  // 静态断言：两版都不含 reviewMode 代码开关（过审靠云端闸 / 试用期，不靠写死直通）
  const rtJs = require('fs').readFileSync('src/config/runtime.js', 'utf8');
  assert.strictEqual(/reviewMode\s*[:=]/.test(rtJs), false, 'runtime.js 无 reviewMode 字段定义（注释里的说明不算）');
});

test('新建图标落位：当前桌面满则从桌面1起找第一个空位，全部满才在末尾新建桌面', function () {
  const pageModel = require('../src/model/page.js');
  const oldPage = global.Page;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
  }
  assert.ok(cfg && typeof cfg._placeNewItem === 'function', '页面应提供新建图标落位方法');

  function fullItems(prefix) {
    const arr = [];
    for (let i = 0; i < 24; i++) arr.push({ id: prefix + i, type: 'app', name: prefix + i, link: 'L' + i });
    return arr;
  }
  function mk(name, items) { return pageModel.create(items || [], { name: name }); }
  const ctx = {
    data: { pages: [] },
    _newPage: function (items, position) {
      return pageModel.create(items || [], { name: '桌面' + ((position || 0) + 1) });
    }
  };

  // 当前页满，桌面1满、桌面2差 1 格 → 落到桌面2，不新建桌面
  const pages = [mk('桌面1', fullItems('a')), mk('桌面2', fullItems('b').slice(0, 23)), mk('桌面3', [])];
  const at = cfg._placeNewItem.call(ctx, pages, { id: 'new1', type: 'app', name: '新1', link: 'L' }, 0);
  assert.strictEqual(at, 1, '应落到第一个有空位的桌面2');
  assert.strictEqual(pageModel.itemsOf(pages[1]).length, 24);
  assert.strictEqual(pageModel.itemsOf(pages[1])[23].id, 'new1');
  assert.strictEqual(pageModel.itemsOf(pages[2]).length, 0, '后面的空桌面不被动');
  assert.strictEqual(pages.length, 3, '不应新建桌面');

  // 当前页未满 → 直接留在当前页
  const pages2 = [mk('桌面1', fullItems('c')), mk('桌面2', [{ id: 'x', type: 'app', name: 'X', link: 'LX' }])];
  const at2 = cfg._placeNewItem.call(ctx, pages2, { id: 'new2', type: 'app', name: '新2', link: 'L' }, 1);
  assert.strictEqual(at2, 1);
  assert.strictEqual(pageModel.itemsOf(pages2[1]).length, 2);

  // 从桌面1开始找：桌面1空、当前页满 → 回到桌面1
  const pages3 = [mk('桌面1', []), mk('桌面2', fullItems('d'))];
  const at3 = cfg._placeNewItem.call(ctx, pages3, { id: 'new3', type: 'app', name: '新3', link: 'L' }, 1);
  assert.strictEqual(at3, 0, '应从桌面1起找第一个空位');
  assert.strictEqual(pageModel.itemsOf(pages3[0])[0].id, 'new3');

  // 全部满 → 末尾新建一页
  const pages4 = [mk('桌面1', fullItems('e')), mk('桌面2', fullItems('f'))];
  const at4 = cfg._placeNewItem.call(ctx, pages4, { id: 'new4', type: 'app', name: '新4', link: 'L' }, 1);
  assert.strictEqual(at4, 2, '全满才在末尾新建桌面');
  assert.strictEqual(pages4.length, 3);
  assert.strictEqual(pageModel.itemsOf(pages4[2])[0].id, 'new4');
});

// ---------- 新增图标：粘贴自动识别类型与名称 ----------
console.log('\n[新增图标粘贴自动识别]');
{
  const linkDetect = require('../src/utils/link-detect.js');

  test('识别小程序短链与公众号文章链接，并填入提取名或默认名', function () {
    assert.deepStrictEqual(linkDetect.detect('#小程序://腾讯文档/d9H9xhdlPgkYuVD'),
      { ok: true, kind: 'miniapp', field: 'link', name: '腾讯文档' });
    assert.deepStrictEqual(linkDetect.detect('https://mp.weixin.qq.com/s/_kKrIOTVTgrV6TT8Mf8MiQ'),
      { ok: true, kind: 'article', field: 'url', name: '新建文章' });
    assert.strictEqual(linkDetect.detect('https://mp.weixin.qq.com/s?__biz=abc&mid=1&sn=x').kind, 'article');
    assert.strictEqual(linkDetect.detect('#小程序://%E8%85%BE%E8%AE%AF%E6%96%87%E6%A1%A3/abc').name, '腾讯文档');
    assert.strictEqual(linkDetect.detect('https://mp.weixin.qq.com/s/abc?title=%E9%92%A2%E7%90%B4').name, '钢琴');
  });

  test('不支持的链接能识别出类型并用于提示文案', function () {
    assert.strictEqual(linkDetect.detect('https://music.163.com/song?id=1').hint, '音乐链接');
    assert.strictEqual(linkDetect.detect('https://y.qq.com/n/ryqq/songDetail/1').hint, '音乐链接');
    assert.strictEqual(linkDetect.detect('wx32431e4d2e38cc7b').hint, '小程序 AppID');
    assert.strictEqual(linkDetect.detect('https://www.baidu.com').hint, '网页链接');
    assert.strictEqual(linkDetect.detect('https://weixin.qq.com/sph/AsK4mQhik7').hint, '视频号链接');
    assert.strictEqual(linkDetect.detect('随便一段文字').hint, '');
    assert.ok(/音乐链接/.test(linkDetect.unsupportedMessage(linkDetect.detect('https://music.163.com/song?id=1'))));
    assert.ok(/暂不支持视频号链接/.test(linkDetect.unsupportedMessage(linkDetect.detect('https://weixin.qq.com/sph/AsK4mQhik7'))));
    assert.ok(/仅支持小程序和公众号文章链接/.test(linkDetect.unsupportedMessage(linkDetect.detect('随便一段文字'))));
  });

  test('新增粘贴：自动切类型、填链接与名称；不支持则弹窗且不改动表单；编辑态不变', function () {
    const oldPage = global.Page;
    let cfg = null;
    global.Page = function (c) { cfg = c; };
    try {
      const indexPath = require.resolve('../src/pages/index/index.js');
      delete require.cache[indexPath];
      require(indexPath);
    } finally {
      global.Page = oldPage;
    }
    assert.ok(cfg && typeof cfg.pasteNewLink === 'function');
    const oldWx = global.wx;
    let clip = '';
    let modal = null;
    global.wx = Object.assign(createWxMock(), {
      getClipboardData: function (o) { o.success({ data: clip }); },
      showModal: function (o) { modal = o; },
      vibrateShort: function () {}
    });
    try {
      const page = {
        data: { settingMode: 'new', newKind: 'miniapp', setting: {} },
        _fieldsForKind: function (kind) { return kind === 'article' ? [{ key: 'url' }] : []; },
        setData: function (o) {
          Object.keys(o).forEach(function (k) {
            if (k.indexOf('setting.') === 0) {
              page.data.setting[k.slice(8)] = o[k];
            } else {
              page.data[k] = o[k];
            }
          });
        }
      };
      // 当前选中小程序，粘贴文章链接 → 自动切文章、填 url、默认名「新建文章」
      clip = 'https://mp.weixin.qq.com/s/abc123';
      cfg.pasteNewLink.call(page);
      assert.strictEqual(page.data.newKind, 'article');
      assert.strictEqual(page.data.setting.url, clip);
      assert.strictEqual(page.data.setting.name, '新建文章');
      assert.strictEqual(modal, null, '支持的链接不应弹窗');

      // 再粘贴小程序短链 → 切回小程序、提取名称
      clip = '#小程序://网易云音乐听歌/OmQUwB4mHH166eH';
      cfg.pasteNewLink.call(page);
      assert.strictEqual(page.data.newKind, 'miniapp');
      assert.strictEqual(page.data.setting.link, clip);
      assert.strictEqual(page.data.setting.name, '网易云音乐听歌');

      // 不支持的链接：弹窗带上识别出的类型，表单不变
      clip = 'https://music.163.com/song?id=1';
      const before = JSON.stringify(page.data.setting);
      cfg.pasteNewLink.call(page);
      assert.ok(modal && modal.title === '不支持的链接' && /音乐链接/.test(modal.content));
      assert.strictEqual(JSON.stringify(page.data.setting), before);
      assert.strictEqual(page.data.newKind, 'miniapp');

      // 编辑态：pasteAppid 仍按当前类型写入对应字段、不覆盖已有名称、不切类型
      modal = null;
      clip = 'https://mp.weixin.qq.com/s/xyz';
      const editPage = {
        data: { settingMode: 'edit', newKind: 'miniapp', setting: { kind: 'miniapp', name: '我原来的名字' } },
        _fieldsForKind: function () { return []; },
        setData: function (o) {
          Object.keys(o).forEach(function (k) {
            if (k.indexOf('setting.') === 0) {
              editPage.data.setting[k.slice(8)] = o[k];
            } else {
              editPage.data[k] = o[k];
            }
          });
        }
      };
      cfg.pasteAppid.call(editPage, { currentTarget: { dataset: { field: 'link' } } });
      assert.strictEqual(editPage.data.setting.link, clip, '编辑态按 data-field 写入');
      assert.strictEqual(editPage.data.setting.name, '我原来的名字', '编辑态不覆盖已有名称');
      assert.strictEqual(editPage.data.newKind, 'miniapp', '编辑态不自动切类型');
      assert.strictEqual(modal, null);
    } finally {
      global.wx = oldWx;
    }
  });
}

test('新增默认态：通用「链接」首行粘贴入口，未识别前不默认小程序表单', function () {
  const fs = require('fs');
  const path = require('path');
  const root = '/Users/Richard/Projects/miniprogram-manager';
  const wxml = fs.readFileSync(path.join(root, 'src/pages/index/index.wxml'), 'utf8');
  const panel = wxml.slice(wxml.indexOf('class="setting-panel"'), wxml.indexOf('<view class="guide-mask'));
  assert.ok(/class="setting-save setting-paste-link"[^>]*hover-class="setting-save-hover"[^>]*catchtap="pasteNewLink">粘贴链接/.test(panel),
    '新增面板第一行应有通用「粘贴链接」按钮');
  assert.ok(panel.indexOf('class="setting-paste-link"') < panel.indexOf('class="setting-kind-row"'),
    '粘贴链接按钮应位于图标类型胶囊之前');
  assert.ok(/<block wx:if="\{\{settingMode !== 'new' \|\| newKind\}\}\">/.test(panel),
    '未识别/未手选类型前不展开表单');
  assert.ok(!/setting\.kind === 'miniapp' \|\| !setting\.kind/.test(panel),
    '新增空草稿不得命中小程序链接块');

  const oldPage = global.Page;
  let cfg = null;
  global.Page = function (c) { cfg = c; };
  try {
    const indexPath = require.resolve('../src/pages/index/index.js');
    delete require.cache[indexPath];
    require(indexPath);
  } finally {
    global.Page = oldPage;
  }
  assert.strictEqual(cfg.data.newKind, '', 'newKind 默认不预选小程序');
  const p = {
    data: {},
    setData: function (o) { Object.assign(this.data, o); }
  };
  cfg.openNewSetting.call(p);
  assert.strictEqual(p.data.settingMode, 'new');
  assert.strictEqual(p.data.newKind, '', '打开新增面板默认为通用链接态');
  assert.strictEqual(p.data.setting.link, undefined, '不预填小程序链接字段');
  assert.deepStrictEqual(p.data.settingFields, []);
});

// ---------- 已撤回视频号视频类型（防回归） ----------
console.log('\n[视频号类型撤回]');
{
  const itemKinds = require('../src/registry/item-kinds.js');
  const linkDetect = require('../src/utils/link-detect.js');
  const fs = require('fs');
  const path = require('path');
  const root = '/Users/Richard/Projects/miniprogram-manager';

  test('注册表不注册 channels，可创建类型仅小程序与文章', function () {
    assert.strictEqual(itemKinds.get('channels'), null);
    assert.deepStrictEqual(
      itemKinds.all().filter(function (k) { return k.creatable; }).map(function (k) { return k.id; }),
      ['miniapp', 'article']);
  });

  test('视频号链接粘贴返回不支持提示，不进入表单', function () {
    const sph = linkDetect.detect('https://weixin.qq.com/sph/AsK4mQhik7');
    assert.strictEqual(sph.ok, false);
    assert.strictEqual(sph.hint, '视频号链接');
    assert.ok(/暂不支持视频号链接，目前仅支持小程序和公众号文章链接/.test(linkDetect.unsupportedMessage(sph)));
    const feed = linkDetect.detect('https://channels.weixin.qq.com/p/feed/f1?finderUserName=sphABC');
    assert.strictEqual(feed.ok, false);
    assert.strictEqual(feed.hint, '视频号链接');
  });

  test('WXML 纯 tap 分支仅文章，出厂配置与初始化无 channels', function () {
    const wxml = fs.readFileSync(path.join(root, 'src/pages/index/index.wxml'), 'utf8');
    assert.strictEqual((wxml.match(/wx:if="\{\{item\.kind === 'article' && !editing\}\}"/g) || []).length, 2);
    assert.strictEqual((wxml.match(/wx:if="\{\{child\.kind === 'article' && !folderEditing\}\}"/g) || []).length, 1);
    assert.ok(!/channels/.test(wxml));
    const init = fs.readFileSync(path.join(root, 'src/config/desktop.init.js'), 'utf8');
    const desktopInit = fs.readFileSync(path.join(root, 'src/services/desktop-init.js'), 'utf8');
    assert.ok(!/channels/.test(init));
    assert.ok(!/makeChannels|'channels'/.test(desktopInit));
  });
}


console.log('\n汇总: PASS=' + passed + '  SKIP=' + skipped + '  FAIL=' + failed);
