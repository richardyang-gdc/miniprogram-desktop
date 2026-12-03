/**
 * 出厂基线 Feature（数据 + 防御性规整）
 *
 * 只负责维护 state.features['desktop-init'] 的结构；真正的初始化在
 * services/storage.js 的 loadState() 里由 services/desktop-init.js 完成。
 * 本 Feature 不注册任何 action / settingsRow —— 不新增按钮、不改 WXML/WXSS。
 */

'use strict';

const manifest = require('../model/manifest.js');
const FEATURE_KEY = manifest.FEATURE_KEY;

function normalize(data) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  return {
    signature: typeof d.signature === 'string' ? d.signature : '',
    appliedIds: Array.isArray(d.appliedIds)
      ? d.appliedIds.filter(function (x) { return typeof x === 'string' && x; })
      : [],
    lastInitAt: Number(d.lastInitAt) || 0
  };
}

module.exports = {
  id: FEATURE_KEY,
  title: '出厂基线',
  order: 90,
  settingsRows: [],
  actions: [],
  hooks: {
    // 页面在 loadState() 之后调用；只做规整，不在此重复落盘
    onStateLoad: function (state) {
      if (!state) return;
      state.features = state.features || {};
      state.features[FEATURE_KEY] = normalize(state.features[FEATURE_KEY]);
    }
  },
  FEATURE_KEY: FEATURE_KEY,
  normalize: normalize
};
