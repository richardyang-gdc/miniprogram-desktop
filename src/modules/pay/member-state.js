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

// 是否在缓存窗口内（24 小时）——仅看时间，不查网
function isFresh(scope) {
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

module.exports = {
  readAll: readAll,
  isVip: isVip,
  isFresh: isFresh,
  get: get,
  getSource: getSource,
  set: set,
  markPendingRenew: markPendingRenew,
  clear: clear
};
