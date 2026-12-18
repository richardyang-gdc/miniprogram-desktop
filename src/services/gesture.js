// 手势识别层（阶段三 3.2.1 抽离）
// 约定：所有入口显式传 page，避免 this/behavior 陷阱（原生 Page 不支持 behavior）。
// 只负责「手势识别 + 长按管理 + 翻页/搜索手势」；拖拽编排仍留在 index.js（3.2.3 抽到 drag.js）。
// 判定阈值保持原值；额外守卫：非编辑态必须长按才可拖动，点击去重按触摸周期而非时间窗。

const pageModel = require('../model/page.js');

const MOVE_TOLERANCE = 8;
// 横滑判定阈值：仅用于识别「本次是手势滑动」，翻页由 swiper 原生手势驱动。
const HORIZONTAL_SWIPE_THRESHOLD = 12;
// 横滑方向比：放宽到 0.7，带垂直漂移的横滑也能识别为手势（仅用于置位，翻页由 swiper 原生完成）。
const HORIZONTAL_DIRECTION_RATIO = 0.7;

// ---------- 长按守卫（手势滑动后的长按不进编辑态） ----------
// 每次触摸开始时清除；一旦判定为手势滑动（翻页/上下滑/拖动）即置位并取消长按定时器。
// 长按真正触发前查询此标记：已滑动则跳过，确保「只有专门的长按才进入编辑模式」。
// 放在手势层供 index.js / drag.js 共用，且便于纯逻辑测试。
function resetGestureGuard(page) {
  if (page) {
    page._gestureSwipedInTouch = false;
    // 新触摸周期：清掉上一轮的长按标记与“本次点击已处理”标记。
    // 点击去重必须按触摸周期，而不是按时间跨周期生效，否则上一轮的点击
    // 会吞掉下一轮真实 tap（表现为点图标没反应，切编辑/等一会才恢复）。
    page._itemDidLongPress = false;
    page._tapHandledInTouch = false;
    // 触摸周期序号：延后兜底据此判断本轮是否已被新触摸取代，避免连点时旧兜底乱跳。
    page._touchSeq = (page._touchSeq || 0) + 1;
  }
}
function markGestureSwiped(page) {
  if (page) page._gestureSwipedInTouch = true;
  if (page && typeof page._cancelLongPress === 'function') page._cancelLongPress();
}
function isGestureSwiped(page) {
  return !!(page && page._gestureSwipedInTouch);
}

// 纯函数：从 touchstart 起点 + 当前 touch 判定滑动方向。
// horizontal(|dx|>=12 且 |dx|>|dy|*0.7) / up(dy<=-24) / down(dy>=24) / none
// 判定顺序与重构前一致：horizontal → up → down。
function detectSwipe(start, e) {
  const touch = e && e.touches && e.touches[0];
  if (!touch || !start) return 'none';
  const dx = touch.clientX - start.x;
  const dy = touch.clientY - start.y;
  if (Math.abs(dx) >= HORIZONTAL_SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_DIRECTION_RATIO) return 'horizontal';
  if (dy <= -24 && Math.abs(dy) > Math.abs(dx) * 1.2) return 'up';
  if (dy >= 24 && dy > Math.abs(dx) * 1.2) return 'down';
  return 'none';
}


// 桌面空白处横滑：翻页交给 swiper 原生手势（跟手滑动、松手吸附），
// JS 只把本次触摸标记为「已滑动」，避免随后溯带的长按进入编辑态。
// 绝不在此改 currentPage —— 否则视图（原生驱动）与指示点（data 驱动）会双源错位。
function onHomeTouchMove(page, e) {
  const s = page && page._homeSwipe;
  if (!s || s.swiped) return 'none';
  const touch = e && e.touches && e.touches[0];
  if (!touch) return 'none';
  const dx = touch.clientX - s.x;
  const dy = touch.clientY - s.y;
  if (Math.abs(dx) >= MOVE_TOLERANCE || Math.abs(dy) >= MOVE_TOLERANCE) {
    s.swiped = true;
    markGestureSwiped(page);
    return 'swiped';
  }
  return 'none';
}

