/**
 * 支付 Feature 适配层（把 modules/pay 接入设置面板，遵循项目 Feature 注册表模式）
 *
 * 页面零功能-specific 分支：本 feature 暴露
 *   - settingsRows：会员状态行（type:'status'，由页面单独渲染）
 *   - actions：激活（暗号载体，hidden）—— 供会员状态行的「激活」按钮调用
 * 暗号1「我要激活码」→ 复制本机 openid；暗号2「我是管理员」→ 校验后进系统管理。
 * 两个暗号全等匹配、不写进任何 UI 文案。
 */

const pay = require('../modules/pay/index.js');

const SCOPE = pay.config.products[0].scope;

const runtime = require('../config/runtime.js');

// refreshMemberState(page)：读本机 VIP 标记（零网络），写 page.data.memberState
// 单机版：写本机编号 / 试用剩余天数 / 已解锁状态（不显示解锁开关）
function refreshMemberState(page) {
  if (!page || typeof page.setData !== 'function') return;
  if (runtime.isStandalone()) {
    const ls = pay.localState;
    const rec = ls.getGrants();
    const now = ls.effectiveNow();
    let unlocked = [];
    if (rec && Array.isArray(rec.grants)) {
      rec.grants.forEach(function (g) {
        if (g.e > pay.unlockCrypto.dayNumber(now)) unlocked.push(g.scope);
      });
    }
    page.setData({
      standalone: true,
      localUid: ls.getUid(),
      trialDaysLeft: ls.trialDaysLeft(),
      inTrial: ls.isInTrial(),
      standaloneUnlocked: unlocked
    });
    return;
  }
  const vip = pay.getMemberState(SCOPE) === 'vip';
  // 多 scope 状态：列出各已解锁功能名（第 10 项；最小改动，不改既有尺寸/间距）
  const unlockedScopes = [];
  (pay.config.products || []).forEach(function (p) {
    if (p.scope === 'layout-tools') return; // 恢复/导入由会员状态行体现，不重复列
    if (pay.hasAccess(p.scope)) unlockedScopes.push(p.label);
  });
  page.setData({ memberState: vip ? 'vip' : 'none', standalone: false, unlockedScopes: unlockedScopes });
}

// 暗号输入确认（由页面把输入文本传进来）
// 返回 { handled, kind }；handled=false 表示非暗号（当作激活码 token 验签）
// 单机版屏蔽暗号2（系统管理入口已隐藏）
function resolvePhrase(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (value === pay.config.activationPhrase) return { handled: true, kind: 'openid' };
  if (runtime.isStandalone()) return { handled: false, kind: '' }; // 单机无管理员暗号
  if (value === pay.config.adminPhrase) return { handled: true, kind: 'admin' };
  return { handled: false, kind: '' };
}

// 激活码 token 验签并写本机权益（三路分派第三路）
// 联机：验签通过写 pay_vip_state（按云函数返回的 grant）；单机：写 local_grants
// 返回 { ok, reason, scopes }；错误统一由页面提示「请输入有效的激活码」
function confirmToken(text) {
  const token = typeof text === 'string' ? text.trim() : '';
  if (!token) return { ok: false, reason: 'BAD_TOKEN', scopes: [] };
  const uid = runtime.isStandalone() ? pay.localState.getUid() : pay.getOpenid();
  const res = pay.unlockCrypto.verifyGrant(token, {
    uid: uid,
    now: runtime.isStandalone() ? pay.localState.effectiveNow() : Date.now()
  });
  if (!res.valid) return { ok: false, reason: res.reason, scopes: [] };
  const scopes = [];
  res.grants.forEach(function (g) {
    if (g.scope) scopes.push({ scope: g.scope, s: g.s, e: g.e });
  });
  if (runtime.isStandalone()) {
    pay.localState.saveGrants({ uid: uid, token: token, grants: scopes, verifiedAt: Date.now() });
  } else {
    // 联机版：本地缓存 grant（权益仍以云端 members/白名单为准，此处仅缓存 token 状态）
    try { wx.setStorageSync('pay_token_grants', { token: token, grants: scopes, verifiedAt: Date.now() }); } catch (e) {}
  }
  return { ok: true, reason: 'OK', scopes: scopes };
}

function copyOpenid() {
  return pay.copyMyOpenid();
}

const actions = [
  // 激活入口：页面在会员状态行点「激活」时，通过 getAction('pay','openActivation') 触发
  {
    id: 'openActivation',
    title: '激活',
    hidden: true,
    run: function (page) {
      if (page && typeof page.setData === 'function') page.setData({ activationPanel: true, activationInput: '' });
    }
  }
];

module.exports = {
  id: 'pay',
  title: '会员',
  order: 15,
  settingsRows: [
    { key: 'memberState', label: '会员状态', type: 'status', order: 15, group: 'member' }
  ],
  actions: actions,
  hooks: {},
  refreshMemberState: refreshMemberState,
  resolvePhrase: resolvePhrase,
  confirmToken: confirmToken,
  copyOpenid: copyOpenid,
  SCOPE: SCOPE,
  pay: pay
};
