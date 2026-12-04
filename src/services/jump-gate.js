/**
 * 跳转闸门封装
 *
 * 阶段 1：只提供三函数封装，不改变任何置位主人；page 的 launchApp 检查与
 * launcher 内置位维持现状。阶段 2 起由 icon-action 管线独占调用。
 *
 * 所有函数对 page 为空 / 方法不存在做 no-op，便于纯逻辑测试。
 */

function isBusy(page) {
  return !!(page && typeof page._isJumping === 'function' && page._isJumping());
}

function begin(page) {
  if (page && typeof page._beginJump === 'function') page._beginJump();
}

function end(page) {
  if (page && typeof page._endJump === 'function') page._endJump();
}

module.exports = {
  isBusy: isBusy,
  begin: begin,
  end: end
};
