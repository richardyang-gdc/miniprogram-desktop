/**
 * 系统功能图标注册表（系统功能抽象层）
 *
 * 背景：图标类型 system 已存在（item-kinds.js），属性为不可删、可移动、
 * 可进文件夹、不进新增面板。本注册表管理「具体有哪几个系统功能」以及
 * 「每个功能被点击时做什么」。
 *
 * 扩展契约（新增系统功能只需在 FEATURES 加一条）：
 *   id          全局唯一标识，同时是图标 item.id（本机行为分发用）
 *   importId    出厂固化 GUID（sys_<uuid>），跨机识别同一内置功能的唯一标识
 *               ★ 生成一次后永久不变，任何升级都不得重新生成 / 改写；
 *                 新增系统功能必须同步固化一个新值，禁止留空或本机生成。
 *   name/icon/glyph/from/to   显示信息（用于内置图标补回与字段还原）
 *   launch(page, item)        唯一行为接口：各功能行为各不相同，由自身实现
 *   restore: 'keep' | 'rebuild'  缺位补回策略（无 policy 的原始路径使用）
 *   home: 'dock' | 'desktop'     补回位置（无 policy 的原始路径使用）
 *
 * normalizeSystemFeatures(pages, dock, policy) 的两种模式：
 *   - 不传 policy：保持原有 keep / rebuild / 补位语义（迁移测试与回退路径依赖），逐字不变。
 *   - 传 policy（出厂基线配置驱动）：配置是系统图标「是否存在」的唯一来源，
 *     visible:false 删全部副本；visible:true 保留用户当前位置、仅去重 + 字段还原，
 *     缺失时补到已有页、绝不新建桌面页、绝不 rebuild 归位。settings 硬保证可见。
 *     策略由 model/manifest.js 的 systemPolicyOf() 生成。
 *
 * 重要：本文件不 require 任何 feature / storage / model，
 * launch 只调 wx API 与 page 方法，避免循环依赖。
 */

const FEATURES = {
  settings: {
    id: 'settings',
    importId: 'sys_7f34f3ac-53f1-495b-a9ee-551ccfef9758',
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

  minimalist_timer: {
    id: 'minimalist_timer',
    importId: 'sys_993fd31a-cbf4-42b0-8fc5-e9305e6ad34b',
    name: '极简定时',
    icon: '/assets/icons/clock.jpg',
    glyph: '钟',
    from: '#C2C6C9',
    to: '#949A9F',
    // 极简定时是内置系统功能，形态固定；清掉所有旧副本后按 home 重建
    restore: 'rebuild',
    home: 'desktop',
    launch: function (page, item) {
      wx.navigateTo({
        url: '/pages/minimalist_timer/index',
        fail: function (err) {
          const msg = err && err.errMsg ? err.errMsg : '';
          if (/cancel/i.test(msg)) return;
          wx.showToast({ title: '打开极简定时失败', icon: 'none' });
        }
      });
    }
  },

  // ── 上架功能测试图标（默认 visible:false，靠系统管理「功能上架」上架后才显示）──
  // launch 只弹「开发中...」占位，不加载任何新页面/代码（符合设计 §5.8 免提审边界）。
  palette: {
    id: 'palette',
    importId: 'sys_7c01cdfe-2102-445d-a15f-6f75cfee4c9a',
    name: '调色板',
    icon: '',
    glyph: '色',
    from: '#F3B6C6',
    to: '#C58BA8',
    restore: 'keep',
    home: 'desktop',
    launch: function (page, item) {
      wx.showToast({ title: '开发中...', icon: 'none' });
    }
  },

  idphoto: {
    id: 'idphoto',
    importId: 'sys_8b1aba99-8adf-4807-92ad-7a6ee5258c45',
    name: '证件照',
    icon: '',
    glyph: '证',
    from: '#A9C6EB',
    to: '#7796C4',
    restore: 'keep',
    home: 'desktop',
    launch: function (page, item) {
      wx.showToast({ title: '开发中...', icon: 'none' });
    }
  },

  // 系统管理（暗号2 验证通过后显示）：默认 visible:false，普通用户不可见。
  // 显隐由 storage.loadState/importState 按本机管理员标记提升 policy 实现（见设计 §5.4.3）。
  system_admin: {
    id: 'system_admin',
    importId: 'sys_ce9ca81e-27a4-414e-b6b2-1aa6e0051201',
    name: '系统管理',
    icon: '/assets/icons/settings.png',
    glyph: '管',
    from: '#C2C6C9',
    to: '#949A9F',
    restore: 'keep',
    home: 'desktop',
    launch: function (page, item) {
      wx.navigateTo({
        url: '/pages/system-admin/index',
        fail: function (err) {
          const msg = err && err.errMsg ? err.errMsg : '';
          if (/cancel/i.test(msg)) return;
          wx.showToast({ title: '打开系统管理失败', icon: 'none' });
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
    system: true,
    importId: def.importId
  };
}

function applyFields(item, def, displayName) {
  // displayName 仅由出厂配置提供；不传时与原有行为一致（用注册表名称）
  item.name = displayName || def.name;
  // 出厂固化 GUID：随系统图标落盘，作为跨机导入比对的唯一标识（不用本机 id）。
  item.importId = def.importId;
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
 * - rebuild：清掉所有旧图标，按 home 重建一份
 *
 * 输入原地修改，返回 { pages, dock }。
 */
function normalizeSystemFeatures(pages, dockItems, policy) {
  const pagesArr = pages || [[]];
  const dock = dockItems || [];
  if (!pagesArr.length) pagesArr.push([]);
  const usePolicy = !!policy && typeof policy === 'object';

  all().forEach(function (def) {
    // ── 出厂配置驱动（由 storage.loadState / importState 传入 policy）──
    // 配置是系统图标「是否存在」的唯一来源：
    //   visible:false → 删除全部副本（含老桌面已有那份，用户要求「一并删」）
    //   visible:true  → 保留用户当前位置与归属，仅去重 + 字段还原，绝不挪动 / rebuild；
    //                   全局缺失时按配置补到「已有页」末尾（不新建页、不重排老桌面）
    // settings 硬保证不隐藏。不传 policy 时（现有测试、回退路径）走下方原始行为，逐字不变。
    if (usePolicy) {
      const rule = policy[def.id];
      const visible = def.id === 'settings' ? true : !!(rule && rule.visible);
      if (!visible) {
        removeAll(pagesArr, dock, def.id);
        return;
      }
      const kept = dedupeKeep(pagesArr, dock, def.id);
      if (kept) {
        applyFields(kept, def, rule && rule.name);
        return;
      }
      // 缺失补位：只落到已存在的页，绝不为了补图标新建桌面页
      const item = makeItem(def);
      applyFields(item, def, rule && rule.name);
      // dock 已满时不能 push 第 5 个（末尾会被 splice(4) 截掉），settings 尤其不能消失
      if (rule && rule.home === 'dock' && dock.length < 4) {
        dock.push(item);
      } else {
        let idx = rule && typeof rule.desktopIndex === 'number' && rule.desktopIndex >= 0
          ? rule.desktopIndex : 0;
        if (idx >= pagesArr.length) idx = 0; // 目标桌面尚不存在 → 落到第一页
        if (!pagesArr[idx]) pagesArr[idx] = [];
        pagesArr[idx].push(item);
      }
      return;
    }

    // ── 以下为无 policy 的原始行为（rebuild / keep / 缺失补位），逐字保留 ──
    let item = null;
    if (def.restore === 'rebuild') {
      // 清掉全部旧副本，按 home 重建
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
