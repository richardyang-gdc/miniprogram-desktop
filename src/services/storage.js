/**
 * 唯一持久化入口（阶段一）
 *
 * 优先级（P0.5）：home_state_v3 存在且 version 合法（===3）为权威；
 * 缺失/损坏才回退旧 key 并走 migrator。
 * 写入：每次 saveState 写 home_state_v3，同时用 toLegacy 把旧 key 双写为 legacy 结构，
 * 保证任何时候回退旧版本代码都能读到未变的数据。
 */

const appItem = require('../model/app-item.js');
const pageModel = require('../model/page.js');
const migrator = require('../services/migrator.js');
const { defaultLayout, DOCK_IDS } = require('../utils/apps.js');

const STATE_KEY = 'home_state_v3';
/** 结构版本：v4 起 pages 为 [{ id, name, items }] */
const STATE_VERSION = 4;
const LEGACY_KEYS = {
  pages: 'home_pages_v1',
  layout: 'home_layout_v2',
  dockItems: 'dock_items_v1',
  dockIds: 'dock_ids_v1',
  recent: 'recent_apps_v1',
  realApps: 'real_apps_v1',
  theme: 'home_theme_v1'
};

function get(key) {
  try { return wx.getStorageSync(key); } catch (e) { return ''; }
}
function set(key, value) {
  try { wx.setStorageSync(key, value); return true; } catch (e) { return false; }
}

function defaultState() {
  return {
    version: STATE_VERSION,
    pages: [pageModel.create([], { name: pageModel.defaultName(0) })],
    dock: [], recent: [], settings: { theme: 'dark' }, features: {}
  };
}

// 旧 key 读取 + 组装 migrator 输入
function readLegacyRaw() {
  const rawPages = get(LEGACY_KEYS.pages);
  const rawLayout = get(LEGACY_KEYS.layout);
  const rawDockItems = get(LEGACY_KEYS.dockItems);
  const rawDockIds = get(LEGACY_KEYS.dockIds);
  const rawRecent = get(LEGACY_KEYS.recent);
  const rawTheme = get(LEGACY_KEYS.theme);
  const rawRealApps = get(LEGACY_KEYS.realApps);

  return {
    version: 1,
    pages: Array.isArray(rawPages) ? rawPages : [],
    // 两个 key 都缺失代表首次安装：用默认清单（与原 loadLayout 行为一致）
    legacyLayout: Array.isArray(rawLayout) ? rawLayout : defaultLayout(),
    dock: Array.isArray(rawDockItems) ? rawDockItems.filter(function (it) { return it && it.id; }).slice(0, 4) : [],
    legacyDockIds: Array.isArray(rawDockIds) ? rawDockIds : DOCK_IDS.slice(),
    recent: Array.isArray(rawRecent) ? rawRecent.filter(function (r) { return r && r.id; }).slice(0, 20) : [],
    settings: { theme: rawTheme === 'light' ? 'light' : 'dark' },
    features: {},
    realAppsDone: rawRealApps === true || rawRealApps === 1 || rawRealApps === '1'
  };
}

// 页结构判定：v3 的裸数组与 v4 的页对象都算合法（v3 会走迁移升级）
function isPageList(pages) {
  return Array.isArray(pages) && pages.length > 0 && pages.every(function (page) {
    return Array.isArray(page) || pageModel.isPage(page);
  });
}

// 校验权威 state 结构：字段齐全且页结构可识别，否则视为损坏
function isAuthoritative(state) {
  return !!state && (state.version === 3 || state.version === STATE_VERSION) &&
    isPageList(state.pages) &&
    Array.isArray(state.dock) &&
    Array.isArray(state.recent) &&
    !!state.settings && typeof state.settings === 'object';
}

/**
 * 读取统一状态。
 * 权威 key 合法 → 直接用；否则从旧 key 组装并迁移，落盘回权威 key。
 */
function loadState() {
  const raw = get(STATE_KEY);
  if (raw && typeof raw === 'object') {
    try {
      if (isAuthoritative(raw)) {
        // 权威数据仍做防御性规整（设置唯一、Dock ≤4），主题以权威 key 为准
        const guarded = migrator.migrate(raw);
        guarded.settings.theme = guarded.settings.theme === 'light' ? 'light' : 'dark';
        // 规整结果写回权威 key + 双写旧 key，保证回退版本任何时候都读到一致数据
        saveState(guarded);
        return guarded;
      }
    } catch (e) {
      // 损坏则回退旧 key
    }
  }

  const legacy = readLegacyRaw();
  let state;
  try {
    state = migrator.migrate(legacy);
  } catch (e) {
    state = defaultState();
  }
  state.settings.theme = legacy.settings.theme;
  // 迁移结果立即写回权威 key 与全部旧 key，避免每次冷启动重复迁移
  saveState(state, { realAppsDone: true });
  return state;
}

