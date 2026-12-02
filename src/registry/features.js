/**
 * 内置功能注册表（唯一扩展点）
 *
 * 新增内置功能：写一个 features/*.js 文件，在这里 require 并加入数组即可，
 * 不改页面代码。页面侧只遍历 actions / settingsRows / hooks，不含任何功能-specific 分支。
 */

const importExport = require('../features/import-export.js');

const features = [
  importExport
];

function all() {
  return features.slice();
}

function getActions() {
  const result = [];
  features.forEach(function (f) {
    (f.actions || []).forEach(function (a) { result.push(Object.assign({ featureId: f.id }, a)); });
  });
  return result;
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
  getSettingsRows: getSettingsRows,
  callHook: callHook
};
