const {
  HOME_PAGE_SIZE,
  chunk,
  flatten,
  detachItem,
  loadRecent
} = require('../../utils/apps.js');
const linkName = require('../../utils/link-name.js');
const linkDetect = require('../../utils/link-detect.js');
const idUtil = require('../../utils/id.js');

const storage = require('../../services/storage.js');
const features = require('../../registry/features.js');
const themeFeature = require('../../features/theme.js');
const payFeature = require('../../features/pay.js');
const adminModule = require('../../modules/admin/index.js');
const iconAction = require('../../services/icon-action.js');
const names = require('../../services/names.js');
const appItem = require('../../model/app-item.js');
const itemKinds = require('../../registry/item-kinds.js');
const systemFeatures = require('../../registry/system-features.js');
// @deprecated 阶段三 3.2.2：几何判定抽离到 geometry.js，下方五个方法为薄封装（签名见基线快照.md）
const geometry = require('../../services/geometry.js');
// @deprecated 阶段三 3.2.3：拖拽编排抽离到 drag.js，下方 touch 入口均为薄封装
const drag = require('../../services/drag.js');
const gesture = require('../../services/gesture.js');
const pageModel = require('../../model/page.js');

const MAX_DOCK = 4;
// 切桌面只认屏幕左右边缘的窄条；不再用相对位移判定，避免操作边缘图标就误切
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
  { name: '丁香', from: '#C2B9DD', to: '#9387B9' }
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

// v4：pages 是 [{ id, name, items }]，页内图标统一用 pageModel.itemsOf 取
function findInPages(pages, id) {
  for (let p = 0; p < pages.length; p++) {
    const idx = indexOfId(pageModel.itemsOf(pages[p]), id);
    if (idx > -1) return { page: p, index: idx };
  }
  return null;
}

// 浅拷贝：页对象保留 id/name，items 换新数组，避免改动直接落在 this.data 上
function clonePages(pages) {
  return (pages || []).map(function (page) {
    return { id: page.id, name: page.name, items: pageModel.itemsOf(page).slice() };
  });
}

