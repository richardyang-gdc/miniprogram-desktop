/**
 * 支付模块对外统一 API（设计 v6 §6，全部带 scope）
 *
 * 复制复用：整目录复制到目标项目，改 pay.config.js + 云函数环境变量即可。
 * 本模块不含任何业务（恢复/导入）代码，只提供身份/权益/解锁能力。
 */

const config = require('./pay.config.js');
const cloudClient = require('./cloud-client.js');
const memberState = require('./member-state.js');
const featureCatalog = require('./feature-catalog.js');
const unlockGate = require('./unlock-gate.js');
const gateSwitch = require('./gate-switch.js');
const runtime = require('../../config/runtime.js');
const localState = require('../../common/local-state.js');
const unlockCrypto = require('../../common/unlock-crypto.js');
const publicKeyCfg = require('../../common/unlock-public-key.js');

// 注入公钥（公钥可公开，随包发布；私钥只在云函数/签发工具）
unlockCrypto.setPublicKey(publicKeyCfg.PUBLIC_KEY_B64URL);

let _openid = ''; // 内存优先

// 联机版「登录」：查 members(openid+scope) + 读开关/目录 + 取 openid。
// 带上本机 token（若有）让云函数并入验签判定：vip = 白名单 active || 有效 token（第 7 项）。
function localToken() {
  try {
    const tg = wx.getStorageSync('pay_token_grants');
    return (tg && typeof tg.token === 'string') ? tg.token : '';
  } catch (e) { return ''; }
}

async function queryEntitlement(scope) {
  const res = await cloudClient.queryEntitlement(scope || config.products[0].scope, { token: localToken() });
  if (res && res.ok && res.openid) {
    _openid = res.openid;
  }
  return res;
}

// 冷启动静默同步：一次云调用同时拿开关权威 + 上架目录 + 会员身份。
// - 云端可达：用 channels.enabled 校正本机闸门开关（解决"云端开闸本机未知"死锁）；
//   用 vip 校正本机 24 小时缓存（管理员停用白名单后，成员重新进入即失效）；
//   返回 catalog 供调用方写本机缓存、刷新图标显隐。
// - 云端不可达：不动本机任何值（不误锁、不误开、不误清 VIP），调用方保留出厂基线。
async function refreshFromCloud(scope) {
  // 单机版零云调用：完全跳过云端同步（不校正 VIP、不写目录缓存、不动闸门）
  if (runtime.isStandalone()) return { ok: true, standalone: true, catalog: null };
  const res = await queryEntitlement(scope);
  if (!res || !res.ok) return { ok: false, reason: res && res.reason };
  const channels = res.channels || {};
  if (typeof channels.enabled === 'boolean') {
    gateSwitch.setEnabled(channels.enabled);
  }
  // 云端权威校正 VIP 标记：仅 res.ok 时执行，云端不可达不动本机（fail-safe）。
  // vip=false（含白名单被停用）→ 清本机缓存，下次导入重新查云端被拦；
  // vip=true → 刷新标记并续期，source 以云端为准。scope 用云端回传的，避免本地缺省值不一致。
  if (typeof res.vip === 'boolean') {
    const realScope = res.scope || scope || config.products[0].scope;
    if (res.vip) memberState.set(realScope, res.source || '');
    else memberState.clear(realScope);
  }
  return {
    ok: true,
    catalog: res.catalog || null,
    channels: channels,
    vip: !!res.vip,
    source: res.source || '',
    openid: res.openid || ''
  };
}

function getMemberState(scope) {
  return memberState.isVip(scope || config.products[0].scope) ? 'vip' : 'none';
}

// ── 统一解锁判定核心（第 14 项契约，§5.6）────────────────────────────
// 两版共用同一契约：同步 hasAccess 只报"本机已知可放行吗"（未知返回 false，绝不返回 Promise/undefined）；
// 异步 hasAccessAsync 仅在同步 false 且"未知"时补全（联机联网复核 / 单机无云端支路直接判否）。
// 调用方一律"先同步、必要时再异步"，无需感知运行形态（LSP）。

// 单机：本地 grant 对该 scope 是否有效——委托 local-state.grantValidFor（唯一实现，DRY）
function _localGrantValid(scope) {
  return localState.grantValidFor(scope);
}

// 同步快路径：本机已知可放行 → true；未知 → false（不联网、不弹窗）
function hasAccess(scope) {
  scope = scope || config.products[0].scope;
  // ① 单机试用期未过 → 放行（任何 scope，同步，满足 3.3.1 审核员同步点击）
  if (localState.isInTrial()) return true;
  // ② 闸门关 → 放行
  if (!gateSwitch.isEnabled()) return true;
  // ③ 闸开 → 按形态读本机权益
  if (runtime.isStandalone()) {
    return _localGrantValid(scope); // 单机：本地验签，未知/无效 → false
  }
  // 联机：token 激活码（按 grant 到期）或本机 24h 缓存（含超期待续期标记）视为"已知放行"，
  // 交给末尾兜底续期。token 用户没有 pay_vip_state 记录，必须单独判（第 7 项线上接入）。
  try { return memberState.hasTokenGrant(scope) || !!memberState.get(scope); } catch (e) { return false; }
}

// 异步补全：同步已放行直接 true；否则补全未知（联机回云端，单机判否）
async function hasAccessAsync(scope) {
  scope = scope || config.products[0].scope;
  if (hasAccess(scope)) return true;
  // 单机：无云端支路，同步已判否即最终否
  if (runtime.isStandalone()) return false;
  // 联机：走现有 ensureAccess 决策树（会联网续期、处理 token、写标记）
  var decision = await unlockGate.ensureAccess(scope);
  return !!(decision && decision.allowed);
}

