/**
 * 版本化迁移（纯函数，不读写 storage）
 *
 * 阶段一：把 apps.js 的 upgradeRealApps / normalizeSystemApps / normalizeSettings
 * 以及 index.js onLoad 中的 Dock 迁移改写为纯函数迁移链。
 * 规则逐条原样保留；函数只接收数据、返回新 state，落盘由 services/storage.js 负责。
 */

const { APPS, HOME_PAGE_SIZE } = require('../utils/apps.js');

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

function flatten(pages) {
  const result = [];
  (pages || []).forEach(function (page) {
    (page || []).forEach(function (item) { result.push(item); });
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

// 设置是系统图标，全局只能有一个（规则原样保留）
function normalizeSettings(pages, dockItems) {
  const pagesArr = pages || [[]];
  const dock = dockItems || [];
  const SETTINGS = 'settings';

  const desktopSettings = [];
  for (let p = 0; p < pagesArr.length; p++) {
    const page = pagesArr[p] || [];
    for (let i = page.length - 1; i >= 0; i--) {
      const item = page[i];
      if (!item) continue;
      if (item.id === SETTINGS) {
        desktopSettings.push(item);
        page.splice(i, 1);
      } else if (item.type === 'folder' && Array.isArray(item.children)) {
        for (let j = item.children.length - 1; j >= 0; j--) {
          if (item.children[j] && item.children[j].id === SETTINGS) {
            desktopSettings.push(item.children[j]);
            item.children.splice(j, 1);
          }
        }
        if (!item.children.length) page.splice(i, 1);
      }
    }
  }

  const dockSettingsIdx = [];
  dock.forEach(function (it, i) {
    if (it && it.id === SETTINGS) dockSettingsIdx.push(i);
  });
  let settingsItem = null;
  if (dockSettingsIdx.length) {
    settingsItem = dock[dockSettingsIdx[0]];
    for (let i = dockSettingsIdx.length - 1; i >= 1; i--) dock.splice(dockSettingsIdx[i], 1);
  } else if (desktopSettings.length) {
    settingsItem = desktopSettings[0];
    if (!pagesArr[0]) pagesArr[0] = [];
    pagesArr[0].push(settingsItem);
  } else {
    const base = APPS.find(function (a) { return a.id === SETTINGS; });
    settingsItem = Object.assign({ type: 'app' }, base || { id: SETTINGS, name: '设置' });
    dock.push(settingsItem);
  }

  if (settingsItem) {
    settingsItem.name = '设置';
    settingsItem.icon = '/assets/icons/settings.png';
    settingsItem.glyph = '⚙';
    settingsItem.system = true;
    if (!settingsItem.type) settingsItem.type = 'app';
  }

  for (let p = pagesArr.length - 1; p >= 0; p--) {
    if (!(pagesArr[p] || []).length && pagesArr.length > 1) pagesArr.splice(p, 1);
  }
  if (!pagesArr.length) pagesArr.push([]);
  if (dock.length > 4) dock.splice(4);

  return { pages: pagesArr, dock: dock };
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
function v2to3(raw) {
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

  const normalized = normalizeSettings(pages, dock);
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

const STEPS = { 1: v1to2, 2: v2to3 };

/**
 * 迁移链：从 raw.version（默认 1）逐级升到 3。
 * 输入不改变；输出为完整 state（version:3）。
 */
function migrate(raw) {
  let current = Object.assign({}, raw, { version: raw && raw.version || 1 });
  while (current.version < 3) {
    const step = STEPS[current.version];
    if (!step) throw new Error('未定义的迁移步骤: version ' + current.version);
    current = step(current);
  }
  // 已是 v3：仍做一次防御性规整（设置唯一、Dock ≤4），保证权威数据也自洽
  const guarded = normalizeSettings(clone(current.pages || [[]]), clone(current.dock || []));
  return {
    version: 3,
    pages: guarded.pages,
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
