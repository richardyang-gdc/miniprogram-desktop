/**
 * 微信文件导入 · 纯函数层（阶段 1）
 *
 * 只做「解析校验 / 建比对键 / 增量合并 / 图片路径重映射」，
 * 不读写 wx、不落盘、不弹 UI——所有 IO 由 features/backup.js 的编排层负责。
 *
 * 依赖方向：只 require 纯模块（manifest / migrator / registry / model / utils），
 * 不 require storage / features，避免循环依赖，便于 Node 完整单测。
 *
 * 行为契约见 doc/系统重构/TODO-微信文件导入.md：
 * - 3.1 比对键：由 item-kinds 的 importKey 注册表驱动（miniapp link / article url /
 *   system 出厂固化 importId；folder / widget / unknown 返回 null 跳过）
 * - 3.3 图标驱动增量：逐图标判重，命中跳过，未命中才落位；桌面按**名称**匹配
 *   （非页序号）、按导出顺序重排；文件夹按需复用 / 新建；三类重名加「（导入）」后缀
 * - 幂等来源：图标全命中 → 全跳过 → 不创建任何文件夹，不依赖任何标记字段
 */

'use strict';

const manifest = require('../model/manifest.js');
const migrator = require('../services/migrator.js');
const placeholderCleanup = require('../services/placeholder-cleanup.js');
const kinds = require('../registry/item-kinds.js');
const appItem = require('../model/app-item.js');
const pageModel = require('../model/page.js');
const names = require('../services/names.js');
const idUtil = require('../utils/id.js');

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function trim(str) {
  return typeof str === 'string' ? str.trim() : '';
}

// ---------- 1. 解析与校验（照搬 storage.importState 的提升链，但不落盘） ----------

/**
 * 解析导入文本：JSON → 结构校验 → migrator → 出厂签名提升 + 占位清理标记提升。
 * 只校验不落盘；返回 { ok, state, customIcons, error }。
 * policyOverride：由编排层传入「已应用上架目录」的当前策略，确保导入与恢复/冷启动
 * 走同一套显隐归一化，避免先把已下架图标写进去、再靠 reload 二次删掉的中间态。
 */
function parseImportText(text, policyOverride) {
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
  const policy = policyOverride || (m.ok ? m.systemPolicy : undefined);
  let migrated;
  try {
    migrated = migrator.migrate(
      Object.assign({}, incoming, { version: incoming.version || 1 }), policy
    );
  } catch (e) {
    return { ok: false, error: '配置版本无法识别，导入已取消' };
  }

  // 与 storage.importState 251-277 逐字一致：提升出厂签名与占位清理标记，
  // 保证导入后所见即所得，下次冷启动不再补图标 / 重跑清理。
  if (m.ok) {
    migrated.features = migrated.features || {};
    const prev = migrated.features[manifest.FEATURE_KEY] || {};
    migrated.features[manifest.FEATURE_KEY] = {
      signature: m.signature,
      appliedIds: Array.isArray(prev.appliedIds) ? prev.appliedIds : [],
      lastInitAt: Number(prev.lastInitAt) || Date.now()
    };
    const ck = placeholderCleanup.CLEANUP_KEY;
    const prevCleanup = migrated.features[ck] || {};
    migrated.features[ck] = {
      done: true,
      removed: Array.isArray(prevCleanup.removed) ? prevCleanup.removed : [],
      at: Number(prevCleanup.at) || Date.now()
    };
  }

  const customIcons = (payload.customIcons && typeof payload.customIcons === 'object') ?
    payload.customIcons : {};
  return { ok: true, state: migrated, customIcons: customIcons };
}

// ---------- 2. 比对键集合 ----------

function keyOf(item) {
  if (!item || typeof item !== 'object') return null;
  const kind = appItem.detectKind(item);
  const handler = kinds.get(kind);
  return handler && typeof handler.importKey === 'function' ? handler.importKey(item) : null;
}

/** 遍历图标（桌面 + 文件夹 children 递归 + Dock），建跨机比对键集合（普通对象字典）。 */
function buildKeySet(state) {
  const keys = {};
  function visit(item) {
    const key = keyOf(item);
    if (key) keys[key] = true;
    if (item && (item.kind === 'folder' || item.type === 'folder') && Array.isArray(item.children)) {
      item.children.forEach(visit);
    }
  }
  ((state && state.pages) || []).forEach(function (page) {
    pageModel.itemsOf(page).forEach(visit);
  });
  ((state && state.dock) || []).forEach(visit);
  return keys;
}

