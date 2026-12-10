/**
 * 解锁体系总开关（本机缓存）——设计新增的「默认直通」保护
 *
 * 联机版：本机只是开关状态的缓存，权威在云端 runtime_config.unlock_enabled。
 *   每次 requireUnlock 顺带用云端结果校正本机开关（开→同步开；关→同步关）。
 *   云端不可达时保留本机值（不误锁、不误开）。
 *
 * 单机版：闸门 = 试用期 ? 直通 : local_unlock_enabled（发版预置，UI 无入口）。
 *   试用期判定调 local-state.isInTrial()（单一实现，与权益层共用，杜约两处漂移）。
 *   syncFromCloud 单机 no-op（零云调用）。
 */

const config = require('./pay.config.js');
const cloudClient = require('./cloud-client.js');
const runtime = require('../../config/runtime.js');
const localState = require('../../common/local-state.js');

const KEY = config.gateEnabledKey;

function isEnabled() {
  if (runtime.isStandalone()) return localState.isGateEnabled();
  try { return wx.getStorageSync(KEY) === true; } catch (e) { return false; }
}

function setEnabled(on) {
  if (runtime.isStandalone()) return; // 单机闸门由发版预置，运行时不可改
  try { wx.setStorageSync(KEY, on === true); } catch (e) {}
}

// 用云端权威校正本机开关；返回校正后的值。云端不可达时保留本机值
async function syncFromCloud() {
  if (runtime.isStandalone()) return { ok: true, standalone: true }; // 单机零云调用
  const res = await cloudClient.queryEntitlement(config.products[0].scope);
  if (res && res.ok && res.channels && typeof res.channels.enabled === 'boolean') {
    setEnabled(res.channels.enabled);
    return res;
  }
  return res;
}

module.exports = {
  isEnabled: isEnabled,
  setEnabled: setEnabled,
  syncFromCloud: syncFromCloud
};
