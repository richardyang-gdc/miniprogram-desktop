/**
 * 小程序清单 + 桌面布局数据层
 *
 * 1. APPS 是默认清单（示例 appid 带 demo: true，点击只弹提示）。
 * 2. 用户删除 / 分组后的桌面布局存在本地 storage，重启后保留。
 * 3. 接入真实小程序：改 appid、demo 改 false，并在 app.json 白名单加同一 AppID。
 * 4. 图标用 CSS 渐变色块 + 单字绘制，无需图片资源。
 */

const APPS = [
  { id: 'qqmusic', name: 'QQ音乐', link: '#小程序://QQ音乐/yAL3uh9Z4NUxI2d', icon: '/assets/icons/qqmusic.png', glyph: 'Q', from: '#5CC99A', to: '#2E9E6B', demo: false },
  { id: 'read',     name: '微信读书', appid: 'wx0000000000000001', glyph: '读', from: '#A9C6B4', to: '#779F85', demo: true },
  { id: 'video',    name: '腾讯视频', appid: 'wx0000000000000002', glyph: '视', from: '#A6BBD0', to: '#718FA8', demo: true },
  { id: 'music',    name: '网易云音乐', link: '#小程序://网易云音乐听歌/OmQUwB4mHH166eH', appid: 'wx32431e4d2e38cc7b', glyph: '云', from: '#EE6B72', to: '#C62F3C', demo: false },
  { id: 'ledger',   name: '记账本', appid: 'wx0000000000000004', glyph: '记', from: '#E6D0A4', to: '#C6A570', demo: true },
  { id: 'note',     name: '便签', appid: 'wx0000000000000005', glyph: '签', from: '#C2B9DD', to: '#9387B9', demo: true },
  { id: 'calendar', name: '日历', appid: 'wx0000000000000006', glyph: '历', from: '#E4B2A4', to: '#C6806E', demo: true },
  { id: 'calc',     name: '计算器', appid: 'wx0000000000000007', glyph: '算', from: '#ADBFBC', to: '#7C9A95', demo: true },
  { id: 'weather',  name: '天气', appid: 'wx0000000000000008', glyph: '天', from: '#AACBE2', to: '#76A5C9', demo: true },
  { id: 'album',    name: '相册', appid: 'wx0000000000000009', glyph: '图', from: '#E9C6A9', to: '#CE9E78', demo: true },
  { id: 'settings', name: '设置', appid: 'wx000000000000000a', glyph: '设', from: '#C2C6C9', to: '#949A9F', demo: true }
];

// 底部 Dock 复用的条目 id：音乐类用真实可跳转的小程序
const DOCK_IDS = ['qqmusic', 'music', 'ledger', 'settings'];

// 真实小程序配置：短链跳转无需 AppID 白名单；网易云另备真实 AppID 兜底
const REAL_APPS = {
  qqmusic: {
    name: 'QQ音乐',
    link: '#小程序://QQ音乐/yAL3uh9Z4NUxI2d',
    icon: '/assets/icons/qqmusic.png',
    glyph: 'Q', from: '#5CC99A', to: '#2E9E6B', demo: false
  },
  music: {
    name: '网易云音乐',
    link: '#小程序://网易云音乐听歌/OmQUwB4mHH166eH',
    appid: 'wx32431e4d2e38cc7b',
    glyph: '云', from: '#EE6B72', to: '#C62F3C', demo: false
  }
};

const LAYOUT_KEY = 'home_layout_v2';
const PAGES_KEY = 'home_pages_v1';
const DOCK_KEY = 'dock_ids_v1';
const RECENT_KEY = 'recent_apps_v1';
const REAL_APPS_KEY = 'real_apps_v1';
const HOME_PAGE_SIZE = 20; // 仿 iPhone 主屏：4 列 × 5 行

function chunk(list, size) {
  const pages = [];
  const arr = list || [];
  for (let i = 0; i < arr.length; i += size) {
    pages.push(arr.slice(i, i + size));
  }
  return pages.length ? pages : [[]];
}

function flatten(pages) {
  const result = [];
  (pages || []).forEach(function (page) {
    (page || []).forEach(function (item) { result.push(item); });
  });
  return result;
}

function defaultLayout() {
  return APPS.map(function (a) {
    return Object.assign({ type: 'app' }, a);
  });
}

function loadLayout() {
  try {
    const raw = wx.getStorageSync(LAYOUT_KEY);
    if (Array.isArray(raw)) {
      return raw;
    }
  } catch (e) {
    // storage 不可用时使用默认布局
  }
  return defaultLayout();
}

function saveLayout(items) {
  try {
    wx.setStorageSync(LAYOUT_KEY, items);
  } catch (e) {
    // 忽略存储失败
  }
}

