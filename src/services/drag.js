// 拖拽编排层（阶段三 3.2.3 抽离）
// 约定：所有入口显式传 page（ctx 即 page 实例），避免 this/behavior 陷阱。
// 手势判定委托 gesture.js；几何判定继续走 page 上的薄封装方法（内部转 geometry.js）。
// 逻辑逐字复制自抽取前 index.js 的拖拽编排，禁止顺手优化落点/让位/合并规则。

const gesture = require('./gesture.js');
const pageModel = require('../model/page.js');
const idUtil = require('../utils/id.js');
const HOME_PAGE_SIZE = require('../utils/apps.js').HOME_PAGE_SIZE;

// 与 index.js 同值常量（契约固定签名，不能通过参数传入）
const EDGE_BAND = 20;
// 拖到边缘后需要停留的时间（毫秒）：首次切页与连续切页都按此节流。
// 取值 > swiper 动画时长(200ms)，避免动画未完成又触发下一次切页造成抖动/卡死。
const EDGE_HOLD_MS = 380;
const FOLDER_PAGE_SIZE = 9;

// 纯工具函数副本（与 index.js 顶部同名函数逐字一致）
function indexOfId(items, id) {
  return (items || []).findIndex(function (item) { return item.id === id; });
}
function findInPages(pages, id) {
  for (let p = 0; p < pages.length; p++) {
    const idx = indexOfId(pageModel.itemsOf(pages[p]), id);
    if (idx > -1) return { page: p, index: idx };
  }
  return null;
}
// v4：页是对象，拷贝时保留 id/name，只换 items 数组
function clonePages(pages) {
  return (pages || []).map(function (page) {
    return { id: page.id, name: page.name, items: pageModel.itemsOf(page).slice() };
  });
}

// ---------- 桌面 / Dock 共用 ----------

function onItemTouchStart(page, e) {
  // touchstart 的手势状态初始化与长按启动已全部在 gesture.js，此处仅转调
  gesture.onItemTouchStart(page, e);
}