// ---------- 3. 名称唯一：重名统一加「（导入）」后缀 ----------

function uniqueName(base, isTaken) {
  const source = trim(base) || '图标';
  if (!isTaken(source)) return source;
  let candidate = source + '（导入）';
  let n = 2;
  while (isTaken(candidate)) {
    candidate = source + '（导入' + n + '）';
    n++;
  }
  return candidate;
}

function itemNameTaken(name, state) {
  return names.exists(name, null, state.pages, state.dock);
}

function pageNameTaken(name, state) {
  return names.pageNameExists(name, null, state.pages);
}

// ---------- 4. 遍历导入图标（带来源上下文） ----------

function walkSources(state, cb) {
  ((state && state.pages) || []).forEach(function (page, pageIndex) {
    pageModel.itemsOf(page).forEach(function (item) {
      visit(item, { pageIndex: pageIndex, folderPath: [] });
    });
  });
  ((state && state.dock) || []).forEach(function (item) {
    visit(item, { pageIndex: -1, folderPath: [] }); // Dock 来源 → 桌面1
  });

  function visit(item, ctx) {
    cb(item, ctx);
    if (item && (item.kind === 'folder' || item.type === 'folder') && Array.isArray(item.children)) {
      item.children.forEach(function (child) {
        visit(child, {
          pageIndex: ctx.pageIndex,
          folderPath: ctx.folderPath.concat([trim(item.name)])
        });
      });
    }
  }
}

// ---------- 5. 落位辅助 ----------

// ---------- 5. 桌面对齐：按名称匹配 + 按导出顺序重排（2026-12-05 用户拍板） ----------

function sameName(a, b) {
  const x = trim(a).toLowerCase();
  const y = trim(b).toLowerCase();
  return !!x && x === y;
}

/**
 * 把导出文件的每个桌面映射到本机桌面，并按导出顺序重排 state.pages。
 * - 名称命中（trim + 忽略大小写）→ 复用本机该页（图标 / 名称 / key 全不动）
 * - 名称未命中：空名页用 key 兜底，再按序号兜底；仍无则新建页
 * - 新建页：桌面名被占则加「（导入）」后缀；导出 key 已被别的本机页占用则不写 key
 *   （避免下次出厂 sync 按 key 把新图标塞进别的桌面）
 * - 重排：导出文件里的桌面按导出顺序排前面，本机多出来的桌面保持相对顺序置后
 * - 每个本机页最多被一个导出页占用，不会重复匹配
 *
 * 返回 mapping[idx] = { src, target, created }，idx 为导出页序号。
 */
function alignPages(state, incoming, renamed) {
  const srcPages = (incoming && Array.isArray(incoming.pages)) ? incoming.pages : [];
  const localPages = state.pages; // normalize 后的同一批对象引用，重排不丢图标
  const used = {};
  const mapping = [];

  srcPages.forEach(function (src, i) {
    const srcName = trim(src && src.name);
    const srcKey = src && src.key;
    let target = null;

    // 1) 名称匹配（空名不参与：names.js 明确允许多个空名页）
    if (srcName) {
      for (let j = 0; j < localPages.length; j++) {
        if (!used[localPages[j].id] && sameName(localPages[j].name, srcName)) {
          target = localPages[j];
          break;
        }
      }
    }
    // 2) key 兜底：仅空名页用（名称为空无法匹配，避免多个空名页互相合并）
    //    非空名页一律按名称——名称不存在就是不存在，不能因 key 相同误命中改名过的别的桌面
    if (!target && !srcName && srcKey !== undefined) {
      for (let j = 0; j < localPages.length; j++) {
        if (!used[localPages[j].id] && localPages[j].key === srcKey) {
          target = localPages[j];
          break;
        }
      }
    }
    // 3) 序号兜底：仅空名且无 key 的导出页可用，避免空名页互相合并
    if (!target && !srcName && srcKey === undefined &&
        localPages[i] && !used[localPages[i].id]) {
      target = localPages[i];
    }

    const created = !target;
    if (created) {
      const fallback = pageModel.defaultName(i);
      const base = srcName || fallback;
      const name = uniqueName(base, function (n) {
        return pageNameTaken(n, state) ||
          localPages.some(function (lp) { return used[lp.id] && sameName(lp.name, n); });
      });
      if (name !== base) renamed.push({ type: 'page', from: base, to: name });
      const opts = { name: name };
      // key 冲突保护：本机已有别的页占了这个 key，就不写（老 v4 页本就允许无 key）
      const keyTaken = srcKey !== undefined && localPages.some(function (lp) {
        return lp.key === srcKey;
      });
      if (srcKey !== undefined && !keyTaken) opts.key = srcKey;
      target = pageModel.create([], opts);
      state.pages.push(target);
    }
    used[target.id] = true;
    mapping.push({ index: i, src: src, target: target, created: created });
  });

  // 重排：导出顺序在前，本机额外页置后（相对顺序不变，不丢用户自己建的桌面）
  const extras = localPages.filter(function (lp) { return !used[lp.id]; });
  state.pages = mapping.map(function (m) { return m.target; }).concat(extras);
  return mapping;
}

