/**
 * 系统管理模块对外 API（设计 v6 §6）
 *
 * 安全：所有操作最终由 adminConfig 云函数校验 ADMIN_OPENIDS；前端标记仅图标显隐。
 * hasPermission 是统一权限判定入口（当前=云函数 verify），将来扩 RBAC 不改调用方。
 */

const config = require('./admin.config.js');
const cloudClient = require('../pay/cloud-client.js');
const gateSwitch = require('../pay/gate-switch.js');
const runtime = require('../../config/runtime.js');

function noopResult() {
  // 单机版无系统管理：所有云端后台动作返回"未执行"，绝不发起云调用
  return Promise.resolve({ ok: false, standalone: true, reason: 'STANDALONE_NO_ADMIN' });
}

function call(action, payload) {
  if (runtime.isStandalone()) return noopResult();
  return cloudClient.admin(action, payload);
}

// 暗号2 / 进入系统管理时调用：云端校验管理员，成功写本机显隐标记
async function verifyAdmin() {
  if (runtime.isStandalone()) {
    try { wx.setStorageSync(config.adminStorageKey, false); } catch (e) {}
    return false; // 单机版系统管理入口隐藏，无管理员概念
  }
  const res = await call('verify', {});
  const pass = !!(res && res.ok && res.admin === true);
  try { wx.setStorageSync(config.adminStorageKey, pass); } catch (e) {}
  return pass;
}

// 本机是否管理员（仅图标显隐，不参与任何授权判定）
function isAdminLocal() {
  try { return !!wx.getStorageSync(config.adminStorageKey); } catch (e) { return false; }
}

// 统一权限判定入口（当前比对 ADMIN_OPENIDS，在云函数侧；将来扩 RBAC 只改这里）
async function hasPermission(permission) {
  const res = await call('verify', { permission: permission || '' });
  return !!(res && res.ok && res.admin === true);
}

function getConfig() {
  return call('getConfig', {}).then(function (res) {
    return res && res.ok ? (res.config || {}) : null;
  });
}

function setConfig(key, value) {
  return call('setConfig', { key: key, value: value }).then(function (res) {
    // 开闸/关闸成功后同步写本机缓存：否则本机闸门读 pay_gate_enabled 永远是 false，
    // 云端开了闸本机也不生效（syncFromCloud 只在闸门开启后才被触发，形成死锁）。
    if (res && res.ok && key === 'unlock_enabled') {
      gateSwitch.setEnabled(value === true);
    }
    return res;
  });
}

function listMembers() {
  return call('listMembers', {}).then(function (res) {
    return res && res.ok ? (res.members || []) : [];
  });
}

function addWhitelist(openid, note, scope) {
  return call('addWhitelist', { openid: openid, note: note, scope: scope });
}

function removeWhitelist(openid, scope) {
  return call('removeWhitelist', { openid: openid, scope: scope });
}

// 停用/启用白名单成员（记录保留，可反复切换）；付费记录由云端拒绝
function setMemberActive(openid, active, scope) {
  return call('setMemberActive', { openid: openid, active: active, scope: scope });
}

function getFeatureCatalog() {
  return call('getFeatureCatalog', {}).then(function (res) {
    return res && res.ok ? (res.catalog || []) : [];
  });
}

function setFeatureCatalog(list) {
  return call('setFeatureCatalog', { catalog: list });
}

module.exports = {
  config: config,
  isStandalone: runtime.isStandalone,
  verifyAdmin: verifyAdmin,
  isAdminLocal: isAdminLocal,
  hasPermission: hasPermission,
  getConfig: getConfig,
  setConfig: setConfig,
  listMembers: listMembers,
  addWhitelist: addWhitelist,
  removeWhitelist: removeWhitelist,
  setMemberActive: setMemberActive,
  getFeatureCatalog: getFeatureCatalog,
  setFeatureCatalog: setFeatureCatalog
};
