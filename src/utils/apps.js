/**
 * 桌面布局纯计算工具（R2 清理后）
 *
 * 阶段一的持久化函数已由 services/storage.js 收拢；出厂默认清单、
 * 占位图标与写死的链接已全部迁到 config/desktop.init.js。
 * 本文件只保留页面 / drag 仍在使用的纯计算函数，不再持有任何图标数据。
 *
 * 注意：loadRecent 读的是旧 key recent_apps_v1，由 storage.saveState 双写保证
 * 与权威 state.recent 一致，属于兼容读取，不是独立数据源。
 */

const pageModel = require('../model/page.js');

const RECENT_KEY = 'recent_apps_v1';
const HOME_PAGE_SIZE = 20; // 仿 iPhone 主屏：4 列 × 5 行

function chunk(list, size) {
  const pages = [];
  const arr = list || [];
  for (let i = 0; i < arr.length; i += size) {
    pages.push(arr.slice(i, i + size));
  }
  return pages.length ? pages : [[]];
}

// v4 页对象与 v3 裸数组都支持
function flatten(pages) {
  const result = [];
  (pages || []).forEach(function (page) {
    pageModel.itemsOf(page).forEach(function (item) { result.push(item); });
  });
  return result;
}

// 从桌面（含文件夹内）摘除指定图标，返回被摘除的对象；空文件夹/空页一并清理。
function detachItem(pages, id) {
  let removed = null;
  for (let p = 0; p < (pages || []).length && !removed; p++) {
    const page = pageModel.itemsOf(pages[p]);
    const idx = page.findIndex(function (it) { return it.id === id; });
    if (idx > -1) {
      removed = page.splice(idx, 1)[0];
      break;
    }
    for (let f = 0; f < page.length && !removed; f++) {
      const folder = page[f];
      if (folder.type !== 'folder' || !Array.isArray(folder.children)) continue;
      const ci = folder.children.findIndex(function (c) { return c.id === id; });
      if (ci > -1) {
        removed = folder.children.splice(ci, 1)[0];
        if (!folder.children.length) page.splice(f, 1);
      }
    }
  }
  // v4 页是对象 {id,name,items}，没有 length；统一走 itemsOf 判空（兼容 v3 裸数组）
  for (let p = pages.length - 1; p >= 0; p--) {
    if (!pageModel.itemsOf(pages[p]).length && pages.length > 1) pages.splice(p, 1);
  }
  return removed;
}

// 最近使用：从旧 key 读取（storage.saveState 双写，与 state.recent 一致）
function loadRecent() {
  try {
    const raw = wx.getStorageSync(RECENT_KEY);
    if (Array.isArray(raw)) {
      return raw.filter(function (r) { return r && r.id; }).slice(0, 20);
    }
  } catch (e) {}
  return [];
}

module.exports = {
  HOME_PAGE_SIZE: HOME_PAGE_SIZE,
  chunk: chunk,
  flatten: flatten,
  detachItem: detachItem,
  loadRecent: loadRecent
};
