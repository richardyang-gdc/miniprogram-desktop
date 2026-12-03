/**
 * 出厂基线配置的校验 / 归一化 / 签名（纯函数，无副作用）
 *
 * 依赖方向：本模块只 require 配置与注册表，不 require storage / migrator / features，
 * 因此可被 storage、引擎、测试任意引用而不产生循环依赖。
 * 校验失败时返回 { ok:false, error }；调用方据此跳过初始化（零副作用、不白屏）。
 */

'use strict';

const rawConfig = require('../config/desktop.init.js');
const systemFeatures = require('../registry/system-features.js');
const pageModel = require('../model/page.js');

const FEATURE_KEY = 'desktop-init';
const MAX_DESKTOP_ITEMS = pageModel.HOME_PAGE_SIZE; // 每页 20
const MAX_DOCK_ITEMS = 4;
const ALLOWED_KINDS = ['miniapp', 'system', 'article', 'folder'];
const SETTINGS_ID = 'settings';

function isPlain(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function fail(error) {
  return { ok: false, error: error };
}

// 轻量内容签名（FNV-1a，纯 JS，无依赖）：配置改任何字段都会变，
// 维护者不需要手动维护版本号。
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return 'm' + h.toString(36);
}

function signatureOf(config) {
  return hashString(JSON.stringify(config));
}

/**
 * 校验并归一化配置。返回 { ok, error, config }。
 * 归一化后的 config 结构稳定（键顺序固定），保证签名可复现。
 */
function validate(raw) {
  if (!isPlain(raw)) return fail('出厂配置必须是对象');
  if (!Array.isArray(raw.desktops) || !raw.desktops.length) return fail('desktops 必须是非空数组');
  if (!Array.isArray(raw.icons)) return fail('icons 必须是数组');

  const desktopIds = [];
  const desktops = [];
  for (let i = 0; i < raw.desktops.length; i++) {
    const d = raw.desktops[i];
    if (!isPlain(d) || typeof d.id !== 'number' || !isFinite(d.id) ||
        Math.floor(d.id) !== d.id || d.id < 1) {
      return fail('desktops[' + i + '].id 必须是正整数');
    }
    if (desktopIds.indexOf(d.id) > -1) return fail('桌面ID 重复: ' + d.id);
    desktopIds.push(d.id);
    desktops.push({ id: d.id, name: typeof d.name === 'string' ? d.name : pageModel.defaultName(i) });
  }

  const seenIds = {};
  const seenNames = {};
  const perDesktop = {};
  let dockCount = 0;
  const icons = [];

  // 统一登记 id / name（含文件夹 children），保证全局唯一
  function claim(it, index) {
    const id = typeof it.id === 'string' ? it.id.trim() : '';
    const name = typeof it.name === 'string' ? it.name.trim() : '';
    if (!id) return fail('icons[' + index + '].id 不能为空');
    if (!name) return fail('icons[' + index + '].name 不能为空');
    if (ALLOWED_KINDS.indexOf(it.kind) === -1) {
      return fail('icons[' + index + '].kind 仅支持 miniapp / system / article / folder');
    }
    if (seenIds[id]) return fail('图标 id 重复: ' + id);
    const nameKey = name.toLowerCase();
    if (seenNames[nameKey]) return fail('图标名称重复: ' + name);
    seenIds[id] = true;
    seenNames[nameKey] = true;
    if (Object.prototype.hasOwnProperty.call(it, 'demo')) {
      return fail('icons[' + index + '] 不允许 demo 字段（出厂图标必须有效）');
    }
    return { ok: true, id: id, name: name };
  }

  // 顶层归属三选一；children 不允许自带归属，由父文件夹决定位置
  function placementOf(it, index, child, parentId) {
    if (child) {
      const own = it.desktop !== undefined || it.dock === true || it.visible === false;
      if (own) return fail('icons[' + index + '] 文件夹子图标不能指定归属');
      return { ok: true, placement: { type: 'child', parentId: parentId } };
    }
    const hasDesktop = it.desktop !== undefined;
    const hasDock = it.dock === true;
    const hidden = it.visible === false;
    const count = (hasDesktop ? 1 : 0) + (hasDock ? 1 : 0) + (hidden ? 1 : 0);
    if (count !== 1) {
      return fail('icons[' + index + '] 必须且只能指定 desktop:N / dock:true / visible:false 之一');
    }
    if (hasDesktop) {
      if (typeof it.desktop !== 'number' || desktopIds.indexOf(it.desktop) === -1) {
        return fail('icons[' + index + '].desktop 不是已声明的桌面ID');
      }
      perDesktop[it.desktop] = (perDesktop[it.desktop] || 0) + 1;
      if (perDesktop[it.desktop] > MAX_DESKTOP_ITEMS) {
        return fail('桌面 ' + it.desktop + ' 图标数超过 ' + MAX_DESKTOP_ITEMS);
      }
      return { ok: true, placement: { type: 'desktop', desktopId: it.desktop } };
    }
    if (hasDock) {
      dockCount++;
      if (dockCount > MAX_DOCK_ITEMS) return fail('Dock 图标数超过 ' + MAX_DOCK_ITEMS);
      return { ok: true, placement: { type: 'dock' } };
    }
    return { ok: true, placement: { type: 'hidden' } };
  }

  // 递归归一化：children 只允许 miniapp / article / folder，不放系统功能
  function normalizeIcon(it, index, child, parentId) {
    if (!isPlain(it)) return fail('icons[' + index + '] 必须是对象');
    const c = claim(it, index);
    if (!c.ok) return c;
    const p = placementOf(it, index, child, parentId);
    if (!p.ok) return p;
    const norm = { id: c.id, kind: it.kind, name: c.name, placement: p.placement, demo: false };

    if (it.kind === 'miniapp') {
      const link = typeof it.link === 'string' ? it.link.trim() : '';
      const appid = typeof it.appid === 'string' ? it.appid.trim() : '';
      if (!link && !appid) return fail('icons[' + index + '] 小程序图标必须有 link 或 appid');
      if (p.placement.type === 'hidden') {
        return fail('icons[' + index + '] 小程序图标不支持 visible:false（不发布请直接删掉该行）');
      }
      norm.link = link;
      norm.appid = appid;
      norm.icon = typeof it.icon === 'string' ? it.icon : '';
      norm.glyph = typeof it.glyph === 'string' ? it.glyph : '应';
      norm.from = typeof it.from === 'string' ? it.from : '#A9C6B4';
      norm.to = typeof it.to === 'string' ? it.to : '#779F85';
      return { ok: true, icon: norm };
    }

    if (it.kind === 'article') {
      const url = typeof it.url === 'string' ? it.url.trim() : '';
      if (!url) return fail('icons[' + index + '] 文章图标必须有 url');
      if (p.placement.type === 'hidden') {
        return fail('icons[' + index + '] 文章图标不支持 visible:false（不发布请直接删掉该行）');
      }
      norm.url = url;
      norm.icon = typeof it.icon === 'string' ? it.icon : '';
      norm.glyph = typeof it.glyph === 'string' ? it.glyph : '文';
      norm.from = typeof it.from === 'string' ? it.from : '#A6BBD0';
      norm.to = typeof it.to === 'string' ? it.to : '#718FA8';
      return { ok: true, icon: norm };
    }

    if (it.kind === 'folder') {
      if (p.placement.type === 'hidden') return fail('icons[' + index + '] 文件夹不支持 visible:false');
      if (!Array.isArray(it.children)) return fail('icons[' + index + '].children 必须是数组');
      const children = [];
      for (let j = 0; j < it.children.length; j++) {
        const r = normalizeIcon(it.children[j], index + '.children[' + j + ']', true, c.id);
        if (!r.ok) return r;
        children.push(r.icon);
      }
      norm.children = children;
      return { ok: true, icon: norm };
    }

    if (child) return fail('icons[' + index + '] 系统功能不能放在文件夹内');
    if (systemFeatures.ids().indexOf(c.id) === -1) {
      return fail('icons[' + index + '] 系统功能 ' + c.id + ' 未在代码中注册，不能凭空新增');
    }
    if (c.id === SETTINGS_ID && p.placement.type === 'hidden') {
      return fail('settings 不允许隐藏（设置面板唯一入口）');
    }
    norm.link = '';
    norm.appid = '';
    return { ok: true, icon: norm };
  }

  for (let i = 0; i < raw.icons.length; i++) {
    const r = normalizeIcon(raw.icons[i], String(i), false, undefined);
    if (!r.ok) return r;
    icons.push(r.icon);
  }

  return { ok: true, config: { desktops: desktops, icons: icons } };
}

