/**
 * 唯一持久化入口（阶段一）
 *
 * 优先级（P0.5）：home_state_v3 存在且 version 合法（===3）为权威；
 * 缺失/损坏才回退旧 key 并走 migrator。
 * 写入：每次 saveState 写 home_state_v3，同时用 toLegacy 把旧 key 双写为 legacy 结构，
 * 保证任何时候回退旧版本代码都能读到未变的数据。
 *
 * 出厂基线（R1）：loadState 是唯一读取入口，也是唯一初始化入口。
 * 配置来自 config/desktop.init.js，经 model/manifest.js 校验/签名，
 * 由 services/desktop-init.js 执行 full（首次安装）/ sync（发版增量）。
 * 配置校验失败时 policy 传空、引擎不启动 → 零副作用、不白屏。
 * 系统图标显隐经 migrator.migrate → system-features(policy) 生效。
 */

const appItem = require('../model/app-item.js');
const pageModel = require('../model/page.js');
const migrator = require('../services/migrator.js');
const manifest = require('../model/manifest.js');
const desktopInit = require('./desktop-init.js');
const placeholderCleanup = require('./placeholder-cleanup.js');
const themesConfig = require('../config/themes.js');
const runtime = require('../config/runtime.js');
const localState = require('../common/local-state.js');

const STATE_KEY = 'home_state_v3';
// 系统管理图标显隐：本机管理员标记（与 modules/admin/admin.config.js 的 adminStorageKey 同值）。
// 只用于 policy 显隐提升，永不参与授权判定；不 require admin 模块，避免依赖 pay/cloud-client。
const ADMIN_FLAG_KEY = 'pay_is_admin';
// 上架目录的本机缓存（管理员保存上架时写 / 所有用户冷启动从云端同步）。
// 所有用户的内置功能图标显隐都读它，不参与授权。
// 与 modules/admin 约定：缓存是一维数组 [{featureId, published, ...}]。
const CATALOG_CACHE_KEY = 'pay_catalog_cache';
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

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/**
 * 系统管理隐藏图标的显隐提升（设计 §5.4.3）：
 * policy 由出厂配置生成时，注册表里未列出的 system_admin 默认 visible:false（普通用户不可见）。
 * 管理员在本机通过暗号2 验证后写入 pay_is_admin=true，这里把该图标提升为显示（桌面1）。
 * - 只读本机标记，不参与任何授权；授权一律由云函数按 ADMIN_OPENIDS 现取现查。
 * - 不修改出厂配置/配置签名，只改内存中的 policy 对象；配置校验失败(policy 为空)时零副作用。
 */
function applyAdminPolicy(policy) {
  if (!policy || typeof policy !== 'object') return policy;
  // 单机版：只读出厂策略，跳过云端目录覆盖与管理员提权（零云依赖，system_admin 因出厂未列而隐藏）
  if (runtime.isStandalone()) return policy;
  let admin = false;
  try { admin = wx.getStorageSync(ADMIN_FLAG_KEY) === true; } catch (e) { admin = false; }
  // system_admin 始终只管理员可见（独立标记，与上架目录无关）
  if (admin && policy.system_admin) {
    policy.system_admin.visible = true;
    policy.system_admin.home = 'desktop';
    policy.system_admin.desktopIndex = 0;
  }
  // 所有用户（含管理员）一律按本机上架目录决定内置功能显隐（目录由首页冷启动从云端同步到本机）：
  //   published=true  → 可见
  //   published=false → 隐藏（管理员也不例外：要测试就先上架，靠白名单会员身份使用）
  // 管理员身份只保留「system_admin 入口可见」这一项特权（见上），不放大功能显隐。
  // 缓存缺失 → 不改动（保持出厂基线：仅 settings 显，其余内置功能全部隐藏）。
  // settings 恒显、system_admin 由上面单独控制，均不参与此处覆盖。
  let catalog = null;
  try { catalog = wx.getStorageSync(CATALOG_CACHE_KEY); } catch (e) { catalog = null; }
  if (Array.isArray(catalog)) {
    catalog.forEach(function (row) {
      if (!row || !row.featureId) return;
      const id = row.featureId;
      if (id === 'settings' || id === 'system_admin' || !policy[id]) return;
      policy[id].visible = (row.published === true);
      if (policy[id].visible) {
        policy[id].home = 'desktop';
        if (typeof policy[id].desktopIndex !== 'number') policy[id].desktopIndex = 0;
      }
    });
  }
  return policy;
}

// 保存上架目录到本机缓存（管理员保存上架 / 首页冷启动同步云端时调用；只驱动图标显隐，不参与授权）。
function saveCatalogCache(catalog) {
  try { wx.setStorageSync(CATALOG_CACHE_KEY, Array.isArray(catalog) ? catalog : []); return true; }
  catch (e) { return false; }
}

