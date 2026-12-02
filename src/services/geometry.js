// 几何判定层（阶段三 3.2.2 抽离）
// 全部为纯函数：不读 this、不调 setData、不依赖 wx。
// 函数体逐字复制自抽取前 index.js 的五个几何方法，签名按 P0 规划契约（见 基线快照.md）。
// 基线快照 16 组样例为冻结期望值；任何改动导致 tests/geometry.test.js 失败即视为改变行为，立即回退。

// 桌面让位：返回插入槽位 0..rects.length，-1 表示空 rects。ids 参数保留但不参与判定。
function findDropIndex(rects, ids, judgeX, judgeY, selfIndex) {
  const list = rects || [];
  if (!list.length) return -1;
  let nearest = -1;
  let minDist = Infinity;
  for (let i = 0; i < list.length; i++) {
    if (i === selfIndex) continue;
    const r = list[i];
    if (!r) continue;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const dist = (judgeX - cx) * (judgeX - cx) + (judgeY - cy) * (judgeY - cy);
    if (dist < minDist) { minDist = dist; nearest = i; }
  }
  if (nearest < 0) return list.length;

  const r = list[nearest];
  const cx = (r.left + r.right) / 2;
  const after = judgeX > cx;
  let slot = nearest + (after ? 1 : 0);
  // 被拖动的图标本身占位：插入槽位越过自己时要抵消一位
  if (selfIndex >= 0 && slot > selfIndex) slot -= 1;
  const maxSlot = selfIndex >= 0 ? list.length - 1 : list.length;
  return Math.max(0, Math.min(slot, maxSlot));
}

// Dock 横向让位：返回 0..dockRects.length 的插入槽位。
function findDockDropIndex(dockRects, clientX, clientY, selfIndex) {
  const list = dockRects || [];
  if (!list.length) return -1;
  let nearest = -1;
  let minDist = Infinity;
  for (let i = 0; i < list.length; i++) {
    if (i === selfIndex) continue;
    const r = list[i];
    if (!r) continue;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const dist = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
    if (dist < minDist) { minDist = dist; nearest = i; }
  }
  if (nearest < 0) return list.length;
  const r = list[nearest];
  const cx = (r.left + r.right) / 2;
  let slot = nearest + (clientX > cx ? 1 : 0);
  if (selfIndex >= 0 && slot > selfIndex) slot -= 1;
  const maxSlot = selfIndex >= 0 ? list.length - 1 : list.length;
  return Math.max(0, Math.min(slot, maxSlot));
}

// 覆盖合并：浮层中心是否重叠覆盖某图标（重叠区放宽到图标中心 48%）。
// ids 为真实顺序，用 selfId 排除被拖图标自身，避免 splice 后索引错位命中自己。
function findCoverIndex(rects, ids, judgeX, judgeY, selfId) {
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
}

// 文件夹内让位：同一行按左右半边，不同行按上下半边。
function findFolderDropIndex(rects, ids, clientX, clientY, selfIndex) {
  const list = rects || [];
  if (!list.length) return -1;
  let nearest = -1;
  let minDist = Infinity;
  for (let i = 0; i < list.length; i++) {
    if (i === selfIndex) continue;
    const r = list[i];
    if (!r) continue;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const dist = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
    if (dist < minDist) { minDist = dist; nearest = i; }
  }
  if (nearest < 0) return list.length;
  const r = list[nearest];
  const cx = (r.left + r.right) / 2;
  const cy = (r.top + r.bottom) / 2;
  const after = Math.abs(clientY - cy) < (r.bottom - r.top) / 2 && clientX > cx
    ? true
    : (Math.abs(clientX - cx) < (r.right - r.left) / 2 && clientY > cy);
  let slot = nearest + (after ? 1 : 0);
  if (selfIndex >= 0 && slot > selfIndex) slot -= 1;
  const maxSlot = selfIndex >= 0 ? list.length - 1 : list.length;
  return Math.max(0, Math.min(slot, maxSlot));
}

// 浮层已居中于手指触点（translate(-50%,-50%)），判定坐标就是触点本身（恒等映射）。
function judgePoint(clientX, clientY) {
  return { x: clientX, y: clientY };
}

module.exports = {
  findDropIndex: findDropIndex,
  findDockDropIndex: findDockDropIndex,
  findCoverIndex: findCoverIndex,
  findFolderDropIndex: findFolderDropIndex,
  judgePoint: judgePoint
};