// 桌面图标 touchstart：建立状态 + 启动长按（含拖拽基准字段初始化，操作 page）。
function onItemTouchStart(page, e) {
  if (page.data.searchOpen) return;
  // 新手势开始：清除上一次长按标记
  page._itemDidLongPress = false;
  const index = Number(e.currentTarget.dataset.index);
  const id = e.currentTarget.dataset.id;
  const touch = e.touches[0];
  page._touchStart = {
    source: 'grid',
    index: index,
    id: id,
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
  page._lastDragPoint = { x: touch.clientX, y: touch.clientY };
  // 让位排序基准：记录真实顺序，预览只在渲染层重排，不改真实数据
  page._previewBase = pageModel.itemsOf(page.data.pages[page.data.currentPage]).slice();
  page._previewPage = null;
  page._previewSlot = -1;
  page.measureRects();
  // 1 秒长按进入编辑态（替代系统固定的 ~500ms longpress）
  page._startLongPress(function () { page.onItemLongPress(); });
}

// 桌面图标 touchmove：只做手势判定，返回 action。
// 'flip' 已翻页 / 'search' 标记下滑进搜索 / 'swallow' 上滑吞掉 / 'drag' 交给拖拽编排 / 'none' 忽略。
function onItemTouchMove(page, e) {
  const start = page._touchStart;
  if (!start) return 'none';
  const touch = e.touches[0];
  const dx = touch.clientX - start.x;
  const dy = touch.clientY - start.y;

  // 非编辑态横滑：交给 swiper 原生手势翻页（图标 touchmove 用 bind 冒泡）。
  // 编辑态（图标抖动）里不判横滑：否则横向拖动图标会被当成翻页手势返回 none，
  // 事件冒泡给桌面 swiper，整个桌面跟着手指走、图标完全拖不动。
  // 正在拖拽（dragging）时让位给拖动编排。
  if (!start.swiped && !page.data.dragging && !page.data.editing && !page._itemDidLongPress) {
    const swipeAxis = detectSwipe(start, e);
    if (swipeAxis === 'horizontal') {
      // 翻页交给 swiper 原生手势：图标 touchmove 已改为 bind，事件冒泡到 swiper，
      // 由原生跟手滑动、松手吸附切页，与空白区走同一条路径。
      // JS 只标记本次手势（拦住随后溯带的长按/点击），绝不在此改 currentPage，
      // 否则会「手指没松就跳页」，且视图与指示点双源错位。
      markGestureSwiped(page);
      start.swiped = true;
      return 'none';
    }
  }

  // 长按 / 编辑态：iPhone 里按住后轻微移动就应开始拖动。
  if (!start.moved) {
    const distance = Math.sqrt(dx * dx + dy * dy);

    // 上滑吞掉 / 下滑进搜索只属于非编辑态手势；编辑态里上下移动同样是拖图标。
    if (!page._itemDidLongPress && !start.swiped && !page.data.editing) {
      const swipe = detectSwipe(start, e);
      // 向上滑动：不响应；按满 1 秒后仍可任意方向移动
      if (swipe === 'up') {
        markGestureSwiped(page);
        start.swiped = true;
        return 'swallow';
      }
      // 向下滑动进入搜索仅限非编辑态（此处已保证非编辑态）
      if (swipe === 'down') {
        markGestureSwiped(page);
        start.swiped = true;
        start.swipeDown = true;
        return 'search';
      }
    }
    // 已判定为翻页/下滑手势：整段保持手势语义
    if (start.swiped) return 'none';

    // 非编辑态必须先长按才能拖动。否则手指轻微位移就会被当成拖拽，
    // 页面进入 editing 并吞掉这次 tap（之后点图标只会弹设置面板）。
    if (!page._itemDidLongPress && !page.data.editing) return 'none';

    const minDistance = page._itemDidLongPress ? 3 : MOVE_TOLERANCE;
    // 编辑态直接按住即可拖（不等 160ms 判定窗口），手感更接近 iPhone
    const minTime = (page._itemDidLongPress || page.data.editing) ? 0 : 160;
    if (distance < minDistance || Date.now() - start.time < minTime) return 'none';

    start.moved = true;
    start.switchX = touch.clientX;
    markGestureSwiped(page);
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  }
  return 'drag';
}

// 桌面图标 touchend 的手势收尾：清长按、记录 swiped、提取落点、判定是否进搜索。
// 返回 { start, point, shouldSearch }；reset 构造与拖拽结算由调用方（index.js）负责。
function onItemTouchEnd(page, e) {
  const start = page._touchStart;
  page._touchStart = null;
  const touch = e && e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : null;
  // 某些机型 touchcancel / 快速松手 changedTouches 坐标为 0，用最后一次 touchmove 兜底
  const point = (touch && typeof touch.clientX === 'number' && (touch.clientX !== 0 || touch.clientY !== 0))
    ? { x: touch.clientX, y: touch.clientY }
    : (page._lastDragPoint || { x: 0, y: 0 });
  page._cancelLongPress();
  if (start && start.swiped) page._itemSwipedAt = Date.now();

  let shouldSearch = false;
  if (start && start.swipeDown && !page.data.searchOpen && !page.data.editing) {
    const dy = point.y - start.y;
    const dx = point.x - start.x;
    shouldSearch = dy > 60 && dy > Math.abs(dx) * 1.2 && Date.now() - start.time < 1200;
  }
  return { start: start, point: point, shouldSearch: shouldSearch };
}

// 文件夹内图标 touchmove：只做手势判定，返回 action（文件夹无下滑进搜索）。
function onFolderItemTouchMove(page, e) {
  const s = page._folderDrag;
  if (!s || !page.data.folder) return 'none';
  const touch = e.touches[0];
  page._folderLastPoint = { x: touch.clientX, y: touch.clientY };
  const dx = touch.clientX - s.x;
  const dy = touch.clientY - s.y;
  if (!s.moved) {
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (!page._folderItemDidLongPress && !s.swiped) {
      const swipe = detectSwipe(s, e);
      if (swipe === 'horizontal') {
        markGestureSwiped(page);
        s.swiped = true;
        const count = page.data.folderPages.length;
        const p = page.data.folderCurrent + (dx < 0 ? 1 : -1);
        if (p >= 0 && p < count) {
          page._folderSwipedAt = Date.now();
          page.setData({ folderCurrent: p }, function () { page.measureRects(); });
        }
        return 'flip';
      }
      // 向上滑动：不响应；按满 1 秒后仍可拖动
      if (swipe === 'up') {
        markGestureSwiped(page);
        s.swiped = true;
        return 'swallow';
      }
    }
    if (s.swiped) return 'none';
    // 文件夹内同样要求先长按/已处于编辑态，避免轻移把点击吞成拖动
    if (!page._folderItemDidLongPress && !page.data.folderEditing) return 'none';
    const minDistance = page._folderItemDidLongPress ? 3 : MOVE_TOLERANCE;
    const minTime = page._folderItemDidLongPress ? 0 : 160;
    if (distance < minDistance || Date.now() - s.time < minTime) return 'none';
    s.moved = true;
    markGestureSwiped(page);
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' });
  }
  return 'drag';
}

module.exports = {
  MOVE_TOLERANCE: MOVE_TOLERANCE,
  HORIZONTAL_SWIPE_THRESHOLD: HORIZONTAL_SWIPE_THRESHOLD,
  detectSwipe: detectSwipe,
  onHomeTouchMove: onHomeTouchMove,
  resetGestureGuard: resetGestureGuard,
  markGestureSwiped: markGestureSwiped,
  isGestureSwiped: isGestureSwiped,
  onItemTouchStart: onItemTouchStart,
  onItemTouchMove: onItemTouchMove,
  onItemTouchEnd: onItemTouchEnd,
  onFolderItemTouchMove: onFolderItemTouchMove
};
