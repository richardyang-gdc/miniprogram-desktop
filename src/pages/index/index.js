const {
  HOME_PAGE_SIZE,
  chunk,
  flatten,
  defaultPages,
  loadPages,
  savePages,
  loadDock,
  saveDock,
  dockApps,
  loadRecent,
  touchRecent
} = require('../../utils/apps.js');

const MOVE_TOLERANCE = 8;
const MAX_DOCK = 4;
const EDGE_THRESHOLD = 48;
const PAGE_SWITCH_RATIO = 0.22;
const FOLDER_PAGE_SIZE = 9;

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

// 追加到最后一个有空位的桌面；满页则新建一页
function appendToPages(pages, item) {
  const next = clonePages(pages);
  if (!next.length) next.push([]);
  let last = next.length - 1;
  if (next[last].length >= HOME_PAGE_SIZE) {
    next.push([]);
    last += 1;
  }
  next[last].push(item);
  return { pages: next, page: last };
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
    items: [],
    currentPage: 0,
    visibleItems: [],
    dockIds: [],
    dockApps: [],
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
    folderFocus: false,
    folderEditing: false,
    showGuide: false,
    // 自定义底部操作菜单（文件夹内长按图标）：与弹层同款毛玻璃底色
    actionSheet: null,
    // 编辑态图标设置面板（mode: edit 修改已有 / new 新增）
    setting: null,
    settingMode: 'edit',
    settingStepsOpen: false,
    swatches: COLOR_SWATCHES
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

    const pages = loadPages();
    const items = flatten(pages);
    const dockIds = loadDock();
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
      dockApps: dockApps(items, dockIds),
      searchBottom: this._defaultSearchBottom,
      homeHeight: this._calcHomeHeight(false)
    });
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

  _calcHomeHeight(editing) {
    let windowHeight = 667;
    try {
      windowHeight = (wx.getSystemInfoSync().windowHeight || 667);
    } catch (e) {}
    // 底部留给 Dock、页码/搜索区（Dock 下移加高后预留相应增大）
    // 编辑态提示行已移除，两种状态底部布局一致，预留统一
    return Math.max(320, windowHeight - this._baseTopPx - 124);
  },

  // 布局变化后统一刷新：数据 + Dock + 矩形缓存
  applyLayout(pages, options) {
    savePages(pages);
    const items = flatten(pages);
    const opts = options || {};
    let current = typeof opts.current === 'number' ? opts.current : this.data.currentPage;
    if (!pages.length) pages = [[]];
    if (current < 0 || current >= pages.length) current = pages.length - 1;

    const that = this;
    this.setData({
      pages: pages,
      items: items,
      currentPage: current,
      visibleItems: buildVisible(items, this.data.keyword, this.data.dockIds),
      dockApps: dockApps(items, this.data.dockIds),
      homeHeight: this._calcHomeHeight(this.data.editing)
    }, function () {
      that.measureRects();
    });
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
  },

  onHomeTouchEnd(e) {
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

  // 滑动时短暂显示页码点，1 秒后恢复搜索图标
  _flashDots() {
    if (this._dotsTimer) clearTimeout(this._dotsTimer);
    this.setData({ dotsMode: true });
    this._dotsTimer = setTimeout(() => {
      this.setData({ dotsMode: false });
    }, 1000);
  },

  onUnload() {
    if (this._dotsTimer) clearTimeout(this._dotsTimer);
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
    const found = findInPages(this.data.pages, id);
    if (!found) return;
    const item = this.data.pages[found.page][found.index];

    this.confirmDelete(item.name, () => {
      const pages = clonePages(this.data.pages);
      const loc = findInPages(pages, id);
      if (!loc) return;
      pages[loc.page].splice(loc.index, 1);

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
  updateDock(ids) {
    const next = (ids || []).slice(0, MAX_DOCK);
    saveDock(next);
    this.setData({
      dockIds: next,
      dockApps: dockApps(this.data.items, next),
      visibleItems: buildVisible(this.data.items, this.data.keyword, next)
    });
  },

  syncDockAfterDelete(id) {
    const ids = this.data.dockIds;
    if (ids.indexOf(id) > -1) {
      this.updateDock(ids.filter(function (dockId) { return dockId !== id; }));
    }
  },

  toggleDock(e) {
    const id = e.currentTarget.dataset.id;
    const found = findInPages(this.data.pages, id);
    if (!found) return;
    const item = this.data.pages[found.page][found.index];
    if (item.type === 'folder') return;

    const ids = this.data.dockIds.slice();
    const pos = ids.indexOf(id);
    if (pos > -1) {
      ids.splice(pos, 1);
      this.updateDock(ids);
    } else if (ids.length >= MAX_DOCK) {
      return;
    } else {
      ids.push(id);
      this.updateDock(ids);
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
      lastSwitchAt: 0
    };
    this._dragTargetPage = this.data.currentPage;
    this._lastDragPoint = { x: touch.clientX, y: touch.clientY };
    this.measureRects();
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
      const minDistance = this._itemDidLongPress ? 3 : MOVE_TOLERANCE;
      const minTime = this._itemDidLongPress ? 0 : 160;
      if (distance < minDistance || Date.now() - start.time < minTime) return;
      start.moved = true;
      start.switchX = touch.clientX;
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    }
    // 保存最后一次有效落点：touchend/touchcancel 坐标异常时用它兜底
    this._lastDragPoint = { x: touch.clientX, y: touch.clientY };

    const now = Date.now();
    const pageCount = this.data.pages.length;
    const threshold = Math.max(48, this._windowWidth * PAGE_SWITCH_RATIO);
    let target = start.targetPage;
    const overDock = this._pointInRect(touch, this._dockRect);
    const dockIdx = overDock ? this._dockIndexAt(touch) : -1;

    // 按住不放时左右拖动切桌面；拖到 Dock 上方时只处理 Dock 落点，不切页
    if (!overDock && now - start.lastSwitchAt > 260) {
      if (touch.clientX >= this._windowWidth - EDGE_THRESHOLD) {
        target = pageCount; // 虚拟的“新桌面”
        start.lastSwitchAt = now;
        start.switchX = touch.clientX;
      } else if (touch.clientX - start.switchX > threshold) {
        target = Math.min(target + 1, pageCount);
        start.lastSwitchAt = now;
        start.switchX = touch.clientX;
      } else if (start.switchX - touch.clientX > threshold) {
        target = Math.max(target - 1, 0);
        start.lastSwitchAt = now;
        start.switchX = touch.clientX;
      }
    }
    start.targetPage = target;
    this._dragTargetPage = target;

    const shownPage = Math.min(target, pageCount - 1);
    const pageChanged = !overDock && shownPage !== this.data.currentPage;
    const dragItem = start.source === 'dock'
      ? (this.data.dockApps[start.dockIndex] || null)
      : ((this.data.pages[start.page] || [])[start.index] || null);
    const patch = {
      dragging: true,
      // 仿 iPhone：一旦拖动就进入抖动编辑态，桌面与文件夹同步
      editing: true,
      folderEditing: true,
      dragIndex: start.source === 'grid' ? start.index : -1,
      dragItem: dragItem,
      dragX: touch.clientX,
      dragY: touch.clientY,
      dropIndex: (!overDock && !pageChanged)
        ? this._findDropIndex(touch.clientX, touch.clientY, start.source === 'grid' ? start.index : -1)
        : -1,
      hitIndex: (!overDock && !pageChanged)
        ? this._findHitIndex(touch.clientX, touch.clientY, start.source === 'grid' ? start.index : -1)
        : -1,
      dockDrop: overDock,
      dockDropIndex: dockIdx,
      edgeHint: !overDock && target >= pageCount,
      homeHeight: this._calcHomeHeight(true)
    };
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
  // 用最近的图标格子判断，空白区域也会落到最近槽位，和 iPhone 的自动排列一致。
  _findDropIndex(clientX, clientY, selfIndex) {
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
      const dist = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
      if (dist < minDist) {
        minDist = dist;
        nearest = i;
      }
    }
    if (nearest < 0) return rects.length;

    const r = rects[nearest];
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const halfW = Math.max(12, (r.right - r.left) / 3);
    let after = false;
    if (clientX > cx + halfW) after = true;
    else if (clientX < cx - halfW) after = false;
    else after = clientY > cy;

    let slot = nearest + (after ? 1 : 0);
    // 被拖动的图标本身占位：插入槽位越过自己时要抵消一位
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
      lastSwitchAt: 0
    };
    this._dragTargetPage = this.data.currentPage;
  },

  onDockTouchMove(e) {
    this.onItemTouchMove(e);
  },

  onDockTouchEnd(e) {
    this.onItemTouchEnd(e);
  },

  // 同页松手结算：重新取当前页图标矩形后判定落点，避免 rects 过期导致合并失效。
  // 命中另一个图标 → 合并（目标为文件夹则加入；两个普通图标则新建文件夹并命名）；
  // 落在空白 → 按插入槽位自由排序。全程用对象引用，不受 splice 索引变化影响。
  _finishSamePage(start, point, pages, reset, fromPage, fromIndex, ids) {
    const finalize = (rects) => {
      const page = pages[fromPage] || [];
      const moved = page[fromIndex];
      if (!moved || !page[fromIndex]) {
        this.setData(reset);
        return;
      }

      const hit = this._findDropTarget(point.x, point.y, start.id, ids, rects);
      const hitItem = hit >= 0 && hit !== fromIndex ? page[hit] : null;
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
            name: '文件夹',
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
      } else if (this.data.dropIndex >= 0) {
        // 空白区域：自由排序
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
      dropIndex: -1,
      hitIndex: -1,
      dockDrop: false,
      dockDropIndex: -1,
      edgeHint: false,
      homeHeight: this._calcHomeHeight(this.data.editing)
    };
    if (!start || !start.moved) {
      this.setData(reset);
      if (start && !this._itemDidLongPress) this._handleTouchTapFallback(start.id);
      return;
    }

    const pages = clonePages(this.data.pages);
    const dockIds = this.data.dockIds.slice();

    // ---------- 落在底部 Dock ----------
    if (overDock) {
      const dockIndex = this._dockIndexAt(pointTouch);
      const draggedLoc = findInPages(pages, start.id);
      const dragged = start.source === 'dock'
        ? this.data.dockApps[start.dockIndex]
        : (draggedLoc ? pages[draggedLoc.page][draggedLoc.index] : null);
      if (!dragged) {
        this.setData(reset);
        return;
      }

      // 拖到 Dock 内另一个图标上：组合成文件夹
      const fromDockIndex = start.source === 'dock' ? start.dockIndex : -1;
      if (dockIndex >= 0 && dockIndex !== fromDockIndex) {
        const targetDock = this.data.dockApps[dockIndex];
        if (targetDock && targetDock.id !== dragged.id &&
          targetDock.type !== 'folder' && dragged.type !== 'folder') {
          const children = [];
          [dragged, targetDock].forEach(function (it) {
            const loc = findInPages(pages, it.id);
            if (loc) children.push(JSON.parse(JSON.stringify(pages[loc.page][loc.index])));
          });
          if (children.length === 2) {
            removeFromPages(pages, dragged.id);
            removeFromPages(pages, targetDock.id);
            for (let p = pages.length - 1; p > 0; p--) {
              if (!pages[p].length) pages.splice(p, 1);
            }
            const folder = {
              type: 'folder',
              id: 'folder_' + Date.now(),
              name: '文件夹',
              children: children
            };
            const added = appendToPages(pages, JSON.parse(JSON.stringify(folder)));
            const nextIds = dockIds.filter(function (id) {
              return id !== dragged.id && id !== targetDock.id;
            });
            nextIds.splice(Math.min(dockIndex, nextIds.length), 0, folder.id);
            this.setData(reset);
            this.applyLayout(added.pages, { current: added.page });
            this.updateDock(nextIds);
            this.setFolder(JSON.parse(JSON.stringify(folder)), { focus: true });
            if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
            return;
          }
        }
      }

      // Dock 内空位：仅调整顺序，不改成员
      if (start.source === 'dock') {
        this.setData(reset);
        return;
      }

      // 桌面图标拖入 Dock 空位：加入常用（保留桌面图标，等同原星标）
      if (dockIds.indexOf(start.id) === -1 && dockIds.length < MAX_DOCK) {
        dockIds.push(start.id);
        this.updateDock(dockIds);
      }
      this.setData(reset);
      return;
    }

    // ---------- 从 Dock 拖回桌面 ----------
    if (start.source === 'dock') {
      const item = this.data.dockApps[start.dockIndex];
      if (!item) {
        this.setData(reset);
        return;
      }
      const destPage = Math.min(this.data.currentPage, pages.length - 1);
      const targetPageItems = pages[destPage] || [];
      let dest = this.data.dropIndex;
      if (dest < 0 || dest > targetPageItems.length) dest = targetPageItems.length;
      targetPageItems.splice(dest, 0, JSON.parse(JSON.stringify(item)));
      this.setData(reset);
      this.applyLayout(pages, { current: destPage });
      this.updateDock(dockIds.filter(function (id) { return id !== item.id; }));
      return;
    }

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
    const id = e.currentTarget.dataset.id;
    this._handleItemTap(id);
  },

  // 统一点击入口：编辑态打开设置面板，非编辑态打开文件夹 / 跳转小程序。
  // touchend 兜底与 tap 可能同时到达，用时间戳 + id 去重，只处理一次。
  _handleItemTap(id) {
    if (!id || this.data.dragging) return;
    const now = Date.now();
    if (this._lastTapId === id && now - (this._lastTapAt || 0) < 400) return;
    this._lastTapId = id;
    this._lastTapAt = now;

    const found = findInPages(this.data.pages, id);
    if (!found) return;
    const item = this.data.pages[found.page][found.index];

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
    this.setData({ setting: setting, settingMode: 'edit', settingStepsOpen: false });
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
      settingStepsOpen: false
    });
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  },

  closeSetting() {
    this.setData({ setting: null, settingStepsOpen: false });
  },

  onSettingInput(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value || '';
    if (!this.data.setting || !field) return;
    const patch = {};
    // 简称不再逐字截断：拼音输入法需要先打出多个字母再选字，
    // 若限制 1 个字符会导致无法输入中文。失焦时再取第一个字。
    patch['setting.' + field] = value;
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
      this.setData({ setting: null, settingStepsOpen: false });
      this.applyLayout(pages, { current: target });
      return;
    }

    const loc = findInPages(pages, s.id);
    if (!loc) {
      this.closeSetting();
      return;
    }
    const updated = Object.assign({}, pages[loc.page][loc.index], {
      name: name,
      link: link,
      appid: appid,
      icon: s.icon || '',
      glyph: (s.glyph || '').charAt(0) || '应',
      from: s.from,
      to: s.to,
      // 填入短链或真实 AppID 后才允许跳转；占位示例仍保持 demo
      demo: canLaunch ? false : pages[loc.page][loc.index].demo
    });
    pages[loc.page][loc.index] = updated;
    this.setData({ setting: null, settingStepsOpen: false });
    this.applyLayout(pages);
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
        touchRecent(item.id);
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
    this.applyLayout(this._folderItemsWith(folder));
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

  onFolderSwiperChange(e) {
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
    if (this.data.folderEditing) return;
    const id = e.currentTarget.dataset.id;
    const index = this._folderChildIndex(id);
    const item = this.data.folder && this.data.folder.children[index];
    if (item) this.launchApp(item);
  },

  _removeFolderChild(id) {
    const child = this.data.folder && this.data.folder.children[this._folderChildIndex(id)];
    this.confirmDelete(child && child.name, () => {
      const f = this.data.folder;
      if (!f) return;
      const idx = indexOfId(f.children || [], id);
      if (idx < 0) return;
      f.children.splice(idx, 1);
      if (this._cleanupFolderIfEmpty(f)) return;
      this.applyLayout(this._folderItemsWith(f));
      this.syncDockAfterDelete(id);
      this.setFolder(f, { editing: true, current: this.data.folderCurrent });
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    });
  },

  removeFolderItem(e) {
    this._removeFolderChild(e.currentTarget.dataset.id);
  },

  onFolderItemLongPress(e) {
    const that = this;
    const id = e.currentTarget.dataset.id;
    const folder = this.data.folder;
    if (!folder || this._folderChildIndex(id) < 0) return;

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
      if (!f.children.length) {
        let cleaned = this.data.pages.map(function (page) {
          return page.filter(function (item) { return item.id !== f.id; });
        }).filter(function (page) { return page.length > 0; });
        if (!cleaned.length) cleaned = [[]];
        const result = appendToPages(cleaned, moved);
        this.applyLayout(result.pages, { current: result.page });
        this.syncDockAfterDelete(f.id);
        this.setFolder(null);
      } else {
        const result = appendToPages(this._folderItemsWith(f), moved);
        this.applyLayout(result.pages, { current: result.page });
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
