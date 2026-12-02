const {
  HOME_PAGE_SIZE,
  chunk,
  flatten,
  defaultPages,
  // @deprecated 阶段一起：以下函数保留供页面纯计算使用，持久化统一走 services/storage.js
  loadPages,
  savePages,
  loadDock,
  saveDock,
  loadDockItems,
  saveDockItems,
  detachItem,
  normalizeSettings,
  loadRecent,
  touchRecent
} = require('../../utils/apps.js');

const storage = require('../../services/storage.js');
const features = require('../../registry/features.js');

const MOVE_TOLERANCE = 8;
const MAX_DOCK = 4;
// 切桌面只认屏幕左右边缘的窄条；不再用相对位移判定，避免操作边缘图标就误切
const EDGE_BAND = 20;
const FOLDER_PAGE_SIZE = 9;

// 主题偏好：深色 / 浅色，统一存 state.settings.theme（由 storage 双写 home_theme_v1）
function loadTheme() {
  try {
    const state = storage.loadState();
    return state.settings.theme === 'light' ? 'light' : 'dark';
  } catch (e) { return 'dark'; }
}
function saveTheme(value) {
  try {
    const state = storage.loadState();
    state.settings.theme = value === 'light' ? 'light' : 'dark';
    storage.saveState(state);
  } catch (e) {}
}

// 编辑态图标设置：可选色块（渐变起止色成对）
const COLOR_SWATCHES = [
  { name: '雾青', from: '#A9C6B4', to: '#779F85' },
  { name: '霁蓝', from: '#A6BBD0', to: '#718FA8' },
  { name: '藕粉', from: '#E2B1B6', to: '#C27C84' },
  { name: '麦黄', from: '#E6D0A4', to: '#C6A570' },
  { name: '丁香', from: '#C2B9DD', to: '#9387B9' },
  { name: '暖橘', from: '#E4B2A4', to: '#C6806E' },
  { name: '石墨', from: '#C2C6C9', to: '#949A9F' },
  { name: '天青', from: '#AACBE2', to: '#76A5C9' },
  { name: '杏色', from: '#E9C6A9', to: '#CE9E78' },
  { name: '苔绿', from: '#ADBFBC', to: '#7C9A95' }
];

function filterApps(items, keyword) {
  if (!keyword) return items.slice();
  const kw = keyword.trim().toLowerCase();
  if (!kw) return items.slice();

  return items.filter(function (item) {
    if (item.type === 'folder') {
      if ((item.name || '').toLowerCase().indexOf(kw) > -1) return true;
      return (item.children || []).some(function (child) {
        return (child.name || '').toLowerCase().indexOf(kw) > -1;
      });
    }
    return (item.name || '').toLowerCase().indexOf(kw) > -1;
  });
}

function indexOfId(items, id) {
  return (items || []).findIndex(function (item) { return item.id === id; });
}

function findInPages(pages, id) {
  for (let p = 0; p < pages.length; p++) {
    const idx = indexOfId(pages[p], id);
    if (idx > -1) return { page: p, index: idx };
  }
  return null;
}

function clonePages(pages) {
  return (pages || []).map(function (page) { return page.slice(); });
}

function removeFromPages(pages, id) {
  for (let p = 0; p < pages.length; p++) {
    const idx = indexOfId(pages[p], id);
    if (idx > -1) {
      pages[p].splice(idx, 1);
      return true;
    }
  }
  return false;
}

// 页面展示用：给每个主屏项标记是否已在底部 Dock
function withFav(items, dockIds) {
  return items.map(function (item) {
    return Object.assign({}, item, { fav: (dockIds || []).indexOf(item.id) > -1 });
  });
}

// 按最近使用排序：用过的按时间倒序在前，没用过的保持原顺序在后
function sortByRecent(items, recent) {
  const order = {};
  (recent || []).forEach(function (r, i) { order[r.id] = i; });
  const used = [];
  const unused = [];
  (items || []).forEach(function (item) {
    if (typeof order[item.id] === 'number') {
      used.push({ item: item, rank: order[item.id] });
    } else {
      unused.push(item);
    }
  });
  used.sort(function (a, b) { return a.rank - b.rank; });
  return used.map(function (e) { return e.item; }).concat(unused);
}

// 搜索页可见项：无关键词时按最近使用倒序，有关键词时按匹配结果
function buildVisible(items, keyword, dockIds) {
  const kw = (keyword || '').trim();
  const list = kw ? filterApps(items, kw) : sortByRecent(items, loadRecent());
  return withFav(list, dockIds);
}

// 全部图标条目（桌面 + 文件夹内 + Dock），用于名称唯一性校验
function allItemEntries(pages, dockItems) {
  const result = [];
  (pages || []).forEach(function (page, p) {
    (page || []).forEach(function (item, i) {
      result.push({ item: item, at: { page: p, index: i } });
      if (item.type === 'folder') {
        (item.children || []).forEach(function (child, ci) {
          result.push({ item: child, at: { page: p, index: i, childIndex: ci } });
        });
      }
    });
  });
  (dockItems || []).forEach(function (item, i) {
    result.push({ item: item, at: { dock: i } });
  });
  return result;
}