// 底部 Dock：最多 4 个常用小程序，独立持久化
function loadDock() {
  try {
    const raw = wx.getStorageSync(DOCK_KEY);
    if (Array.isArray(raw)) {
      // 老用户 Dock 里的「微信读书」示例换成 QQ 音乐，让常用栏都是可跳转的真实小程序
      const next = raw.map(function (id) { return id === 'read' ? 'qqmusic' : id; });
      const result = next.slice(0, 4);
      if (result.join(',') !== raw.join(',')) {
        try { wx.setStorageSync(DOCK_KEY, result); } catch (e) {}
      }
      return result;
    }
  } catch (e) {}
  return DOCK_IDS.slice();
}

function saveDock(ids) {
  try {
    wx.setStorageSync(DOCK_KEY, (ids || []).slice(0, 4));
  } catch (e) {}
}

// 最近使用：记录 { id, time }，按时间倒序，最多保留 20 条
function loadRecent() {
  try {
    const raw = wx.getStorageSync(RECENT_KEY);
    if (Array.isArray(raw)) {
      return raw.filter(function (r) { return r && r.id; }).slice(0, 20);
    }
  } catch (e) {}
  return [];
}

function touchRecent(id) {
  if (!id) return;
  const list = loadRecent().filter(function (r) { return r.id !== id; });
  list.unshift({ id: id, time: Date.now() });
  try {
    wx.setStorageSync(RECENT_KEY, list.slice(0, 20));
  } catch (e) {}
}

// 把最近使用的 id 映射成当前桌面上的图标数据（含文件夹内的 app）
function recentApps(items, recent) {
  const apps = collectApps(items);
  const result = [];
  (recent || []).forEach(function (r) {
    const found = apps.find(function (a) { return a.id === r.id; });
    if (found) result.push(Object.assign({}, found, { usedAt: r.time }));
  });
  return result;
}

// 收集主屏（含文件夹内）的普通小程序，按 dockIds 顺序生成 Dock 列表
function collectApps(items) {
  const apps = [];
  (items || []).forEach(function (item) {
    if (item.type === 'folder') {
      (item.children || []).forEach(function (child) {
        if (child.type !== 'folder') apps.push(child);
      });
    } else {
      apps.push(item);
    }
  });
  return apps;
}

// Dock 可放文件夹：同时收集普通 app 与 folder
function collectAll(items) {
  const result = [];
  (items || []).forEach(function (item) {
    if (item.type === 'folder') {
      result.push(item);
      (item.children || []).forEach(function (child) {
        if (child.type !== 'folder') result.push(child);
      });
    } else {
      result.push(item);
    }
  });
  return result;
}

function dockApps(items, dockIds) {
  const apps = collectAll(items);
  const result = [];
  (dockIds || []).slice(0, 4).forEach(function (id) {
    const found = apps.find(function (a) { return a.id === id; });
    if (found) result.push(found);
  });
  return result;
}

// 多桌面布局：pages 为二维数组，兼容旧的扁平布局
function defaultPages() {
  return chunk(defaultLayout(), HOME_PAGE_SIZE);
}

// 一次性升级：把旧布局里的示例音乐图标换成真实配置，并补上 QQ 音乐
function upgradeRealApps(pages) {
  let done = false;
  try {
    if (wx.getStorageSync(REAL_APPS_KEY)) return pages;
  } catch (e) {}

  const next = (pages || []).map(function (page) { return page.slice(); });
  if (!next.length) next.push([]);
  let hasQQ = false;
  next.forEach(function (page) {
    page.forEach(function (item) {
      if (item.id === 'qqmusic') hasQQ = true;
      const real = REAL_APPS[item.id];
      if (real) Object.assign(item, real);
    });
  });
  // 老用户没有 QQ 音乐：放进第一页空位，满页则新建一页
  if (!hasQQ) {
    if (next[0].length >= HOME_PAGE_SIZE) next.unshift([]);
    next[0].unshift(Object.assign({ id: 'qqmusic', type: 'app' }, REAL_APPS.qqmusic));
  }
  try {
    savePages(next);
    wx.setStorageSync(REAL_APPS_KEY, true);
  } catch (e) {}
  return next;
}

function loadPages() {
  try {
    const raw = wx.getStorageSync(PAGES_KEY);
    if (Array.isArray(raw) && raw.length && raw.every(Array.isArray)) {
      return upgradeRealApps(raw);
    }
  } catch (e) {}
  // 旧版本只有扁平 items，按页大小迁移
  return upgradeRealApps(chunk(loadLayout(), HOME_PAGE_SIZE));
}

function savePages(pages) {
  try {
    wx.setStorageSync(PAGES_KEY, pages);
    // 同步写回旧 key，便于其他工具或回退版本读取
    wx.setStorageSync(LAYOUT_KEY, flatten(pages));
  } catch (e) {}
}

module.exports = {
  APPS,
  DOCK_IDS,
  HOME_PAGE_SIZE,
  chunk,
  flatten,
  defaultLayout,
  defaultPages,
  loadLayout,
  saveLayout,
  loadPages,
  savePages,
  loadDock,
  saveDock,
  loadRecent,
  touchRecent,
  recentApps,
  collectApps,
  dockApps
};
