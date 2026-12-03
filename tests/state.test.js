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
  assert.strictEqual(saved.version, 4);
  const loaded = storage.loadState();
  // 系统功能由注册表保证必然存在（timer 会补到桌面第一页），比对其余数据往返无损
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
  assert.deepStrictEqual(loaded.features, state.features);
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
const features = require('../src/registry/features.js');

test('阶段二：默认 APPS 全量 fromLegacy→sync→toLegacy 往返无损', function () {
  const apps = require('../src/utils/apps.js').defaultLayout();
  apps.forEach(function (raw) {
    const original = JSON.parse(JSON.stringify(raw));
    const roundTrip = appItem.toLegacy(appItem.sync(appItem.fromLegacy(raw)));
    assert.deepStrictEqual(roundTrip, original, '图标 ' + raw.id + ' 往返后字段不一致');
  });
});

test('阶段二：kind 判定正确（miniapp / folder / system）', function () {
  assert.strictEqual(appItem.detectKind({ id: 'a', type: 'app' }), 'miniapp');
  assert.strictEqual(appItem.detectKind({ id: 'f', type: 'folder', children: [] }), 'folder');
  assert.strictEqual(appItem.detectKind({ id: 'settings', system: true }), 'system');
  assert.strictEqual(appItem.detectKind({ id: 'x', kind: 'official' }), 'miniapp', '未注册 kind 兜底为小程序');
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

test('阶段二：类型注册表覆盖 6 kind，未知 kind 有兜底', function () {
  ['miniapp', 'system', 'folder', 'article', 'widget', 'timer'].forEach(function (k) {
    assert.strictEqual(kinds.has(k), true, '未注册 kind: ' + k);
    assert.ok(kinds.get(k).label);
  });
  assert.strictEqual(kinds.get('unknown'), null);
});

test('系统功能架构：注册表统一 launch 接口，timer 不进新增、不可删除、清掉重建到桌面第一页', function () {
  // 两条系统功能均已声明，行为接口统一为 launch(page,item)
  assert.deepStrictEqual(systemFeatures.ids(), ['settings', 'timer']);
  systemFeatures.all().forEach(function (f) {
    assert.strictEqual(typeof f.launch, 'function', f.id + ' 必须提供 launch 抽象接口');
    assert.strictEqual(f.restore, f.id === 'timer' ? 'rebuild' : 'keep');
  });
  assert.strictEqual(systemFeatures.get('timer').name, '极简定时', 'timer 名称应为极简定时');
  assert.strictEqual(systemFeatures.get('timer').icon, '/assets/icons/clock.jpg');
  assert.strictEqual(systemFeatures.isSystem('timer'), true);
  assert.strictEqual(systemFeatures.isSystem('unknown'), false);
  // item-kinds 的 timer 仅作旧数据兼容：不再 creatable、不再 launch
  const handler = kinds.get('timer');
  assert.strictEqual(handler.creatable, undefined, 'timer 不得出现在新增面板');
  assert.strictEqual(handler.launch, undefined, 'timer 行为应只在注册表');
  assert.strictEqual(handler.canDelete, false, 'timer 不可删除');
  // 注册表 launch：settings 调 page.openThemePanel；timer 走 wx.navigateTo
  let called = 0;
  systemFeatures.get('settings').launch({ openThemePanel: function () { called++; } }, null);
  assert.strictEqual(called, 1, 'settings launch 应调页面主题面板');
  let navigated = null;
  const oldNavigate = global.wx.navigateTo;
  global.wx.navigateTo = function (o) { navigated = o; };
  try {
    systemFeatures.get('timer').launch(null, null);
    assert.ok(navigated && navigated.url === '/pages/timer/index', '应跳定时器页面');
  } finally {
    global.wx.navigateTo = oldNavigate;
  }
  // 归一化：旧的 timer 图标（散在桌面第二页/文件夹/Dock）全部清掉，重建到桌面第一页
  const pages = [[{ id: 'a', type: 'app' }], [{ id: 'timer', type: 'app', name: '旧定时器' }], [
    { id: 'f', type: 'folder', children: [{ id: 'timer', type: 'app', name: '旧定时器2' }] }
  ]];
  const dock = [{ id: 'timer', type: 'app', name: '旧定时器3' }];
  const out = systemFeatures.normalizeSystemFeatures(pages, dock);
  let timerCount = 0;
  let timerAt = null;
  out.pages.forEach(function (page, pi) {
    (page || []).forEach(function (it, ii) {
      if (it && it.id === 'timer') { timerCount++; timerAt = { page: pi, index: ii }; }
      if (it && it.type === 'folder') (it.children || []).forEach(function (c) { if (c && c.id === 'timer') timerCount++; });
    });
  });
  out.dock.forEach(function (it) { if (it && it.id === 'timer') timerCount++; });
  assert.strictEqual(timerCount, 1, '全局只应剩一个 timer');
  assert.strictEqual(timerAt.page, 0, 'timer 应重建在桌面第一页');
  assert.strictEqual(out.pages[0][timerAt.index].name, '极简定时', '重建后应为标准名称');
  assert.strictEqual(out.pages[0][timerAt.index].kind, 'system');
  // app.json 注册页面
  const appJson = JSON.parse(require('fs').readFileSync('/Users/Richard/Projects/miniprogram-manager/src/app.json', 'utf8'));
  assert.strictEqual(appJson.pages.indexOf('pages/timer/index') > -1, true, 'app.json 应注册 timer 页面');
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
    assert.strictEqual(typeof handler.launch, 'function', k + ' 应提供直跳');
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

test('阶段四：launcher 通过 handler.launch 直跳文章', function () {
  const calls = [];
  const oldArticle = global.wx.openOfficialAccountArticle;
  global.wx.openOfficialAccountArticle = function (o) { calls.push({ type: 'article', url: o.url }); o.success && o.success({}); };
  try {
    assert.strictEqual(launcher.launch({ kind: 'article', name: '测试文', url: 'https://mp.weixin.qq.com/s/x' }, {}).action, 'launched');
    assert.deepStrictEqual(calls, [
      { type: 'article', url: 'https://mp.weixin.qq.com/s/x' }
    ]);
  } finally {
    global.wx.openOfficialAccountArticle = oldArticle;
  }
});

test('阶段二：launcher 对 folder/system 返回 action，不执行跳转', function () {
  assert.strictEqual(launcher.launch({ kind: 'folder' }, null).action, 'folder');
  assert.strictEqual(launcher.launch({ kind: 'system', id: 'settings' }, null).action, 'system');
  assert.strictEqual(launcher.launch(null, null).action, 'invalid');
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
  assert.strictEqual(/onLinkTouchStart\(\) \{/.test(js), true);
  assert.strictEqual(/onFolderLinkTouchStart\(e\) \{/.test(js), true);
  // 其它类型的完整手势分支仍保留，普通图标行为不变
  assert.strictEqual(/catchtouchmove="onItemTouchMove"/.test(wxml), true);
  assert.strictEqual(/catchtouchmove="onFolderItemTouchMove"/.test(wxml), true);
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
    const result = launcher.launch({ id: 'qq', name: 'QQ音乐', kind: 'miniapp', link: '#小程序://QQ音乐/x' }, {});
    assert.strictEqual(result.action, 'launched');
    assert.deepStrictEqual(calls, [{ type: 'navigate', shortLink: '#小程序://QQ音乐/x' }]);
  } finally {
    global.wx.navigateToMiniProgram = oldNavigate;
    global.wx.showModal = oldModal;
  }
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
  // hidden 的 openTheme 仍不渲染
  assert.strictEqual(ids.indexOf('openTheme'), -1);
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
  assert.ok(/^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(list[0].label), '时间标签格式应可读');
  // 快照文本排除 backup 自身，避免嵌套膨胀
  const payload = JSON.parse(list[0].text);
  assert.strictEqual(payload.state.features.backup, undefined, '快照不应嵌套 backup 列表');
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

skip('确认弹窗属 UI 行为，放入真机验收（导出/导入二次确认不在此测）');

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

console.log('\n汇总: PASS=' + passed + '  SKIP=' + skipped + '  FAIL=' + failed);
