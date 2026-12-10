/**
 * 放行判定——设计 v6 §4.1 决策树 + 总开关保护
 *
 * ★总开关（gate-switch，本机缓存云端权威）：
 *   - 关闭（默认）：直通，零网络、零锁死、可提审。管理员配好后台后才从系统管理打开。
 *   - 开启：走下面决策树。
 *
 * 决策树顺序：
 *   1) 本机该 scope VIP 在 24 小时内 → 放行（不联网）
 *   2) 超期：联网查询续期（会员刷新标记放行 / 无则清标记）
 *      无网 → 放行 + pendingRenew，下次联网补校验
 *   3) video token（一次性）→ 消费、放行
 *   4) 否则查云端 → 命中写标记放行 / 未命中 → 未解锁
 *
 * 本模块只做「判定 + 写本机标记 + 返回结论」，不弹 UI、不改业务数据。
 */

const config = require('./pay.config.js');
const memberState = require('./member-state.js');
const cloudClient = require('./cloud-client.js');
const gateSwitch = require('./gate-switch.js');
const runtime = require('../../config/runtime.js');
const localState = require('../../common/local-state.js');

const TOKEN_KEY = config.singleTokenKey;

function hasToken() {
  try { return !!wx.getStorageSync(TOKEN_KEY); } catch (e) { return false; }
}
function consumeToken() {
  try { wx.removeStorageSync(TOKEN_KEY); } catch (e) {}
}

function isOnline() {
  return new Promise(function (resolve) {
    if (typeof wx === 'undefined' || typeof wx.getNetworkType !== 'function') {
      resolve(false); return;
    }
    wx.getNetworkType({
      success: function (res) { resolve(!!(res && res.networkType && res.networkType !== 'none')); },
      fail: function () { resolve(false); }
    });
  });
}

function cacheOpenid(oid) {
  if (!oid) return;
  try {
    if (!wx.getStorageSync(config.openidCacheKey)) wx.setStorageSync(config.openidCacheKey, oid);
  } catch (e) {}
}

// 判定放行，返回 { allowed, reason, source, openid, catalog, channels }
// 不弹任何 UI；未解锁 reason='LOCKED'，调用方决定提示方式
async function ensureAccess(scope) {
  scope = scope || config.products[0].scope;

  // 0) 总开关：默认直通（零网络）。同时异步校正开关（不阻塞本次放行结果）
  if (!gateSwitch.isEnabled()) {
    if (runtime.isStandalone()) return { allowed: true, reason: 'GATE_DISABLED' }; // 单机不校正
    gateSwitch.syncFromCloud(); // fire-and-forget：管理员开闸后本机下次进入即生效
    return { allowed: true, reason: 'GATE_DISABLED' };
  }

  // ── 单机版：闸开 → 本地 grant 判定（零网络，按 scope 独立判到期）──
  // 委托 local-state.grantValidFor（唯一实现，与权益层 hasAccess 共用，杜约判定漂移）
  if (runtime.isStandalone()) {
    if (localState.grantValidFor(scope)) {
      return { allowed: true, reason: 'LOCAL_GRANT', source: 'local' };
    }
    return { allowed: false, reason: 'LOCKED' };
  }

  // ── 联机版：开关已开，走设计 v6 决策树 ──

  // 1) 24 小时内 VIP：直接放行（零网络，保持设计原则）
  if (memberState.isFresh(scope)) {
    return { allowed: true, reason: 'VIP_CACHED', source: memberState.getSource(scope) };
  }

  const expired = !!memberState.get(scope);

  // 2) 联网续期 / 首次查询
  const online = await isOnline();
  if (expired && !online) {
    // 超期且无网：放行 + 待续期（绝不把用户锁在门外）
    memberState.markPendingRenew(scope);
    return { allowed: true, reason: 'PENDING_RENEW', source: memberState.getSource(scope) };
  }

  if (online) {
    // 顺带用云端结果校正开关：管理员关闸后本机立即失效
    const res = await cloudClient.queryEntitlement(scope);
    if (res && res.ok && res.channels && res.channels.enabled === false) {
      gateSwitch.setEnabled(false);
      return { allowed: true, reason: 'GATE_DISABLED', openid: res.openid, catalog: res.catalog, channels: res.channels };
    }
    if (res && res.ok) {
      cacheOpenid(res.openid);
      if (res.vip) {
        memberState.set(scope, res.source);
        return { allowed: true, reason: expired ? 'RENEWED' : 'VIP_CLOUD', source: res.source, openid: res.openid, catalog: res.catalog, channels: res.channels };
      }
      memberState.clear(scope);
      if (hasToken()) {
        consumeToken();
        return { allowed: true, reason: 'VIDEO_TOKEN', openid: res.openid, catalog: res.catalog, channels: res.channels };
      }
      return { allowed: false, reason: 'LOCKED', openid: res.openid, catalog: res.catalog, channels: res.channels };
    }
    // 查询失败（云函数异常）：有本机标记则宽松放行，否则拒绝
    if (expired) {
      memberState.markPendingRenew(scope);
      return { allowed: true, reason: 'PENDING_RENEW', source: memberState.getSource(scope) };
    }
    return { allowed: false, reason: 'CLOUD_UNAVAILABLE' };
  }

  // 无网、无本机标记：未解锁
  return { allowed: false, reason: 'LOCKED_OFFLINE' };
}

module.exports = {
  ensureAccess: ensureAccess,
  hasToken: hasToken,
  isOnline: isOnline
};
