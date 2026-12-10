/**
 * 本机 VIP 标记读写（按 scope，24 小时缓存）——设计 v6 §4.1（2026-12-08 TTL 缩短）
 *
 * 存储结构（pay_vip_state）：
 *   {
 *     'layout-tools': { vip: true, source: 'pay'|'whitelist', syncedAt: <ms>, pendingRenew?: true },
 *     '<新scope>': { ... }
 *   }
 * 老用户单对象标记首次读取迁移为 { 'layout-tools': <旧对象> }，一次性、无感。
 * 独立 storage key，不碰 storage.js 的 state，也不写任何旧 key。
 */

const config = require('./pay.config.js');

const KEY = config.vipStorageKey;
const TTL_MS = config.vipTTL * 1000;

function readAll() {
  let raw = null;
  try { raw = wx.getStorageSync(KEY); } catch (e) { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  // v5 单对象 → v6 scope map 迁移：含 vip 字段即为老格式
  if (typeof raw.vip === 'boolean') {
    const migrated = { 'layout-tools': raw };
    try { wx.setStorageSync(KEY, migrated); } catch (e) {}
    return migrated;
  }
  return raw;
}

function writeAll(map) {
  try { wx.setStorageSync(KEY, map || {}); } catch (e) {}
}

function get(scope) {
  const all = readAll();
  const entry = all[scope];
  if (!entry || typeof entry !== 'object') return null;
  return entry;
}

// 是否有效——按 grant 到期天数优先，白名单来源回退 24 小时 TTL（§5.7）
// 联机版：token 激活码写入 pay_token_grants（按 e 判到期）；白名单/付费仍用 pay_vip_state 的 24h 兜底。
// 单机版不走本模块（本地 grant 由 local-state + unlock-crypto 判），此函数仅联机生效。
function isFresh(scope) {
  // token 来源优先：token 用户没有 pay_vip_state 白名单记录，必须在 entry 检查之前判定
  if (hasTokenGrant(scope)) return true;
  // 白名单 / 付费来源兜底：24 小时窗口（冷启动由云端权威重建）
  const entry = get(scope);
  if (!entry || !entry.vip) return false;
  const syncedAt = Number(entry.syncedAt) || 0;
  return (Date.now() - syncedAt) < TTL_MS;
}

// 是否有任何有效 VIP（窗口内）；超期条目不算，交给续期逻辑
function isVip(scope) {
  return isFresh(scope);
}

function set(scope, source) {
  const all = readAll();
  all[scope] = { vip: true, source: source || '', syncedAt: Date.now() };
  delete all[scope].pendingRenew;
  writeAll(all);
}

// 超期且无网：放行并打待续期标记
function markPendingRenew(scope) {
  const all = readAll();
  const entry = all[scope] || { vip: true, source: '', syncedAt: Date.now() };
  entry.vip = true;
  entry.pendingRenew = true;
  all[scope] = entry;
  writeAll(all);
}

function clear(scope) {
  const all = readAll();
  delete all[scope];
  writeAll(all);
}

function getSource(scope) {
  const entry = get(scope);
  return entry ? (entry.source || '') : '';
}

// 是否存在有效的 token 激活码权益（按 grant 的 e 判定，不依赖 pay_vip_state 记录）
function hasTokenGrant(scope) {
  try {
    const tg = wx.getStorageSync('pay_token_grants');
    if (!tg || !Array.isArray(tg.grants)) return false;
    const nowDay = Math.floor(Date.now() / 86400000);
    for (let i = 0; i < tg.grants.length; i++) {
      if (tg.grants[i].scope === scope && tg.grants[i].e > nowDay) return true;
    }
  } catch (e) {}
  return false;
}

module.exports = {
  readAll: readAll,
  isVip: isVip,
  isFresh: isFresh,
  get: get,
  getSource: getSource,
  hasTokenGrant: hasTokenGrant,
  set: set,
  markPendingRenew: markPendingRenew,
  clear: clear
};
