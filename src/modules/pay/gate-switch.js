/**
 * 解锁体系总开关（本机缓存）——设计新增的「默认直通」保护
 *
 * 背景：第一批内测阶段 members 为空、ADMIN_OPENIDS 未配，若直接启用闸门会
 * 把用户和审核员锁在恢复/导入门外。故增加总开关：
 *   - 默认（未设置/false）= 直通，所有功能照常用、零网络、可提审
 *   - 管理员在后台配好 openid/白名单后，从系统管理打开开关 → 闸门生效
 *
 * 本机只是开关状态的缓存，权威在云端 runtime_config.unlock_enabled。
 * 每次 requireUnlock 会顺带用云端结果校正本机开关（开→同步开；关→同步关），
 * 避免管理员关闸后本机一直开着。云端不可达时保留本机值（不误锁、不误开）。
 */

const config = require('./pay.config.js');
const cloudClient = require('./cloud-client.js');

const KEY = config.gateEnabledKey;

function isEnabled() {
  try { return wx.getStorageSync(KEY) === true; } catch (e) { return false; }
}

function setEnabled(on) {
  try { wx.setStorageSync(KEY, on === true); } catch (e) {}
}

// 用云端权威校正本机开关；返回校正后的值。云端不可达时保留本机值
async function syncFromCloud() {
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
