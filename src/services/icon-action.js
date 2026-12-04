/**
 * 图标激活管线（阶段 2：行为收口 + 闸门唯一主人）
 *
 * 全部图标点击的分派、闸门、编辑态路由都收口在这里；handler 只声明
 * capabilities 与 activate，页面入口只做事件守卫后调本管线。
 *
 * 职责：
 * 1. detectKind → 取 handler（未注册 kind 用 unknown 空壳兜底）
 * 2. 编辑态路由：editBehavior==='settings' 的类型直接开设置面板（不写死 kind 名）
 * 3. 闸门：external 类型由 jump-gate 唯一置位；busy 丢弃、非 launched 立即解锁
 * 4. 适配器：把 page 方法包成 io 回调注入 handler，切断 item-kinds → launcher 循环依赖
 *
 * 不碰 WXML / drag.js / gesture.js / storage / onShow（onShow 的 _endJump 是生命周期解锁例外）。
 */

const appItem = require('../model/app-item.js');
const kinds = require('../registry/item-kinds.js');
const jumpGate = require('./jump-gate.js');
const launcher = require('./launcher.js');

/**
 * activate(page, item, ctx)
 * ctx: { editing, container, longPressed, source }
 *   container: 'desktop' | 'dock' | 'search' | 'folder' —— 参与 folder handler 的分支判定
 *   longPressed / source 仅显式化，事件层已拦截
 */
function activate(page, item, ctx) {
  if (!item) return { action: 'ignored' };
  const c = ctx || {};
  const kind = appItem.detectKind(item);
  // unknown handler 已在阶段 2 注册；无 kind 字段的老数据由 detectKind 兜底 miniapp，不落这里。
  const handler = kinds.get(kind) || kinds.get('unknown');
  if (!handler) return { action: 'ignored' };
  const cap = handler.capabilities || {};

  const isExternal = !!cap.external;
  // 是否参与连点闸门：外跳类型（小程序/文章）+ 声明了 gateMs 的内置功能（设置/定时）。
  // 拆出这个概念是为了让「内置↔外跳」混点共用同一闸门：先点谁都只响应第一个。
  const isGated = isExternal || (typeof cap.gateMs === 'number' && cap.gateMs > 0);

  // 编辑态：声明式路由，不写 kind 名。必须真的打开设置面板。
  // system / folder / timer 声明 editBehavior==='activate'，编辑态仍走各自 activate（保持现状）。
  if (c.editing && cap.editBehavior === 'settings') {
    if (page && typeof page.openSetting === 'function') {
      page.openSetting(JSON.parse(JSON.stringify(item)));
    }
    return { action: 'settings' };
  }

  // 闸门：全仓唯一置位点在这里。busy 直接丢弃，不发包、不弹窗、不响应。
  // 注意：编辑态的 system/timer 也走闸门（editBehavior==='activate'，未在上面 settings
  // 分支 return），连点开两次面板同样要拦；folder 无 gateMs，仍保持原行为不参与闸门。
  if (isGated && jumpGate.isBusy(page)) return { action: 'busy' };
  if (isExternal && cap.needsTapState) {
    jumpGate.begin(page);                        // 外跳：长闸门，靠 fail/cancel/onShow 解锁
  } else if (!isExternal && cap.gateMs > 0) {
    jumpGate.beginShort(page, cap.gateMs);       // 内置：短闸门，定时自动解锁
  }

  // 适配器：把 page 方法包成 io 回调；handler 一律拿到 ctx，不直接摸 page._xxx。
  const io = {
    touchRecent: function (id) {
      if (cap.trackRecent && page && typeof page._touchRecent === 'function') page._touchRecent(id);
    },
    refreshVisible: function () {
      if (page && typeof page.refreshVisible === 'function') page.refreshVisible();
    },
    clearTapDedup: function () {
      if (page && typeof page._clearTapDedup === 'function') page._clearTapDedup();
    },
    endJump: function () { jumpGate.end(page); }
  };

  const res = handler.activate(item, {
    page: page,
    editing: c.editing,
    container: c.container,
    longPressed: c.longPressed,
    launchMiniApp: function (miniItem) {
      return launcher.launchMiniProgram(miniItem, io);
    },
    touchRecent: io.touchRecent,
    clearTapDedup: io.clearTapDedup,
    endJump: io.endJump
  }) || { action: 'launched' };

  // 本地提示类分支（无链接 / 版本不支持 / 无文章地址）立即解锁，不锁满 3 秒。
  // 真实跳转返回 launched：fail / cancel / success(res.cancel) 由 handler 内 ctx.endJump() 解锁；
  // 跳走后由页面 onShow 生命周期解锁。
  if (isExternal && res.action !== 'launched') jumpGate.end(page);
  return res;
}

module.exports = {
  activate: activate
};