function removeFromPages(pages, id) {
  for (let p = 0; p < pages.length; p++) {
    const items = pageModel.itemsOf(pages[p]);
    const idx = indexOfId(items, id);
    if (idx > -1) {
      items.splice(idx, 1);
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
    (pageModel.itemsOf(page)).forEach(function (item, i) {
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
    actionWidth: 87,
    actionLeft: 14,
    homeHeight: 520,
    keyword: '',
    // v4：页对象数组，onLoad 会立刻用 storage 里的真实数据覆盖
    pages: [],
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
    // 桌面图标悬停在程序坞某格上方时的替换目标（仅桌面来源；-1 表示无目标）
    dockReplaceIndex: -1,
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
    // 扩展字段（文章链接）帮助展开态：存当前展开的 field key
    settingHelpKey: '',
    // 新增图标的可选类型（由 item-kinds 注册表 creatable 元数据驱动）
    newKind: '',
    kindRows: [],
    swatches: COLOR_SWATCHES,
    // 外观主题：dark 深色 / light 浅色
    theme: 'dark',
    // 程序坞是否显示应用名称（默认不显示，存 state.settings.dockShowName）
    dockShowName: false,
    themePanel: false,
    // 会员状态（读本机 VIP 标记，零网络）：'vip' | 'none'
    memberState: 'none',
    // 联机版已解锁功能名列表（多 scope，第 10 项）
    unlockedScopes: [],
    // 单机版状态（运行时按 runtime.mode 决定，联机版恒 false/空）
    standalone: false,
    localUid: '',
    trialDaysLeft: 0,
    inTrial: false,
    standaloneUnlocked: [],
    // 激活窗口（暗号载体）：暗号1 复制 uid / 暗号2 进系统管理（单机隐藏）/ 其它当激活码验签
    activationPanel: false,
    activationInput: '',
    // 导出/分享：点「分享」后复用通用底部滑出面板，默认 wedeskbackup-YYMMDDhhmmss
    // 两个导出方式默认都勾选（分享保持原有行为、收藏为新增能力）；至少选一项确认才可用
    exportPanel: false,
    exportName: '',
    exportShareChat: true,
    exportSaveFavorite: true,
    exportTargetsValid: true,
    // 导入模式：滑出面板，顶部说明「导入前会自动备份」
    importPanel: false,
    // 通用确认面板：重置 / 恢复二次确认 / 图标删除 / 未解锁提示 共用一个实例，按 confirmKind 分发
    confirmPanel: false,
    confirmKind: '',
    confirmTitle: '',
    confirmContent: '',
    confirmOkText: '确认',
    confirmCancelText: '取消',
    confirmShowConfirm: true,
    confirmShowCancel: true,
    confirmDanger: false,
    // 恢复备份列表：复用通用底部滑出面板
    restorePanel: false,
    restoreItems: [],
    restorePickIndex: -1,
    // 内置功能操作入口（由 Feature actions 驱动，onLoad 时填充）
    featureActions: [],
    // 主题选项行（由 Feature settingsRows 驱动，type=choice 且 group=theme）
    themeRows: [],
    // 图标编辑面板的 kind 元数据扩展字段（当前内置类型无 custom 字段，不渲染）
    settingFields: []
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
    this._windowHeight = windowHeight;
    // 搜索框未弹出键盘时的默认位置：Dock 上方，避免掉到屏幕最底部
    this._defaultSearchBottom = Math.round(Math.max(150, windowHeight * 0.26));

    // 读取右上角微信胶囊按钮的精确位置/高度，左上角按钮按它对齐。
    // 胶囊 top/height 随机型而变，硬编码 rpx 无法在所有设备上一致。
    let actionTop = statusBarHeight + 8;
    let actionSize = 32;
    let actionWidth = 87;
    try {
      const menu = wx.getMenuButtonBoundingClientRect
        ? wx.getMenuButtonBoundingClientRect() : null;
      if (menu && menu.height > 0) {
        actionTop = menu.top;              // 与胶囊同一水平线
        actionSize = menu.height;          // 高度与系统胶囊完全一致
        actionWidth = menu.width || 87;    // 宽度与系统胶囊完全一致
      }
    } catch (e) {}
    // 水平方向：左边距 ≈ 胶囊右边距，形成左右对称
    const actionLeft = Math.max(8, Math.round(windowWidth * 0.037));

    // 统一走 storage：优先 home_state_v3，缺失/损坏才回退旧 key 并迁移
    const state = storage.loadState();
    this._state = state;
    features.callHook('onStateLoad', state);
    const pages = pageModel.normalize(state.pages);
    const dockItems = state.dock;
    const dockIds = dockItems.map(function (it) { return it.id; });
    const items = flatten(pages).concat(dockItems);
    this.setData({
      statusBarHeight: statusBarHeight,
      actionTop: actionTop,
      actionSize: actionSize,
      actionWidth: actionWidth,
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
      dockShowName: !!state.settings.dockShowName,
      featureActions: features.getActions().map(function (a) {
        return { id: a.id, title: a.title };
      }),
      themeRows: features.getSettingsRows().filter(function (r) {
        return r.type === 'choice' && r.group === 'theme';
      }).map(function (r) {
        return { value: r.value, label: r.label, swatchClass: r.swatchClass };
      }),
      kindRows: itemKinds.all().filter(function (k) { return k.creatable; }).map(function (k) {
        return { id: k.id, label: k.label };
      })
    });
    this._applyThemeBg(this.data.theme);
    // 单机版：零云调用，直接刷新本机状态（本机编号 / 试用天数 / 已解锁功能）
    if (payFeature && payFeature.pay && payFeature.pay.isStandalone && payFeature.pay.isStandalone()) {
      payFeature.refreshMemberState(this);
      return;
    }
    // 联机版冷启动静默同步云端：首屏先用本机缓存快速渲染，云端目录/开关有变化再无感重建。
    // 点微信右上角「…→重新进入」会重走 onLoad，因此重新进入即从云端读。
    this._syncCloudState();
  },

  // 一次云调用同时校正闸门开关 + 上架目录（云端权威）。
  // 云端不可达/失败：不改本机任何值，保持出厂基线（fail-safe，不误锁、不误开）。
  // 目录变化才重建渲染；正在拖拽时跳过重建以免打断交互（缓存已更新，下次进入生效）。
  _syncCloudState() {
    const that = this;
    if (!payFeature || !payFeature.pay || typeof payFeature.pay.refreshFromCloud !== 'function') return;
    // 单机版零云调用：refreshFromCloud 内部也会短路，这里提前 return 不触发任何 wx.cloud
    if (payFeature.pay.isStandalone && payFeature.pay.isStandalone()) return;
    payFeature.pay.refreshFromCloud(payFeature.SCOPE).then(function (res) {
      if (!res || !res.ok) return;
      // VIP 标记已在 refreshFromCloud 里按云端结果校正，刷新设置面板显示（本机标记，零网络）
      payFeature.refreshMemberState(that);
      const catalog = res.catalog;
      if (Array.isArray(catalog) && !storage.catalogCacheEquals(catalog)) {
        storage.saveCatalogCache(catalog);
        if (that.data.dragging) return;
        that.reloadFromStorage();
      }
    }).catch(function () {});
  },

  onReady() {
    this.measureRects();
  },

  onShow() {
    // 从其他小程序返回：本次跳转已结束，解除跳转闸门
    this._endJump();
    // 从其他小程序返回时刷新列表（最近使用顺序可能已变化）
    this.refreshVisible();
  },

  // ---------- 跳转闸门：同一时刻只允许发起一次外跳 ----------
  // 快速连点两个图标时，第二次 navigateToMiniProgram 会被微信拒绝，返回的
  // errMsg 既不是 cancel 也不是 TAP gesture，于是落到 launcher 的「打开失败」弹窗。
  // 这里在真实发起跳转时置位，跳转失败（fail）或回到本页（onShow）时解除，
  // 让第二次点击在页面层就被丢弃：不发请求、不弹窗、不响应。
  // 3 秒兜底防死锁：极端情况下 success/fail/onShow 都没回调，也不会永久点不动。
  _isJumping() {
    if (!this._jumpAt) return false;
    if (Date.now() - this._jumpAt > 3000) {
      this._jumpAt = 0;
      return false;
    }
    return true;
  },

  _beginJump() {
    this._jumpAt = Date.now();
  },

  _endJump() {
    this._jumpAt = 0;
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
    // windowHeight 首次读取后缓存：拖拽 touchmove 每帧都会调用本函数，
    // 每次同步调 wx.getSystemInfoSync() 会明显拖慢拖拽与 swiper 动画。
    let windowHeight = this._windowHeight;
    if (!windowHeight) {
      windowHeight = 667;
      try {
        windowHeight = (wx.getSystemInfoSync().windowHeight || 667);
      } catch (e) {}
      this._windowHeight = windowHeight;
    }
    // 底部留给 Dock、页码/搜索区（Dock 下移加高后预留相应增大）
    // 编辑态提示行已移除，两种状态底部布局一致，预留统一
    return Math.max(320, windowHeight - this._baseTopPx - 124);
  },

  // 布局变化后统一刷新：桌面 + Dock 一起落盘，避免两者引用同一图标造成重复。
  _commit(pages, dockItems, options) {
    // v4：页是对象，空布局兜底也要带 id 与默认名；normalize 只补缺失字段，不动已有 id/name
    const nextPages = pages && pages.length
      ? pageModel.normalize(pages)
      : [pageModel.create([], { name: pageModel.defaultName(0) })];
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
    this._commit(this.data.pages || [pageModel.create([], { name: pageModel.defaultName(0) })], items || [], options);
  },

  // 新建一页：id 自动生成，默认名按「插入位置」取「桌面N」，重名自动加后缀
  _newPage(items, position) {
    const list = Array.isArray(items) ? items : [];
    const at = typeof position === 'number' && position >= 0 ? position : this.data.pages.length;
    return pageModel.create(list, { name: this._uniquePageName(pageModel.defaultName(at)) });
  },

  // 桌面名称唯一（空名不参与校验，允许多页留空）；excludeId 用于改名时排除自身
  _pageNameExists(name, excludeId) {
    return names.pageNameExists(name, excludeId, this.data.pages);
  },

  _uniquePageName(base, excludeId) {
    const root = (base || '').trim() || pageModel.defaultName(0);
    let name = root;
    let i = 2;
    while (this._pageNameExists(name, excludeId)) {
      name = root + ' ' + i;
      i += 1;
    }
    return name;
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

  // 桌面图标拖到程序坞某格：替换该格，原程序坞图标追加回当前桌面。
  // 设置图标按出厂策略固定在程序坞原位，不能作为替换目标。
  _replaceDockItem(item, dockIndex) {
    if (!item || !item.id) return false;
    const dock = (this.data.dockApps || []).slice();
    const at = Number(dockIndex);
    if (!(at >= 0) || at >= dock.length) return false;
    const outgoing = dock[at];
    if (!outgoing || outgoing.id === 'settings') return false;
    if ((this.data.dockIds || []).indexOf(item.id) > -1) return false;
    const pages = clonePages(this.data.pages);
    const currentRef = pages[this.data.currentPage];
    const moved = detachItem(pages, item.id);
    if (!moved) return false;
    dock.splice(at, 1, moved);
    // 摘除图标可能清空并移除当前页，页码要跟着回退而不是越界
    let dest = pages.indexOf(currentRef);
    if (dest < 0) dest = Math.max(0, this.data.currentPage - 1);
    if (dest < 0 || dest >= pages.length) dest = pages.length - 1;
    if (!pages[dest]) pages[dest] = this._newPage([]);
    const items = pageModel.itemsOf(pages[dest]);
    if (items.length >= HOME_PAGE_SIZE) {
      pages.splice(dest + 1, 0, this._newPage([outgoing], dest + 1));
      dest += 1;
    } else {
      items.push(outgoing);
    }
    this._commit(pages, dock, { current: dest });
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
    if (!pages[dest]) pages[dest] = this._newPage([]);
    const items = pageModel.itemsOf(pages[dest]);
    if (items.length >= HOME_PAGE_SIZE) {
      pages.splice(dest + 1, 0, this._newPage([moved], dest + 1));
      dest += 1;
    } else {
      const at = Math.max(0, Math.min(typeof insertAt === 'number' ? insertAt : items.length, items.length));
      items.splice(at, 0, moved);
    }
    this._commit(pages, dock, { current: dest });
    return true;
  },

  // 名称是用户识别图标的唯一标识：全桌面 + 文件夹（递归） + Dock 不允许重复
  // 阶段二收口到 services/names.js，页面只保留薄封装
  _nameExists(name, excludeId) {
    return names.exists(name, excludeId, this.data.pages, this.data.dockApps);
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
  // insertAt < 0（含 -1）或非数字 = 追加到末尾；只有 >=0 才是明确插入槽位。
  // ★原实现把 -1 当数字 clamp 到 0，导致"移到末尾"实际插到了最前面。
  _placeOnCurrentPage(pages, item, insertAt) {
    let dest = this.data.currentPage;
    if (dest < 0 || dest >= pages.length) dest = pages.length - 1;
    if (!pages[dest]) pages[dest] = this._newPage([]);
    const items = pageModel.itemsOf(pages[dest]);
    if (items.length >= HOME_PAGE_SIZE) {
      pages.splice(dest + 1, 0, this._newPage([item], dest + 1));
      return dest + 1;
    }
    const hasSlot = typeof insertAt === 'number' && insertAt >= 0;
    const at = hasSlot ? Math.min(insertAt, items.length) : items.length;
    items.splice(at, 0, item);
    return dest;
  },

  // 新建图标落位：当前桌面未满直接追加到当前桌面；当前桌面已满则从桌面1往后找
  // 第一个有空位的桌面放进去；所有桌面都满才在末尾新建一页。返回落点页索引。
  _placeNewItem(pages, item, currentIndex) {
    if (!pages.length) pages.push(this._newPage([]));
    let current = typeof currentIndex === 'number' ? currentIndex : 0;
    if (current < 0 || current >= pages.length) current = pages.length - 1;
    const currentItems = pageModel.itemsOf(pages[current]);
    if (currentItems.length < HOME_PAGE_SIZE) {
      currentItems.push(item);
      return current;
    }
    for (let i = 0; i < pages.length; i++) {
      const items = pageModel.itemsOf(pages[i]);
      if (items.length < HOME_PAGE_SIZE) {
        items.push(item);
        return i;
      }
    }
    pages.push(this._newPage([item], pages.length));
    return pages.length - 1;
  },

  // 把图标放到 fromIndex 之后第一个没满（<HOME_PAGE_SIZE）的桌面末尾，返回落点页；都满了返回 -1。
  // 用于「当前桌面已满、但不能新建桌面」的场景（文件夹图标拖出、跨桌面拖入）。
  // 只往后找：用户要的是「自动放到后面的空闲桌面」，不回头塞前面的页。
  _placeOnFreePage(pages, item, fromIndex) {
    for (let i = fromIndex + 1; i < pages.length; i++) {
      const items = pageModel.itemsOf(pages[i]);
      if (items.length < HOME_PAGE_SIZE) {
        items.push(item);
        return i;
      }
    }
    return -1;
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
    // 触摸起点在图标上时，touchstart 会从 item 冒泡到 grid（item 已改为 bindtouchstart）。
    // 拖拽/长按已由 gesture/drag 接管，这里不能再启动「空白长按」，
    // 否则会把 item 刚启动的长按定时器取消，并改走 onGridLongPress。
    if (this._touchStart) return;
    // 空白处开启新触摸周期：编辑态也要清，否则上一次点图标留下的
    // _tapHandledInTouch 会让 onGridTap 被拦掉，表现为「点空白退不出编辑」。
    gesture.resetGestureGuard(this);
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

  // 桌面空白处滑动：swiper 原生翻页手势，JS 侧这里只负责把本次触摸标记为"已滑动"，
  // 使随后溯带的长按不再进入编辑态；不影响 swiper 自身的翻页（bindtouchmove 不拦截）。
  onHomeTouchMove(e) {
    return gesture.onHomeTouchMove(this, e);
  },

  onSearchTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    // 搜索页 grid 的原生 longpress 不走 _startLongPress，这里显式开启新触摸周期
    gesture.resetGestureGuard(this);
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

  // 文章图标的纯 tap 分支专用：只做长按启停与标记清零，
  // 不注册 touchmove/兜底 setTimeout，保证 wx.openOfficialAccountArticle 拿到点击态。
  // 桌面/Dock/文件夹三处共用；长按仍可进编辑态，松手补发的 tap 由 _itemDidLongPress 吞掉。
  onLinkTouchStart(e) {
    this._itemDidLongPress = false;
    // 图标上的 touchstart 会冒泡到 grid（item 已改为 bindtouchstart）：
    // 用一个最小标记占位，阻止 onHomeTouchStart 把空白长按接过去、取消这里的定时器。
    this._touchStart = { source: 'link', id: e && e.currentTarget ? e.currentTarget.dataset.id : null };
    // 文章图标没有 touchmove 监听，补一份起点让冒泡的 onHomeTouchMove 也能翻页。
    const t = e.touches && e.touches[0];
    if (t) this._homeSwipe = { x: t.clientX, y: t.clientY, time: Date.now() };
    const that = this;
    this._startLongPress(function () { that.onItemLongPress(); });
  },
  onLinkTouchEnd() {
    this._touchStart = null;
    this._cancelLongPress();
  },
  // 文件夹内的纯 tap 分支：长按走文件夹专属入口，设置 _folderItemDidLongPress，
  // 避免松手补发的 tap 误弹设置面板（与原有 _handleFolderItemTap 守卫配套）。
  onFolderLinkTouchStart(e) {
    this._folderItemDidLongPress = false;
    const id = e.currentTarget.dataset.id;
    const that = this;
    this._startLongPress(function () {
      that.onFolderItemLongPress({ currentTarget: { dataset: { id: id } } });
    });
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
    // 新的触摸周期：清除上一次的"已滑动"标记，保证专门的长按仍可进入编辑态
    gesture.resetGestureGuard(this);
    this._longPressTimer = setTimeout(() => {
      this._longPressTimer = null;
      // 手势滑动后的长按不进入编辑态（只有专门的长按才进入）
      if (gesture.isGestureSwiped(this)) return;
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
    // 原生 bindlongpress / 定时器溯带的长按：滑动手势后不再进编辑态
    if (gesture.isGestureSwiped(this)) return;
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

  // 轻触空白处退出编辑；图标上的 tap 已由 onItemTap 处理，会冒泡到这里
  onGridTap() {
    if (this._tapHandledInTouch) return;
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
    // 翻页由 swiper 原生手势单一驱动：跟手滑动、松手后吸附到目标页。
    // 这里把原生视图的最终页码同步回 currentPage，指示点与桌面共用同一数据源。
    // 拖拽图标切页时视图完全由 drag.js 里 touchmove 的 currentPage 驱动（所见即所得），
    // 此时忽略原生 change 的动画中间值，避免把已切过去的页拉回原页。
    if (this.data.dragging) return;
    // 拖拽切页由 drag.js 程序化改 currentPage（200ms 动画）。touchend 后动画可能尚未结束，
    // 原生 change 的延迟/中间值若回写会把已切过去的页拉回或造成抖动，动画窗口内一律忽略。
    if (Date.now() - (this._programmaticPageAt || 0) < 350) return;
    const current = Number(e && e.detail && e.detail.current) || 0;
    if (current === this.data.currentPage) return;
    const that = this;
    this.setData({ currentPage: current }, function () {
      that.measureRects();
      that._flashDots();
    });
  },

  // 桌面名称：失焦即保存。空名允许（显示为空）；重名自动加后缀，与图标改名口径一致
  onPageNameBlur(e) {
    const index = Number(e.currentTarget.dataset.index);
    const raw = e && e.detail && typeof e.detail.value === 'string' ? e.detail.value : '';
    const value = raw.trim();
    const pages = clonePages(this.data.pages);
    if (!pages[index]) return;
    if (value === (pages[index].name || '')) return;   // 没改动就不落盘
    pages[index].name = value ? this._uniquePageName(value, pages[index].id) : '';
    this.applyLayout(pages, { current: this.data.currentPage });
  },

  onPageDotTap(e) {
    const that = this;
    this.setData({ currentPage: Number(e.currentTarget.dataset.index) || 0 }, function () {
      that.measureRects();
      that._flashDots();
    });
  },

  // 重置入口：填通用确认面板参数（原系统 wx.showModal 正文居中，无法满足左对齐）
  resetLayout() {
    const action = features.getAction('backup', 'resetOpen');
    if (action && typeof action.run === 'function') action.run(this);
  },

  // 通用确认面板：确认 / 取消统一接线到 backup feature 的 hidden action，按 confirmKind 分发
  onConfirmOk() {
    const action = features.getAction('backup', 'confirmOk');
    if (action && typeof action.run === 'function') action.run(this);
  },
  onConfirmCancel() {
    const action = features.getAction('backup', 'confirmCancel');
    if (action && typeof action.run === 'function') action.run(this);
  },

  // 恢复备份列表：页面把选中 index 交给 hidden action，二次确认仍在 feature 内
  onRestorePick(e) {
    const index = Number(e && e.currentTarget && e.currentTarget.dataset.index);
    this.setData({ restorePickIndex: isNaN(index) ? -1 : index }, () => {
      const action = features.getAction('backup', 'restorePick');
      if (action && typeof action.run === 'function') action.run(this);
    });
  },
  onRestoreCancel() {
    const action = features.getAction('backup', 'restoreCancel');
    if (action && typeof action.run === 'function') action.run(this);
  },

  // 图标删除确认：填通用确认面板参数，确认回调暂存页面，由 confirmOk 按 kind 触发
  confirmDelete(name, onConfirm) {
    const label = name || '该图标';
    this._confirmHandler = onConfirm;
    this.setData({
      confirmPanel: true,
      confirmKind: 'delete',
      confirmTitle: '删除',
      confirmContent: '确认删除「' + label + '」吗？',
      confirmOkText: '删除',
      confirmCancelText: '取消',
      confirmShowConfirm: true,
      confirmShowCancel: true,
      confirmDanger: true
    });
  },

  removeItem(e) {
    const id = e.currentTarget.dataset.id;
    // 系统功能图标一律不可删除（编辑态也不显示减号）
    if (systemFeatures.isSystem(id)) return;
    const dockIdx = indexOfId(this.data.dockApps || [], id);
    const found = findInPages(this.data.pages, id);
    if (dockIdx < 0 && !found) return;
    const item = dockIdx > -1
      ? this.data.dockApps[dockIdx]
      : pageModel.itemsOf(this.data.pages[found.page])[found.index];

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
      const pageItems = pageModel.itemsOf(pages[loc.page]);
      const removed = pageItems.splice(loc.index, 1)[0];
      // 系统功能图标：删除文件夹时把它移回桌面原位置，不跟着一起删掉
      if (removed && removed.type === 'folder') {
        const sysChildren = (removed.children || []).filter(function (c) { return systemFeatures.isSystem(c && c.id); });
        if (sysChildren.length) {
          removed.children = (removed.children || []).filter(function (c) { return !systemFeatures.isSystem(c && c.id); });
          sysChildren.forEach(function (s, i) { pageItems.splice(loc.index + i, 0, s); });
        }
      }

      let current = this.data.currentPage;
      // iPhone 行为：桌面清空后自动移除该页
      if (!pageItems.length && pages.length > 1) {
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
      ? pageModel.itemsOf(this.data.pages[found.page])[found.index]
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
  // 阶段三 3.2.3：touchstart 编排抽到 drag.js（内部转 gesture.js），此处仅薄封装
  onItemTouchStart(e) {
    return drag.onItemTouchStart(this, e);
  },

  // 阶段三 3.2.3：拖拽编排抽到 drag.js，此处仅薄封装
  onItemTouchMove(e) {
    return drag.onItemTouchMove(this, e);
  },

  // 返回“插入槽位”：0..items.length，表示松手后图标应插到第几个位置。
  // 判定点用浮层中心(judge)。按列几何判断：浮层在某图标中心线的左半边→让出左侧位置，
  // 右半边→让出右侧位置；行间/空白则落到最近的槽位。
  _findDropIndex(judgeX, judgeY, selfIndex) {
    return geometry.findDropIndex(this._rects || [], null, judgeX, judgeY, selfIndex);
  },

  // Dock 横向让位：返回 0..dockApps.length 的插入槽位。
  // 判定用手指原始触点（浮层显示在手指上方，judge 点会落到 Dock 外面，不能用于 Dock）。
  // 浮层中心在某图标左半边→插到它之前（让出左边位置），右半边→插到它之后。
  _findDockDropIndex(clientX, clientY, selfIndex) {
    return geometry.findDockDropIndex(this._dockItemRects || [], clientX, clientY, selfIndex);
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
    return geometry.judgePoint(clientX, clientY);
  },

  // 浮层图标是否「重叠覆盖」在某个图标上（覆盖=合并，否则=让位排序）。
  // 判定点用浮层中心(judge)，与用户看到的位置一致；重叠区放宽到图标中心 48%，
  // 让合并更容易触发。ids 为真实顺序，rects 为真实槽位几何。
  _findCoverIndex(judgeX, judgeY, selfId, ids, rects) {
    return geometry.findCoverIndex(rects || [], ids, judgeX, judgeY, selfId);
  },

  // tap 未送达时的延后兜底（drag.js 在 touchend 后 120ms 调用，且本轮 tap 未处理才调）。
  // 只在 tap 确实没派发的机型上生效，正常路径仍是 tap 直接跳转。
  _handleTouchTapFallback(id) {
    this._handleItemTap(id);
  },

  // 跳转失败/被微信拒绝时清掉本次点击标记，让紧随的真实 tap 能立即补跳
  _clearTapDedup() {
    this._tapHandledInTouch = false;
  },

  // 阶段三 3.2.3：Dock 拖拽编排抽到 drag.js，此处仅薄封装
  onDockTouchStart(e) {
    return drag.onDockTouchStart(this, e);
  },

  onDockTouchMove(e) {
    return drag.onDockTouchMove(this, e);
  },

  onDockTouchEnd(e) {
    return drag.onDockTouchEnd(this, e);
  },

  // 阶段三 3.2.3：同页松手结算抽到 drag.js，此处仅薄封装
  _finishSamePage(start, point, pages, reset, fromPage, fromIndex, ids) {
    return drag._finishSamePage(this, start, point, pages, reset, fromPage, fromIndex, ids);
  },

  // 阶段三 3.2.3：touchend 拖拽结算抽到 drag.js，此处仅薄封装
  onItemTouchEnd(e) {
    return drag.onItemTouchEnd(this, e);
  },

  // ---------- 点击图标 ----------
  onItemTap(e) {
    if (this.data.dragging) return;
    // 只拦“本次触摸”内发生过的滑动/拖动，不再用时间窗跨触摸周期拦截。
    // 旧写法 Date.now()-_itemSwipedAt<300 会把滑动后紧接着的真实点击吞掉。
    if (gesture.isGestureSwiped(this)) return;
    const id = e.currentTarget.dataset.id;
    // 桌面与搜索共用本入口；按 searchOpen 精确化 container（三者当前同分支，行为零变化）。
    this._handleItemTap(id, this.data.searchOpen ? 'search' : 'desktop');
  },

  // 图标激活的统一入口（阶段 3 入口合并）：桌面 / Dock / 搜索 / 文件夹内共用。
  // 原 _handleItemTap 与 _handleFolderItemTap 的差异收敛为三个入参：
  //   container==='folder' → 从 folder.children 找图标、editing 取 folderEditing
  //   其余容器            → 从 pages / dockApps 找图标、editing 取 editing
  //   longPressed         → 由调用方传入（原 _itemDidLongPress / _folderItemDidLongPress），
  //                          守卫与 ctx.longPressed 用同一个值，不再在入口内读两个标记。
  // _tapHandledInTouch 防同一次触摸被处理两次，按触摸周期清零，不用时间戳跨周期去重。
  _activateItem(id, container, longPressed) {
    if (!id || this.data.dragging) return;
    // 长按进编辑态后松手，微信仍会补发 tap：longPressed 为真时必须吞掉，
    // 否则刚进编辑态就弹出设置面板。下次轻触会在 touchstart 清零标记，正常打开。
    if (longPressed) return;
    if (this._tapHandledInTouch) return;

    let item;
    if (container === 'folder') {
      item = this.data.folder && this.data.folder.children[this._folderChildIndex(id)];
    } else {
      const found = findInPages(this.data.pages, id);
      item = found
        ? pageModel.itemsOf(this.data.pages[found.page])[found.index]
        : (this.data.dockApps || []).find(function (it) { return it.id === id; });
    }
    if (!item) return;
    // 找到真实图标后再标记已处理，避免 id 暂时找不到时把真实 tap 也一起吞掉。
    this._tapHandledInTouch = true;
    return iconAction.activate(this, item, {
      editing: container === 'folder' ? this.data.folderEditing : this.data.editing,
      container: container,
      longPressed: !!longPressed,
      source: 'tap'
    });
  },

  // 薄封装：桌面入口、tap 兜底、测试沿用旧方法名。
  // container 缺省 'desktop'；Dock / 搜索入口显式传入真实来源（阶段 3 容器精确化），
  // 三种值当前在 handler 内走同一分支，行为零变化，仅为将来按容器扩展留接口。
  _handleItemTap(id, container) {
    return this._activateItem(id, container || 'desktop', this._itemDidLongPress);
  },

  // 按 kind 的 fields 元数据生成扩展字段（当前内置类型均为空，面板外观不变）
  _fieldsForKind(kind) {
    const handler = itemKinds.get(kind);
    return handler && Array.isArray(handler.fields) ? handler.fields.slice() : [];
  },

  // ---------- 编辑态：图标设置面板 ----------
  openSetting(item) {
    const setting = Object.assign({}, item);
    if (!setting.name) setting.name = '';
    // 技术债清理：不再从 appid 回填，图标链接只有 link 一个来源
    if (!setting.glyph) setting.glyph = (setting.name || '').charAt(0) || '应';
    if (!setting.from) setting.from = '#A9C6B4';
    if (!setting.to) setting.to = '#779F85';
    if (!setting.icon) setting.icon = '';
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    this.setData({
      setting: setting,
      settingMode: 'edit',
      settingStepsOpen: false,
      settingHelpKey: "",
      settingNameError: false,
      settingFields: this._fieldsForKind(setting.kind)
    });
  },

  // 新增面板的类型选择：按注册表 defaults 重建草稿，已填名称保留，字段区随类型切换
  onNewKindTap(e) {
    if (this.data.settingMode !== 'new') return;
    const kind = e.currentTarget.dataset.kind;
    if (!kind || kind === this.data.newKind) return;
    const name = (this.data.setting && this.data.setting.name) || '';
    const created = appItem.create(kind, { id: idUtil.makeItemId('app'), name: name });
    this.setData({
      newKind: kind,
      setting: created,
      settingNameError: false,
      settingHelpKey: "",
      settingFields: this._fieldsForKind(kind)
    });
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  },

  // 顶栏加号：新增图标默认进入通用「链接」态（不预选类型），粘贴链接或手选类型后才生成草稿
  openNewSetting() {
    this.setData({
      setting: {},
      settingMode: 'new',
      newKind: '',
      settingStepsOpen: false,
      settingHelpKey: "",
      settingNameError: false,
      settingFields: []
    });
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  },

  closeSetting() {
    this.setData({ setting: null, settingStepsOpen: false, settingHelpKey: "", settingNameError: false });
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

  // 新增面板：粘贴即自动识别链接类型，回填类型胶囊、链接与名称；不支持的链接弹窗说明。
  // 编辑面板仍走 pasteAppid，保持原有「按当前类型写入对应字段、不覆盖已有名称」的行为。
  pasteNewLink() {
    const that = this;
    wx.getClipboardData({
      success(res) {
        const text = (res.data || '').trim();
        if (!text) return;
        const result = linkDetect.detect(text);
        if (!result.ok) {
          wx.showModal({
            title: '不支持的链接',
            content: linkDetect.unsupportedMessage(result),
            showCancel: false
          });
          return;
        }
        const created = appItem.create(result.kind, {
          id: idUtil.makeItemId('app'),
          name: result.name
        });
        if (result.field) created[result.field] = text;
        if (result.values) Object.assign(created, result.values);
        that.setData({
          newKind: result.kind,
          setting: created,
          settingMode: 'new',
          settingNameError: false,
          settingHelpKey: '',
          settingStepsOpen: false,
          settingFields: that._fieldsForKind(result.kind)
        });
        if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
      },
      fail() {}
    });
  },

  pasteAppid(e) {
    // 由 data-field 决定写入哪个字段：小程序 link、文章 url；缺省兼容旧的 link
    const field = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.field) || 'link';
    // 新增模式下首行「粘贴链接」与输入框粘贴都走自动识别；编辑模式维持原逻辑。
    if (this.data.settingMode === 'new') {
      this.pasteNewLink();
      return;
    }
    const that = this;
    wx.getClipboardData({
      success(res) {
        const text = (res.data || '').trim();
        if (!text) {
          return;
        }
        // 直接保存整段链接（短链/文章链接格式多样，不做截断），跳转时原样使用
        const patch = {};
        patch['setting.' + field] = text;
        // 粘贴后自动从链接提取名称：仅当前名称为空时填入，用户已填的不覆盖；提取不到保持原样
        // that.data.setting 在 getClipboardData 回调里仍指向当前编辑项，读它判断"是否为空"
        const extracted = linkName.extractName(text);
        const current = that.data.setting && that.data.setting.name;
        if (extracted && !(current && String(current).trim())) {
          patch['setting.name'] = extracted;
          patch.settingNameError = false; // 名称被自动填入，旧的重名提示作废
        }
        that.setData(patch);
      },
      fail() {}
    });
  },

  toggleSettingSteps() {
    this.setData({ settingStepsOpen: !this.data.settingStepsOpen });
  },

  // 扩展字段的「如何找到…」帮助：同一时刻只展开一个，再点收起
  toggleSettingHelp(e) {
    const key = e.currentTarget.dataset.key || '';
    this.setData({ settingHelpKey: this.data.settingHelpKey === key ? '' : key });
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
    const kind = s.kind || 'miniapp';
    const extra = {};
    (this.data.settingFields || []).forEach(function (f) {
      if (f && f.key) extra[f.key] = (s[f.key] || '').trim();
    });
    const link = (s.link || '').trim();
    // 技术债清理：只保留短链，无 AppID 兜底/占位判定
    const canLaunch = !!link;
    const name = (s.name || '').trim();
    const pages = clonePages(this.data.pages);

    // 必填字段统一由 kind 的 validate 元数据校验（名称 + 链接/文章链接），
    // 小程序与文章提示方式一致：为空不保存、面板保持打开，给出轻提示
    const valid = appItem.validate(Object.assign({}, s, extra, { kind: kind }));
    if (!valid.ok) {
      wx.showToast({ title: valid.error, icon: 'none' });
      return;
    }
    // 名称是用户识别图标的唯一标识：桌面、文件夹、Dock 全部不允许重名
    if (this._nameExists(name, this.data.settingMode === 'new' ? null : s.id)) {
      this.setData({ settingNameError: true });
      wx.showToast({ title: '名称已存在，请换一个', icon: 'none' });
      return;
    }

    if (this.data.settingMode === 'new') {
      const overrides = {
        id: s.id || idUtil.makeItemId('app'),
        name: name,
        icon: s.icon || '',
        glyph: (s.glyph || '').charAt(0) || name.charAt(0),
        from: s.from,
        to: s.to
      };
      if (kind === 'miniapp') {
        Object.assign(overrides, { link: link, demo: canLaunch ? false : true });
      } else {
        Object.assign(overrides, extra, { demo: false });
      }
      const item = appItem.create(kind, overrides);
      // 当前桌面未满加当前页；已满则从桌面1起找第一个有空位的桌面；全满才在末尾新建桌面
      const target = this._placeNewItem(pages, item, this.data.currentPage);
      this.setData({ setting: null, settingStepsOpen: false, settingHelpKey: "", settingNameError: false });
      this.applyLayout(pages, { current: target });
      return;
    }

    const patch = {
      name: name,
      icon: s.icon || '',
      glyph: (s.glyph || '').charAt(0) || '应',
      from: s.from,
      to: s.to
    };
    if (kind === 'miniapp') {
      Object.assign(patch, { link: link });
    } else {
      Object.assign(patch, extra, { demo: false });
    }
    const loc = findInPages(pages, s.id);
    if (loc) {
      const locItems = pageModel.itemsOf(pages[loc.page]);
      const merged = Object.assign({}, locItems[loc.index], patch, {
        // 小程序填入短链后才允许跳转；空链接保持原 demo 状态
        demo: kind === 'miniapp'
          ? (canLaunch ? false : locItems[loc.index].demo)
          : false
      });
      // fromLegacy 从扁平字段重建 kind/data/style 权威字段，再 sync 回写镜像，避免旧 data 覆盖新 link
      locItems[loc.index] = appItem.sync(appItem.fromLegacy(merged));
      this.setData({ setting: null, settingStepsOpen: false, settingHelpKey: "", settingNameError: false });
      this.applyLayout(pages);
      return;
    }
    // 文件夹内图标不在 pages 顶层：写回当前打开的文件夹 children，
    // 并同步桌面 / Dock（collectAll 会把文件夹内图标一并收集）。
    if (this.data.folder) {
      const folder = JSON.parse(JSON.stringify(this.data.folder));
      const childIdx = indexOfId(folder.children || [], s.id);
      if (childIdx > -1) {
        folder.children[childIdx] = appItem.sync(appItem.fromLegacy(Object.assign({}, folder.children[childIdx], patch, {
          demo: kind === 'miniapp'
            ? (canLaunch ? false : folder.children[childIdx].demo)
            : false
        })));
        this.setData({ setting: null, settingStepsOpen: false, settingHelpKey: "", settingNameError: false });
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
      dock[dockIdx] = appItem.sync(appItem.fromLegacy(Object.assign({}, dock[dockIdx], patch, {
        demo: kind === 'miniapp' ? (canLaunch ? false : dock[dockIdx].demo) : false
      })));
      this.setData({ setting: null, settingStepsOpen: false, settingHelpKey: "", settingNameError: false });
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

  // 跳转逻辑已收口到 icon-action 管线（阶段 2）。本方法保留为兼容薄封装：
  // 闸门置位/检查、kind 分派、io 适配全部在管线内，页面不再写任何 kind 判断。
  launchApp(item) {
    return iconAction.activate(this, item, {
      editing: false,
      container: 'desktop',
      source: 'compat'
    });
  },

  onDockTap(e) {
    if (gesture.isGestureSwiped(this)) return;
    const id = e.currentTarget.dataset.id;
    if (id) this._handleItemTap(id, 'dock');
  },

  // ---------- 主题设置（薄封装，逻辑在 features/theme.js） ----------
  openThemePanel() {
    payFeature.refreshMemberState(this); // 打开设置面板时刷新会员状态（本机标记，零网络）
    themeFeature.open(this);
  },

  // ---------- 会员状态 / 暗号激活（薄封装，逻辑在 features/pay.js + modules/pay） ----------
  openActivation() {
    if (typeof this.setData === 'function') this.setData({ activationPanel: true, activationInput: '' });
  },
  closeActivation() {
    if (typeof this.setData === 'function') this.setData({ activationPanel: false, activationInput: '' });
  },
  onActivationInput(e) {
    if (typeof this.setData === 'function') this.setData({ activationInput: e.detail.value });
  },
  confirmActivation() {
    const that = this;
    if (that._activationBusy) return; // 防连点：复制/校验期间忽略重复触发
    const text = this.data.activationInput || '';
    const parsed = payFeature.resolvePhrase(text);
    if (!parsed.handled) {
      wx.showToast({ title: '请输入有效的激活码', icon: 'none' });
      return;
    }
    that._activationBusy = true;
    if (parsed.kind === 'openid') {
      // 暗号1：复制本机 uid（联机=openid / 单机=本机 UUID），发给管理员换激活码。
      // wx.setClipboardData 自带「内容已复制」系统 toast（不可关闭/改文案），
      // 这里不再叠加自定义 toast，避免一闪弹两次。
      payFeature.copyOpenid().then(function () {
        that._activationBusy = false;
        that.closeActivation();
      }).catch(function () {
        that._activationBusy = false;
        wx.showToast({ title: '复制失败', icon: 'none' });
      });
      return;
    }
    if (parsed.kind === 'admin') {
      // 暗号2：校验管理员 → 系统管理入口（单机版 resolvePhrase 已屏蔽此分支，不可达）
      adminModule.verifyAdmin().then(function (pass) {
        that._activationBusy = false;
        that.closeActivation();
        if (pass) {
          wx.navigateTo({ url: '/pages/system-admin/index' });
        } else {
          wx.showToast({ title: '请输入有效的激活码', icon: 'none' });
        }
      }).catch(function () {
        that._activationBusy = false;
        wx.showToast({ title: '请输入有效的激活码', icon: 'none' });
      });
      return;
    }
    // 第三路：非暗号 → 当作激活码 token 验签（联机/单机共用同一函数）
    const res = payFeature.confirmToken(text);
    that._activationBusy = false;
    if (res.ok) {
      that.closeActivation();
      payFeature.refreshMemberState(that); // 刷新已解锁功能 / 会员状态
      wx.showToast({ title: '激活成功', icon: 'success' });
    } else {
      wx.showToast({ title: '请输入有效的激活码', icon: 'none' });
    }
  },
  closeThemePanel() {
    themeFeature.close(this);
  },
  // 主题选项由 settingsRows 驱动，data-theme 传入 value
  setTheme(e) {
    const value = e.currentTarget.dataset.theme;
    const row = themeFeature.settingsRows.find(function (r) { return r.value === value; });
    if (!row || typeof row.apply !== 'function') return;
    row.apply(this);
    features.callHook('onStateSave', this._state);
  },
  // 程序坞应用名称显隐：与主题一样存 state.settings，经 storage 落盘并双写
  toggleDockName() {
    const value = !this.data.dockShowName;
    const state = this._state || storage.loadState();
    state.settings.dockShowName = value;
    this._state = storage.saveState(state);
    // Dock 高度随名称显隐变化，渲染完成后重测 rect，否则拖放命中仍用旧坐标
    const that = this;
    this.setData({ dockShowName: value }, function () { that.measureRects(); });
    features.callHook('onStateSave', this._state);
  },

  // Feature actions 统一入口：主题面板内的配置按钮从这里分发，页面无功能-specific 分支
  onFeatureAction(e) {
    const index = Number(e.currentTarget.dataset.index);
    const action = features.getActions()[index];
    if (!action || typeof action.run !== 'function') return;
    action.run(this);
  },

  // 设置面板最后一行「导出」：按 id 取隐藏 action，不占用备份恢复行的 chip 位
  onExportLayout() {
    const action = features.getAction('backup', 'exportLayout');
    if (action && typeof action.run === 'function') action.run(this);
  },

  // 导出文件名滑出菜单：输入只更新页面数据，确认/取消仍走注册表 hidden action
  onExportNameInput(e) {
    this.setData({ exportName: e.detail.value });
  },
  // 分享方式 chip 接线：与主题设置同款样式，页面只同步多选状态与确认可用性
  onExportTargetToggle(e) {
    const target = e && e.currentTarget && e.currentTarget.dataset.target;
    if (target !== 'chat' && target !== 'favorite') return;
    const share = target === 'chat' ? !this.data.exportShareChat : this.data.exportShareChat;
    const favorite = target === 'favorite' ? !this.data.exportSaveFavorite : this.data.exportSaveFavorite;
    this.setData({
      exportShareChat: share,
      exportSaveFavorite: favorite,
      exportTargetsValid: share || favorite
    });
  },
  onExportConfirm() {
    const action = features.getAction('backup', 'exportConfirm');
    if (action && typeof action.run === 'function') action.run(this);
  },
  onExportCancel() {
    const action = features.getAction('backup', 'exportCancel');
    if (action && typeof action.run === 'function') action.run(this);
  },
  // 键盘「完成」：微信要求 tap 点击态才能转发，这里只收键盘 + 提示点面板确认
  onExportDone() {
    const action = features.getAction('backup', 'exportDone');
    if (action && typeof action.run === 'function') action.run(this);
  },

  // 设置面板「导入」：与导出同行的隐藏 action，按 id 取，不占备份恢复行 chip 位
  onImportLayout() {
    const action = features.getAction('backup', 'importLayout');
    if (action && typeof action.run === 'function') action.run(this);
  },

  // 导入模式滑出面板：选中直接执行，取消只收起面板
  onImportIncremental() {
    const action = features.getAction('backup', 'importIncremental');
    if (action && typeof action.run === 'function') action.run(this);
  },
  onImportOverwrite() {
    const action = features.getAction('backup', 'importOverwrite');
    if (action && typeof action.run === 'function') action.run(this);
  },
  onImportModeCancel() {
    const action = features.getAction('backup', 'importCancel');
    if (action && typeof action.run === 'function') action.run(this);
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
      dockShowName: !!state.settings.dockShowName,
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
    themeFeature.applyThemeBg(theme);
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
      return {
        id: page.id,
        name: page.name,
        items: pageModel.itemsOf(page).filter(function (item) { return item.id !== id; })
      };
    }).filter(function (page) { return page.items.length > 0; });
    if (!pages.length) pages = [this._newPage([])];
    this.applyLayout(pages);
    this.syncDockAfterDelete(id);
    if (this.data.folder && this.data.folder.id === id) this.setFolder(null);
    return true;
  },

  _folderItemsWith(folder) {
    return this.data.pages.map(function (page) {
      return {
        id: page.id,
        name: page.name,
        items: pageModel.itemsOf(page).map(function (item) {
          return item.type === 'folder' && item.id === folder.id ? folder : item;
        })
      };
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

  // 文件夹面板空白处：swiper 原生翻页手势。touchstart 开启新触摸周期，
  // touchmove 把本次触摸标记为"已滑动"，避免翻页手势后溯带的长按误进编辑态。
  onFolderPanelTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    gesture.resetGestureGuard(this);
    this._folderPanelSwipe = { x: t.clientX, y: t.clientY };
  },
  onFolderPanelTouchMove(e) {
    const s = this._folderPanelSwipe;
    if (!s || s.swiped) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) >= gesture.MOVE_TOLERANCE || Math.abs(dy) >= gesture.MOVE_TOLERANCE) {
      s.swiped = true;
      gesture.markGestureSwiped(this);
    }
  },
  onFolderPanelTouchCancel() {
    this._folderPanelSwipe = null;
  },

  // 长按文件夹面板空白处：进入编辑态（桌面同步进入，保持与 iPhone 一致）
  onFolderPanelLongPress() {
    // 滑动手势后的长按不进编辑态
    if (gesture.isGestureSwiped(this)) return;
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
    // 只拦本次触摸内的拖拽/翻页；不再用上次拖拽结束时间跨触摸周期拦点击
    if (gesture.isGestureSwiped(this)) return;
    this._handleFolderItemTap(e.currentTarget.dataset.id);
  },

  // 薄封装：文件夹内入口、tap 兜底、测试沿用旧方法名。
  // 统一逻辑已合并到 _activateItem；container='folder' 决定查找来源与 editing 字段。
  _handleFolderItemTap(id) {
    return this._activateItem(id, 'folder', this._folderItemDidLongPress);
  },

  // tap 未送达时的延后兜底，与桌面一致（drag.js 延后调用，本轮 tap 未处理才调）。
  _handleFolderTapFallback(id) {
    this._handleFolderItemTap(id);
  },

  // ---------- 文件夹内图标拖拽：面板内让位排序 / 拖出面板外移到桌面 ----------
  // 文件夹内宫格槽位（当前页）：复用桌面左右/上下半边让位规则，几何来自 _folderItemRects
  _findFolderDropIndex(clientX, clientY, selfIndex) {
    return geometry.findFolderDropIndex(this._folderItemRects || [], null, clientX, clientY, selfIndex);
  },

  // 阶段三 3.2.3：文件夹内拖拽编排抽到 drag.js，此处仅薄封装
  onFolderItemTouchStart(e) {
    return drag.onFolderItemTouchStart(this, e);
  },

  onFolderItemTouchMove(e) {
    return drag.onFolderItemTouchMove(this, e);
  },

  onFolderItemTouchEnd(e) {
    return drag.onFolderItemTouchEnd(this, e);
  },

  _moveFolderItemToDesktop(id, point, reset) {
    return drag._moveFolderItemToDesktop(this, id, point, reset);
  },

  _removeFolderChild(id) {
    if (systemFeatures.isSystem(id)) return; // 系统功能图标不可删除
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
      const emptied = !f.children.length;
      let dest;
      if (emptied) {
        // 拖空文件夹：先删空文件夹腾格，再追加到当前桌面末尾
        pages = pages.map(function (page) {
          return {
            id: page.id,
            name: page.name,
            items: pageModel.itemsOf(page).filter(function (item) { return item.id !== f.id; })
          };
        }).filter(function (page) { return page.items.length > 0; });
        if (!pages.length) pages = [this._newPage([])];
        dock = dock.filter(function (it) { return it.id !== f.id; });
        dest = this._placeOnCurrentPage(pages, moved, -1);
      } else {
        // 文件夹非空：当前桌面满则找后面的空闲桌面，不新建
        let cur = this.data.currentPage;
        if (cur < 0 || cur >= pages.length) cur = pages.length - 1;
        const curItems = pages[cur] ? pageModel.itemsOf(pages[cur]) : [];
        if (curItems.length >= HOME_PAGE_SIZE) {
          dest = this._placeOnFreePage(pages, moved, cur);
          if (dest < 0) {
            f.children.splice(idx, 0, moved);
            wx.showToast({ title: '桌面已满' + HOME_PAGE_SIZE + '个图标', icon: 'none' });
            return;
          }
        } else {
          dest = this._placeOnCurrentPage(pages, moved, -1);
        }
      }
      this._commit(pages, dock, { current: Math.min(dest, pages.length - 1) });
      if (emptied) {
        this.setFolder(null);
      } else {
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