function folderExists(name, state) {
  return itemNameTaken(name, state);
}

// 按文件夹名路径在该桌面逐层找 / 建文件夹；重名（别处已占用）则新建「（导入）」。
function ensureFolderPath(state, page, folderPath, createdFolders, renamed) {
  let list = pageModel.itemsOf(page);
  let folder = null;
  folderPath.forEach(function (folderName) {
    const target = trim(folderName);
    let found = null;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it && (it.kind === 'folder' || it.type === 'folder') && trim(it.name) === target) {
        found = it;
        break;
      }
    }
    if (!found) {
      let name = target || '文件夹';
      if (folderExists(name, state)) {
        const renamedName = uniqueName(name, function (n) { return folderExists(n, state); });
        renamed.push({ type: 'folder', from: name, to: renamedName });
        name = renamedName;
      }
      found = appItem.create('folder', { name: name });
      list.push(found);
      createdFolders.push(found);
    }
    if (!Array.isArray(found.children)) found.children = [];
    if (found.data && typeof found.data === 'object') found.data.children = found.children;
    folder = found;
    list = found.children;
  });
  return folder;
}

// ---------- 6. 增量合并（图标驱动） ----------

/**
 * 增量合并：原地修改 current，返回
 * { state, added, skipped, createdFolders, renamed }。
 * - added/skipped/createdFolders 为图标 / 文件夹对象数组
 * - renamed 为 [{ type, from, to }] 清单，供 feature 层 toast
 * 调用方必须先生成快照文本（本函数会原地修改 current）。
 */
