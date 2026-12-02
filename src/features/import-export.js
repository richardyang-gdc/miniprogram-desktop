/**
 * 导入导出 Feature（阶段一）
 *
 * 导出：序列化整个 state（含 features）后覆盖写入本机固定配置文件，无需改本文件。
 * 导入：二次确认 → 读取同一配置文件 → 校验 → migrator → 落盘；失败不改现有数据。
 * 不走剪贴板：避免微信强制弹出的「读取了你的剪贴板内容」系统提示。
 */

const storage = require('../services/storage.js');
const localBackup = require('../services/local-backup.js');

const MAX_EXPORT_BYTES = 100 * 1024;

// 页面侧统一通过 actions 渲染按钮，run(page) 接收页面实例
const actions = [
  {
    id: 'exportState',
    title: '导出配置',
    run: function (page) { exportConfig(page); }
  },
  {
    id: 'importState',
    title: '导入配置',
    run: function (page) { importConfig(page); }
  }
];

function exportConfig(page) {
  const state = page._state || storage.loadState();
  const text = storage.exportState(state);
  const bytes = text.length;
  if (bytes > MAX_EXPORT_BYTES) {
    wx.showModal({
      title: '配置过大',
      content: '当前配置超过 100KB，已取消导出。可减少图标后重试。',
      showCancel: false
    });
    return;
  }
  const result = localBackup.write(text);
  if (!result.ok) {
    wx.showModal({ title: '导出失败', content: result.error, showCancel: false });
    return;
  }
  wx.showToast({ title: '配置已导出', icon: 'success' });
}

function importConfig(page) {
  const current = page._state || storage.loadState();
  const total = storage.countItems(current);
  const dock = (current.dock || []).length;

  // 导入前必须二次确认
  wx.showModal({
    title: '导入配置',
    content: '将替换当前 ' + total + ' 个图标、' + dock + ' 个 Dock 图标及全部设置。此操作不可撤销。',
    confirmText: '继续',
    cancelText: '取消',
    success: function (res) {
      if (!res.confirm) return;
      const result = localBackup.read();
      if (!result.ok) {
        wx.showModal({ title: '未找到本地配置', content: result.error, showCancel: false });
        return;
      }
      applyImport(page, result.text);
    }
  });
}

function applyImport(page, text) {
  const result = storage.importState(text, page._state);
  if (!result.ok) {
    wx.showModal({ title: '导入失败', content: result.error, showCancel: false });
    return;
  }
  // 导入成功：同步页面内存状态并重绘，不依赖页面硬编码字段解析
  if (page && typeof page.reloadFromStorage === 'function') {
    page.reloadFromStorage();
  } else if (page && typeof page.setData === 'function') {
    page.setData({ pages: result.state.pages, dockApps: result.state.dock, theme: result.state.settings.theme });
  }
  wx.showToast({ title: '导入成功', icon: 'success' });
}

module.exports = {
  id: 'import-export',
  title: '配置',
  order: 20,
  settingsRows: [],
  actions: actions,
  hooks: {}
};
