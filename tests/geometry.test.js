/**
 * 几何判定回归测试骨架（P0.3）
 * 运行：node tests/geometry.test.js
 * 当前：全部 skip，退出码 0，保证阶段零校验可跑。
 * 阶段三：填充「真实断言」区，输入/期望直接取 doc/系统重构/基线快照.md 的 16 组样例；
 *         任何断言失败 → process.exitCode = 1。
 */

'use strict';
const assert = require('assert');
const geo = require('../src/services/geometry.js');

let passed = 0;
let skipped = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS  ' + name);
  } catch (e) {
    failed++;
    console.error('  FAIL  ' + name + '\n        ' + (e && e.message ? e.message : e));
    process.exitCode = 1;
  }
}
function skip(name) {
  skipped++;
  console.log('  SKIP  ' + name + '  [待阶段三填充]');
}

// ---------- 基线样例（与 doc/系统重构/基线快照.md 第 1 节完全一致） ----------
const rects = [
  { left: 20,  right: 100, top: 200, bottom: 300 },
  { left: 120, right: 200, top: 200, bottom: 300 },
  { left: 220, right: 300, top: 200, bottom: 300 },
  { left: 320, right: 400, top: 200, bottom: 300 },
  { left: 20,  right: 100, top: 320, bottom: 420 },
  { left: 120, right: 200, top: 320, bottom: 420 }
];
const ids = ['a', 'b', 'c', 'd', 'e', 'f'];

const dockRects = [
  { left: 28,  right: 88,  top: 700, bottom: 760 },
  { left: 112, right: 172, top: 700, bottom: 760 },
  { left: 196, right: 256, top: 700, bottom: 760 },
  { left: 280, right: 340, top: 700, bottom: 760 }
];

const folderRects = [
  { left: 20,  right: 90,  top: 200, bottom: 290 },
  { left: 110, right: 180, top: 200, bottom: 290 },
  { left: 200, right: 270, top: 200, bottom: 290 },
  { left: 20,  right: 90,  top: 310, bottom: 400 }
];
const folderIds = ['a', 'b', 'c', 'd'];

// ---------- 真实断言：输入与期望逐条取自 基线快照.md 第 2 节（冻结期望） ----------
console.log('geometry.test.js');

test('测试骨架可运行：基线样例结构有效（6 + 4 + 4 个 rect）', function () {
  assert.strictEqual(rects.length, 6);
  assert.strictEqual(dockRects.length, 4);
  assert.strictEqual(folderRects.length, 4);
  assert.strictEqual(ids.length, rects.length);
  assert.strictEqual(folderIds.length, folderRects.length);
});

// findDropIndex(rects, ids, x, y, selfIndex)
test('#1  findDropIndex  130,250,self=0  → 0', function () {
  assert.strictEqual(geo.findDropIndex(rects, ids, 130, 250, 0), 0);
});
test('#2  findDropIndex  190,250,self=0  → 1', function () {
  assert.strictEqual(geo.findDropIndex(rects, ids, 190, 250, 0), 1);
});
test('#3  findDropIndex  30,250,self=2   → 0', function () {
  assert.strictEqual(geo.findDropIndex(rects, ids, 30, 250, 2), 0);
});
test('#4  findDropIndex  290,250,self=0  → 2', function () {
  assert.strictEqual(geo.findDropIndex(rects, ids, 290, 250, 0), 2);
});
test('#5  findDropIndex  空 rects        → -1', function () {
  assert.strictEqual(geo.findDropIndex([], ids, 100, 100, 0), -1);
});
test('#6  findDropIndex  仅自身          → 1（当前真实行为，非 0）', function () {
  assert.strictEqual(geo.findDropIndex([rects[0]], ['a'], 60, 250, 0), 1);
});

// findDockDropIndex(dockRects, x, y, selfIndex)
test('#7  findDockDropIndex  120,730,self=0 → 0', function () {
  assert.strictEqual(geo.findDockDropIndex(dockRects, 120, 730, 0), 0);
});
test('#8  findDockDropIndex  240,730,self=0 → 2', function () {
  assert.strictEqual(geo.findDockDropIndex(dockRects, 240, 730, 0), 2);
});
test('#9  findDockDropIndex  35,730,self=3  → 0', function () {
  assert.strictEqual(geo.findDockDropIndex(dockRects, 35, 730, 3), 0);
});

// findCoverIndex(rects, ids, x, y, selfId)
test('#10 findCoverIndex  160,231,self=a → 1', function () {
  assert.strictEqual(geo.findCoverIndex(rects, ids, 160, 231, 'a'), 1);
});
test('#11 findCoverIndex  160,300,self=a → -1', function () {
  assert.strictEqual(geo.findCoverIndex(rects, ids, 160, 300, 'a'), -1);
});
test('#12 findCoverIndex  60,231,self=a  → -1（排除自身）', function () {
  assert.strictEqual(geo.findCoverIndex(rects, ids, 60, 231, 'a'), -1);
});

// findFolderDropIndex(rects, ids, x, y, selfIndex)
test('#13 findFolderDropIndex  160,250,self=0 → 1', function () {
  assert.strictEqual(geo.findFolderDropIndex(folderRects, folderIds, 160, 250, 0), 1);
});
test('#14 findFolderDropIndex  120,250,self=0 → 1', function () {
  assert.strictEqual(geo.findFolderDropIndex(folderRects, folderIds, 120, 250, 0), 1);
});
test('#15 findFolderDropIndex  145,300,self=0 → 1', function () {
  assert.strictEqual(geo.findFolderDropIndex(folderRects, folderIds, 145, 300, 0), 1);
});
test('#16 findFolderDropIndex  空 rects       → -1', function () {
  assert.strictEqual(geo.findFolderDropIndex([], [], 100, 100, 0), -1);
});

test('judgePoint(123,456) → {x:123,y:456}', function () {
  assert.deepStrictEqual(geo.judgePoint(123, 456), { x: 123, y: 456 });
});

console.log('\n汇总: PASS=' + passed + '  SKIP=' + skipped + '  FAIL=' + failed);
