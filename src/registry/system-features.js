/**
 * 系统功能图标注册表（系统功能抽象层）
 *
 * 背景：图标类型 system 已存在（item-kinds.js），属性为不可删、可移动、
 * 可进文件夹、不进新增面板。本注册表管理「具体有哪几个系统功能」以及
 * 「每个功能被点击时做什么」。
 *
 * 扩展契约（新增系统功能只需在 FEATURES 加一条）：
 *   id          全局唯一标识，同时是图标 item.id
 *   name/icon/glyph/from/to   显示信息（用于内置图标补回与字段还原）
 *   launch(page, item)        唯一行为接口：各功能行为各不相同，由自身实现
 *   restore: 'keep' | 'rebuild'  缺位补回策略
 *   home: 'dock' | 'desktop'     补回位置
 *
 * 重要：本文件不 require 任何 feature / storage / model，
 * launch 只调 wx API 与 page 方法，避免循环依赖。
 */

const FEATURES = {
  settings: {
    id: 'settings',
    name: '设置',
    icon: '/assets/icons/settings.png',
    glyph: '⚙',
    from: '#C2C6C9',
    to: '#949A9F',
    restore: 'keep',
    home: 'dock',
    launch: function (page, item) {
      if (page && typeof page.openThemePanel === 'function') page.openThemePanel();
    }
  },

  timer: {
    id: 'timer',
    name: '极简定时',
    icon: '/assets/icons/clock.jpg',
    glyph: '钟',
    from: '#C2C6C9',
    to: '#949A9F',
    // 旧版 timer 由「新增」创建、形态各异；升级时一律清掉重建为内置图标
    restore: 'rebuild',
    home: 'desktop',
    launch: function (page, item) {
      wx.navigateTo({
        url: '/pages/timer/index',
        fail: function (err) {
          const msg = err && err.errMsg ? err.errMsg : '';
          if (/cancel/i.test(msg)) return;
          wx.showToast({ title: '打开极简定时失败', icon: 'none' });
        }
      });
    }
  }
};

function get(id) {
  return Object.prototype.hasOwnProperty.call(FEATURES, id) ? FEATURES[id] : null;
}

function isSystem(id) {
  return !!get(id);
}

function all() {
  return Object.keys(FEATURES).map(function (id) { return FEATURES[id]; });
}

function ids() {
  return Object.keys(FEATURES);
}

// 内置图标的标准字段（与 app-item 的扁平镜像字段一致，双写旧 key 时无需额外转换）
function makeItem(def) {
  return {
    id: def.id,
    kind: 'system',
    type: 'app',
    name: def.name,
    icon: def.icon,
    glyph: def.glyph,
    from: def.from,
    to: def.to,
    system: true
  };
}

function applyFields(item, def) {
  item.name = def.name;
  item.icon = def.icon;
  item.glyph = def.glyph;
  item.from = def.from;
  item.to = def.to;
  item.kind = 'system';
  item.system = true;
  item.type = 'app';
}

function removeAll(pagesArr, dock, id) {
  for (let p = 0; p < pagesArr.length; p++) {
    const page = pagesArr[p] || [];
    for (let i = page.length - 1; i >= 0; i--) {
      const it = page[i];
      if (!it) continue;
      if (it.id === id) {
        page.splice(i, 1);
      } else if (it.type === 'folder' && Array.isArray(it.children)) {
        for (let j = it.children.length - 1; j >= 0; j--) {
          if (it.children[j] && it.children[j].id === id) it.children.splice(j, 1);
        }
        if (!it.children.length) page.splice(i, 1);
      }
    }
  }
  for (let i = dock.length - 1; i >= 0; i--) {
    if (dock[i] && dock[i].id === id) dock.splice(i, 1);
  }
}

// 保留第一个副本（Dock 优先，与原 normalizeSettings 一致），删除其余重复。
// keeper 原地不动，不重新 push，避免改变用户已拖好的位置。
function dedupeKeep(pagesArr, dock, id) {
  let keeper = null;
  let found = false;

  for (let i = 0; i < dock.length; i++) {
    const it = dock[i];
    if (it && it.id === id) {
      if (!found) { keeper = it; found = true; }
      else { dock.splice(i, 1); i--; }
    }
  }

  for (let p = 0; p < pagesArr.length; p++) {
    const page = pagesArr[p] || [];
    for (let i = 0; i < page.length; i++) {
      const it = page[i];
      if (!it) continue;
      if (it.id === id) {
        if (!found) { keeper = it; found = true; }
        else { page.splice(i, 1); i--; }
      } else if (it.type === 'folder' && Array.isArray(it.children)) {
        for (let j = 0; j < it.children.length; j++) {
          const child = it.children[j];
          if (child && child.id === id) {
            if (!found) { keeper = child; found = true; }
            else { it.children.splice(j, 1); j--; }
          }
        }
        if (!it.children.length) { page.splice(i, 1); i--; }
      }
    }
  }
  return keeper;
}

/**
 * 归一化系统功能图标：全局唯一、不消失、字段统一。
 * - keep：保留用户已放置的位置（Dock / 桌面 / 文件夹），仅补位与字段还原
 * - rebuild：清掉所有旧图标（含旧版从新增创建的 timer），按 home 重建一份
 *
 * 输入原地修改，返回 { pages, dock }。
 */
function normalizeSystemFeatures(pages, dockItems) {
  const pagesArr = pages || [[]];
  const dock = dockItems || [];
  if (!pagesArr.length) pagesArr.push([]);

  all().forEach(function (def) {
    let item = null;
    if (def.restore === 'rebuild') {
      // 清掉全部旧副本（含旧版从「新增」创建的 timer），按 home 重建
      removeAll(pagesArr, dock, def.id);
      item = makeItem(def);
      applyFields(item, def);
      if (def.home === 'dock') dock.push(item);
      else { if (!pagesArr[0]) pagesArr[0] = []; pagesArr[0].unshift(item); }
      return;
    }
    // keep：保留用户已放置的副本及位置，仅去除重复、原地还原字段
    item = dedupeKeep(pagesArr, dock, def.id);
    if (item) {
      applyFields(item, def);
      return;
    }
    // 全局缺失：系统功能不能消失，按 home 补一个
    item = makeItem(def);
    applyFields(item, def);
    if (def.home === 'dock') dock.push(item);
    else { if (!pagesArr[0]) pagesArr[0] = []; pagesArr[0].unshift(item); }
  });

  // 清理空页与空文件夹，Dock 最多 4 个
  for (let p = pagesArr.length - 1; p >= 0; p--) {
    const page = pagesArr[p] || [];
    for (let i = page.length - 1; i >= 0; i--) {
      if (page[i] && page[i].type === 'folder' && Array.isArray(page[i].children) && !page[i].children.length) {
        page.splice(i, 1);
      }
    }
    if (!page.length && pagesArr.length > 1) pagesArr.splice(p, 1);
  }
  if (dock.length > 4) dock.splice(4);
  return { pages: pagesArr, dock: dock };
}

module.exports = {
  FEATURES: FEATURES,
  get: get,
  isSystem: isSystem,
  all: all,
  ids: ids,
  makeItem: makeItem,
  normalizeSystemFeatures: normalizeSystemFeatures
};
