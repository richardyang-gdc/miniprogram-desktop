/**
 * 小程序跳转适配层（阶段 2 收口后）
 *
 * 所有图标点击的分派与闸门已由 icon-action 管线统一持有；本文件只负责
 * 「把一条 miniapp 图标数据翻译成 wx.navigateToMiniProgram 调用」，不再：
 * - 分派 kind（launch() 已删除，交 item-kinds 的 handler.activate）
 * - 置位/解锁跳转闸门（交 jump-gate，经管线统一调用）
 * - require item-kinds（避免循环依赖）
 *
 * 行为保持逐字不变：短链优先、AppID 兜底、无链接弹配置提示、cancel 静默、
 * TAP gesture 被拒清去重标记、真实失败仍弹窗。
 */

/**
 * launchMiniProgram(item, io)
 * io: { touchRecent(id), refreshVisible(), clearTapDedup(), endJump() }
 * 由 icon-action 管线把 page 方法适配成 io 回调注入。
 * 返回 { action: 'launched'|'invalid' }
 * 注意：本地提示走 invalid（管线据此立即解锁），不锁满 3 秒。
 */
function launchMiniProgram(item, io) {
  const i = io || {};
  const name = item.name || '该小程序';
  const link = (item.link || '').trim();
  const appid = (item.appid || '').trim();

  const params = {};
  if (link && !/^wx[0-9a-f]{16}$/i.test(link)) {
    params.shortLink = link;
  } else if (appid || link) {
    params.appId = appid || link;
  } else {
    wx.showModal({
      title: '未配置小程序链接：' + name,
      content: '编辑模式下点该图标，在「小程序链接」里粘贴从目标小程序右上角「···」→「复制链接」得到的链接，保存后即可点击跳转。',
      showCancel: false
    });
    return { action: 'invalid' };
  }

  wx.navigateToMiniProgram(Object.assign({
    success: function () {
      if (typeof i.touchRecent === 'function') i.touchRecent(item.id);
      if (typeof i.refreshVisible === 'function') i.refreshVisible();
    },
    fail: function (err) {
      // 本次跳转已结束：先解闸门，让用户能立刻点别的图标。
      if (typeof i.endJump === 'function') i.endJump();
      const msg = err && err.errMsg ? err.errMsg : '';
      if (/cancel/i.test(msg)) return;
      if (/TAP gesture|user interaction/i.test(msg)) {
        // 偶发「非用户点击」拒绝：清掉本次点击标记，让紧随的真实 tap 能补跳。
        if (typeof i.clearTapDedup === 'function') i.clearTapDedup();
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

  return { action: 'launched' };
}

// 兼容旧名：迁移期保留别名，避免遗漏的调用点出错。
function launchMiniApp(item, io) {
  return launchMiniProgram(item, io);
}

module.exports = {
  launchMiniProgram: launchMiniProgram,
  launchMiniApp: launchMiniApp
};