/**
 * 系统图标策略：配置是「是否存在」的唯一来源。
 * - 注册表里已注册、但配置未列出的功能 → visible:false（不发布，老桌面已有的一并删）
 * - 配置列出的 → 按 placement 决定可见与初始归属
 * - settings 强制 visible:true（用户明确要求不可隐藏）
 * home / desktopIndex 供 system-features 在「全局缺失」时按配置补位。
 */
function systemPolicyOf(config) {
  const policy = {};
  systemFeatures.ids().forEach(function (id) {
    policy[id] = { visible: false, home: 'dock', desktopIndex: 0 };
  });
  (config.icons || []).forEach(function (it) {
    if (it.kind !== 'system') return;
    const desktopId = it.placement.desktopId;
    let idx = 0;
    for (let i = 0; i < config.desktops.length; i++) {
      if (config.desktops[i].id === desktopId) { idx = i; break; }
    }
    policy[it.id] = {
      visible: it.placement.type !== 'hidden',
      home: it.placement.type === 'dock' ? 'dock' : 'desktop',
      desktopIndex: idx,
      name: it.name
    };
  });
  if (!policy[SETTINGS_ID]) policy[SETTINGS_ID] = { visible: true, home: 'dock', desktopIndex: 0 };
  policy[SETTINGS_ID].visible = true; // 硬保证：settings 永不隐藏
  return policy;
}

/** 读取并校验当前出厂配置；失败时打日志并返回 ok:false，调用方必须跳过初始化。 */
function load() {
  let result;
  try {
    result = validate(rawConfig);
  } catch (e) {
    return fail('出厂配置读取失败: ' + (e && e.message ? e.message : e));
  }
  if (!result.ok) {
    try {
      console.warn('[desktop-init] 出厂配置校验失败，已跳过初始化：' + result.error);
    } catch (e) {}
    return result;
  }
  return {
    ok: true,
    config: result.config,
    desktops: result.config.desktops,
    icons: result.config.icons,
    systemPolicy: systemPolicyOf(result.config),
    signature: signatureOf(result.config)
  };
}

module.exports = {
  FEATURE_KEY: FEATURE_KEY,
  MAX_DESKTOP_ITEMS: MAX_DESKTOP_ITEMS,
  MAX_DOCK_ITEMS: MAX_DOCK_ITEMS,
  SETTINGS_ID: SETTINGS_ID,
  hashString: hashString,
  signatureOf: signatureOf,
  validate: validate,
  systemPolicyOf: systemPolicyOf,
  load: load
};
