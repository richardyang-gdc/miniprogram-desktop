/**
 * 单机版本地解锁状态（5 个独立 storage key，与线上 pay_* key 完全隔离）
 * 设计见 doc/系统重构/单机版支持改造.md §5.4 / §5.1 / §5.6
 *
 * 红线：
 * - 独立 key，不复用 pay_gate_enabled / pay_vip_state（切形态时旧状态互不污染）。
 * - 不碰 storage.js 的 state，不写任何旧 key。
 * - 试用期起点 local_install_time 写入后，导入/恢复/重置都不改写。
 * - local_max_seen 单调递增，时间回拨时用它作 now 下限。
 */

'use strict';
var runtime = require('../config/runtime.js');
var unlockCrypto = require('./unlock-crypto.js');

var KEYS = {
  installTime: 'local_install_time',
  unlockEnabled: 'local_unlock_enabled',
  uid: 'local_uid',
  grants: 'local_grants',
  maxSeen: 'local_max_seen'
};

var TRIAL_MS = 30 * 24 * 3600 * 1000; // 第 17 项：30 天试用期

function get(key) {
  try { return wx.getStorageSync(key); } catch (e) { return ''; }
}
function set(key, value) {
  try { wx.setStorageSync(key, value); return true; } catch (e) { return false; }
}

// 首次启动初始化：写 install_time / local_uid / unlock_enabled（仅缺失时写，不覆盖）。
// unlock_enabled 值由发版常量决定（默认 true=第 31 天起需激活码），UI 无修改入口。
function initIfNeeded(releaseUnlockEnabled) {
  if (!runtime.isStandalone()) return; // 联机版完全不碰本地 key
  var now = Date.now();
  if (!get(KEYS.installTime)) set(KEYS.installTime, now);
  if (!get(KEYS.uid)) {
    var uid = generateUuid();
    set(KEYS.uid, uid);
  }
  if (get(KEYS.unlockEnabled) === '') {
    set(KEYS.unlockEnabled, releaseUnlockEnabled !== false); // 默认 true
  }
  touchMaxSeen(now);
}

function generateUuid() {
  // 本机唯一标识：时间戳 + 随机串。uid 不用于加解密，签名由 ECDSA 私钥保证，
  // 这里只需要「不同设备尽量不撞号」，Math.random 足够。
  // ★不用 wx.getRandomValues：它是 success 回调异步 API（基础库 2.15+，部分环境需白名单），
  //   而 initIfNeeded 在 storage.loadState 同步链路里，回调尚未执行时随机段会恒为全 0。
  var rnd = '';
  try {
    var arr = new Uint8Array(8);
    for (var i = 0; i < 8; i++) arr[i] = Math.floor(Math.random() * 256);
    rnd = Array.prototype.map.call(arr, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  } catch (e) {
    rnd = String(Date.now()) + String(Math.floor(Math.random() * 1e9));
  }
  return 'local-' + Date.now().toString(36) + '-' + rnd;
}

// 维护本地时间高位，返回 max(now, local_max_seen)
function touchMaxSeen(now) {
  var t = Number(now) || Date.now();
  var seen = Number(get(KEYS.maxSeen)) || 0;
  if (t > seen) set(KEYS.maxSeen, t);
  return t > seen ? t : seen;
}

function effectiveNow() {
  return touchMaxSeen(Date.now());
}

function getUid() {
  return String(get(KEYS.uid) || '');
}

function getInstallTime() {
  return Number(get(KEYS.installTime)) || 0;
}

// 试用期：单机 && (effectiveNow - installTime) < 30 天。
// 单一实现，闸门层与权益层都调它（第七轮修正，杜约两处漂移）。
function isInTrial() {
  if (!runtime.isStandalone()) return false;
  var installed = getInstallTime();
  if (!installed) return true; // 未初始化视为试用期（fail-open，配合 initIfNeeded）
  return (effectiveNow() - installed) < TRIAL_MS;
}

function trialDaysLeft() {
  if (!runtime.isStandalone()) return 0;
  var installed = getInstallTime();
  if (!installed) return 30;
  var left = Math.ceil((installed + TRIAL_MS - effectiveNow()) / (24 * 3600 * 1000));
  return left > 0 ? left : 0;
}

// 本地闸门：试用期视为关（直通）；否则读 local_unlock_enabled（发版预置，UI 无入口）
function isGateEnabled() {
  if (!runtime.isStandalone()) return false;
  if (isInTrial()) return false;
  return get(KEYS.unlockEnabled) === true;
}

// 本地 grant 写入：{ uid, token, grants:[{scope,s,e}], verifiedAt }
function saveGrants(record) {
  set(KEYS.grants, record || null);
}
function getGrants() {
  var g = get(KEYS.grants);
  return (g && typeof g === 'object') ? g : null;
}
function clearGrants() {
  set(KEYS.grants, null);
}

// 本机 grant 对某 scope 是否有效——单机 grant 判定的唯一实现（DRY）。
// 闸门层（gate-switch → isGateEnabled 之外）与权益层（pay.hasAccess / unlock-gate）都调它，
// 避免多处各自查 grant 导致判定漂移（第七轮架构评审要求）。
// now 取 effectiveNow()（时间回拨保护），按各 scope 的到期天数 e 独立判定。
function grantValidFor(scope) {
  if (!runtime.isStandalone()) return false;
  var rec = getGrants();
  if (!rec || !rec.token || !Array.isArray(rec.grants)) return false;
  var now = effectiveNow();
  var today = unlockCrypto.dayNumber(now);
  var sid = unlockCrypto.SCOPE_IDS[scope];
  var hit = null;
  for (var i = 0; i < rec.grants.length; i++) {
    var g = rec.grants[i];
    if (g.scope === scope || (sid && g.s === sid)) { hit = g; break; }
  }
  if (!hit) return false;
  if (typeof hit.e === 'number') return hit.e > today;
  // 兜底：无 e 字段时跑一次完整验签（兼容早期写入格式）
  // verifyGrant.valid 只表示「码里至少有一个 scope 未过期」，仍需在本 scope 上判到期。
  var r = unlockCrypto.verifyGrant(rec.token, { uid: getUid(), now: now });
  if (!r.valid) return false;
  for (var j = 0; j < r.grants.length; j++) {
    if (r.grants[j].scope === scope && typeof r.grants[j].e === 'number' && r.grants[j].e > today) return true;
  }
  return false;
}

module.exports = {
  KEYS: KEYS,
  TRIAL_MS: TRIAL_MS,
  initIfNeeded: initIfNeeded,
  touchMaxSeen: touchMaxSeen,
  effectiveNow: effectiveNow,
  getUid: getUid,
  getInstallTime: getInstallTime,
  isInTrial: isInTrial,
  trialDaysLeft: trialDaysLeft,
  isGateEnabled: isGateEnabled,
  saveGrants: saveGrants,
  getGrants: getGrants,
  clearGrants: clearGrants,
  grantValidFor: grantValidFor,
  generateUuid: generateUuid
};
