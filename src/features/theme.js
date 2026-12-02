/**
 * 外观主题 Feature（阶段二）
 *
 * 把 openThemePanel / closeThemePanel / setTheme / _applyThemeBg 从页面迁入。
 * 主题选项通过 settingsRows（type:'choice'）暴露，WXML 只做 wx:for 渲染，
 * 外观与行为完全不变（swatchClass / label / value 与原写死值一致）。
 */

const storage = require('../services/storage.js');

function applyThemeBg(theme) {
  const light = theme === 'light';
  try {
    wx.setBackgroundColor({
      backgroundColor: light ? '#F6F3ED' : '#0E0F13',
      backgroundColorTop: light ? '#F6F3ED' : '#23252B',
      backgroundColorBottom: light ? '#F6F3ED' : '#0E0F13'
    });
  } catch (e) {}
}

function open(page) {
  if (page && typeof page.setData === 'function') page.setData({ themePanel: true });
}

function close(page) {
  if (page && typeof page.setData === 'function') page.setData({ themePanel: false });
}

// 由 WXML data-theme 驱动，row 只负责选择合法值并落盘，页面薄封装调用
function set(page, value) {
  const theme = value === 'light' ? 'light' : 'dark';
  if (!page || theme === page.data.theme) return;
  const state = page._state || storage.loadState();
  state.settings.theme = theme;
  const saved = storage.saveState(state);
  page._state = saved;
  if (typeof page.setData === 'function') {
    page.setData({ theme: theme }, function () { applyThemeBg(theme); });
  } else {
    applyThemeBg(theme);
  }
}

const settingsRows = [
  {
    id: 'theme-dark', type: 'choice', group: 'theme', order: 1,
    value: 'dark', label: '深色', swatchClass: 'theme-swatch-dark',
    apply: function (page) { set(page, 'dark'); }
  },
  {
    id: 'theme-light', type: 'choice', group: 'theme', order: 2,
    value: 'light', label: '浅色', swatchClass: 'theme-swatch-light',
    apply: function (page) { set(page, 'light'); }
  }
];

// openTheme 供系统图标（settings）点击时经注册表触发；hidden 避免渲染成面板按钮
const actions = [
  { id: 'openTheme', title: '主题设置', hidden: true, run: function (page) { open(page); } }
];

module.exports = {
  id: 'theme',
  title: '主题',
  order: 10,
  settingsRows: settingsRows,
  actions: actions,
  hooks: {},
  // 供页面薄封装直接调用，避免页面重复实现主题逻辑
  open: open,
  close: close,
  set: set,
  applyThemeBg: applyThemeBg
};