function mergeIncremental(current, incoming) {
  const state = current || {};
  state.pages = pageModel.normalize(state.pages || []);
  state.dock = Array.isArray(state.dock) ? state.dock : [];
  state.features = state.features || {};

  const added = [];
  const skipped = [];
  const createdFolders = [];
  const renamed = [];
  const overflow = {}; // 满页时新建的承接页，按原页 id 缓存复用
  // 先对齐桌面（按名称匹配 + 按导出顺序重排），再建键集合与遍历图标
  const mapping = alignPages(state, incoming, renamed);
  const keys = buildKeySet(state);

  const sources = [];
  walkSources(incoming || {}, function (item, ctx) { sources.push({ item: item, ctx: ctx }); });

  sources.forEach(function (entry) {
    const item = entry.item;
    const ctx = entry.ctx;
    const key = keyOf(item);
    // 无比对键（folder / widget / unknown）或已命中 → 跳过，且不创建任何文件夹
    if (!key || keys[key]) {
      skipped.push(item);
      return;
    }

    // 1) 定桌面：Dock(-1) → 第一页；否则按导出页映射找本机页（不再按页序号）
    const basePage = ctx.pageIndex < 0
      ? state.pages[0]
      : (mapping[ctx.pageIndex] ? mapping[ctx.pageIndex].target : state.pages[0]);
    if (!basePage) return;
    let page = basePage;

    // 2) 定容器：每页 20 上限按现有 UI 规则处理（当前页后新建一页并复用）
    let list = pageModel.itemsOf(page);
    if (list.length >= pageModel.HOME_PAGE_SIZE) {
      if (!overflow[basePage.id]) {
        const extraName = uniqueName(pageModel.defaultName(state.pages.length), function (n) {
          return pageNameTaken(n, state);
        });
        const extra = pageModel.create([], { name: extraName });
        const at = state.pages.indexOf(basePage);
        state.pages.splice(at + 1, 0, extra);
        overflow[basePage.id] = extra;
      }
      page = overflow[basePage.id]; // 文件夹路径也跟着落到承接页，避免图标与文件夹分家
      list = pageModel.itemsOf(page);
    }
    if (ctx.folderPath.length) {
      const folder = ensureFolderPath(state, page, ctx.folderPath, createdFolders, renamed);
      list = Array.isArray(folder.children) ? folder.children : (folder.children = []);
    }

    // 3) 复制图标，重名改名；id 重新按本机 GUID 生成（system 保留注册表键）
    const copied = appItem.sync(clone(item));
    const kind = appItem.detectKind(copied);
    if (kind !== 'system') {
      copied.id = idUtil.makeItemId(kind === 'folder' ? 'folder' : 'app');
    }
    const finalName = uniqueName(copied.name, function (n) { return itemNameTaken(n, state); });
    if (finalName !== copied.name) {
      renamed.push({ type: 'item', from: copied.name, to: finalName });
      copied.name = finalName;
    }
    // 同步权威 data 镜像中可能存在的名称字段（当前无该镜像，防御性保留）
    list.push(copied);
    added.push(copied);

    // 4) 新键入集合，防同次导入内重复
    keys[key] = true;
  });

  return {
    state: state,
    added: added,
    skipped: skipped,
    createdFolders: createdFolders,
    renamed: renamed
  };
}

// ---------- 7. 自定义图标路径重映射（IO 留给 feature 层） ----------

/**
 * 为写回图片生成新文件名（含扩展名，避免覆盖本机同名），改写 state 里的 icon 路径。
 * 返回 { state, writes }：writes = [{ path, base64 }]，由 feature 层写文件。
 * 无 customIcons 命中时 writes 为空、state 不变。
 *
 * only（可选）：只重映射指定图标对象数组（增量导入的 added）。
 * 增量时必须传 added——否则本机原有图标若与导出文件含同名 wxfile 路径，
 * 会被错误改写并覆盖其图片（违反 7.2「被跳过图标图片不被覆盖」）。
 * 覆盖导入不传，全量重映射（此时 state 全部来自导入文件）。
 */
function remapIconPaths(state, customIcons, only) {
  const assets = (customIcons && typeof customIcons === 'object') ? customIcons : {};
  const writes = [];
  const mapping = {};
  let seq = 0;

  function extOf(p) {
    const m = /(\.[a-zA-Z0-9]+)$/.exec(p || '');
    return m ? m[1].toLowerCase() : '.png';
  }

  function visit(item) {
    if (!item || typeof item !== 'object') return;
    const icon = typeof item.icon === 'string' ? item.icon : '';
    if (icon.indexOf('wxfile://') === 0 && Object.prototype.hasOwnProperty.call(assets, icon)) {
      if (!mapping[icon]) {
        const next = 'wxfile://usr/import_' + idUtil.guid() + '_' + (seq++) + extOf(icon);
        mapping[icon] = next;
        writes.push({ path: next, base64: assets[icon], from: icon });
      }
      item.icon = mapping[icon];
    }
    if (Array.isArray(item.children)) item.children.forEach(visit);
  }

  if (Array.isArray(only)) {
    // 增量导入：只重映射本次新增的图标对象（added 里是 state 内的同一引用）
    only.forEach(visit);
  } else {
    ((state && state.pages) || []).forEach(function (page) {
      pageModel.itemsOf(page).forEach(visit);
    });
    ((state && state.dock) || []).forEach(visit);
  }
  return { state: state, writes: writes };
}

module.exports = {
  parseImportText: parseImportText,
  buildKeySet: buildKeySet,
  keyOf: keyOf,
  mergeIncremental: mergeIncremental,
  remapIconPaths: remapIconPaths,
  uniqueName: uniqueName
};