function onItemTouchMove(page, e) {
  if (gesture.onItemTouchMove(page, e) !== 'drag') return;
  const start = page._touchStart;
  const touch = e.touches[0];
  // 保存最后一次有效落点：touchend/touchcancel 坐标异常时用它兜底
  page._lastDragPoint = { x: touch.clientX, y: touch.clientY };

  const now = Date.now();
  const pageCount = page.data.pages.length;
  let target = start.targetPage;
  const overDock = page._pointInRect(touch, page._dockRect);
  const dockIdx = overDock ? page._dockIndexAt(touch) : -1;
  // 桌面图标悬停在程序坞图标上：记住替换目标，用于按压态与松手结算。
  // 设置图标固定在程序坞原位，不作为替换目标。
  const dockTarget = overDock && dockIdx >= 0 ? (page.data.dockApps || [])[dockIdx] : null;
  const dockReplaceIndex = overDock && start.source === 'grid' && dockIdx >= 0 &&
    dockTarget && dockTarget.id !== 'settings' ? dockIdx : -1;

  // 切桌面（所见即所得）：只认屏幕左右边缘区域。
  // iPhone 体验：拖到边缘并停留片刻才切页；离开边缘后重新计时（滞回），
  // 避免手指在边缘附近抖动时连续触发切页，造成桌面来回抖动/卡死。
  const width = page._windowWidth || 375;
  let edgeSide = 0;
  if (touch.clientX <= EDGE_BAND) edgeSide = -1;
  else if (touch.clientX >= width - EDGE_BAND) edgeSide = 1;
  if (!edgeSide) {
    if (start.edgeSide) {
      start.edgeSide = 0;
      start.edgeSince = 0;
    }
    start.edgeArmed = true;
  } else if (start.edgeSide !== edgeSide) {
    start.edgeSide = edgeSide;
    start.edgeSince = now;
  }
  if (!overDock && start.edgeArmed && edgeSide && edgeSide === start.edgeSide &&
      now - start.edgeSince >= EDGE_HOLD_MS && now - start.lastSwitchAt >= EDGE_HOLD_MS) {
    if (edgeSide < 0 && target > 0) {
      target -= 1;
      start.lastSwitchAt = now;
    } else if (edgeSide > 0 && target < pageCount) {
      target += 1;
      start.lastSwitchAt = now;
    }
  }
  start.targetPage = target;
  page._dragTargetPage = target;

  const shownPage = Math.min(target, pageCount - 1);
  const pageChanged = !overDock && shownPage !== page.data.currentPage;
  if (pageChanged) page._programmaticPageAt = now;
  const selfGridIndex = start.source === 'grid' ? start.index : -1;
  const dragItem = start.source === 'dock'
    ? (page.data.dockApps[start.dockIndex] || null)
    : (pageModel.itemsOf(page.data.pages[start.page])[start.index] || null);

  // 覆盖合并优先；否则按左右半边让位排序。只停在起始页时做同页判定。
  const onSourcePage = !overDock && target === start.page && selfGridIndex >= 0;
  const judge = page._judgePoint(touch.clientX, touch.clientY);
  const baseIds = (page._previewBase || []).map(function (it) { return it.id; });
  const cover = onSourcePage
    ? page._findCoverIndex(judge.x, judge.y, start.id, baseIds, page._rects)
    : -1;
  let dropIndex = -1;
  let previewPage = page.data.previewPage;
  if (cover < 0 && onSourcePage) {
    dropIndex = page._findDropIndex(judge.x, judge.y, selfGridIndex);
    if (dropIndex !== page._previewSlot) {
      page._previewSlot = dropIndex;
      const arr = (page._previewBase || []).slice();
      const mi = indexOfId(arr, start.id);
      if (mi >= 0) {
        const movedItem = arr.splice(mi, 1)[0];
        arr.splice(Math.max(0, Math.min(dropIndex, arr.length)), 0, movedItem);
        previewPage = arr;
      }
    }
  } else {
    page._previewSlot = -1;
    previewPage = null;
  }

  // 从 Dock 拖到桌面：按当前页槽位实时让位预览
  if (start.source === 'dock' && !overDock && dragItem && dropIndex < 0) {
    dropIndex = page._findDropIndex(judge.x, judge.y, -1);
    if (dropIndex >= 0) {
      const arr = pageModel.itemsOf(page.data.pages[page.data.currentPage]).slice();
      arr.splice(Math.max(0, Math.min(dropIndex, arr.length)), 0, dragItem);
      previewPage = arr;
    }
  }
  const previewChanged = (previewPage || null) !== (page.data.previewPage || null);

  // Dock 让位：从 Dock 起拖且手指仍在 Dock 区时，按左右半边实时重排 Dock 预览
  let dockPreview = null;
  if (overDock && start.source === 'dock' && page._dockBase) {
    const dSlot = page._findDockDropIndex(touch.clientX, touch.clientY, start.dockIndex);
    if (dSlot !== page._dockSlot) {
      page._dockSlot = dSlot;
      const arr = page._dockBase.slice();
      const mi = indexOfId(arr, start.id);
      if (mi >= 0) {
        const moved = arr.splice(mi, 1)[0];
        arr.splice(Math.max(0, Math.min(dSlot, arr.length)), 0, moved);
        dockPreview = arr;
      }
    } else {
      dockPreview = page._dockPreview;
    }
  } else {
    page._dockSlot = -1;
  }
  page._dockPreview = dockPreview;

  const patch = {
    dragging: true,
    editing: true,
    folderEditing: true,
    dragIndex: selfGridIndex,
    dragX: touch.clientX,
    dragY: touch.clientY,
    dropIndex: dropIndex,
    hitIndex: cover,
    dockDrop: overDock,
    dockDropIndex: overDock && !dockPreview && start.source === 'dock' ? dockIdx : -1,
    dockReplaceIndex: dockReplaceIndex,
    edgeHint: !overDock && target >= pageCount
  };
  // 每帧只下发变化的坐标与状态：dragItem（可能含文件夹 children）只在开始拖/换图标时发，
  // homeHeight 只在变化时发，避免 touchmove 每帧跨层传输大对象造成拖拽卡顿。
  if (!page.data.dragging || !page.data.dragItem || page.data.dragItem.id !== (dragItem && dragItem.id)) {
    patch.dragItem = dragItem;
  }
  const homeHeight = page._calcHomeHeight(true);
  if (page.data.homeHeight !== homeHeight) patch.homeHeight = homeHeight;
  page._previewPage = previewPage;
  if (previewChanged) patch.previewPage = previewPage;
  if ((dockPreview || null) !== (page.data.previewDock || null)) patch.previewDock = dockPreview;
  if (pageChanged) patch.currentPage = shownPage;

  page.setData(patch, function () {
    if (pageChanged) {
      page.measureRects();
      // 编辑态页码点本就常显，切页无需再闪页码点（少一次 setData + 定时器）
      if (!page.data.editing) page._flashDots();
    }
  });
}