Page({
  data: {
    statusBarHeight: 20,
    // 左上角按钮按右上角微信胶囊的精确位置/高度动态对齐（单位 px）
    actionTop: 26,
    actionSize: 32,
    actionLeft: 14,
    homeHeight: 520,
    keyword: '',
    pages: [[]],
    // 拖拽期间当前页的预览顺序（实时让位），非拖拽时为 null
    previewPage: null,
    items: [],
    currentPage: 0,
    visibleItems: [],
    dockIds: [],
    dockApps: [],
    // Dock 拖拽期间的预览顺序（实时让位），非拖拽时为 null
    previewDock: null,
    editing: false,
    dragIndex: -1,
    dragItem: null,
    dragX: 0,
    dragY: 0,
    dragging: false,
    dropIndex: -1,
    hitIndex: -1,
    dockDrop: false,
    dockDropIndex: -1,
    edgeHint: false,
    searchOpen: false,
    searchFocus: false,
    keyboardHeight: 0,
    searchBottom: 180,
    dotsMode: false,
    folder: null,
    folderPages: [[]],
    folderCurrent: 0,
    // 文件夹内拖拽时当前页的预览顺序（实时让位），非拖拽时为 null
    previewFolder: null,
    // 图标被拖出文件夹面板（面板淡出，露出桌面落点）
    folderDragOut: false,
    folderFocus: false,
    folderEditing: false,
    showGuide: false,
    // 自定义底部操作菜单（文件夹内长按图标）：与弹层同款毛玻璃底色
    actionSheet: null,
    // 编辑态图标设置面板（mode: edit 修改已有 / new 新增）
    setting: null,
    settingMode: 'edit',
    settingStepsOpen: false,
    settingNameError: false,
    swatches: COLOR_SWATCHES,
    // 外观主题：dark 深色 / light 浅色
    theme: 'dark',
    themePanel: false,
    // 内置功能操作入口（由 Feature actions 驱动，onLoad 时填充）
    featureActions: []
  },

  onLoad() {
    let statusBarHeight = 20;
    let windowWidth = 375;
    let windowHeight = 667;
    try {
      const info = wx.getSystemInfoSync();
      statusBarHeight = info.statusBarHeight || 20;
      windowWidth = info.windowWidth || 375;
      windowHeight = info.windowHeight || 667;
    } catch (e) {}

    this._baseTopPx = statusBarHeight + 12; // 顶部仅保留安全区
    this._windowWidth = windowWidth;
    // 搜索框未弹出键盘时的默认位置：Dock 上方，避免掉到屏幕最底部
    this._defaultSearchBottom = Math.round(Math.max(150, windowHeight * 0.26));

    // 读取右上角微信胶囊按钮的精确位置/高度，左上角按钮按它对齐。
    // 胶囊 top/height 随机型而变，硬编码 rpx 无法在所有设备上一致。
    let actionTop = statusBarHeight + 8;
    let actionSize = 32;
    try {
      const menu = wx.getMenuButtonBoundingClientRect
        ? wx.getMenuButtonBoundingClientRect() : null;
      if (menu && menu.height > 0) {
        actionTop = menu.top;              // 与胶囊同一水平线
        actionSize = menu.height;          // 高度完全一致（圆形直径 = 胶囊高）
      }
    } catch (e) {}
    // 水平方向：左边距 ≈ 胶囊右边距，形成左右对称
    const actionLeft = Math.max(8, Math.round(windowWidth * 0.037));

    // 统一走 storage：优先 home_state_v3，缺失/损坏才回退旧 key 并迁移
    const state = storage.loadState();
    this._state = state;
    features.callHook('onStateLoad', state);
    const pages = state.pages;
    const dockItems = state.dock;
    const dockIds = dockItems.map(function (it) { return it.id; });
    const items = flatten(pages).concat(dockItems);
    this.setData({
      statusBarHeight: statusBarHeight,
      actionTop: actionTop,
      actionSize: actionSize,
      actionLeft: actionLeft,
      pages: pages,
      items: items,
      currentPage: 0,
      visibleItems: buildVisible(items, '', dockIds),
      dockIds: dockIds,
      dockApps: dockItems,
      searchBottom: this._defaultSearchBottom,
      homeHeight: this._calcHomeHeight(false),
      theme: state.settings.theme,
      featureActions: features.getActions().map(function (a) {
        return { id: a.id, title: a.title };
      })
    });
    this._applyThemeBg(this.data.theme);
  },

  onReady() {
    this.measureRects();
  },

  onShow() {
    // 从其他小程序返回时刷新列表（最近使用顺序可能已变化）
    this.refreshVisible();
  },

  // 按最近使用重排可见项；有关键词时保持搜索结果
  refreshVisible() {
    this.setData({
      visibleItems: buildVisible(this.data.items, this.data.keyword, this.data.dockIds)
    });
  },

  // 最近使用写入统一 state（storage 双写 recent_apps_v1），避免权威 key 与旧 key 不一致
  _touchRecent(id) {
    if (!id) return;
    const state = this._state || storage.loadState();
    const recent = (state.recent || []).filter(function (r) { return r.id !== id; });
    recent.unshift({ id: id, time: Date.now() });
    state.recent = recent.slice(0, 20);
    const saved = storage.saveState(state);
    this._state = saved;
    features.callHook('onStateSave', this._state);
  },

  _calcHomeHeight(editing) {
    let windowHeight = 667;
    try {
      windowHeight = (wx.getSystemInfoSync().windowHeight || 667);
    } catch (e) {}
    // 底部留给 Dock、页码/搜索区（Dock 下移加高后预留相应增大）
    // 编辑态提示行已移除，两种状态底部布局一致，预留统一
    return Math.max(320, windowHeight - this._baseTopPx - 124);
  },

  // 布局变化后统一刷新：桌面 + Dock 一起落盘，避免两者引用同一图标造成重复。
  _commit(pages, dockItems, options) {
    const nextPages = pages && pages.length ? pages : [[]];
    const nextDock = (dockItems || []).slice(0, MAX_DOCK);
    const dockIds = nextDock.map(function (it) { return it.id; });
    // 统一落盘：home_state_v3 权威 + 全部旧 key 双写（含 dock_ids_v1 / home_layout_v2 / home_theme_v1）
    const saved = storage.saveState(Object.assign({}, this._state || {}, {
      pages: nextPages,
      dock: nextDock,
      recent: (this._state && this._state.recent) || []
    }));
    this._state = saved;
    features.callHook('onStateSave', this._state);
    const items = flatten(nextPages).concat(nextDock);
    const opts = options || {};
    let current = typeof opts.current === 'number' ? opts.current : this.data.currentPage;
    if (current < 0 || current >= nextPages.length) current = nextPages.length - 1;

    const that = this;
    this.setData({
      pages: nextPages,
      items: items,
      currentPage: current,
      visibleItems: buildVisible(items, this.data.keyword, dockIds),
      dockIds: dockIds,
      dockApps: nextDock,
      homeHeight: this._calcHomeHeight(this.data.editing)
    }, function () {
      that.measureRects();
    });
  },

  // 只更新桌面，Dock 保持当前内容
  applyLayout(pages, options) {
    this._commit(pages, this.data.dockApps || [], options);
  },

  // 只更新 Dock：传入完整图标对象，桌面保持不变
  setDockItems(items, options) {
    this._commit(this.data.pages || [[]], items || [], options);
  },

  // 桌面/文件夹图标移入 Dock：从桌面摘除，按落点插入 Dock
  _addToDock(item, insertAt) {
    if (!item || !item.id) return false;
    if (this.data.dockIds.indexOf(item.id) > -1) return false;
    if ((this.data.dockApps || []).length >= MAX_DOCK) return false;
    const pages = clonePages(this.data.pages);
    const currentRef = pages[this.data.currentPage];
    const moved = detachItem(pages, item.id) || JSON.parse(JSON.stringify(item));
    const dock = (this.data.dockApps || []).slice();
    const at = Math.max(0, Math.min(typeof insertAt === 'number' ? insertAt : dock.length, dock.length));
    dock.splice(at, 0, moved);
    // 摘除图标可能清空并移除当前页，页码要跟着回退而不是越界
    const after = pages.indexOf(currentRef);
    const current = after > -1 ? after : Math.max(0, this.data.currentPage - 1);
    this._commit(pages, dock, { current: current });
    return true;
  },

  // Dock 图标移回桌面：从 Dock 摘除，插入用户当前看到的桌面
  _removeFromDock(id, targetPage, insertAt) {
    const dock = (this.data.dockApps || []).slice();
    const idx = indexOfId(dock, id);
    if (idx < 0) return false;
    const moved = dock.splice(idx, 1)[0];
    const pages = clonePages(this.data.pages);
    let dest = typeof targetPage === 'number' ? targetPage : this.data.currentPage;
    if (dest < 0 || dest >= pages.length) dest = pages.length - 1;
    if (!pages[dest]) pages[dest] = [];
    if (pages[dest].length >= HOME_PAGE_SIZE) {
      pages.splice(dest + 1, 0, [moved]);
      dest += 1;
    } else {
      const at = Math.max(0, Math.min(typeof insertAt === 'number' ? insertAt : pages[dest].length, pages[dest].length));
      pages[dest].splice(at, 0, moved);
    }
    this._commit(pages, dock, { current: dest });
    return true;
  },

  // 名称是用户识别图标的唯一标识：全桌面 + 文件夹 + Dock 不允许重复
  _nameExists(name, excludeId) {
    const target = (name || '').trim().toLowerCase();
    if (!target) return false;
    return allItemEntries(this.data.pages, this.data.dockApps).some(function (entry) {
      return entry.item.id !== excludeId &&
        (entry.item.name || '').trim().toLowerCase() === target;
    });
  },

  _uniqueName(base, excludeId) {
    const root = (base || '文件夹').trim() || '文件夹';
    let name = root;
    let i = 2;
    while (this._nameExists(name, excludeId)) {
      name = root + ' ' + i;
      i += 1;
    }
    return name;
  },

  // 把图标放到用户当前看到的桌面（满页则在其后新建一页），返回落点页
  _placeOnCurrentPage(pages, item, insertAt) {
    let dest = this.data.currentPage;
    if (dest < 0 || dest >= pages.length) dest = pages.length - 1;
    if (!pages[dest]) pages[dest] = [];
    if (pages[dest].length >= HOME_PAGE_SIZE) {
      pages.splice(dest + 1, 0, [item]);
      return dest + 1;
    }
    const at = Math.max(0, Math.min(typeof insertAt === 'number' ? insertAt : pages[dest].length, pages[dest].length));
    pages[dest].splice(at, 0, item);
    return dest;
  },

  measureRects() {
    wx.createSelectorQuery()
      .selectAll('.home-page-active .app-item')
      .boundingClientRect((rects) => {
        this._rects = rects || [];
      })
      .select('.dock')
      .boundingClientRect((rect) => {
        this._dockRect = rect || null;
      })
      .selectAll('.dock-item')
      .boundingClientRect((rects) => {
        this._dockItemRects = rects || [];
      })
      .select('.folder-panel')
      .boundingClientRect((rect) => {
        this._folderPanelRect = rect || null;
      })
      .selectAll('.folder-grid-active .folder-item')
      .boundingClientRect((rects) => {
        this._folderItemRects = rects || [];
      })
      .exec();
  },

  _pointInRect(touch, rect) {
    if (!touch || !rect) return false;
    return touch.clientX >= rect.left && touch.clientX <= rect.right &&
      touch.clientY >= rect.top && touch.clientY <= rect.bottom;
  },

  _dockIndexAt(touch) {
    const rects = this._dockItemRects || [];
    for (let i = 0; i < rects.length; i++) {
      if (this._pointInRect(touch, rects[i])) return i;
    }
    return -1;
  },

  // ---------- 搜索 ----------
  onSearch(e) {
    const raw = e.detail.value || '';
    this.setData({
      keyword: raw,
      visibleItems: buildVisible(this.data.items, raw, this.data.dockIds)
    });
  },

  clearSearch() {
    this.setData({
      keyword: '',
      visibleItems: buildVisible(this.data.items, '', this.data.dockIds)
    });
  },

  openSearch() {
    this._keyboardShown = false;
    this.setData({
      searchOpen: true,
      searchFocus: true,
      keyword: '',
      keyboardHeight: 0,
      searchBottom: this._defaultSearchBottom || 180,
      visibleItems: buildVisible(this.data.items, '', this.data.dockIds),
      editing: false,
      folderEditing: false
    });
  },

  closeSearch() {
    this._keyboardShown = false;
    if (this._dotsTimer) clearTimeout(this._dotsTimer);
    this.setData({
      searchOpen: false,
      searchFocus: false,
      keyword: '',
      keyboardHeight: 0,
      searchBottom: this._defaultSearchBottom || 180,
      dotsMode: false,
      visibleItems: buildVisible(this.data.items, '', this.data.dockIds),
      homeHeight: this._calcHomeHeight(false)
    });
  },

  onKeyboardHeightChange(e) {
    const height = (e.detail && e.detail.height) || 0;
    if (height > 0) {
      this._keyboardShown = true;
      this.setData({
        keyboardHeight: height,
        searchBottom: height + 12
      });
      return;
    }
    // 键盘收起：直接关闭搜索，恢复底部默认入口，避免大搜索框掉到屏幕最下方
    if (this._keyboardShown && this.data.searchOpen) {
      this.closeSearch();
    } else {
      this.setData({ keyboardHeight: 0 });
    }
  },

  // ---------- 手势：主屏下滑进入搜索 / 搜索页上滑退出 ----------
  onHomeTouchStart(e) {
    if (this.data.searchOpen || this.data.editing || this.data.dragging) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    this._homeSwipe = { x: t.clientX, y: t.clientY, time: Date.now() };
    // 空白处 1 秒长按进入编辑态
    const that = this;
    this._startLongPress(function () { that.onGridLongPress(); });
  },

  onHomeTouchEnd(e) {
    this._cancelLongPress();
    const s = this._homeSwipe;
    this._homeSwipe = null;
    if (!s || this.data.searchOpen || this.data.editing || this.data.dragging) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dy = t.clientY - s.y;
    const dx = t.clientX - s.x;
    // 明显向下滑动且以垂直为主：进入搜索
    if (dy > 60 && dy > Math.abs(dx) * 1.2 && Date.now() - s.time < 1200) {
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
      this.openSearch();
    }
  },

  onHomeTouchCancel() {
    this._cancelLongPress();
    this._homeSwipe = null;
  },

  onSearchTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    this._searchSwipe = { x: t.clientX, y: t.clientY, time: Date.now() };
  },

  onSearchTouchEnd(e) {
    const s = this._searchSwipe;
    this._searchSwipe = null;
    if (!s) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dy = s.y - t.clientY; // 向上滑动为正
    const dx = t.clientX - s.x;
    if (dy > 60 && dy > Math.abs(dx) * 1.2 && Date.now() - s.time < 1200) {
      this.closeSearch();
    }
  },

  onSearchTouchCancel() {
    this._searchSwipe = null;
  },

  // 搜索页图标 1 秒长按进入编辑态
  onSearchItemTouchStart() {
    const that = this;
    this._startLongPress(function () { that.onItemLongPress(); });
  },
  onSearchItemTouchEnd() {
    this._cancelLongPress();
  },

  // 滑动时短暂显示页码点，1 秒后恢复搜索图标
  _flashDots() {
    if (this._dotsTimer) clearTimeout(this._dotsTimer);
    this.setData({ dotsMode: true });
    this._dotsTimer = setTimeout(() => {
      this.setData({ dotsMode: false });
    }, 1000);
  },

  // 系统 longpress 固定约 500ms 且不可配时长，改用 1000ms 定时器实现长按。
  // touchmove（拖动或翻页）与 touchend 都会取消，避免误触发。
  _startLongPress(fn) {
    this._cancelLongPress();
    this._longPressTimer = setTimeout(() => {
      this._longPressTimer = null;
      this._longPressFired = true;
      if (typeof fn === 'function') fn();
    }, 1000);
  },
  _cancelLongPress() {
    if (this._longPressTimer) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }
  },

  onUnload() {
    if (this._dotsTimer) clearTimeout(this._dotsTimer);
    this._cancelLongPress();
    features.callHook('onUnload');
  },

  // ---------- 编辑模式 ----------
  onGridLongPress() {
    if (this.data.dragging || this.data.searchOpen) return;
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    this._editEnteredAt = Date.now();
    const that = this;
    this.setData({
      editing: true,
      folderEditing: true,
      dragIndex: -1,
      dropIndex: -1,
      homeHeight: this._calcHomeHeight(true)
    }, function () {
      that.measureRects();
    });
  },

  // 轻触空白处退出编辑；图标上的 tap 已被 catchtap 拦住
  onGridTap() {
    if (Date.now() - (this._editEnteredAt || 0) < 500) return;
    if (this.data.editing) this.finishEdit();
  },

  finishEdit() {
    const that = this;
    this.setData({
      editing: false,
      folderEditing: false,
      homeHeight: this._calcHomeHeight(false)
    }, function () {
      that.measureRects();
    });
  },

  onSwiperChange(e) {
    // 拖拽切桌面时视图完全由 touchmove 里的 currentPage 驱动（所见即所得）。
    // 若此时让 swiper 的 change 回写，动画过渡值会把 currentPage 拉回原始页，
    // 造成「图标已经拖到邻页、界面却始终显示原桌面」。松手后 dragging=false，正常同步。
    if (this.data.dragging) return;
    // 图标横滑翻页是 touchmove 里程序化 setData 驱动的。swiper 同时收到手势，
    // 它的 change 会带着动画中间值回写，造成「已经翻过去又被弹回来」的晃眼感。
    // 与文件夹一样，图标手势刚发生后的短时间内忽略原生 change。
    if (Date.now() - (this._itemSwipedAt || 0) < 600) return;
    const that = this;
    this.setData({ currentPage: Number(e.detail.current) || 0 }, function () {
      that.measureRects();
      that._flashDots();
    });
  },

  onPageDotTap(e) {
    const that = this;
    this.setData({ currentPage: Number(e.currentTarget.dataset.index) || 0 }, function () {
      that.measureRects();
      that._flashDots();
    });
  },

  resetLayout() {
    const that = this;
    wx.showModal({
      title: '恢复默认布局',
      content: '将清空删除、分组与多桌面记录，恢复初始图标。确定吗？',
      success(res) {
        if (res.confirm) {
          that.setData({ editing: false, folderEditing: false });
          that.applyLayout(defaultPages(), { current: 0 });
        }
      }
    });
  },

  confirmDelete(name, onConfirm) {
    wx.showModal({
      title: '删除',
      content: '确定删除该小程序图标吗？',
      confirmText: '删除',
      confirmColor: '#C0695B',
      success(res) {
        if (res.confirm) onConfirm();
      }
    });
  },

  removeItem(e) {
    const id = e.currentTarget.dataset.id;
    // 设置是系统按钮：不可删除（编辑态也不显示减号）
    if (id === 'settings') return;
    const dockIdx = indexOfId(this.data.dockApps || [], id);
    const found = findInPages(this.data.pages, id);
    if (dockIdx < 0 && !found) return;
    const item = dockIdx > -1
      ? this.data.dockApps[dockIdx]
      : this.data.pages[found.page][found.index];

    this.confirmDelete(item.name, () => {
      // Dock 内图标：删除即从 Dock 移除，桌面不会残留同名图标
      if (dockIdx > -1) {
        const dock = (this.data.dockApps || []).filter(function (it) { return it.id !== id; });
        this.setDockItems(dock);
        if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
        return;
      }
      const pages = clonePages(this.data.pages);
      const loc = findInPages(pages, id);
      if (!loc) return;
      const removed = pages[loc.page].splice(loc.index, 1)[0];
      // 设置是系统按钮：删除文件夹时把它移回桌面原位置，不跟着一起删掉
      if (removed && removed.type === 'folder') {
        const sysChildren = (removed.children || []).filter(function (c) { return c.id === 'settings'; });
        if (sysChildren.length) {
          removed.children = (removed.children || []).filter(function (c) { return c.id !== 'settings'; });
          sysChildren.forEach(function (s, i) { pages[loc.page].splice(loc.index + i, 0, s); });
        }
      }

      let current = this.data.currentPage;
      // iPhone 行为：桌面清空后自动移除该页
      if (!pages[loc.page].length && pages.length > 1) {
        pages.splice(loc.page, 1);
        if (loc.page < current) current -= 1;
        if (current >= pages.length) current = pages.length - 1;
      }
      this.applyLayout(pages, { current: current });
      this.syncDockAfterDelete(id);
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    });
  },

  // ---------- 底部 Dock：最多 4 个常用 ----------
  // 按新顺序重排 Dock（成员不变，图标本体来自 dockApps）
  updateDock(ids) {
    const map = {};
    (this.data.dockApps || []).forEach(function (it) { map[it.id] = it; });
    const next = (ids || []).slice(0, MAX_DOCK).map(function (id) { return map[id]; }).filter(Boolean);
    this.setDockItems(next);
  },

  syncDockAfterDelete(id) {
    const dock = (this.data.dockApps || []).filter(function (it) { return it.id !== id; });
    if (dock.length !== (this.data.dockApps || []).length) this.setDockItems(dock);
  },

  toggleDock(e) {
    const id = e.currentTarget.dataset.id;
    const found = findInPages(this.data.pages, id);
    const item = found
      ? this.data.pages[found.page][found.index]
      : (this.data.dockApps || []).find(function (it) { return it.id === id; });
    if (!item || item.type === 'folder') return;

    if (this.data.dockIds.indexOf(id) > -1) {
      this._removeFromDock(id, this.data.currentPage, -1);
    } else if ((this.data.dockApps || []).length < MAX_DOCK) {
      this._addToDock(item, this.data.dockApps.length);
    } else {
      return;
    }
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  },

  // ---------- 拖拽：进入编辑 / 跨桌面 / 合并文件夹 ----------
  onItemTouchStart(e) {
    if (this.data.searchOpen) return;
    // 新手势开始：清除上一次长按标记
    this._itemDidLongPress = false;
    const index = Number(e.currentTarget.dataset.index);
    const id = e.currentTarget.dataset.id;
    const touch = e.touches[0];
    this._touchStart = {
      source: 'grid',
      index: index,
      id: id,
      page: this.data.currentPage,
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      moved: false,
      targetPage: this.data.currentPage,
      switchX: touch.clientX,
      lastSwitchAt: 0,
      edgeArmed: false
    };
    this._dragTargetPage = this.data.currentPage;
    this._lastDragPoint = { x: touch.clientX, y: touch.clientY };
    // 让位排序基准：记录真实顺序，预览只在渲染层重排，不改真实数据
    this._previewBase = (this.data.pages[this.data.currentPage] || []).slice();
    this._previewPage = null;
    this._previewSlot = -1;
    this.measureRects();
    // 1 秒长按进入编辑态（替代系统固定的 ~500ms longpress）
    const that = this;
    this._startLongPress(function () { that.onItemLongPress(); });
  },

  onItemTouchMove(e) {
    const start = this._touchStart;
    if (!start) return;
    const touch = e.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    // 长按已进入编辑态时放宽判定：iPhone 里按住后轻微移动就应开始拖动，
    // 原来的 160ms + 8px 门槛会让长按后的第一段移动被吞掉，导致合并/排序失效。
    if (!start.moved) {
      const distance = Math.sqrt(dx * dx + dy * dy);

      // 水平滑动 = 翻桌面手势（编辑态下同样生效，除非本次已按住满 1 秒进入拖动）。
      // 判定放在时间/距离门槛之前：快速轻滑也能立即响应；一旦判定为滑动，
      // 整段手势都只做翻页，不再落入下方拖拽分支。
      // 用「本次是否长按」区分滑动与拖动：编辑态下短按左右滑→翻桌面；
      // 按住满 1 秒后再拖→排序；单纯点击无位移→照常弹设置。
      if (!this._itemDidLongPress && !start.swiped) {
        const horizontal = Math.abs(dx) >= 24 && Math.abs(dx) > Math.abs(dy) * 1.2;
        if (horizontal) {
          this._cancelLongPress();
          start.swiped = true;
          const count = this.data.pages.length;
          const page = this.data.currentPage + (dx < 0 ? 1 : -1);
          if (page >= 0 && page < count) {
            this._itemSwipedAt = Date.now();
            this._dragTargetPage = page;
            start.targetPage = page;
            this.setData({ currentPage: page }, () => { this.measureRects(); this._flashDots(); });
          }
          return;
        }
        // 向上滑动：不响应（不进编辑、不拖动、不翻页）。
        // 仅在未长按时抑制；按满 1 秒进入拖拽后，向上移动图标仍照常可用。
        if (dy <= -24 && Math.abs(dy) > Math.abs(dx) * 1.2) {
          this._cancelLongPress();
          start.swiped = true;
          return;
        }
        // 向下滑动进入搜索仅限非编辑态：编辑态下垂直拖动是排序手势，不能冲突
        if (!this.data.editing && dy >= 24 && dy > Math.abs(dx) * 1.2) {
          this._cancelLongPress();
          start.swiped = true;
          start.swipeDown = true;
          return;
        }
      }
      // 已判定为翻页/下滑手势：整段保持手势语义，避免滑到一半变成拖动/编辑
      if (start.swiped) return;

      const minDistance = this._itemDidLongPress ? 3 : MOVE_TOLERANCE;
      const minTime = this._itemDidLongPress ? 0 : 160;
      if (distance < minDistance || Date.now() - start.time < minTime) return;

      start.moved = true;
      start.switchX = touch.clientX;
      this._cancelLongPress();
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    }
    // 保存最后一次有效落点：touchend/touchcancel 坐标异常时用它兜底
    this._lastDragPoint = { x: touch.clientX, y: touch.clientY };

    const now = Date.now();
    const pageCount = this.data.pages.length;
    let target = start.targetPage;
    const overDock = this._pointInRect(touch, this._dockRect);
    const dockIdx = overDock ? this._dockIndexAt(touch) : -1;

    // 切桌面（所见即所得）：只认屏幕左右边缘窄条。
    // 起拖时若手指本就在边缘（边缘图标），必须先进入中间区才武装，避免轻轻一动误切；
    // 武装后不再要求回中间——配合时间节流即可在邻页间不松手来回切换、并可连续翻页。
    const width = this._windowWidth || 375;
    const inLeftBand = touch.clientX <= EDGE_BAND;
    const inRightBand = touch.clientX >= width - EDGE_BAND;
    if (!inLeftBand && !inRightBand) start.edgeArmed = true;
    if (!overDock && start.edgeArmed && now - start.lastSwitchAt > 260) {
      if (inLeftBand && target > 0) {
        target -= 1;
        start.lastSwitchAt = now;
      } else if (inRightBand && target < pageCount) {
        target += 1;
        start.lastSwitchAt = now;
      }
    }
    start.targetPage = target;
    this._dragTargetPage = target;

    const shownPage = Math.min(target, pageCount - 1);
    const pageChanged = !overDock && shownPage !== this.data.currentPage;
    const selfGridIndex = start.source === 'grid' ? start.index : -1;
    const dragItem = start.source === 'dock'
      ? (this.data.dockApps[start.dockIndex] || null)
      : ((this.data.pages[start.page] || [])[start.index] || null);

    // 覆盖合并（浮层图标压住目标图标）优先；否则按左右半边让位排序。
    // 判定用浮层图标中心（judge），与用户看到的位置一致；_rects 是真实顺序槽位，全程稳定。
    // 关键：只有停在起始页时才做同页合并/让位判定。切到邻页后 _rects 已更新为新页、
    // 而 start.index / _previewBase 仍是起始页，若继续判定会错位；跨页落点交给 touchend。
    const onSourcePage = !overDock && target === start.page && selfGridIndex >= 0;
    const judge = this._judgePoint(touch.clientX, touch.clientY);
    const baseIds = (this._previewBase || []).map(function (it) { return it.id; });
    const cover = onSourcePage
      ? this._findCoverIndex(judge.x, judge.y, start.id, baseIds, this._rects)
      : -1;
    let dropIndex = -1;
    let previewPage = this.data.previewPage;
    if (cover < 0 && onSourcePage) {
      // 边缘/空白：按插入槽位让位。只在槽位变化时重算预览，减少 setData 开销。
      dropIndex = this._findDropIndex(judge.x, judge.y, selfGridIndex);
      if (dropIndex !== this._previewSlot) {
        this._previewSlot = dropIndex;
        const arr = (this._previewBase || []).slice();
        const mi = indexOfId(arr, start.id);
        if (mi >= 0) {
          const movedItem = arr.splice(mi, 1)[0];
          arr.splice(Math.max(0, Math.min(dropIndex, arr.length)), 0, movedItem);
          previewPage = arr;
        }
      }
    } else {
      // 覆盖合并 / 切页 / Dock：回到真实顺序，不留预览
      this._previewSlot = -1;
      previewPage = null;
    }

    // 从 Dock 拖到桌面：按当前页槽位实时让位预览，松手插到同一位置。
    // 之前没有这一步，dropIndex 恒为 -1，导致图标总是追加到桌面末尾且看起来像「新增」。
    if (start.source === 'dock' && !overDock && dragItem && dropIndex < 0) {
      dropIndex = this._findDropIndex(judge.x, judge.y, -1);
      if (dropIndex >= 0) {
        const arr = (this.data.pages[this.data.currentPage] || []).slice();
        arr.splice(Math.max(0, Math.min(dropIndex, arr.length)), 0, dragItem);
        previewPage = arr;
      }
    }
    const previewChanged = (previewPage || null) !== (this.data.previewPage || null);

    // Dock 让位：从 Dock 起拖且手指仍在 Dock 区时，按左右半边实时重排 Dock 预览。
    // 从桌面拖入 Dock 时不做让位预览，保留原有的「合并 / 加入常用」语义。
    let dockPreview = null;
    if (overDock && start.source === 'dock' && this._dockBase) {
      const dSlot = this._findDockDropIndex(touch.clientX, touch.clientY, start.dockIndex);
      if (dSlot !== this._dockSlot) {
        this._dockSlot = dSlot;
        const arr = this._dockBase.slice();
        const mi = indexOfId(arr, start.id);
        if (mi >= 0) {
          const moved = arr.splice(mi, 1)[0];
          arr.splice(Math.max(0, Math.min(dSlot, arr.length)), 0, moved);
          dockPreview = arr;
        }
      } else {
        dockPreview = this._dockPreview;
      }
    } else {
      this._dockSlot = -1;
    }
    this._dockPreview = dockPreview;

    const patch = {
      dragging: true,
      // 仿 iPhone：一旦拖动就进入抖动编辑态，桌面与文件夹同步
      editing: true,
      folderEditing: true,
      dragIndex: selfGridIndex,
      dragItem: dragItem,
      dragX: touch.clientX,
      dragY: touch.clientY,
      dropIndex: dropIndex,
      hitIndex: cover,
      dockDrop: overDock,
      // 让位时预览空位本身就是反馈，不再高亮目标；仅覆盖合并时高亮
      dockDropIndex: overDock && !dockPreview ? dockIdx : -1,
      edgeHint: !overDock && target >= pageCount,
      homeHeight: this._calcHomeHeight(true)
    };
    this._previewPage = previewPage;
    if (previewChanged) patch.previewPage = previewPage;
    if ((dockPreview || null) !== (this.data.previewDock || null)) patch.previewDock = dockPreview;
    if (pageChanged) patch.currentPage = shownPage;

    const that = this;
    this.setData(patch, function () {
      if (pageChanged) {
        that.measureRects();
        that._flashDots();
      }
    });
  },

  // 返回“插入槽位”：0..items.length，表示松手后图标应插到第几个位置。
  // 判定点用浮层中心(judge)。按列几何判断：浮层在某图标中心线的左半边→让出左侧位置，
  // 右半边→让出右侧位置；行间/空白则落到最近的槽位。
  _findDropIndex(judgeX, judgeY, selfIndex) {
    const rects = this._rects || [];
    if (!rects.length) return -1;

    let nearest = -1;
    let minDist = Infinity;
    for (let i = 0; i < rects.length; i++) {
      if (i === selfIndex) continue;
      const r = rects[i];
      if (!r) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      const dist = (judgeX - cx) * (judgeX - cx) + (judgeY - cy) * (judgeY - cy);
      if (dist < minDist) {
        minDist = dist;
        nearest = i;
      }
    }
    if (nearest < 0) return rects.length;

    const r = rects[nearest];
    const cx = (r.left + r.right) / 2;
    // 左半边 → 插到该图标之前（让出左边位置）；右半边 → 插到其后（让出右边位置）
    const after = judgeX > cx;

    let slot = nearest + (after ? 1 : 0);
    // 被拖动的图标本身占位：插入槽位越过自己时要抵消一位
    if (selfIndex >= 0 && slot > selfIndex) slot -= 1;
    const maxSlot = selfIndex >= 0 ? rects.length - 1 : rects.length;
    return Math.max(0, Math.min(slot, maxSlot));
  },

  // Dock 横向让位：返回 0..dockApps.length 的插入槽位。
  // 判定用手指原始触点（浮层显示在手指上方，judge 点会落到 Dock 外面，不能用于 Dock）。
  // 浮层中心在某图标左半边→插到它之前（让出左边位置），右半边→插到它之后。
  _findDockDropIndex(clientX, clientY, selfIndex) {
    const rects = this._dockItemRects || [];
    if (!rects.length) return -1;
    let nearest = -1;
    let minDist = Infinity;
    for (let i = 0; i < rects.length; i++) {
      if (i === selfIndex) continue;
      const r = rects[i];
      if (!r) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      const dist = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
      if (dist < minDist) { minDist = dist; nearest = i; }
    }
    if (nearest < 0) return rects.length;
    const r = rects[nearest];
    const cx = (r.left + r.right) / 2;
    let slot = nearest + (clientX > cx ? 1 : 0);
    // 被拖图标本身占一个位：插入槽位越过自己时抵消一位
    if (selfIndex >= 0 && slot > selfIndex) slot -= 1;
    const maxSlot = selfIndex >= 0 ? rects.length - 1 : rects.length;
    return Math.max(0, Math.min(slot, maxSlot));
  },

  // 返回手指实际落在哪个图标的原始索引（-1 表示不在任何图标上）。
  // 合并文件夹必须用原始索引：插入槽位在 splice 后会错位，无法可靠判断落点是否是文件夹。
  _findHitIndex(clientX, clientY, selfIndex) {
    const rects = this._rects || [];
    for (let i = 0; i < rects.length; i++) {
      if (i === selfIndex) continue;
      const r = rects[i];
      if (!r) continue;
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return i;
      }
    }
    return -1;
  },

  // 拖拽松手时判断手指最终落在哪个图标上。
  // 1) 用 id 排除被拖图标本身，避免 splice 后索引错位导致命中自己；
  // 2) 命中区域向外扩一点，并允许“接近图标中心”也算命中，真机上更易合并。
  _findDropTarget(clientX, clientY, selfId, ids, rects) {
    const list = rects || [];
    const pad = 12;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || (ids && ids[i] === selfId)) continue;
      if (clientX >= r.left - pad && clientX <= r.right + pad &&
        clientY >= r.top - pad && clientY <= r.bottom + pad) return i;
    }
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || (ids && ids[i] === selfId)) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      const d = Math.sqrt((clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy));
      const limit = Math.max(30, (r.right - r.left) * 0.5);
      if (d <= limit && d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  },

  // 浮层已居中于手指触点（translate(-50%,-50%)），判定坐标就是触点本身。
  // 保留此方法作为统一入口，便于后续微调浮层偏移时只改一处。
  _judgePoint(clientX, clientY) {
    return { x: clientX, y: clientY };
  },

  // 浮层图标是否「重叠覆盖」在某个图标上（覆盖=合并，否则=让位排序）。
  // 判定点用浮层中心(judge)，与用户看到的位置一致；重叠区放宽到图标中心 48%，
  // 让合并更容易触发。ids 为真实顺序，rects 为真实槽位几何。
  _findCoverIndex(judgeX, judgeY, selfId, ids, rects) {
    const list = rects || [];
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || (ids && ids[i] === selfId)) continue;
      const w = r.right - r.left;
      const iconH = Math.min(w, (r.bottom - r.top) * 0.62);
      const cx = (r.left + r.right) / 2;
      const cy = r.top + iconH / 2;
      const nx = Math.abs(judgeX - cx) / (w * 0.48);
      const ny = Math.abs(judgeY - cy) / (iconH * 0.48);
      if (nx <= 1 && ny <= 1) {
        const d = nx * nx + ny * ny;
        if (d < bestDist) { bestDist = d; best = i; }
      }
    }
    return best;
  },

  // tap 被微小 touchmove 抑制时的兜底：延迟让真实 tap 先走，不再额外弹确认框
  _handleTouchTapFallback(id) {
    setTimeout(() => {
      if (this._lastTapId === id && Date.now() - (this._lastTapAt || 0) < 400) return;
      this._handleItemTap(id);
    }, 120);
  },

  onDockTouchStart(e) {
    if (this.data.searchOpen) return;
    this._itemDidLongPress = false;
    const touch = e.touches[0];
    this._touchStart = {
      source: 'dock',
      index: Number(e.currentTarget.dataset.index),
      dockIndex: Number(e.currentTarget.dataset.index),
      id: e.currentTarget.dataset.id,
      page: this.data.currentPage,
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      moved: false,
      targetPage: this.data.currentPage,
      switchX: touch.clientX,
      lastSwitchAt: 0,
      edgeArmed: false
    };
    this._dragTargetPage = this.data.currentPage;
    // Dock 让位基准：真实顺序快照，预览只在渲染层重排
    this._dockBase = (this.data.dockApps || []).slice();
    this._dockPreview = null;
    this._dockSlot = -1;
    this.measureRects();
    // 1 秒长按进入编辑态（与桌面一致）
    const that = this;
    this._startLongPress(function () { that.onItemLongPress(); });
  },

  onDockTouchMove(e) {
    this.onItemTouchMove(e);
  },

  onDockTouchEnd(e) {
    this.onItemTouchEnd(e);
  },

  // 同页松手结算：重新取当前页图标矩形后判定落点，避免 rects 过期导致合并失效。
  // 高重叠覆盖另一个图标 → 合并；落在边缘/空白 → 采用拖拽中实时预览的让位顺序。
  // 全程用对象引用/id，不受 splice 索引变化影响。
  _finishSamePage(start, point, pages, reset, fromPage, fromIndex, ids) {
    const finalize = (rects) => {
      const page = pages[fromPage] || [];
      const moved = page[fromIndex];
      if (!moved || !page[fromIndex]) {
        this.setData(reset);
        return;
      }

      // 与 touchmove 自洽：预览只改渲染顺序，槽位几何(_rects)和基准 ids 都是真实顺序，
      // 用浮层中心的最终坐标重算 cover，避免用预览顺序的 rects 配真实 ids 造成错位。
      const judgeEnd = this._judgePoint(point.x, point.y);
      const baseIds = (this._previewBase || page).map(function (it) { return it.id; });
      const cover = this._findCoverIndex(judgeEnd.x, judgeEnd.y, start.id, baseIds, this._rects);
      const hitItem = cover >= 0 && cover !== fromIndex ? page[cover] : null;
      let newFolder = null;
      let changed = false;

      if (hitItem) {
        page.splice(fromIndex, 1);
        if (hitItem.type === 'folder' && moved.type !== 'folder') {
          // 拖入已有文件夹
          hitItem.children = (hitItem.children || []).concat([moved]);
          changed = true;
        } else if (moved.type === 'folder' && hitItem.type !== 'folder') {
          // 文件夹拖到普通图标上：把图标放进文件夹
          moved.children = (moved.children || []).concat([hitItem]);
          const idx = page.indexOf(hitItem);
          if (idx >= 0) page.splice(idx, 1, moved);
          else page.push(moved);
          newFolder = moved;
          changed = true;
        } else if (hitItem.type !== 'folder' && moved.type !== 'folder') {
          // 两个普通图标合并成新文件夹（iPhone 经典行为）
          newFolder = {
            type: 'folder',
            id: 'folder_' + Date.now(),
            name: this._uniqueName('文件夹'),
            children: [hitItem, moved]
          };
          const idx = page.indexOf(hitItem);
          if (idx >= 0) page.splice(idx, 1, newFolder);
          else page.push(newFolder);
          changed = true;
        } else {
          // 两个文件夹：合并内部图标
          moved.children = (moved.children || []).concat(hitItem.children || []);
          const idx = page.indexOf(hitItem);
          if (idx >= 0) page.splice(idx, 1, moved);
          else page.splice(fromIndex, 0, moved);
          newFolder = moved;
          changed = true;
        }
      } else if (this._previewPage && this._previewPage.length) {
        // 边缘/空白：直接采用拖拽中实时预览的让位顺序（所见即所得）
        const idsNow = this._previewPage.map(function (it) { return it.id; });
        const same = idsNow.length === page.length && idsNow.every(function (id, i) { return page[i].id === id; });
        if (!same) {
          pages[fromPage] = this._previewPage.slice();
          changed = true;
        }
      } else if (this.data.dropIndex >= 0) {
        // 兜底：无预览时用最后槽位排序
        const insertAt = this.data.dropIndex;
        page.splice(fromIndex, 1);
        const dest = Math.max(0, Math.min(insertAt, page.length));
        page.splice(dest, 0, moved);
        changed = true;
      }

      if (changed && wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
      this.setData(reset);
      this.applyLayout(pages, { current: fromPage });
      if (newFolder) {
        this.setFolder(JSON.parse(JSON.stringify(newFolder)), { focus: true });
      }
    };

    wx.createSelectorQuery()
      .selectAll('.home-page-active .app-item')
      .boundingClientRect((rects) => {
        finalize(rects && rects.length ? rects : this._rects);
      })
      .exec();
  },

  onItemTouchEnd(e) {
    const start = this._touchStart;
    this._touchStart = null;
    const touch = e && e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : null;
    // 某些机型在 touchcancel / 快速松手时 changedTouches 坐标为 0，用最后一次 touchmove 坐标兜底
    const point = (touch && typeof touch.clientX === 'number' && (touch.clientX !== 0 || touch.clientY !== 0))
      ? { x: touch.clientX, y: touch.clientY }
      : (this._lastDragPoint || { x: 0, y: 0 });
    const pointTouch = { clientX: point.x, clientY: point.y };
    const overDock = this._pointInRect(pointTouch, this._dockRect) || this.data.dockDrop;
    const targetPage = typeof this._dragTargetPage === 'number'
      ? this._dragTargetPage
      : (start ? start.page : 0);
    this._dragTargetPage = null;

    const reset = {
      dragging: false,
      dragIndex: -1,
      dragItem: null,
      previewPage: null,
      previewDock: null,
      dropIndex: -1,
      hitIndex: -1,
      dockDrop: false,
      dockDropIndex: -1,
      edgeHint: false,
      homeHeight: this._calcHomeHeight(this.data.editing)
    };
    this._previewBase = null;
    this._previewPage = null;
    this._previewSlot = -1;
    const dockPreviewFinal = this._dockPreview;
    this._dockBase = null;
    this._dockPreview = null;
    this._dockSlot = -1;
    this._cancelLongPress();
    if (start && start.swiped) this._itemSwipedAt = Date.now();
    // 图标上向下滑动：与桌面空白处一致进入搜索
    if (start && start.swipeDown && !this.data.searchOpen && !this.data.editing) {
      const dy = point.y - start.y;
      const dx = point.x - start.x;
      if (dy > 60 && dy > Math.abs(dx) * 1.2 && Date.now() - start.time < 1200) {
        if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
        this.setData(reset);
        this.openSearch();
        return;
      }
    }
    if (!start || !start.moved) {
      this.setData(reset);
      // 水平翻页手势不算点击，避免误跳转
      if (start && !this._itemDidLongPress && !start.swiped) this._handleTouchTapFallback(start.id);
      return;
    }

    // ---------- 落在底部 Dock ----------
    if (overDock) {
      const dockIndex = this._dockIndexAt(pointTouch);
      const draggedLoc = findInPages(this.data.pages, start.id);
      const dragged = start.source === 'dock'
        ? this.data.dockApps[start.dockIndex]
        : (draggedLoc ? this.data.pages[draggedLoc.page][draggedLoc.index] : null);
      if (!dragged) {
        this.setData(reset);
        return;
      }

      // Dock 内拖动：用实时预览顺序写回（所见即所得），成员不变
      if (start.source === 'dock') {
        if (dockPreviewFinal) {
          const nextDockIds = dockPreviewFinal.map(function (it) { return it.id; });
          this.updateDock(nextDockIds);
          if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
        }
        this.setData(reset);
        return;
      }

      // 桌面图标拖入 Dock：从桌面摘除，图标只归 Dock（Dock 是桌面的延伸）。
      // 落在已有图标上也按插入处理，不再误合并成文件夹。
      const insertAt = dockIndex >= 0 ? dockIndex : this.data.dockApps.length;
      if (this._addToDock(dragged, insertAt) && wx.vibrateShort) {
        wx.vibrateShort({ type: 'medium' });
      }
      this.setData(reset);
      return;
    }

    // ---------- 从 Dock 拖回桌面：从 Dock 摘除，落到当前桌面的指定槽位 ----------
    if (start.source === 'dock') {
      if (this._removeFromDock(start.id, this.data.currentPage, this.data.dropIndex) && wx.vibrateShort) {
        wx.vibrateShort({ type: 'medium' });
      }
      this.setData(reset);
      return;
    }

    const pages = clonePages(this.data.pages);

    // ---------- 桌面内拖拽 ----------
    const fromPage = Math.min(start.page, pages.length - 1);
    const page = pages[fromPage] || [];
    const fromIndex = start.index;
    if (!page[fromIndex]) {
      this.setData(reset);
      return;
    }

    // 越过最后一页：新建桌面并移入
    if (targetPage >= pages.length) {
      const moved = page.splice(fromIndex, 1)[0];
      if (!page.length && pages.length > 1) pages.splice(fromPage, 1);
      pages.push([moved]);
      if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
      this.setData(reset);
      this.applyLayout(pages, { current: pages.length - 1 });
      return;
    }

    // 切换到其他桌面
    if (targetPage !== fromPage) {
      const moved = page.splice(fromIndex, 1)[0];
      let dest = targetPage;
      const target = pages[dest] || [];
      if (target.length >= HOME_PAGE_SIZE) {
        pages.splice(dest + 1, 0, [moved]);
        dest += 1;
      } else {
        target.push(moved);
      }
      if (!page.length && pages.length > 1) {
        pages.splice(fromPage, 1);
        if (fromPage < dest) dest -= 1;
      }
      if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
      this.setData(reset);
      this.applyLayout(pages, { current: dest });
      return;
    }

    // 同页：重新查询当前页矩形后结算落点，命中图标即合并，空白则自由排序
    const ids = page.map(function (item) { return item.id; });
    this._finishSamePage(start, point, pages, reset, fromPage, fromIndex, ids);
  },

  // ---------- 点击图标 ----------
  onItemTap(e) {
    if (this.data.dragging) return;
    // 刚做过水平翻页手势，屏蔽溯带的 tap，避免误打开应用
    if (Date.now() - (this._itemSwipedAt || 0) < 300) return;
    const id = e.currentTarget.dataset.id;
    this._handleItemTap(id);
  },

  // 统一点击入口：编辑态打开设置面板，非编辑态打开文件夹 / 跳转小程序。
  // touchend 兜底与 tap 可能同时到达，用时间戳 + id 去重，只处理一次。
  // 长按进编辑态后松手，微信仍会补发 tap：此时 _itemDidLongPress 为 true，
  // 必须吞掉这次 tap，否则刚进编辑态就弹出设置面板。下次轻触会在 touchstart 清零标记，正常打开。
  _handleItemTap(id) {
    if (!id || this.data.dragging) return;
    if (this._itemDidLongPress) return;
    const now = Date.now();
    if (this._lastTapId === id && now - (this._lastTapAt || 0) < 400) return;
    this._lastTapId = id;
    this._lastTapAt = now;

    // 设置是系统按钮：任何状态点击都打开主题设置，不跳转、不弹普通编辑面板
    if (id === 'settings') {
      this.openThemePanel();
      return;
    }

    const found = findInPages(this.data.pages, id);
    const item = found
      ? this.data.pages[found.page][found.index]
      : (this.data.dockApps || []).find(function (it) { return it.id === id; });
    if (!item) return;

    // 文件夹一律打开文件夹面板；主屏处于编辑态时，内部图标也进入抖动编辑态
    if (item.type === 'folder') {
      this.setFolder(JSON.parse(JSON.stringify(item)), { editing: this.data.editing });
      return;
    }

    // 编辑态：点击普通图标打开设置面板
    if (this.data.editing) {
      this.openSetting(JSON.parse(JSON.stringify(item)));
      return;
    }
    this.launchApp(item);
  },

  // ---------- 编辑态：图标设置面板 ----------
  openSetting(item) {
    const setting = Object.assign({}, item);
    if (!setting.name) setting.name = '';
    // 优先显示短链；旧数据只有 appid 时也能继续编辑
    if (!setting.link) setting.link = setting.appid || '';
    if (!setting.glyph) setting.glyph = (setting.name || '').charAt(0) || '应';
    if (!setting.from) setting.from = '#A9C6B4';
    if (!setting.to) setting.to = '#779F85';
    if (!setting.icon) setting.icon = '';
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    this.setData({ setting: setting, settingMode: 'edit', settingStepsOpen: false, settingNameError: false });
  },

  // 顶栏加号：新增小程序到当前桌面
  openNewSetting() {
    this.setData({
      setting: {
        id: 'app_' + Date.now(),
        type: 'app',
        name: '',
        link: '',
        icon: '',
        glyph: '应',
        from: '#A9C6B4',
        to: '#779F85'
      },
      settingMode: 'new',
      settingStepsOpen: false,
      settingNameError: false
    });
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  },

  closeSetting() {
    this.setData({ setting: null, settingStepsOpen: false, settingNameError: false });
  },

  onSettingInput(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value || '';
    if (!this.data.setting || !field) return;
    const patch = {};
    // 简称不再逐字截断：拼音输入法需要先打出多个字母再选字，
    // 若限制 1 个字符会导致无法输入中文。失焦时再取第一个字。
    patch['setting.' + field] = value;
    if (field === 'name') patch.settingNameError = false;
    this.setData(patch);
  },

  onGlyphBlur() {
    if (!this.data.setting) return;
    const first = (this.data.setting.glyph || '').charAt(0);
    if (first !== this.data.setting.glyph) {
      this.setData({ 'setting.glyph': first });
    }
  },

  pasteAppid() {
    const that = this;
    wx.getClipboardData({
      success(res) {
        const text = (res.data || '').trim();
        if (!text) {
          return;
        }
        // 直接保存整段链接（短链格式多样，不做截断），跳转时原样传给 shortLink
        that.setData({ 'setting.link': text });
      },
      fail() {}
    });
  },

  toggleSettingSteps() {
    this.setData({ settingStepsOpen: !this.data.settingStepsOpen });
  },

  pickSwatch(e) {
    const index = Number(e.currentTarget.dataset.index);
    const sw = COLOR_SWATCHES[index];
    if (!sw || !this.data.setting) return;
    this.setData({ 'setting.from': sw.from, 'setting.to': sw.to });
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  },

  // 从相册选一张图作为本地图标：保存到 USER_DATA_PATH 持久目录
  pickLocalIcon() {
    const that = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success(res) {
        const temp = res && res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!temp) return;
        const savedPath = wx.env.USER_DATA_PATH + '/icon_' + Date.now() + '.png';
        try {
          wx.getFileSystemManager().saveFile({
            tempFilePath: temp,
            filePath: savedPath,
            success() {
              that.setData({ 'setting.icon': savedPath });
            },
            fail() {
              // 保存失败则退回临时路径，至少本次会话可用
              that.setData({ 'setting.icon': temp });
            }
          });
        } catch (e) {
          that.setData({ 'setting.icon': temp });
        }
      }
    });
  },

  clearLocalIcon() {
    this.setData({ 'setting.icon': '' });
  },

  saveSetting() {
    const s = this.data.setting;
    if (!s) return;
    const link = (s.link || '').trim();
    // 短链（含协议或 #小程序://）可直接跳；wx AppID 需白名单但仍保存兼容
    const isShortLink = !!link && !/^wx[0-9a-f]{16}$/i.test(link);
    const appid = /^wx[0-9a-f]{16}$/i.test(link) ? link : '';
    const placeholder = appid && (appid === 'wx0000000000000001' || appid.indexOf('0000000000') > -1);
    const canLaunch = (isShortLink || (!!appid && !placeholder));
    const name = (s.name || '').trim() || '新小程序';
    const pages = clonePages(this.data.pages);

    // 链接必填：新增或修改图标设置，为空都不保存、不生成图标，保持面板打开
    if (!link) {
      return;
    }
    // 名称是用户识别图标的唯一标识：桌面、文件夹、Dock 全部不允许重名
    if (this._nameExists(name, this.data.settingMode === 'new' ? null : s.id)) {
      this.setData({ settingNameError: true });
      wx.showToast({ title: '名称已存在，请换一个', icon: 'none' });
      return;
    }

    if (this.data.settingMode === 'new') {
      const item = {
        id: s.id || ('app_' + Date.now()),
        type: 'app',
        name: name,
        link: link,
        appid: appid,
        icon: s.icon || '',
        glyph: (s.glyph || '').charAt(0) || name.charAt(0),
        from: s.from,
        to: s.to,
        demo: canLaunch ? false : true
      };
      // 追加到当前桌面；当前页满则在其后新建一页并跳过去
      let target = this.data.currentPage;
      if (target < 0 || target >= pages.length) target = pages.length - 1;
      if (!pages.length) pages.push([]);
      if ((pages[target] || []).length >= HOME_PAGE_SIZE) {
        pages.splice(target + 1, 0, [item]);
        target += 1;
      } else {
        pages[target].push(item);
      }
      this.setData({ setting: null, settingStepsOpen: false, settingNameError: false });
      this.applyLayout(pages, { current: target });
      return;
    }

    const patch = {
      name: name,
      link: link,
      appid: appid,
      icon: s.icon || '',
      glyph: (s.glyph || '').charAt(0) || '应',
      from: s.from,
      to: s.to
    };
    const loc = findInPages(pages, s.id);
    if (loc) {
      const updated = Object.assign({}, pages[loc.page][loc.index], patch, {
        // 填入短链或真实 AppID 后才允许跳转；占位示例仍保持 demo
        demo: canLaunch ? false : pages[loc.page][loc.index].demo
      });
      pages[loc.page][loc.index] = updated;
      this.setData({ setting: null, settingStepsOpen: false, settingNameError: false });
      this.applyLayout(pages);
      return;
    }
    // 文件夹内图标不在 pages 顶层：写回当前打开的文件夹 children，
    // 并同步桌面 / Dock（collectAll 会把文件夹内图标一并收集）。
    if (this.data.folder) {
      const folder = JSON.parse(JSON.stringify(this.data.folder));
      const childIdx = indexOfId(folder.children || [], s.id);
      if (childIdx > -1) {
        folder.children[childIdx] = Object.assign({}, folder.children[childIdx], patch, {
          demo: canLaunch ? false : folder.children[childIdx].demo
        });
        this.setData({ setting: null, settingStepsOpen: false, settingNameError: false });
        this._applyFolder(folder);
        this.setFolder(folder, {
          editing: this.data.folderEditing,
          current: this.data.folderCurrent
        });
        return;
      }
    }
    // Dock 里的图标不在 pages 顶层：写回 Dock 本体
    const dock = (this.data.dockApps || []).slice();
    const dockIdx = indexOfId(dock, s.id);
    if (dockIdx > -1) {
      dock[dockIdx] = Object.assign({}, dock[dockIdx], patch, {
        demo: canLaunch ? false : dock[dockIdx].demo
      });
      this.setData({ setting: null, settingStepsOpen: false, settingNameError: false });
      this.setDockItems(dock);
      return;
    }
    this.closeSetting();
  },

  // 长按任意图标：立即进入桌面编辑态（仿 iPhone），随后可直接拖动
  onItemLongPress() {
    if (this.data.searchOpen || this.data.dragging) return;
    // 标记本次手势为长按，touchend 不再当成点击（避免刚进编辑态就弹设置框）
    this._itemDidLongPress = true;
    this._itemLongPressAt = Date.now();
    this._editEnteredAt = Date.now();
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    const that = this;
    this.setData({
      editing: true,
      folderEditing: true,
      dragIndex: -1,
      dropIndex: -1,
      homeHeight: this._calcHomeHeight(true)
    }, function () {
      that.measureRects();
    });
  },

  launchApp(item) {
    const that = this;
    const name = item.name || '该小程序';
    const link = (item.link || '').trim();
    const appid = (item.appid || '').trim();

    // 优先用短链跳转：基础库 2.18.1+ 支持，无需白名单
    const params = {};
    if (link && !/^wx[0-9a-f]{16}$/i.test(link)) {
      params.shortLink = link;
    } else if (appid || link) {
      params.appId = appid || link;
    } else {
      // 无链接：示例或未配置
      wx.showModal({
        title: '未配置小程序链接：' + name,
        content: '编辑模式下点该图标，在「小程序链接」里粘贴从目标小程序右上角「···」→「复制链接」得到的链接，保存后即可点击跳转。',
        showCancel: false
      });
      return;
    }

    wx.navigateToMiniProgram(Object.assign({
      success() {
        // 只在真正跳转成功后记录，示例占位不会污染最近使用
        that._touchRecent(item.id);
        that.refreshVisible();
      },
      fail(err) {
        const msg = err && err.errMsg ? err.errMsg : '';
        // 微信跳转确认框点「取消」会走 fail，errMsg 含 cancel：
        // 这是用户主动放弃，直接回到桌面，不要误报「打开失败」
        if (/cancel/i.test(msg)) return;
        // 点击态异常的兜底：不要弹吓人的「打开失败」，提示用户再点一次即可
        if (/TAP gesture|user interaction/i.test(msg)) {
          return;
        }
        wx.showModal({
          title: '打开失败：' + name,
          content: params.shortLink
            ? '请确认链接有效且微信版本支持。' + msg
            : '若使用 AppID，需先加入 app.json 的跳转白名单；也可改用「复制链接」方式，无需白名单。' + msg,
          showCancel: false
        });
      }
    }, params));
  },

  onDockTap(e) {
    const id = e.currentTarget.dataset.id;
    if (id) this._handleItemTap(id);
  },

  // ---------- 主题设置 ----------
  openThemePanel() {
    this.setData({ themePanel: true });
  },
  closeThemePanel() {
    this.setData({ themePanel: false });
  },
  setTheme(e) {
    const theme = e.currentTarget.dataset.theme === 'light' ? 'light' : 'dark';
    if (theme === this.data.theme) return;
    const state = this._state || storage.loadState();
    state.settings.theme = theme;
    const saved = storage.saveState(state);
    this._state = saved;
    features.callHook('onStateSave', this._state);
    this.setData({ theme: theme }, () => { this._applyThemeBg(theme); });
  },

  // Feature actions 统一入口：主题面板内的配置按钮从这里分发，页面无功能-specific 分支
  onFeatureAction(e) {
    const index = Number(e.currentTarget.dataset.index);
    const action = features.getActions()[index];
    if (!action || typeof action.run !== 'function') return;
    action.run(this);
  },

  // 导入成功后从权威 key 重建页面状态（不硬编码解析配置字段）
  reloadFromStorage() {
    const state = storage.loadState();
    this._state = state;
    features.callHook('onStateLoad', state);
    const pages = state.pages;
    const dockItems = state.dock;
    const dockIds = dockItems.map(function (it) { return it.id; });
    const items = flatten(pages).concat(dockItems);
    let current = this.data.currentPage;
    if (current < 0 || current >= pages.length) current = pages.length - 1;
    this.setData({
      pages: pages,
      items: items,
      currentPage: current,
      visibleItems: buildVisible(items, this.data.keyword, dockIds),
      dockIds: dockIds,
      dockApps: dockItems,
      theme: state.settings.theme,
      dragging: false,
      dragIndex: -1,
      dragItem: null,
      dropIndex: -1,
      hitIndex: -1
    }, () => {
      this.measureRects();
      this._applyThemeBg(state.settings.theme);
    });
  },
  _applyThemeBg(theme) {
    const light = theme === 'light';
    try {
      wx.setBackgroundColor({
        backgroundColor: light ? '#F6F3ED' : '#0E0F13',
        backgroundColorTop: light ? '#F6F3ED' : '#23252B',
        backgroundColorBottom: light ? '#F6F3ED' : '#0E0F13'
      });
    } catch (e) {}
  },

  // ---------- 文件夹面板 ----------
  setFolder(folder, options) {
    if (!folder) {
      this.setData({
        folder: null,
        folderPages: [[]],
        folderCurrent: 0,
        folderFocus: false,
        folderEditing: false
      });
      return;
    }
    const opts = options || {};
    // 记录进入面板时的名称，改名冲突时可回退
    this._folderOriginalName = folder.name || '';
    const pages = chunk(folder.children || [], FOLDER_PAGE_SIZE);
    const current = Math.min(Math.max(opts.current || 0, 0), pages.length - 1);
    // 桌面与文件夹编辑态严格同步（和 iPhone 一致）：显式指定时以指定值为准，
    // 否则跟随当前桌面编辑态，避免一边抖动一边不抖。
    const editState = typeof opts.editing === 'boolean' ? opts.editing : this.data.editing;
    this.setData({
      folder: folder,
      folderPages: pages,
      folderCurrent: current,
      folderFocus: !!opts.focus,
      folderEditing: editState,
      editing: editState
    });
  },

  closeFolder() {
    if (this.data.folder) this.saveFolder();
    this.setFolder(null);
  },

  onFolderNameInput(e) {
    const folder = this.data.folder;
    if (!folder) return;
    folder.name = e.detail.value || '';
    this.setData({ folder: folder });
  },

  saveFolder() {
    const folder = this.data.folder;
    if (!folder) return;
    if (!folder.children || !folder.children.length) {
      this._cleanupFolderIfEmpty(folder);
      return;
    }
    if (!folder.name.trim()) folder.name = '文件夹';
    if (this._nameExists(folder.name, folder.id)) {
      folder.name = this._folderOriginalName || '文件夹';
      wx.showToast({ title: '名称已存在，请换一个', icon: 'none' });
      this.setData({ folder: folder });
      return;
    }
    this._applyFolder(folder);
    this._folderOriginalName = folder.name;
    this.setData({ folder: folder });
  },

  // 文件夹至少保留一个应用图标：空文件夹自动从桌面和 Dock 清理
  _cleanupFolderIfEmpty(folder) {
    if (!folder || (folder.children || []).length > 0) return false;
    const id = folder.id;
    let pages = this.data.pages.map(function (page) {
      return page.filter(function (item) { return item.id !== id; });
    }).filter(function (page) { return page.length > 0; });
    if (!pages.length) pages = [[]];
    this.applyLayout(pages);
    this.syncDockAfterDelete(id);
    if (this.data.folder && this.data.folder.id === id) this.setFolder(null);
    return true;
  },

  _folderItemsWith(folder) {
    return this.data.pages.map(function (page) {
      return page.map(function (item) {
        return item.type === 'folder' && item.id === folder.id ? folder : item;
      });
    });
  },

  // 文件夹也可能在 Dock 里：写回时桌面和 Dock 两侧都要同步
  _folderDockWith(folder) {
    return (this.data.dockApps || []).map(function (it) {
      return it.type === 'folder' && it.id === folder.id ? folder : it;
    });
  },

  _folderStateWith(folder) {
    return { pages: this._folderItemsWith(folder), dock: this._folderDockWith(folder) };
  },

  _applyFolder(folder, options) {
    const state = this._folderStateWith(folder);
    this._commit(state.pages, state.dock, options);
  },

  onFolderSwiperChange(e) {
    // 拖拽切页时视图完全由 touchmove 里的 folderCurrent 驱动（所见即所得）。
    // 若此时让 swiper 的 change 回写，动画过渡值会把 folderCurrent 拉回原页。
    if (this.data.dragging) return;
    // 图标上横滑翻页是 touchmove 里程序化 setData 驱动的。swiper 同时收到手势，
    // 它的 change 会带着动画中间值回写，把刚翻到的页拉回去（编辑态下尤其明显）。
    // 图标手势刚发生后的短时间内忽略原生 change；文件夹面板空白处滑动仍可正常翻页。
    if (Date.now() - (this._folderSwipedAt || 0) < 600) return;
    this.setData({ folderCurrent: Number(e.detail.current) || 0 });
  },

  onFolderDotTap(e) {
    this.setData({ folderCurrent: Number(e.currentTarget.dataset.index) || 0 });
  },

  finishFolderEdit() {
    const that = this;
    this.setData({ folderEditing: false, editing: false }, function () {
      that.measureRects();
    });
    this.saveFolder();
  },

  // 长按文件夹面板空白处：进入编辑态（桌面同步进入，保持与 iPhone 一致）
  onFolderPanelLongPress() {
    // 长按图标已进入编辑，避免图标 longpress 冒泡到面板重复处理
    if (this.data.folderEditing) return;
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    // 记录进入编辑时刻，防止长按松手后的 tap 立刻退出编辑
    this._folderEditEnteredAt = Date.now();
    const that = this;
    this.setData({
      folderEditing: true,
      editing: true,
      homeHeight: this._calcHomeHeight(true)
    }, function () {
      that.measureRects();
    });
  },

  // 编辑态下点文件夹面板空白处：退出编辑但不关闭文件夹
  onFolderPanelTap() {
    // 刚由长按进入编辑时，忽略松手溯带的 tap
    if (Date.now() - (this._folderEditEnteredAt || 0) < 500) return;
    if (!this.data.folderEditing) return;
    this.finishFolderEdit();
  },

  _folderChildIndex(id) {
    const folder = this.data.folder;
    return folder ? indexOfId(folder.children || [], id) : -1;
  },

  onFolderItemTap(e) {
    // 拖拽/翻页松手溯带的 tap 不当成点击
    if (Date.now() - (this._folderDragEndAt || 0) < 400) return;
    this._handleFolderItemTap(e.currentTarget.dataset.id);
  },

  // 文件夹内图标的统一点击入口：编辑态打开设置面板，非编辑态跳转小程序。
  // 与桌面 _handleItemTap 共用 _lastTapId/_lastTapAt 去重，tap 与 touchend 兜底只生效一次。
  _handleFolderItemTap(id) {
    if (!id || this.data.dragging) return;
    // 与桌面一致：吞掉长按松手后微信补发的 tap，避免刚进编辑态就弹设置面板
    if (this._folderItemDidLongPress) return;
    const now = Date.now();
    if (this._lastTapId === id && now - (this._lastTapAt || 0) < 400) return;
    this._lastTapId = id;
    this._lastTapAt = now;
    // 设置是系统按钮：文件夹内点击同样打开主题设置
    if (id === 'settings') {
      this.openThemePanel();
      return;
    }
    const index = this._folderChildIndex(id);
    const item = this.data.folder && this.data.folder.children[index];
    if (!item) return;
    if (this.data.folderEditing) {
      this.openSetting(JSON.parse(JSON.stringify(item)));
      return;
    }
    this.launchApp(item);
  },

  // tap 被微小 touchmove 抑制时的兜底，与桌面 _handleTouchTapFallback 一致：
  // 延迟 120ms 让真实 tap 先走，再去重决定是否补一次跳转。
  _handleFolderTapFallback(id) {
    setTimeout(() => {
      if (this._lastTapId === id && Date.now() - (this._lastTapAt || 0) < 400) return;
      this._handleFolderItemTap(id);
    }, 120);
  },

  // ---------- 文件夹内图标拖拽：面板内让位排序 / 拖出面板外移到桌面 ----------
  // 文件夹内宫格槽位（当前页）：复用桌面左右/上下半边让位规则，几何来自 _folderItemRects
  _findFolderDropIndex(clientX, clientY, selfIndex) {
    const rects = this._folderItemRects || [];
    if (!rects.length) return -1;
    let nearest = -1;
    let minDist = Infinity;
    for (let i = 0; i < rects.length; i++) {
      if (i === selfIndex) continue;
      const r = rects[i];
      if (!r) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      const dist = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
      if (dist < minDist) { minDist = dist; nearest = i; }
    }
    if (nearest < 0) return rects.length;
    const r = rects[nearest];
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    // 同一行按左右半边；不同行按上下半边
    const after = Math.abs(clientY - cy) < (r.bottom - r.top) / 2 && clientX > cx
      ? true
      : (Math.abs(clientX - cx) < (r.right - r.left) / 2 && clientY > cy);
    let slot = nearest + (after ? 1 : 0);
    if (selfIndex >= 0 && slot > selfIndex) slot -= 1;
    const maxSlot = selfIndex >= 0 ? rects.length - 1 : rects.length;
    return Math.max(0, Math.min(slot, maxSlot));
  },

  onFolderItemTouchStart(e) {
    if (this.data.searchOpen) return;
    const id = e.currentTarget.dataset.id;
    const touch = e.touches[0];
    this._folderItemDidLongPress = false;
    this._folderDrag = {
      id: id,
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      moved: false
    };
    // 刷新文件夹面板/图标矩形，判定面板内外与让位槽位
    this.measureRects();
    this._folderPreviewBase = ((this.data.folderPages || [])[this.data.folderCurrent] || []).slice();
    this._folderPreview = null;
    this._folderPreviewSlot = -1;
    // 1 秒长按（文件夹内图标）
    const that = this;
    this._startLongPress(function () {
      that.onFolderItemLongPress({ currentTarget: { dataset: { id: id } } });
    });
  },

  onFolderItemTouchMove(e) {
    const s = this._folderDrag;
    if (!s || !this.data.folder) return;
    const touch = e.touches[0];
    this._folderLastPoint = { x: touch.clientX, y: touch.clientY };
    const dx = touch.clientX - s.x;
    const dy = touch.clientY - s.y;
    if (!s.moved) {
      const distance = Math.sqrt(dx * dx + dy * dy);

      // 水平滑动 = 文件夹翻页手势（编辑态下同样生效，除非本次已按住满 1 秒进入拖动）。
      // 与桌面一致：编辑态短按左右滑→翻文件夹页；按住满 1 秒后再拖→面板内排序/拖出面板；
      // 单纯点击保留原有语义（编辑态不跳转）。整段手势一旦判为滑动就不再落入拖拽分支。
      if (!this._folderItemDidLongPress && !s.swiped) {
        const horizontal = Math.abs(dx) >= 24 && Math.abs(dx) > Math.abs(dy) * 1.2;
        if (horizontal) {
          this._cancelLongPress();
          s.swiped = true;
          const count = this.data.folderPages.length;
          const page = this.data.folderCurrent + (dx < 0 ? 1 : -1);
          if (page >= 0 && page < count) {
            this._folderSwipedAt = Date.now();
            this.setData({ folderCurrent: page }, () => { this.measureRects(); });
          }
          return;
        }
        // 向上滑动：不响应（不进编辑、不拖动、不翻页）。
        // 仅在未长按时抑制；按满 1 秒进入拖拽后，向上移动图标仍照常可用。
        if (dy <= -24 && Math.abs(dy) > Math.abs(dx) * 1.2) {
          this._cancelLongPress();
          s.swiped = true;
          return;
        }
      }
      if (s.swiped) return;

      const minDistance = this._folderItemDidLongPress ? 3 : MOVE_TOLERANCE;
      const minTime = this._folderItemDidLongPress ? 0 : 160;
      if (distance < minDistance || Date.now() - s.time < minTime) return;

      s.moved = true;
      this._cancelLongPress();
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    }
    const globalIdx = this._folderChildIndex(s.id);
    const child = globalIdx >= 0 ? this.data.folder.children[globalIdx] : null;
    if (!child) return;
    // 面板内 → 让位排序；拖出面板外 → 面板淡出，露出桌面落点
    const inPanel = this._pointInRect(touch, this._folderPanelRect);
    const pageItems = this.data.folderPages[this.data.folderCurrent] || [];
    const selfPageIdx = globalIdx - this.data.folderCurrent * FOLDER_PAGE_SIZE;
    let previewFolder = null;
    if (inPanel && selfPageIdx >= 0) {
      const slot = this._findFolderDropIndex(touch.clientX, touch.clientY, selfPageIdx);
      if (slot !== this._folderPreviewSlot) {
        this._folderPreviewSlot = slot;
        const arr = this._folderPreviewBase.slice();
        const mi = indexOfId(arr, s.id);
        if (mi >= 0) {
          const moved = arr.splice(mi, 1)[0];
          arr.splice(Math.max(0, Math.min(slot, arr.length)), 0, moved);
          previewFolder = arr;
          this._folderPreview = arr;
        }
      } else {
        previewFolder = this._folderPreview;
      }
    } else {
      this._folderPreviewSlot = -1;
      this._folderPreview = null;
    }

    // 文件夹内拖动同样进入编辑态，桌面同步（与 iPhone 一致）；收起长按菜单
    const patch = {
      actionSheet: null,
      dragging: true,
      dragItem: child,
      dragX: touch.clientX,
      dragY: touch.clientY,
      editing: true,
      folderEditing: true,
      dropIndex: -1,
      hitIndex: -1,
      folderDragOut: !inPanel
    };
    if ((previewFolder || null) !== (this.data.previewFolder || null)) patch.previewFolder = previewFolder;
    this.setData(patch);
  },

  onFolderItemTouchEnd(e) {
    const s = this._folderDrag;
    this._folderDrag = null;
    const reset = {
      dragging: false,
      dragItem: null,
      previewFolder: null,
      folderDragOut: false,
      dropIndex: -1,
      hitIndex: -1,
      dockDrop: false,
      dockDropIndex: -1,
      edgeHint: false
    };
    const previewFinal = this._folderPreview;
    this._folderPreview = null;
    this._folderPreviewBase = null;
    this._folderPreviewSlot = -1;
    this._cancelLongPress();
    if (!s || !s.moved) {
      this.setData(reset);
      // 水平翻页手势不算点击；未长按、未滑动的轻点补一次兜底，
      // 保证微小 touchmove 抑制 catchtap 时仍能和桌面一样跳转小程序。
      if (s && s.swiped) {
        this._folderDragEndAt = Date.now();
      } else if (s && !this._folderItemDidLongPress) {
        this._handleFolderTapFallback(s.id);
      }
      return;
    }
    this._folderDragEndAt = Date.now();
    const touch = e && e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : null;
    const validTouch = touch && (touch.clientX !== 0 || touch.clientY !== 0) ? touch : null;
    const point = validTouch
      ? { x: validTouch.clientX, y: validTouch.clientY }
      : (this._folderLastPoint || null);
    const pointTouch = { clientX: point ? point.x : 0, clientY: point ? point.y : 0 };
    // 矩形未测到时按「面板内」处理，避免异步查询未完成就误判为拖出
    const inPanel = this._folderPanelRect
      ? this._pointInRect(pointTouch, this._folderPanelRect)
      : true;

    if (inPanel) {
      // 面板内松手：按预览顺序写回 children 当前页（只排序，不移出）
      if (previewFinal) {
        const f = this.data.folder;
        const base = (f && f.children || []).slice();
        const start = this.data.folderCurrent * FOLDER_PAGE_SIZE;
        if (start + previewFinal.length <= base.length) {
          for (let i = 0; i < previewFinal.length; i++) base[start + i] = previewFinal[i];
          f.children = base;
          this.setData(reset);
          this._applyFolder(f);
          this.setFolder(f, { editing: true, current: this.data.folderCurrent });
          if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
          return;
        }
      }
      this.setData(reset);
      return;
    }

    // 拖出面板外：才真正移到桌面
    this._moveFolderItemToDesktop(s.id, point, reset);
  },

  // 把文件夹内图标移到桌面：按松手位置插入当前桌面槽位；文件夹空了则清理
  _moveFolderItemToDesktop(id, point, reset) {
    const f = this.data.folder;
    if (!f) { this.setData(reset); return; }
    const idx = indexOfId(f.children || [], id);
    if (idx < 0) { this.setData(reset); return; }
    const moved = f.children.splice(idx, 1)[0];
    const state = this._folderStateWith(f);
    let pages = state.pages;
    let dock = state.dock;

    let insertAt = -1;
    if (point && this._rects && this._rects.length) {
      const judge = this._judgePoint(point.x, point.y);
      insertAt = this._findDropIndex(judge.x, judge.y, -1);
    }
    const dest = this._placeOnCurrentPage(pages, moved, insertAt);

    const emptied = !f.children.length;
    if (emptied) {
      pages = pages.map(function (page) {
        return page.filter(function (item) { return item.id !== f.id; });
      }).filter(function (page) { return page.length > 0; });
      if (!pages.length) pages = [[]];
      dock = dock.filter(function (it) { return it.id !== f.id; });
    }

    this.setData(reset);
    this._commit(pages, dock, { current: Math.min(dest, pages.length - 1) });
    if (emptied) {
      this.setFolder(null);
    } else {
      this.setFolder(f, { editing: true, current: this.data.folderCurrent });
    }
    if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
  },

  _removeFolderChild(id) {
    if (id === 'settings') return; // 系统按钮不可删除
    const child = this.data.folder && this.data.folder.children[this._folderChildIndex(id)];
    this.confirmDelete(child && child.name, () => {
      const f = this.data.folder;
      if (!f) return;
      const idx = indexOfId(f.children || [], id);
      if (idx < 0) return;
      f.children.splice(idx, 1);
      if (this._cleanupFolderIfEmpty(f)) return;
      this._applyFolder(f);
      this.syncDockAfterDelete(id);
      this.setFolder(f, { editing: true, current: this.data.folderCurrent });
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    });
  },

  removeFolderItem(e) {
    this._removeFolderChild(e.currentTarget.dataset.id);
  },

  onFolderItemLongPress(e) {
    const id = e.currentTarget.dataset.id;
    const folder = this.data.folder;
    if (!folder || this._folderChildIndex(id) < 0) return;
    // 已开始拖动则不弹菜单，避免与移出手势冲突
    if (this._folderDrag && this._folderDrag.moved) return;
    // 标记本次为长按：touchmove 用更宽松阈值，可直接接上拖动
    this._folderItemDidLongPress = true;

    if (!this.data.folderEditing) {
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
      this.setFolder(folder, { editing: true, current: this.data.folderCurrent });
      return;
    }

    this.setData({
      actionSheet: {
        id: id,
        items: ['移出到主屏幕', '删除该图标']
      }
    });
  },

  hideActionSheet() {
    this.setData({ actionSheet: null });
  },

  onActionSheetItem(e) {
    const index = Number(e.currentTarget.dataset.index);
    const sheet = this.data.actionSheet;
    if (!sheet) return;
    const id = sheet.id;
    this.setData({ actionSheet: null });

    const f = this.data.folder;
    if (!f) return;
    const idx = indexOfId(f.children || [], id);
    if (idx < 0) return;

    if (index === 0) {
      const moved = f.children.splice(idx, 1)[0];
      const state = this._folderStateWith(f);
      let pages = state.pages;
      let dock = state.dock;
      const dest = this._placeOnCurrentPage(pages, moved, -1);
      if (!f.children.length) {
        pages = pages.map(function (page) {
          return page.filter(function (item) { return item.id !== f.id; });
        }).filter(function (page) { return page.length > 0; });
        if (!pages.length) pages = [[]];
        dock = dock.filter(function (it) { return it.id !== f.id; });
        this._commit(pages, dock, { current: Math.min(dest, pages.length - 1) });
        this.setFolder(null);
      } else {
        this._commit(pages, dock, { current: dest });
        this.setFolder(f, { editing: false });
      }
    } else if (index === 1) {
      this._removeFolderChild(id);
    }
  },

  // ---------- 浮窗引导 ----------
  showExitGuide() {
    this.setData({ showGuide: true });
  },

  hideGuide() {
    this.setData({ showGuide: false });
  },

  noop() {}
});