/**
 * 落盘统一入口：权威 key + 旧 key 全量双写（legacy 结构）。
 * options.realAppsDone 仅供迁移路径写回 real_apps_v1 标记，业务调用不需要传。
 */
function saveState(state, options) {
  const s = state || defaultState();
  // 阶段二：所有写入权威 key 的图标都经过 sync，补 kind/style/data 权威字段；
  // 扁平镜像字段同步保留，WXML 与现有逻辑零改动。
  // v4：页是对象，items 单独 sync；id/name 原样保留（name 允许空串）
  const pages = pageModel.normalize(s.pages).map(function (page) {
    return { id: page.id, name: page.name, items: appItem.syncItems(page.items) };
  });
  const dock = appItem.syncList((s.dock || []).slice(0, 4));
  const recent = (s.recent || []).slice(0, 20);
  const theme = (s.settings && s.settings.theme) === 'light' ? 'light' : 'dark';
  const normalized = {
    version: STATE_VERSION,
    pages: pages,
    dock: dock,
    recent: recent,
    settings: Object.assign({}, s.settings || {}, { theme: theme }),
    features: s.features || {}
  };

  set(STATE_KEY, normalized);

  // 旧 key 双写：内容必须是 legacy 结构（toLegacy 剥离 kind/style/data），
  // 且页结构要退回 v3 的二维数组——旧版本代码不认识页对象
  const legacyPages = appItem.toLegacyList(pages.map(function (page) { return page.items; }));
  const legacyDock = appItem.toLegacyList(dock);
  set(LEGACY_KEYS.pages, legacyPages);
  set(LEGACY_KEYS.layout, migrator.flatten(legacyPages));
  set(LEGACY_KEYS.dockItems, legacyDock);
  set(LEGACY_KEYS.dockIds, legacyDock.map(function (it) { return it.id; }));
  set(LEGACY_KEYS.recent, recent);
  set(LEGACY_KEYS.theme, theme);
  // real_apps_v1 标记始终双写为 true：能走到 saveState 说明数据已完成升级，
  // 回退旧版本时不应再重复执行一次性升级逻辑。
  set(LEGACY_KEYS.realApps, true);

  return normalized;
}

/**
 * 序列化 state：JSON 含 app / version / exportedAt / state。
 * 直接序列化整个 state（含 features），供本地快照备份使用；未来新增功能数据自动覆盖。
 */
function exportState(state) {
  return JSON.stringify({
    app: 'miniprogram-manager',
    version: STATE_VERSION,
    exportedAt: new Date().toISOString(),
    state: state
  });
}

/**
 * 反序列化 state：解析 → 结构校验 → migrator → 落盘（供快照恢复使用）。
 * 错误返回 { ok:false, error }，且不改动现有数据。
 */
function importState(text, currentState) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: 'JSON 格式不正确，导入已取消' };
  }
  if (!payload || typeof payload !== 'object' || !payload.state || typeof payload.state !== 'object') {
    return { ok: false, error: '文件内容不是有效的配置，导入已取消' };
  }
  const incoming = payload.state;
  if (!Array.isArray(incoming.pages) || !Array.isArray(incoming.dock)) {
    return { ok: false, error: '配置缺少桌面或 Dock 数据，导入已取消' };
  }

  let migrated;
  try {
    migrated = migrator.migrate(Object.assign({}, incoming, { version: incoming.version || 1 }));
  } catch (e) {
    return { ok: false, error: '配置版本无法识别，导入已取消' };
  }
  // 校验通过后才落盘
  const saved = saveState(migrated, { realAppsDone: true });
  return { ok: true, state: saved };
}

function countItems(state) {
  let n = 0;
  (state.pages || []).forEach(function (page) { n += pageModel.itemsOf(page).length; });
  return n;
}

module.exports = {
  STATE_KEY: STATE_KEY,
  STATE_VERSION: STATE_VERSION,
  LEGACY_KEYS: LEGACY_KEYS,
  loadState: loadState,
  saveState: saveState,
  exportState: exportState,
  importState: importState,
  countItems: countItems,
  defaultState: defaultState
};
