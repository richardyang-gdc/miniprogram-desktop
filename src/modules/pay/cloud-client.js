/**
 * 云函数调用封装（pay 模块内部用）
 * 统一走 wx.cloud.callFunction，失败不抛异常、回退结构，保证前端不白屏。
 */

const config = require('./pay.config.js');

function available() {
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

function queryEntitlement(scope) {
  return call(config.functions.entitlement, { scope: scope });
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
