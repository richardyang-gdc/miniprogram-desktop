/**
 * 云函数调用封装（pay 模块内部用）
 * 统一走 wx.cloud.callFunction，失败不抛异常、回退结构，保证前端不白屏。
 */

const config = require('./pay.config.js');
const runtime = require('../../config/runtime.js');

function available() {
  // 单机版：即使 wx.cloud 存在也一律不可用（零云调用的硬闸门）
  if (runtime.isStandalone()) return false;
  return !!(typeof wx !== 'undefined' && wx.cloud && typeof wx.cloud.callFunction === 'function');
}

function call(name, data) {
  if (!available()) return Promise.resolve({ ok: false, reason: 'CLOUD_UNAVAILABLE' });
  return wx.cloud.callFunction({ name: name, data: data || {} })
    .then(function (res) {
      if (res && res.result && typeof res.result === 'object') return res.result;
      return { ok: false, reason: 'BAD_RESULT' };
    })
    .catch(function (err) {
      return { ok: false, reason: 'CALL_FAILED', message: String(err && err.errMsg || err) };
    });
}

function queryEntitlement(scope, extra) {
  const data = Object.assign({ scope: scope }, extra || {});
  return call(config.functions.entitlement, data);
}

function admin(action, payload) {
  const data = Object.assign({ action: action }, payload || {});
  return call(config.functions.admin, data);
}

module.exports = {
  available: available,
  call: call,
  queryEntitlement: queryEntitlement,
  admin: admin
};