// 当前生效的系统图标策略（出厂策略 + 上架目录覆盖），供导入解析与重置共用，
// 保证恢复 / 导入 / 重置 / 冷启动四条路径都走同一套显隐归一化。
function currentSystemPolicy() {
  const m = manifest.load();
  return applyAdminPolicy(m.ok ? m.systemPolicy : undefined);
}

// 目录是否与本机缓存一致（简单串行比较，目录是小数组）。null/异常视为不一致。
function catalogCacheEquals(catalog) {
  if (!Array.isArray(catalog)) return false;
  try {
    const cached = wx.getStorageSync(CATALOG_CACHE_KEY);
    return JSON.stringify(cached) === JSON.stringify(catalog);
  } catch (e) { return false; }
}

// 自动备份标签的完整时间前缀：YYYY-MM-DD HH:mm:ss
function formatFullTime(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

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
    dock: [], recent: [], settings: { theme: 'dark', dockShowName: false }, features: {}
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
    // 两个 key 都缺失代表首次安装：无旧数据，由出厂配置 full 全量铺桌面
    legacyLayout: Array.isArray(rawLayout) ? rawLayout : [],
    dock: Array.isArray(rawDockItems) ? rawDockItems.filter(function (it) { return it && it.id; }).slice(0, 4) : [],
    legacyDockIds: Array.isArray(rawDockIds) ? rawDockIds : [],
    recent: Array.isArray(rawRecent) ? rawRecent.filter(function (r) { return r && r.id; }).slice(0, 20) : [],
    settings: { theme: themesConfig.normalize(rawTheme) },
    features: {},
    realAppsDone: rawRealApps === true || rawRealApps === 1 || rawRealApps === '1'
  };
}

// 首次安装 / 清缓存：权威 key 与全部旧 key 都不存在。
// 只有这种情况才按出厂配置全量铺桌面；已有数据的设备一律走增量 sync。
function isFreshInstall() {
  return !get(STATE_KEY) &&
    !get(LEGACY_KEYS.pages) && !get(LEGACY_KEYS.layout) &&
    !get(LEGACY_KEYS.dockItems) && !get(LEGACY_KEYS.dockIds);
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
  // 单机版首次启动：写 install_time / local_uid / unlock_enabled（缺失才写，不覆盖；不碰旧 key）
  // local_unlock_enabled 由发版常量预置（默认 true=第 31 天起需激活码），UI 无修改入口
  if (runtime.isStandalone()) localState.initIfNeeded(true);
  // 出厂配置：校验失败时 policy 为 undefined，migrate 走原有行为、引擎不启动（零副作用、不白屏）
  const m = manifest.load();
  const policy = applyAdminPolicy(m.ok ? m.systemPolicy : undefined);
  const raw = get(STATE_KEY);
  let state = null;
  let fresh = false;

  if (raw && typeof raw === 'object') {
    try {
      if (isAuthoritative(raw)) {
        // 权威数据仍做防御性规整（设置唯一、Dock ≤4、系统图标按配置显隐），主题以权威 key 为准
        state = migrator.migrate(raw, policy);
        state.settings.theme = themesConfig.normalize(state.settings.theme);
        // Dock 应用名称显隐：缺省/旧数据一律不显示，保持出厂默认一致
        state.settings.dockShowName = state.settings.dockShowName === true;
      }
    } catch (e) {
      state = null; // 损坏则回退旧 key
    }
  }

  if (!state) {
    fresh = isFreshInstall();
    const legacy = readLegacyRaw();
    try {
      state = migrator.migrate(legacy, policy);
    } catch (e) {
      state = defaultState();
    }
    state.settings.theme = legacy.settings.theme;
    state.settings.dockShowName = false;
  }

  // 数据层占位图标一次性清理（R2.5）：只对已有数据的设备跑一次。
  // 有可删图标时先自动留一份快照（设置→恢复可一键还原），再写一次性标记防重复清理。
  if (m.ok && !fresh && !placeholderCleanup.isDone(state)) {
    const doomed = placeholderCleanup.findStale(state);
    if (doomed.length) autoSnapshot(state, '清理无效图标前自动备份');
    const cleaned = placeholderCleanup.apply(state);
    placeholderCleanup.markDone(state, cleaned.removed);
  }

  // 出厂基线：首次安装/清缓存走 full 全量铺桌面；已有数据走 sync 增量（签名一致则跳过）
  if (m.ok) {
    state = desktopInit.apply(state, m, {
      mode: fresh ? 'full' : 'sync',
      signature: m.signature
    }).state;
  }

  // 落盘权威 key + 双写全部旧 key（原有行为不变，保证任何时刻回退旧版本都能读到一致数据）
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
    const out = { id: page.id, name: page.name, items: appItem.syncItems(page.items) };
    // 出厂基线的桌面ID：可选元数据，老 v4 页没有就不写
    if (page.key !== undefined) out.key = page.key;
    return out;
  });
  const dock = appItem.syncList((s.dock || []).slice(0, 4));
  const recent = (s.recent || []).slice(0, 20);
  const theme = themesConfig.normalize(s.settings && s.settings.theme);
  const normalized = {
    version: STATE_VERSION,
    pages: pages,
    dock: dock,
    recent: recent,
    settings: Object.assign({}, s.settings || {}, {
      theme: theme,
      dockShowName: !!(s.settings && s.settings.dockShowName)
    }),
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
    return { ok: false, error: '配置缺少桌面或程序坞数据，导入已取消' };
  }

  const m = manifest.load();
  const policy = applyAdminPolicy(m.ok ? m.systemPolicy : undefined);
  let migrated;
  try {
    migrated = migrator.migrate(Object.assign({}, incoming, { version: incoming.version || 1 }), policy);
  } catch (e) {
    return { ok: false, error: '配置版本无法识别，导入已取消' };
  }
  // 恢复快照后把出厂基线签名提升为当前配置值：
  // 保证「恢复到历史快照」所见即所得，不会被下一次冷启动的 sync 追加图标。
  if (m.ok) {
    migrated.features = migrated.features || {};
    const prev = migrated.features[manifest.FEATURE_KEY] || {};
    migrated.features[manifest.FEATURE_KEY] = {
      signature: m.signature,
      appliedIds: Array.isArray(prev.appliedIds) ? prev.appliedIds : [],
      lastInitAt: Number(prev.lastInitAt) || Date.now()
    };
    // 与签名提升同理：恢复快照后不再重复清理占位图标，保证「恢复所见即所得」。
    const ck = placeholderCleanup.CLEANUP_KEY;
    const prevCleanup = migrated.features[ck] || {};
    migrated.features[ck] = {
      done: true,
      removed: Array.isArray(prevCleanup.removed) ? prevCleanup.removed : [],
      at: Number(prevCleanup.at) || Date.now()
    };
  }
  // 校验通过后才落盘
  const saved = saveState(migrated, { realAppsDone: true });
  return { ok: true, state: saved };
}