function onDockTouchStart(page, e) {
  if (page.data.searchOpen) return;
  page._itemDidLongPress = false;
  const touch = e.touches[0];
  page._touchStart = {
    source: 'dock',
    index: Number(e.currentTarget.dataset.index),
    dockIndex: Number(e.currentTarget.dataset.index),
    id: e.currentTarget.dataset.id,
    page: page.data.currentPage,
    x: touch.clientX,
    y: touch.clientY,
    time: Date.now(),
    moved: false,
    targetPage: page.data.currentPage,
    switchX: touch.clientX,
    lastSwitchAt: 0,
    edgeArmed: false,
    edgeSide: 0,
    edgeSince: 0
  };
  page._dragTargetPage = page.data.currentPage;
  // Dock 让位基准：真实顺序快照
  page._dockBase = (page.data.dockApps || []).slice();
  page._dockPreview = null;
  page._dockSlot = -1;
  page.measureRects();
  page._startLongPress(function () { page.onItemLongPress(); });
}

function onDockTouchMove(page, e) {
  onItemTouchMove(page, e);
}

function onDockTouchEnd(page, e) {
  onItemTouchEnd(page, e);
}

// 同页松手结算：重新取矩形判定落点，命中图标合并，空白采用实时预览顺序。
function _finishSamePage(page, start, point, pages, reset, fromPage, fromIndex, ids) {
  const finalize = (rects) => {
    const targetPage = pageModel.itemsOf(pages[fromPage]);
    const moved = targetPage[fromIndex];
    if (!moved || !targetPage[fromIndex]) {
      page.setData(reset);
      return;
    }

    const judgeEnd = page._judgePoint(point.x, point.y);
    const baseIds = (page._previewBase || targetPage).map(function (it) { return it.id; });
    const cover = page._findCoverIndex(judgeEnd.x, judgeEnd.y, start.id, baseIds, page._rects);
    const hitItem = cover >= 0 && cover !== fromIndex ? targetPage[cover] : null;
    let newFolder = null;
    let changed = false;

    if (hitItem) {
      targetPage.splice(fromIndex, 1);
      if (hitItem.type === 'folder' && moved.type !== 'folder') {
        hitItem.children = (hitItem.children || []).concat([moved]);
        changed = true;
      } else if (moved.type === 'folder' && hitItem.type !== 'folder') {
        moved.children = (moved.children || []).concat([hitItem]);
        const idx = targetPage.indexOf(hitItem);
        if (idx >= 0) targetPage.splice(idx, 1, moved);
        else targetPage.push(moved);
        newFolder = moved;
        changed = true;
      } else if (hitItem.type !== 'folder' && moved.type !== 'folder') {
        newFolder = {
          type: 'folder',
          id: idUtil.makeItemId('folder'),
          name: page._uniqueName('文件夹'),
          children: [hitItem, moved]
        };
        const idx = targetPage.indexOf(hitItem);
        if (idx >= 0) targetPage.splice(idx, 1, newFolder);
        else targetPage.push(newFolder);
        changed = true;
      } else {
        moved.children = (moved.children || []).concat(hitItem.children || []);
        const idx = targetPage.indexOf(hitItem);
        if (idx >= 0) targetPage.splice(idx, 1, moved);
        else targetPage.splice(fromIndex, 0, moved);
        newFolder = moved;
        changed = true;
      }
    } else if (page._previewPage && page._previewPage.length) {
      const idsNow = page._previewPage.map(function (it) { return it.id; });
      const same = idsNow.length === targetPage.length && idsNow.every(function (id, i) { return targetPage[i].id === id; });
      if (!same) {
        pages[fromPage] = {
          id: pages[fromPage].id,
          name: pages[fromPage].name,
          items: page._previewPage.slice()
        };
        changed = true;
      }
    } else if (page.data.dropIndex >= 0) {
      const insertAt = page.data.dropIndex;
      targetPage.splice(fromIndex, 1);
      const dest = Math.max(0, Math.min(insertAt, targetPage.length));
      targetPage.splice(dest, 0, moved);
      changed = true;
    }

    if (changed && wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
    page.setData(reset);
    page.applyLayout(pages, { current: fromPage });
    if (newFolder) {
      page.setFolder(JSON.parse(JSON.stringify(newFolder)), { focus: true });
    }
  };

  wx.createSelectorQuery()
    .selectAll('.home-page-active .app-item')
    .boundingClientRect((rects) => {
      finalize(rects && rects.length ? rects : page._rects);
    })
    .exec();
}

function onItemTouchEnd(page, e) {
  const ctx = gesture.onItemTouchEnd(page, e);
  const start = ctx.start;
  const point = ctx.point;
  const pointTouch = { clientX: point.x, clientY: point.y };
  const overDock = page._pointInRect(pointTouch, page._dockRect) || page.data.dockDrop;
  const targetPage = typeof page._dragTargetPage === 'number'
    ? page._dragTargetPage
    : (start ? start.page : 0);
  page._dragTargetPage = null;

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
    dockReplaceIndex: -1,
    edgeHint: false,
    homeHeight: page._calcHomeHeight(page.data.editing)
  };
  page._previewBase = null;
  page._previewPage = null;
  page._previewSlot = -1;
  const dockPreviewFinal = page._dockPreview;
  page._dockBase = null;
  page._dockPreview = null;
  page._dockSlot = -1;
  if (ctx.shouldSearch) {
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
    page.setData(reset);
    page.openSearch();
    return;
  }
  if (!start || !start.moved) {
    page.setData(reset);
    // 轻触结算：tap 优先。tap 回调里才有微信「用户点击态」，navigateToMiniProgram 才稳。
    // 但部分机型 swiper 内的 tap 不派发，所以保留一次「延后兜底」：
    // 先让 tap 有机会处理（置 _tapHandledInTouch），没处理才补发。
    // 不能在 touchend 里同步补发——那会抢在 tap 之前跳转，冷启动首次点击必失败。
    if (start && !page._itemDidLongPress && !start.swiped && !gesture.isGestureSwiped(page)) {
      const tapId = start.id;
      const seq = page._touchSeq;
      setTimeout(function () {
        // 已开始下一轮触摸 → 本轮兜底作废，避免连点时重复/错位跳转
        if (page._touchSeq !== seq) return;
        if (page._tapHandledInTouch) return;
        if (typeof page._handleTouchTapFallback === 'function') page._handleTouchTapFallback(tapId);
      }, 120);
    }
    return;
  }

  // ---------- 落在底部 Dock ----------
  if (overDock) {
    const dockIndex = page._dockIndexAt(pointTouch);
    const draggedLoc = findInPages(page.data.pages, start.id);
    const dragged = start.source === 'dock'
      ? page.data.dockApps[start.dockIndex]
      : (draggedLoc ? pageModel.itemsOf(page.data.pages[draggedLoc.page])[draggedLoc.index] : null);
    if (!dragged) {
      page.setData(reset);
      return;
    }

    if (start.source === 'dock') {
      if (dockPreviewFinal) {
        const nextDockIds = dockPreviewFinal.map(function (it) { return it.id; });
        page.updateDock(nextDockIds);
        if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
      }
      page.setData(reset);
      return;
    }

    // 桌面 → 程序坞：悬停在某个图标上时替换该格，原图标回桌面；
    // 落在空白处仍走原来的插入逻辑（满位时保持静默，不破坏既有行为）。
    if (start.source === 'grid') {
      const hoverIndex = typeof page.data.dockReplaceIndex === 'number' && page.data.dockReplaceIndex >= 0
        ? page.data.dockReplaceIndex
        : dockIndex;
      const target = hoverIndex >= 0 ? (page.data.dockApps || [])[hoverIndex] : null;
      if (target && target.id !== 'settings' && typeof page._replaceDockItem === 'function') {
        if (page._replaceDockItem(dragged, hoverIndex) && wx.vibrateShort) {
          wx.vibrateShort({ type: 'medium' });
        }
        page.setData(reset);
        return;
      }
    }

    const insertAt = dockIndex >= 0 ? dockIndex : page.data.dockApps.length;
    if (page._addToDock(dragged, insertAt) && wx.vibrateShort) {
      wx.vibrateShort({ type: 'medium' });
    }
    page.setData(reset);
    return;
  }

  // ---------- 从 Dock 拖回桌面 ----------
  if (start.source === 'dock') {
    if (page._removeFromDock(start.id, page.data.currentPage, page.data.dropIndex) && wx.vibrateShort) {
      wx.vibrateShort({ type: 'medium' });
    }
    page.setData(reset);
    return;
  }

  const pages = clonePages(page.data.pages);

  // ---------- 桌面内拖拽 ----------
  const fromPage = Math.min(start.page, pages.length - 1);
  const target = pageModel.itemsOf(pages[fromPage]);
  const fromIndex = start.index;
  if (!target[fromIndex]) {
    page.setData(reset);
    return;
  }

  // 越过最后一页：新建桌面并移入
  if (targetPage >= pages.length) {
    const moved = target.splice(fromIndex, 1)[0];
    if (!target.length && pages.length > 1) pages.splice(fromPage, 1);
    pages.push(page._newPage([moved], pages.length));
    if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
    page.setData(reset);
    page.applyLayout(pages, { current: pages.length - 1 });
    return;
  }

  // 切换到其他桌面
  if (targetPage !== fromPage) {
    const destPage = pageModel.itemsOf(pages[targetPage]);
    let dest = targetPage;
    let moved;
    if (destPage.length >= HOME_PAGE_SIZE) {
      // 目标满：不新建桌面，往后找第一个空闲桌面（跳过源页）。都没有则图标留原页并提示。
      let free = -1;
      for (let i = targetPage + 1; i < pages.length; i++) {
        if (i === fromPage) continue;
        if (pageModel.itemsOf(pages[i]).length < HOME_PAGE_SIZE) { free = i; break; }
      }
      if (free < 0) {
        page.setData(reset);
        if (wx.showToast) wx.showToast({ title: '桌面已满' + HOME_PAGE_SIZE + '个图标', icon: 'none' });
        return;
      }
      moved = target.splice(fromIndex, 1)[0];
      pageModel.itemsOf(pages[free]).push(moved);
      dest = free;
    } else {
      moved = target.splice(fromIndex, 1)[0];
      destPage.push(moved);
    }
    // 源页被拖空则移除（保留至少一页），页码随之前移
    if (!target.length && pages.length > 1) {
      pages.splice(fromPage, 1);
      if (fromPage < dest) dest -= 1;
    }
    if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
    page.setData(reset);
    page.applyLayout(pages, { current: dest });
    return;
  }

  // 同页：重新查询矩形后结算
  const ids = target.map(function (item) { return item.id; });
  _finishSamePage(page, start, point, pages, reset, fromPage, fromIndex, ids);
}

