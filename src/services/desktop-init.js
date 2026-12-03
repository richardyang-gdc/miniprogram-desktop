/**
 * 出厂基线初始化引擎（纯函数，不读写 storage）
 *
 * 三种模式：
 *  - full  首次安装 / 清缓存：按配置全量建桌面与图标（清空旧内容后重建）
 *  - sync  发版且配置签名变化：只补「新增 id + 空链接」，不移动图标、
 *          不改桌面名称、不覆盖用户手填链接、不把用户删掉的图标补回来；
 *          **不删除任何普通图标**（数据层清理是独立的 R2 阶段）
 *  - reset 手动全量重建（当前无 UI 入口，保留给未来与测试）
 *
 * 系统图标的「显隐 + 保留原位 + 缺失补位」由 migrator → system-features(policy)
 * 在 loadState() 里完成；本引擎只在 full/reset 重建时自己构造系统图标。
 *
 * 幂等：sync 且签名未变时直接跳过，避免每次冷启动重复落盘。
 */

'use strict';

const pageModel = require('../model/page.js');
const appItem = require('../model/app-item.js');
const systemFeatures = require('../registry/system-features.js');
const manifest = require('../model/manifest.js');

const FEATURE_KEY = manifest.FEATURE_KEY;
const MAX_DESKTOP_ITEMS = manifest.MAX_DESKTOP_ITEMS;
const MAX_DOCK_ITEMS = manifest.MAX_DOCK_ITEMS;

