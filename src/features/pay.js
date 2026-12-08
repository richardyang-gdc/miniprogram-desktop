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

// refreshMemberState(page)：读本机 VIP 标记（零网络），写 page.data.memberState
function refreshMemberState(page) {
  if (!page || typeof page.setData !== 'function') return;
  const vip = pay.getMemberState(SCOPE) === 'vip';
  page.setData({ memberState: vip ? 'vip' : 'none' });
}

// 暗号输入确认（由页面把输入文本传进来）
// 返回 { handled, kind }；handled=false 表示非暗号（提示无效）
function resolvePhrase(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (value === pay.config.activationPhrase) return { handled: true, kind: 'openid' };
  if (value === pay.config.adminPhrase) return { handled: true, kind: 'admin' };
  return { handled: false, kind: '' };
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
  copyOpenid: copyOpenid,
  SCOPE: SCOPE,
  pay: pay
};