// ---------- 文件夹内 ----------

function onFolderItemTouchStart(page, e) {
  if (page.data.searchOpen) return;
  const id = e.currentTarget.dataset.id;
  const touch = e.touches[0];
  page._folderItemDidLongPress = false;
  page._folderDrag = {
    id: id,
    x: touch.clientX,
    y: touch.clientY,
    time: Date.now(),
    moved: false
  };
  page.measureRects();
  page._folderPreviewBase = ((page.data.folderPages || [])[page.data.folderCurrent] || []).slice();
  page._folderPreview = null;
  page._folderPreviewSlot = -1;
  page._startLongPress(function () {
    page.onFolderItemLongPress({ currentTarget: { dataset: { id: id } } });
  });
}

function onFolderItemTouchMove(page, e) {
  if (gesture.onFolderItemTouchMove(page, e) !== 'drag') return;
  const s = page._folderDrag;
  const touch = e.touches[0];
  const globalIdx = page._folderChildIndex(s.id);
  const child = globalIdx >= 0 ? page.data.folder.children[globalIdx] : null;
  if (!child) return;
  const inPanel = page._pointInRect(touch, page._folderPanelRect);
  const selfPageIdx = globalIdx - page.data.folderCurrent * FOLDER_PAGE_SIZE;
  let previewFolder = null;
  if (inPanel && selfPageIdx >= 0) {
    const slot = page._findFolderDropIndex(touch.clientX, touch.clientY, selfPageIdx);
    if (slot !== page._folderPreviewSlot) {
      page._folderPreviewSlot = slot;
      const arr = page._folderPreviewBase.slice();
      const mi = indexOfId(arr, s.id);
      if (mi >= 0) {
        const moved = arr.splice(mi, 1)[0];
        arr.splice(Math.max(0, Math.min(slot, arr.length)), 0, moved);
        previewFolder = arr;
        page._folderPreview = arr;
      }
    } else {
      previewFolder = page._folderPreview;
    }
  } else {
    page._folderPreviewSlot = -1;
    page._folderPreview = null;
  }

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
  if ((previewFolder || null) !== (page.data.previewFolder || null)) patch.previewFolder = previewFolder;
  page.setData(patch);
}