function isPlain(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// ---------- 图标构造 ----------

function makeMiniapp(cfg) {
  // appItem.create 走 kind.defaults + 镜像同步，保证扁平字段与权威 data/style 一致；
  // demo 显式为 false，从根上杜绝「默认空链接的无效图标」。
  return appItem.create('miniapp', {
    id: cfg.id,
    name: cfg.name,
    link: cfg.link,
    appid: cfg.appid,
    icon: cfg.icon,
    glyph: cfg.glyph,
    from: cfg.from,
    to: cfg.to,
    demo: false
  });
}

function makeSystem(cfg) {
  const def = systemFeatures.get(cfg.id);
  if (!def) return null; // manifest 已校验过，防御兜底
  const item = systemFeatures.makeItem(def);
  if (cfg.name) item.name = cfg.name;
  return appItem.sync(appItem.fromLegacy(item));
}

function makeArticle(cfg) {
  return appItem.create('article', {
    id: cfg.id,
    name: cfg.name,
    url: cfg.url,
    icon: cfg.icon,
    glyph: cfg.glyph,
    from: cfg.from,
    to: cfg.to,
    demo: false
  });
}

function makeFolder(cfg) {
  const children = (cfg.children || []).map(makeItem).filter(Boolean);
  return appItem.create('folder', { id: cfg.id, name: cfg.name, children: children });
}

function makeItem(cfg) {
  if (cfg.kind === 'system') return makeSystem(cfg);
  if (cfg.kind === 'article') return makeArticle(cfg);
  if (cfg.kind === 'folder') return makeFolder(cfg);
  return makeMiniapp(cfg);
}

// 配置签名需要覆盖文件夹子图标，避免用户删掉子图标后下次升级被补回
function allIds(cfg) {
  const ids = [cfg.id];
  if (Array.isArray(cfg.children)) {
    cfg.children.forEach(function (c) { ids.push.apply(ids, allIds(c)); });
  }
  return ids;
}

// ---------- 位置查找 ----------

/**
 * 桌面ID → 页。优先按 key 精确匹配；老 v4 页没有 key 时按序号兼容（不重排）。
 * 配置声明了桌面但老数据页数不够时，追加新页，不动已有页的顺序与名称。
 */
function findOrCreatePage(state, m, desktopId) {
  let page = null;
  for (let i = 0; i < state.pages.length; i++) {
    if (state.pages[i] && state.pages[i].key === desktopId) { page = state.pages[i]; break; }
  }
  if (page) return page;

  let idx = 0;
  for (let i = 0; i < m.desktops.length; i++) {
    if (m.desktops[i].id === desktopId) { idx = i; break; }
  }
  if (state.pages[idx]) {
    // 老数据按序号复用；仅在页还没有 key 时补写，避免覆盖已有的桌面ID。
    // 不改名称 / 顺序 / 图标位置。
    if (state.pages[idx].key === undefined) state.pages[idx].key = desktopId;
    return state.pages[idx];
  }
  const d = m.desktops[idx] || { id: desktopId, name: pageModel.defaultName(idx) };
  page = pageModel.create([], { key: d.id, name: d.name });
  state.pages.push(page);
  return page;
}

function placeItem(state, m, cfg) {
  const item = makeItem(cfg);
  if (!item) return false;
  if (cfg.placement.type === 'dock') {
    if (state.dock.length >= MAX_DOCK_ITEMS) return false;
    state.dock.push(item);
    return true;
  }
  if (cfg.placement.type === 'hidden') return false;
  const page = findOrCreatePage(state, m, cfg.placement.desktopId);
  const items = pageModel.itemsOf(page);
  if (items.length >= MAX_DESKTOP_ITEMS) return false;
  items.push(item);
  return true;
}

// 给「已存在的文件夹」补子图标；existing 由 collect 生成，补完顺手登记避免重复
function placeChild(cfg, existing) {
  const parent = existing && existing[cfg.placement.parentId];
  if (!parent || parent.kind !== 'folder' || !Array.isArray(parent.children)) return false;
  const item = makeItem(cfg);
  if (!item) return false;
  parent.children.push(item);
  if (isPlain(parent.data)) parent.data.children = parent.children;
  existing[item.id] = item;
  return true;
}

// 收集桌面上全部图标 id → 对象（含文件夹 children 与 Dock）
function collect(state) {
  const map = {};
  function add(it) {
    if (!it || !it.id) return;
    map[it.id] = it;
    if (it.type === 'folder' && Array.isArray(it.children)) {
      it.children.forEach(add);
    }
  }
  (state.pages || []).forEach(function (p) { pageModel.itemsOf(p).forEach(add); });
  (state.dock || []).forEach(add);
  return map;
}

// ---------- 三种模式 ----------

function buildFull(state, m) {
  state.pages = m.desktops.map(function (d) {
    return pageModel.create([], { key: d.id, name: d.name });
  });
  state.dock = [];
  m.icons.forEach(function (cfg) {
    if (cfg.placement.type !== 'hidden') placeItem(state, m, cfg);
  });
  return true;
}

/** 只补缺失与空链接；返回 { changed, added }。不删任何普通图标。 */
function syncMissing(state, m, prevApplied) {
  const existing = collect(state);
  const added = [];
  let changed = false;

  m.icons.forEach(function (cfg) {
    if (cfg.placement.type === 'hidden') return; // 显隐由 policy 归一化处理
    // 系统图标的「保留原位 / 隐藏删除 / 缺失补位」已由 migrator → system-features(policy)
    // 在 loadState 里完成；sync 不再碰，避免重复补位或新建桌面页。
    if (cfg.kind === 'system') return;
    const cur = existing[cfg.id];

    if (!cur) {
      // appliedIds 防补回：用户主动删掉的图标不再自动加回来
      if (prevApplied.indexOf(cfg.id) > -1) return;
      const ok = cfg.placement.type === 'child'
        ? placeChild(cfg, existing)
        : placeItem(state, m, cfg);
      if (ok) {
        added.push(cfg.id);
        changed = true;
      }
      return;
    }

    // 已存在：只补空链接 / 空文章地址 / 文件夹缺失子图标，不动名称/位置/样式
    if (cfg.kind === 'miniapp') {
      const link = (cur.link || '').trim();
      const appid = (cur.appid || '').trim();
      if (!link && !appid && (cfg.link || cfg.appid)) {
        cur.link = cfg.link;
        cur.appid = cfg.appid;
        cur.demo = false;
        // 权威 data 里若已有旧值会反向覆盖扁平字段，必须同步改写
        if (!isPlain(cur.data)) cur.data = {};
        cur.data.link = cfg.link;
        cur.data.appid = cfg.appid;
        cur.data.demo = false;
        changed = true;
      }
    } else if (cfg.kind === 'article') {
      const url = (cur.url || (cur.data && cur.data.url) || '').trim();
      if (!url && cfg.url) {
        cur.url = cfg.url;
        if (!isPlain(cur.data)) cur.data = {};
        cur.data.url = cfg.url;
        changed = true;
      }
    } else if (cfg.kind === 'folder' && Array.isArray(cfg.children)) {
      cfg.children.forEach(function (child) {
        if (existing[child.id] || prevApplied.indexOf(child.id) > -1) return;
        if (placeChild(child, existing)) {
          added.push(child.id);
          changed = true;
        }
      });
    }
  });

  return { changed: changed, added: added };
}

/**
 * 应用出厂基线。返回 { state, changed, mode }。
 * m 为 manifest.load() 结果；opts.signature 为当前配置签名，opts.mode 为 full/sync/reset。
 */
function apply(state, m, opts) {
  const o = opts || {};
  const mode = o.mode || 'sync';
  if (!state || !m || !m.ok) return { state: state, changed: false, mode: mode };

  state.features = state.features || {};
  const prev = isPlain(state.features[FEATURE_KEY]) ? state.features[FEATURE_KEY] : {};
  const prevApplied = Array.isArray(prev.appliedIds) ? prev.appliedIds.slice() : [];

  // 幂等：配置未变且是增量模式，直接跳过（系统图标显隐由 policy 每次归一化，不受此跳过影响）
  if (mode === 'sync' && prev.signature === o.signature) {
    return { state: state, changed: false, mode: mode };
  }

  let changed = false;
  let added = [];
  if (mode === 'full' || mode === 'reset') {
    changed = buildFull(state, m);
    added = [];
    m.icons.forEach(function (c) { added.push.apply(added, allIds(c)); });
  } else {
    const r = syncMissing(state, m, prevApplied);
    changed = r.changed;
    added = r.added;
  }

  const applied = prevApplied.slice();
  added.forEach(function (id) { if (applied.indexOf(id) === -1) applied.push(id); });
  state.features[FEATURE_KEY] = {
    signature: o.signature,
    appliedIds: applied,
    lastInitAt: Date.now()
  };

  return { state: state, changed: changed, mode: mode };
}

module.exports = {
  FEATURE_KEY: FEATURE_KEY,
  makeItem: makeItem,
  collect: collect,
  findOrCreatePage: findOrCreatePage,
  placeItem: placeItem,
  buildFull: buildFull,
  syncMissing: syncMissing,
  apply: apply
};
