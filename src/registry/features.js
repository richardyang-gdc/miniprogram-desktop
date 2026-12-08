/**
 * 内置功能注册表（唯一扩展点）
 *
 * 新增内置功能：写一个 features/*.js 文件，在这里 require 并加入数组即可，
 * 不改页面代码。页面侧只遍历 actions / settingsRows / hooks，不含任何功能-specific 分支。
 */

const theme = require('../features/theme.js');
const backup = require('../features/backup.js');
const desktopInit = require('../features/desktop-init.js');
const pay = require('../features/pay.js');

const features = [
  theme,
  backup,
  desktopInit,
  pay
];

function all() {
  return features.slice();
}

function getActions() {
  const result = [];
  features.forEach(function (f) {
    (f.actions || []).forEach(function (a) {
      // hidden action（如 theme 的 openTheme）供注册表内部触发，不渲染成按钮
      if (a.hidden) return;
      result.push(Object.assign({ featureId: f.id }, a));
    });
  });
  return result;
}

// 按 featureId + actionId 查找 action（含 hidden），供系统图标等内部触发
function getAction(featureId, actionId) {
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (f.id !== featureId) continue;
    const found = (f.actions || []).find(function (a) { return a.id === actionId; });
    if (found) return Object.assign({ featureId: f.id }, found);
  }
  return null;
}

function getSettingsRows() {
  const result = [];
  features.forEach(function (f) {
    (f.settingsRows || []).forEach(function (r) { result.push(Object.assign({ featureId: f.id }, r)); });
  });
  return result.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
}

function callHook(name) {
  const args = Array.prototype.slice.call(arguments, 1);
  features.forEach(function (f) {
    const hook = f.hooks && f.hooks[name];
    if (typeof hook === 'function') {
      try { hook.apply(null, args); } catch (e) {}
    }
  });
}

module.exports = {
  all: all,
  getActions: getActions,
  getAction: getAction,
  getSettingsRows: getSettingsRows,
  callHook: callHook
};