/**
 * 操作前自动留一份快照（写进 state.features.backup，用户可在设置→恢复里一键还原）。
 * 不 require features/backup.js：该模块依赖 storage，会形成循环依赖。
 * 快照文本排除 backup 自身，避免嵌套膨胀（与 backup.js 的 snapshotText 同规则）。
 */
function autoSnapshot(state, label) {
  const plainFeatures = Object.assign({}, state.features || {});
  delete plainFeatures.backup;
  const plain = Object.assign({}, state, { features: plainFeatures });
  const prev = (state.features && state.features.backup &&
    Array.isArray(state.features.backup.snapshots)) ? state.features.backup.snapshots : [];
  const now = Date.now();
  state.features = state.features || {};
  state.features.backup = {
    snapshots: [{
      id: 'auto_' + now + '_' + Math.random().toString(36).slice(2, 6),
      time: now,
      label: formatFullTime(now) + ' ' + (label || '操作前自动备份'),
      text: exportState(plain)
    }].concat(prev).slice(0, 5)
  };
}

/**
 * 手动「恢复默认布局」入口：按出厂配置全量重建桌面（reset 模式）。
 * 重建前自动留一份快照；配置校验失败时返回 null，不改动任何数据。
 * 旧 key 双写仍由 saveState 统一完成。
 */
function resetToManifest(state) {
  const m = manifest.load();
  if (!m.ok) return null;
  const src = state || loadState();
  autoSnapshot(src, '重置前自动备份');
  const next = desktopInit.apply(src, m, { mode: 'reset', signature: m.signature }).state;
  // 与 loadState / importState 一致：落盘前按当前上架目录归一化，
  // 避免重置先写入已下架图标、再靠页面 reload 二次删除（中间态会白写图片）。
  const normalized = migrator.migrate(next, applyAdminPolicy(m.systemPolicy));
  return saveState(normalized, { realAppsDone: true });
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
  resetToManifest: resetToManifest,
  saveCatalogCache: saveCatalogCache,
  catalogCacheEquals: catalogCacheEquals,
  currentSystemPolicy: currentSystemPolicy,
  countItems: countItems,
  defaultState: defaultState
};
