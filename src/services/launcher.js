/**
 * 跳转分发（阶段二）
 *
 * 所有图标点击的跳转分支统一收口到这里，页面只做编排：
 * - miniapp：短链优先、AppID 兜底、无链接弹配置提示、cancel 静默；保持现有行为逐字不变。
 * - article：handler 自带 launch（微信官方 API 直跳），由注册表实现。
 * - folder / system：返回 action 交页面处理（打开文件夹 / 触发 Feature action）。
 * - widget 空壳与未注册 kind：友好提示，不白屏。
 */

const kinds = require('../registry/item-kinds.js');
const systemFeatures = require('../registry/system-features.js');

/**
 * launch(item, page)
 * 返回 { action: 'launched'|'folder'|'system'|'unsupported'|'invalid' }
 * miniapp 的跳转在内部异步完成，成功回调通过 page 调用。
 */
function launch(item, page) {
  if (!item) return { action: 'invalid' };
  const kind = item.kind || (systemFeatures.isSystem(item.id) ? 'system' : (item.type === 'folder' ? 'folder' : 'miniapp'));

  if (kind === 'folder') return { action: 'folder' };
  if (kind === 'system') return { action: 'system' };

  const handler = kinds.get(kind);
  // miniapp 是首个已实现的类型（跳转逻辑在本文件，注册表无需 launch）。
  if (kind === 'miniapp') {
    launchMiniApp(item, page);
    return { action: 'launched' };
  }
  // 阶段四：article 等类型在注册表提供 launch，走微信官方 API 直跳。
  if (handler && typeof handler.launch === 'function') {
    handler.launch(item, page);
    return { action: 'launched' };
  }
  // 空壳/未注册类型：不白屏，明确提示
  wx.showModal({
    title: '暂不支持',
    content: '「' + (handler ? handler.label : '该类型') + '」图标即将支持，请先在设置中更换为小程序。',
    showCancel: false
  });
  return { action: 'unsupported' };
}

// 原 launchApp 逻辑逐字迁入：短链优先、AppID 兜底、cancel/TAP gesture 静默
function launchMiniApp(item, page) {
  const that = page || {};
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
    return;
  }

  // 置位跳转闸门：从这一刻到 fail / 返回本页（onShow）为止，页面会丢弃其它图标的点击。
  // 必须放在真正发起跳转前一行——此前的分支（未配置链接）只是本地提示，不该上锁。
  if (typeof that._beginJump === 'function') that._beginJump();

  wx.navigateToMiniProgram(Object.assign({
    success() {
      if (typeof that._touchRecent === 'function') that._touchRecent(item.id);
      if (typeof that.refreshVisible === 'function') that.refreshVisible();
    },
    fail(err) {
      // 本次跳转已结束：先解闸门，让用户能立刻点别的图标。
      // 无论下面静默还是弹窗都要解，否则真实失败会锁住 3 秒。
      if (typeof that._endJump === 'function') that._endJump();
      const msg = err && err.errMsg ? err.errMsg : '';
      if (/cancel/i.test(msg)) return;
      if (/TAP gesture|user interaction/i.test(msg)) {
        // 偶发「非用户点击」拒绝：清掉本次点击标记，让紧随的真实 tap 能补跳。
        // 不能等下一次触摸——这次真实 tap 马上就要到了。
        if (typeof that._clearTapDedup === 'function') that._clearTapDedup();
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
}

module.exports = {
  launch: launch,
  launchMiniApp: launchMiniApp
};
