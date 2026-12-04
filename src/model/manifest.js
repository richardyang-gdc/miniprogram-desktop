/**
 * 出厂基线配置的校验 / 归一化 / 签名（纯函数，无副作用）
 *
 * 依赖方向：本模块只 require 配置与注册表，不 require storage / migrator / features，
 * 因此可被 storage、引擎、测试任意引用而不产生循环依赖。
 * 校验失败时返回 { ok:false, error }；调用方据此跳过初始化（零副作用、不白屏）。
 */

'use strict';

const rawConfig = require('../config/desktop.init.js');
const kinds = require('../registry/item-kinds.js');
const systemFeatures = require('../registry/system-features.js');
const pageModel = require('../model/page.js');

const FEATURE_KEY = 'desktop-init';
const MAX_DESKTOP_ITEMS = pageModel.HOME_PAGE_SIZE; // 每页 20
const MAX_DOCK_ITEMS = 4;
// 阶段五：允许的 kind 与 kind 特有归一化全部由 registry/item-kinds.js 的 manifestRule 声明。
// 本模块只做与 kind 无关的通用校验（id/name/归属/数量/demo），不再有 kind 白名单或分支。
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
    // 文案逐字保留；合法性改由 handler.manifestRule.allow 声明（widget/timer/unknown/未注册 kind 均为 false）
    const handler = kinds.get(it.kind);
    const rule = handler && handler.manifestRule;
    if (!rule || rule.allow !== true) {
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

  // 递归归一化（阶段五：注册表化）——本函数不含任何 kind 名分支。
  // 通用校验：对象 / claim（id、name、allow、唯一、demo）/ placement / 入文件夹限制。
  // kind 特有校验与字段归一化交给 handler.manifestRule.normalize(it, helpers)。
  // 错误文案由 handler 自带（hiddenError / fail），逐字保持重构前结果不变。
  function normalizeIcon(it, index, child, parentId) {
    if (!isPlain(it)) return fail('icons[' + index + '] 必须是对象');
    const c = claim(it, index);
    if (!c.ok) return c;
    const p = placementOf(it, index, child, parentId);
    if (!p.ok) return p;
    const rule = kinds.get(it.kind).manifestRule;

    // 通用：只有声明 inFolder:false 的 kind（当前仅 system）不能作为文件夹子项。
    // 文案按现状固定为系统功能专用（folder 为 true，不会走进这里）。
    if (child && rule.inFolder === false) {
      return fail('icons[' + index + '] 系统功能不能放在文件夹内');
    }

    const norm = { id: c.id, kind: it.kind, name: c.name, placement: p.placement, demo: false };
    const helpers = {
      fail: fail,
      index: index,
      id: c.id,
      placement: p.placement,
      isChild: child,
      systemFeatures: systemFeatures,
      // h.requireVisible() 在 handler 内按原顺序调用，保持错误优先级不变
      requireVisible: function () {
        if (p.placement.type === 'hidden' && rule.hidden === false) {
          return fail(rule.hiddenError
            ? rule.hiddenError(index)
            : 'icons[' + index + '] ' + it.kind + ' 不支持 visible:false');
        }
        return null;
      },
      // h.normalizeChild(child, childIndex, parentId) 递归回本函数，id 全局登记仍由 claim 负责
      normalizeChild: function (childItem, childIndex, parent) {
        return normalizeIcon(childItem, childIndex, true, parent);
      }
    };

    const fields = rule.normalize(it, helpers);
    if (fields && fields.ok === false) return fields;
    // 字段顺序与重构前完全一致（norm 基础键 → handler 返回字段），保证签名可复现
    Object.keys(fields || {}).forEach(function (key) { norm[key] = fields[key]; });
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
