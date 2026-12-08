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

let _openid = ''; // 内存优先

// 支付链路的「登录」：查 members(openid+scope) + 读开关/目录 + 取 openid
async function queryEntitlement(scope) {
  const res = await cloudClient.queryEntitlement(scope || config.products[0].scope);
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
  // 子模块导出，供 Feature 适配层按需使用
  memberState: memberState,
  featureCatalog: featureCatalog
};
