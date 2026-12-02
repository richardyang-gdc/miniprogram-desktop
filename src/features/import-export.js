/**
 * 导入导出 Feature（阶段一）
 *
 * 导出：直接序列化整个 state（含 features），新增功能数据自动覆盖，无需改本文件。
 * 导入：二次确认 → 校验 → migrator → 落盘；失败不改现有数据。
 * 剪贴板失败或需授权时，提供「手动粘贴 JSON」输入框兜底。
 */

const storage = require('../services/storage.js');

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
      content: '当前配置超过 100KB，已取消导出，避免复制失败。可减少图标后重试。',
      showCancel: false
    });
    return;
  }
  wx.setClipboardData({
    data: text,
    success: function () {
      wx.showToast({ title: '配置已复制', icon: 'success' });
    },
    fail: function () {
      // 剪贴板不可用：展示可手动复制的 JSON（弹窗文本框）
      wx.showModal({
        title: '手动复制以下配置',
        content: text,
        showCancel: false,
        editable: true
      });
    }
  });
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
      readClipboardThenImport(page);
    }
  });
}

function readClipboardThenImport(page) {
  wx.getClipboardData({
    success: function (res) {
      const text = (res.data || '').trim();
      if (!text) {
        showManualPaste(page);
        return;
      }
      applyImport(page, text);
    },
    fail: function () {
      showManualPaste(page);
    }
  });
}

function showManualPaste(page) {
  wx.showModal({
    title: '手动粘贴配置 JSON',
    content: '',
    editable: true,
    placeholderText: '在此粘贴导出的配置 JSON',
    success: function (res) {
      if (!res.confirm) return;
      const text = (res.content || '').trim();
      if (!text) {
        wx.showToast({ title: '内容为空', icon: 'none' });
        return;
      }
      applyImport(page, text);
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
