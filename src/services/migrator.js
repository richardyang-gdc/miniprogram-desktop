/**
 * 版本化迁移（纯函数，不读写 storage）
 *
 * 阶段一：把 apps.js 的 upgradeRealApps / normalizeSystemApps / normalizeSettings
 * 以及 index.js onLoad 中的 Dock 迁移改写为纯函数迁移链。
 * 规则逐条原样保留；函数只接收数据、返回新 state，落盘由 services/storage.js 负责。
 */

const { APPS, HOME_PAGE_SIZE } = require('../utils/apps.js');
const systemFeatures = require('../registry/system-features.js');
const pageModel = require('../model/page.js');

const REAL_APPS = {
  qqmusic: {
    name: 'QQ音乐', link: '#小程序://QQ音乐/yAL3uh9Z4NUxI2d',
    icon: '/assets/icons/qqmusic.png', glyph: 'Q', from: '#5CC99A', to: '#2E9E6B', demo: false
  },
  music: {
    name: '网易云音乐', link: '#小程序://网易云音乐听歌/OmQUwB4mHH166eH',
    appid: 'wx32431e4d2e38cc7b', glyph: '云', from: '#EE6B72', to: '#C62F3C', demo: false
  }
};

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function chunk(list, size) {
  const pages = [];
  const arr = list || [];
  for (let i = 0; i < arr.length; i += size) pages.push(arr.slice(i, i + size));
  return pages.length ? pages : [[]];
}

// 兼容 v3 数组页与 v4 页对象
function flatten(pages) {
  const result = [];
  (pages || []).forEach(function (page) {
    pageModel.itemsOf(page).forEach(function (item) { result.push(item); });
  });
  return result;
}

// 设置是系统按钮：兼容老数据里 glyph 为「设」的旧图标，统一显示齿轮
function normalizeSystemApps(pages) {
  (pages || []).forEach(function (page) {
    (page || []).forEach(function (item) {
      if (item.id === 'settings') {
        item.name = '设置';
        item.icon = '/assets/icons/settings.png';
        item.glyph = '⚙';
        item.system = true;
      } else if (item.type === 'folder') {
        (item.children || []).forEach(function (child) {
          if (child.id === 'settings') {
            child.name = '设置';
            child.icon = '/assets/icons/settings.png';
            child.glyph = '⚙';
            child.system = true;
          }
        });
      }
    });
  });
  return pages;
}

// 一次性升级：把旧布局里的示例音乐图标换成真实配置，并补上 QQ 音乐。
// realAppsDone 为旧 key real_apps_v1 的值（由 storage 读取传入）；返回 { pages, done }。
function upgradeRealApps(pages, realAppsDone) {
  if (realAppsDone) return { pages: pages, done: true };
  const next = clone(pages || []);
  if (!next.length) next.push([]);
  let hasQQ = false;
  next.forEach(function (page) {
    page.forEach(function (item) {
      if (item.id === 'qqmusic') hasQQ = true;
      const real = REAL_APPS[item.id];
      if (real) Object.assign(item, real);
    });
  });
  if (!hasQQ) {
    if (next[0].length >= HOME_PAGE_SIZE) next.unshift([]);
    next[0].unshift(Object.assign({ id: 'qqmusic', type: 'app' }, REAL_APPS.qqmusic));
  }
  return { pages: next, done: true };
}

// 从桌面（含文件夹内）摘除指定图标；空文件夹/空页一并清理。返回 { pages, removed }。
function detachItem(pages, id) {
  let removed = null;
  for (let p = 0; p < (pages || []).length && !removed; p++) {
    const page = pages[p];
    const idx = page.findIndex(function (it) { return it.id === id; });
    if (idx > -1) {
      removed = page.splice(idx, 1)[0];
      break;
    }
    for (let f = 0; f < page.length && !removed; f++) {
      const folder = page[f];
      if (folder.type !== 'folder' || !Array.isArray(folder.children)) continue;
      const ci = folder.children.findIndex(function (c) { return c.id === id; });
      if (ci > -1) {
        removed = folder.children.splice(ci, 1)[0];
        if (!folder.children.length) page.splice(f, 1);
      }
    }
  }
  for (let p = pages.length - 1; p >= 0; p--) {
    if (!pages[p].length && pages.length > 1) pages.splice(p, 1);
  }
  return { pages: pages, removed: removed };
}

// 系统功能图标归一化：与 apps.js 共用同一份注册表驱动实现，避免两处漂移。
function normalizeSettings(pages, dockItems, policy) {
  // policy 为空时注册表走原有行为（测试 / 回退路径逐字不变）；
  // 由 storage.loadState 传入时按出厂配置决定系统图标显隐与位置。
  return systemFeatures.normalizeSystemFeatures(pages, dockItems, policy);
}