// 试用期单一实现的对外转发（闸门层 gate-switch 也调它，杜约两处漂移）
function isInTrial() {
  return localState.isInTrial();
}

// 未解锁提示（全项目唯一实现）：复用页面 confirm-sheet 单按钮形态，不另写弹窗。
// backup 入口预检与 icon-action 统一管线共用；scope 决定文案里的功能名。
function productLabel(scope) {
  // layout-tools 沿用既有确认文案，不改已确认交互语义
  if (scope === 'layout-tools') return '恢复与导入功能';
  for (var i = 0; i < config.products.length; i++) {
    if (config.products[i].scope === scope) return config.products[i].label;
  }
  return '该功能';
}

function showLocked(page, scope) {
  var label = productLabel(scope);
  var content = label + '暂未开放，请联系管理员开通。';
  if (page && typeof page.setData === 'function') {
    page.setData({
      confirmPanel: true,
      confirmKind: 'locked',
      confirmTitle: '未解锁',
      confirmContent: content,
      confirmOkText: '知道了',
      confirmCancelText: '取消',
      confirmShowConfirm: true,
      confirmShowCancel: false, // 单按钮：每次重设，避免上一次参数残留
      confirmDanger: false
    });
    return;
  }
  if (typeof wx !== 'undefined' && wx.showModal) {
    wx.showModal({ title: '未解锁', content: content, showCancel: false });
  }
}

// 按 item.id 查该图标受哪个 scope 保护（第 10/13 项：OCP 数据驱动，新增功能只加 products 行）。
// settings / system_admin / 普通小程序 / 文章 / 文件夹返回 null（不参与解锁校验）。
function scopeOfItem(itemId) {
  if (!itemId) return null;
  for (var i = 0; i < config.products.length; i++) {
    var p = config.products[i];
    if (p.featureId === itemId && itemId !== 'settings' && itemId !== 'system_admin') return p.scope;
  }
  return null;
}

// 功能是否可见（渲染层过滤用；settings 固定可见由调用方保证）
function isFeatureVisible(scope, catalog) {
  if (scope === 'settings') return true;
  return featureCatalog.isPublished(scope, catalog);
}

async function ensureAccess(scope) {
  return unlockGate.ensureAccess(scope);
}

// 业务入口用：未解锁时由本模块弹解锁窗口（thin UI），返回是否放行
// 第一批：解锁窗口含「支持 / 激活」；购买/看视频尚未开通时只显示「激活」
async function requireUnlock(scope, options) {
  const decision = await unlockGate.ensureAccess(scope);
  if (decision.allowed) return true;

  const opts = options || {};
  // 页面可自带解锁面板；否则用模块默认的 wx.showModal 兜底（第一批内测形态）
  if (typeof opts.onLocked === 'function') {
    return opts.onLocked(decision);
  }
  return new Promise(function (resolve) {
    wx.showModal({
      title: '该功能未解锁',
      content: '内部使用请通过管理员开通，或等待正式开放。',
      showCancel: false,
      success: function () { resolve(false); },
      fail: function () { resolve(false); }
    });
  });
}

function copyMyOpenid() {
  // 单机版：复制本机 UUID（激活码 uid 来源），不碰 pay_openid 缓存、不调云函数（§5.5）
  if (runtime.isStandalone()) {
    var localUid = localState.getUid();
    if (localUid) wx.setClipboardData({ data: localUid });
    return Promise.resolve(localUid);
  }
  const oid = _openid || (function () {
    try { return wx.getStorageSync(config.openidCacheKey) || ''; } catch (e) { return ''; }
  })();
  if (!oid) {
    return queryEntitlement().then(function () {
      const fresh = _openid || (function () {
        try { return wx.getStorageSync(config.openidCacheKey) || ''; } catch (e) { return ''; }
      })();
      if (fresh) wx.setClipboardData({ data: fresh });
      return fresh;
    });
  }
  wx.setClipboardData({ data: oid });
  return Promise.resolve(oid);
}

function getOpenid() {
  return _openid || (function () {
    try { return wx.getStorageSync(config.openidCacheKey) || ''; } catch (e) { return ''; }
  })();
}

module.exports = {
  config: config,
  queryEntitlement: queryEntitlement,
  refreshFromCloud: refreshFromCloud,
  getMemberState: getMemberState,
  getOpenid: getOpenid,
  isFeatureVisible: isFeatureVisible,
  ensureAccess: ensureAccess,
  requireUnlock: requireUnlock,
  // 同步判断闸门是否启用（gate 关闭=直通）。供调用方走同步快路径，避免引入异步延迟
  isGateEnabled: gateSwitch.isEnabled,
  copyMyOpenid: copyMyOpenid,
  // 统一解锁判定（第 14 项契约）：入口预检 / 末尾兜底 / 图标管线共用
  hasAccess: hasAccess,
  hasAccessAsync: hasAccessAsync,
  isInTrial: isInTrial,
  showLocked: showLocked,
  scopeOfItem: scopeOfItem,
  // 单机本地状态（设置面板读 uid / 试用天数 / 已解锁 grant 用）
  localState: localState,
  unlockCrypto: unlockCrypto,
  isStandalone: runtime.isStandalone,
  // 子模块导出，供 Feature 适配层按需使用
  memberState: memberState,
  featureCatalog: featureCatalog
};