function onFolderItemTouchEnd(page, e) {
  const s = page._folderDrag;
  page._folderDrag = null;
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
  const previewFinal = page._folderPreview;
  page._folderPreview = null;
  page._folderPreviewBase = null;
  page._folderPreviewSlot = -1;
  page._cancelLongPress();
  if (!s || !s.moved) {
    page.setData(reset);
    if (s && s.swiped) {
      page._folderDragEndAt = Date.now();
    } else if (s && !page._folderItemDidLongPress && !gesture.isGestureSwiped(page)) {
      // 与桌面一致：tap 优先，tap 未送达才延后兜底补一次。
      const tapId = s.id;
      const seq = page._touchSeq;
      setTimeout(function () {
        if (page._touchSeq !== seq) return;
        if (page._tapHandledInTouch) return;
        if (typeof page._handleFolderTapFallback === 'function') page._handleFolderTapFallback(tapId);
      }, 120);
    }
    return;
  }
  page._folderDragEndAt = Date.now();
  const touch = e && e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : null;
  const validTouch = touch && (touch.clientX !== 0 || touch.clientY !== 0) ? touch : null;
  const point = validTouch
    ? { x: validTouch.clientX, y: validTouch.clientY }
    : (page._folderLastPoint || null);
  const pointTouch = { clientX: point ? point.x : 0, clientY: point ? point.y : 0 };
  const inPanel = page._folderPanelRect
    ? page._pointInRect(pointTouch, page._folderPanelRect)
    : true;

  if (inPanel) {
    if (previewFinal) {
      const f = page.data.folder;
      const base = (f && f.children || []).slice();
      const startIdx = page.data.folderCurrent * FOLDER_PAGE_SIZE;
      if (startIdx + previewFinal.length <= base.length) {
        for (let i = 0; i < previewFinal.length; i++) base[startIdx + i] = previewFinal[i];
        f.children = base;
        page.setData(reset);
        page._applyFolder(f);
        page.setFolder(f, { editing: true, current: page.data.folderCurrent });
        if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
        return;
      }
    }
    page.setData(reset);
    return;
  }

  _moveFolderItemToDesktop(page, s.id, point, reset);
}