/**
 * v1 → v2：扁平布局升级为多页；真实小程序配置升级（一次性）；系统图标字段归一化。
 * raw 由 storage 传入：{ pages, realAppsDone, legacyLayout }
 */
function v1to2(raw) {
  let pages = clone(raw.pages || []);
  // 旧版只有扁平 items（home_layout_v2），按页大小迁移
  if (!pages.length || !pages.every(Array.isArray)) {
    pages = chunk(clone(raw.legacyLayout || []), HOME_PAGE_SIZE);
  }
  const upgraded = upgradeRealApps(pages, raw.realAppsDone);
  pages = normalizeSystemApps(upgraded.pages);
  return {
    version: 2,
    pages: pages,
    realAppsDone: upgraded.done,
    dock: clone(raw.dock || []),
    recent: clone(raw.recent || []),
    settings: Object.assign({ theme: 'dark' }, clone(raw.settings || {})),
    features: clone(raw.features || {}),
    legacyDockIds: clone(raw.legacyDockIds || [])
  };
}

/**
 * v2 → v3：Dock 独立对象迁移（老数据 Dock 图标原本同时留在桌面，摘出来归 Dock 独占），
 * 设置图标全局唯一，空页/空文件夹清理，Dock 最多 4 个。
 */
function v2to3(raw, policy) {
  let pages = clone(raw.pages || []);
  let dock = clone(raw.dock || []);
  let legacyDockIds = clone(raw.legacyDockIds || []);

  // 兼容老数据：Dock 图标原本只是 id 列表，图标本体还留在桌面
  if (!dock.length && legacyDockIds.length) {
    // 老用户 Dock 里的「微信读书」示例换成 QQ 音乐
    const oldIds = legacyDockIds.map(function (id) { return id === 'read' ? 'qqmusic' : id; }).slice(0, 4);
    oldIds.forEach(function (id) {
      const result = detachItem(pages, id);
      pages = result.pages;
      if (result.removed) dock.push(result.removed);
    });
  }

  const normalized = normalizeSettings(pages, dock, policy);
  return {
    version: 3,
    pages: normalized.pages,
    dock: normalized.dock.slice(0, 4),
    recent: clone(raw.recent || []),
    settings: Object.assign({ theme: 'dark' }, clone(raw.settings || {})),
    features: clone(raw.features || {}),
    // realAppsDone 仅作为迁移中间量返回，由 storage 决定是否写回旧 key
    _realAppsDone: raw.realAppsDone === true
  };
}

/**
 * v3 → v4：pages 由「裸二维数组」升级为「页对象 + items」，页获得稳定 id 与名称。
 * 具体包装由 migrate() 末尾的 pageModel.normalize 统一完成（v3/v4 都走同一条路），
 * 这里只负责把版本号推进，避免同一段逻辑写两遍。
 */
function v3to4(raw) {
  return Object.assign({}, raw, { version: 4 });
}

const STEPS = { 1: v1to2, 2: v2to3, 3: v3to4 };
const STATE_VERSION = 4;

/**
 * 迁移链：从 raw.version（默认 1）逐级升到 3。
 * 输入不改变；输出为完整 state（version:3）。
 */
function migrate(raw, policy) {
  let current = Object.assign({}, raw, { version: (raw && raw.version) || 1 });
  while (current.version < STATE_VERSION) {
    const step = STEPS[current.version];
    if (!step) throw new Error('未定义的迁移步骤: version ' + current.version);
    current = step(current, policy);
  }
  // 兼容读取：v3 数组页在这里被包成 v4 页对象（补 id 与「桌面N」名称）
  const srcPages = pageModel.normalize(current.pages);
  const dock = clone(current.dock || []);

  // 防御性规整仍在 items 层面做（设置图标唯一、空文件夹清理、空页清理）。
  // 注意：规整会原地改动 items 数组、也可能从外层删掉空页，因此下面按「数组引用」
  // 把结果映射回页对象，保证 id 与名称跟着自己的页走，不会错位。
  const guarded = normalizeSettings(srcPages.map(function (p) { return p.items; }), dock, policy);
  const pages = guarded.pages.map(function (items) {
    const hit = srcPages.filter(function (p) { return p.items === items; })[0];
    return hit || pageModel.create(items);
  });

  return {
    version: STATE_VERSION,
    pages: pages,
    dock: guarded.dock.slice(0, 4),
    recent: clone(current.recent || []),
    settings: Object.assign({ theme: 'dark' }, clone(current.settings || {})),
    features: clone(current.features || {})
  };
}

module.exports = {
  STEPS: STEPS,
  migrate: migrate,
  normalizeSystemApps: normalizeSystemApps,
  upgradeRealApps: upgradeRealApps,
  normalizeSettings: normalizeSettings,
  detachItem: detachItem,
  chunk: chunk,
  flatten: flatten
};
