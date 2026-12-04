/**
 * 跳转闸门封装
 *
 * 阶段 1：只提供三函数封装，不改变任何置位主人；page 的 launchApp 检查与
 * launcher 内置位维持现状。阶段 2 起由 icon-action 管线独占调用。
 *
 * 两类闸门共用 page._jumpAt / _isJumping 状态：
 *   begin()      长闸门：外跳小程序/文章，靠 fail/cancel/onShow 解锁 + 3 秒兜底
 *   beginShort() 短闸门：内置功能（设置/定时），本地操作很快结束，定时自动解锁
 *
 * 短闸门到期时用 owner token 比对：期间若被长闸门或其它短闸门重新置位，
 * 时间戳已变，绝不误解除别人的锁（避免"点内置后立刻点小程序"把外跳闸门提前放掉）。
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

/**
 * 内置功能短闸门：置位后在 delay 毫秒自动解锁。
 * owner 为本轮置位的时间戳；到期时只有状态仍是本轮置位才解锁。
 */
function beginShort(page, delay) {
  if (!page || typeof page._beginJump !== 'function') return;
  page._beginJump();
  const token = page._jumpAt;
  const ms = (typeof delay === 'number' && delay > 0) ? delay : 600;
  setTimeout(function () {
    if (page._jumpAt === token && typeof page._endJump === 'function') page._endJump();
  }, ms);
}

module.exports = {
  isBusy: isBusy,
  begin: begin,
  beginShort: beginShort,
  end: end
};