// 把文件夹内图标移到桌面：优先追加到当前桌面末尾。
// - 拖空了文件夹：先删空文件夹腾格，再落到当前桌面末尾（不会误判满页）。
// - 文件夹还有其它图标且当前桌面已满：放到「后面的空闲桌面」，绝不新建桌面。
//   没有空闲桌面：图标留在文件夹，提示桌面已满（用户约定，不新建、不丢图标）。
function _moveFolderItemToDesktop(page, id, point, reset) {
  const f = page.data.folder;
  if (!f) { page.setData(reset); return; }
  const idx = indexOfId(f.children || [], id);
  if (idx < 0) { page.setData(reset); return; }
  const moved = f.children.splice(idx, 1)[0];
  const state = page._folderStateWith(f);
  let pages = state.pages;
  let dock = state.dock;
  const emptied = !f.children.length;

  let dest;
  if (emptied) {
    // 先摘掉空文件夹（桌面 + Dock 两侧），并收掉因此变空的页（至少保留一页）
    pages = pages.map(function (p) {
      return {
        id: p.id,
        name: p.name,
        items: pageModel.itemsOf(p).filter(function (item) { return item.id !== f.id; })
      };
    }).filter(function (p) { return p.items.length > 0; });
    if (!pages.length) pages = [page._newPage([])];
    dock = dock.filter(function (it) { return it.id !== f.id; });
    dest = page._placeOnCurrentPage(pages, moved, -1);
  } else {
    // 文件夹非空：当前桌面满则找后面的空闲桌面，不新建
    let cur = page.data.currentPage;
    if (cur < 0 || cur >= pages.length) cur = pages.length - 1;
    const curItems = pages[cur] ? pageModel.itemsOf(pages[cur]) : [];
    if (curItems.length >= HOME_PAGE_SIZE) {
      dest = page._placeOnFreePage(pages, moved, cur);
      if (dest < 0) {
        // 没有空闲桌面：图标放回文件夹原位，提示，不改布局
        f.children.splice(idx, 0, moved);
        page.setData(reset);
        if (wx.showToast) wx.showToast({ title: '桌面已满' + HOME_PAGE_SIZE + '个图标', icon: 'none' });
        return;
      }
    } else {
      dest = page._placeOnCurrentPage(pages, moved, -1);
    }
  }

  page.setData(reset);
  if (emptied) {
    page._commit(pages, dock, { current: Math.min(dest, pages.length - 1) });
    page.setFolder(null);
  } else {
    page._commit(pages, dock, { current: dest });
    page.setFolder(f, { editing: true, current: page.data.folderCurrent });
  }
  if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' });
}

module.exports = {
  onItemTouchStart: onItemTouchStart,
  onItemTouchMove: onItemTouchMove,
  onItemTouchEnd: onItemTouchEnd,
  onDockTouchStart: onDockTouchStart,
  onDockTouchMove: onDockTouchMove,
  onDockTouchEnd: onDockTouchEnd,
  onFolderItemTouchStart: onFolderItemTouchStart,
  onFolderItemTouchMove: onFolderItemTouchMove,
  onFolderItemTouchEnd: onFolderItemTouchEnd,
  _finishSamePage: _finishSamePage,
  _moveFolderItemToDesktop: _moveFolderItemToDesktop
};
