/**
 * 几何判定回归测试骨架（P0.3）
 * 运行：node tests/geometry.test.js
 * 当前：全部 skip，退出码 0，保证阶段零校验可跑。
 * 阶段三：填充「真实断言」区，输入/期望直接取 doc/系统重构/基线快照.md 的 16 组样例；
 *         任何断言失败 → process.exitCode = 1。
 */

'use strict';
const assert = require('assert');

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

// ---------- 待填充的断言清单：输入与期望见基线快照第 2 节 ----------
console.log('geometry.test.js');

test('测试骨架可运行：基线样例结构有效（6 + 4 + 4 个 rect）', function () {
  assert.strictEqual(rects.length, 6);
  assert.strictEqual(dockRects.length, 4);
  assert.strictEqual(folderRects.length, 4);
  assert.strictEqual(ids.length, rects.length);
  assert.strictEqual(folderIds.length, folderRects.length);
});

// findDropIndex(rects, ids, x, y, selfIndex)
skip('#1  findDropIndex  130,250,self=0  → 0');
skip('#2  findDropIndex  190,250,self=0  → 1');
skip('#3  findDropIndex  30,250,self=2   → 0');
skip('#4  findDropIndex  290,250,self=0  → 2');
skip('#5  findDropIndex  空 rects        → -1');
skip('#6  findDropIndex  仅自身          → 1');

// findDockDropIndex(dockRects, x, y, selfIndex)
skip('#7  findDockDropIndex  120,730,self=0 → 0');
skip('#8  findDockDropIndex  240,730,self=0 → 2');
skip('#9  findDockDropIndex  35,730,self=3  → 0');

// findCoverIndex(rects, ids, x, y, selfId)
skip('#10 findCoverIndex  160,231,self=a → 1');
skip('#11 findCoverIndex  160,300,self=a → -1');
skip('#12 findCoverIndex  60,231,self=a  → -1');

// findFolderDropIndex(rects, ids, x, y, selfIndex)
skip('#13 findFolderDropIndex  160,250,self=0 → 1');
skip('#14 findFolderDropIndex  120,250,self=0 → 1');
skip('#15 findFolderDropIndex  145,300,self=0 → 1');
skip('#16 findFolderDropIndex  空 rects       → -1');

skip('judgePoint(123,456) → {x:123,y:456}');

console.log('\n汇总: PASS=' + passed + '  SKIP=' + skipped + '  FAIL=' + failed);
