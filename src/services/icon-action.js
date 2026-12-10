/**
 * 图标激活管线（阶段 2：行为收口 + 闸门唯一主人）
 *
 * 全部图标点击的分派、闸门、编辑态路由都收口在这里；handler 只声明
 * capabilities 与 activate，页面入口只做事件守卫后调本管线。
 *
 * 职责：
 * 1. detectKind → 取 handler（未注册 kind 用 unknown 空壳兜底）
 * 2. 闸门：全仓唯一主人。所有可交互图标（含编辑态 settings 分支）先过闸门，
 *    busy 丢弃、非 launched 立即解锁 —— 闸门检查必须在任何 return 分支之前。
 * 3. 编辑态路由：editBehavior==='settings' 的类型开设置面板（不写死 kind 名）
 * 4. 适配器：把 page 方法包成 io 回调注入 handler，切断 item-kinds → launcher 循环依赖
 *
 * 不碰 WXML / drag.js / gesture.js / storage / onShow（onShow 的 _endJump 是生命周期解锁例外）。
 */

const appItem = require('../model/app-item.js');
const kinds = require('../registry/item-kinds.js');
const jumpGate = require('./jump-gate.js');
const launcher = require('./launcher.js');
const pay = require('../modules/pay/index.js');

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
  // 是否参与连点闸门：外跳类型（小程序/文章）+ 声明了 gateMs 的内置功能（设置/定时）
  // + 编辑态走 settings 路由的类型（小程序/文章等，点开会弹设置面板）。
  // 关键修复：编辑态 settings 分支过去在闸门之前 return，绕过了闸门，导致编辑态
  // Dock 连点「内置 + 小程序」时第二次照样生效、两个面板都弹。闸门检查必须前移到
  // 任何 return 之前，让所有会弹面板/外跳的图标共用同一闸门：先点谁都只响应第一个。
  // folder 既非 external 也无 gateMs、编辑态走 activate，仍保持原行为不参与闸门。
  const editSettings = !!c.editing && cap.editBehavior === 'settings';
  const isGated = isExternal || editSettings || (typeof cap.gateMs === 'number' && cap.gateMs > 0);

  // 闸门：全仓唯一置位点在这里。busy 直接丢弃，不发包、不弹窗、不响应。
  if (isGated && jumpGate.isBusy(page)) return { action: 'busy' };

  // ── 解锁闸门（第 10/13 项：全仓唯一解锁判定落点）──────────────────────
  // 编辑态不校验解锁（编辑态只打开设置面板，不改变功能可用性）；
  // 非系统功能（小程序/文章/文件夹）不参与；settings/system_admin 无 scope 不参与。
  // 同步快路径：hasAccess=true（试用期/闸关/本机权益命中）→ 立即走原流程，返回结构逐字不变；
  // 异步补全路径：hasAccess=false → hasAccessAsync 补全（联机联网/单机判否），通过才执行。
  // 被解锁拦截时不置 jumpGate，避免误锁下一次点击。
  const unlockScope = (!c.editing && kind === 'system') ? pay.scopeOfItem(item.id) : null;
  if (unlockScope && !pay.hasAccess(unlockScope)) {
    return pay.hasAccessAsync(unlockScope).then(function (allowed) {
      if (!allowed) {
        pay.showLocked(page, unlockScope);
        return { action: 'locked' };
      }
      return runActivated();
    }).catch(function () {
      return runActivated(); // 判定异常 → 兜底放行，绝不误伤本机功能
    });
  }

  return runActivated();

  // 后续执行：闸门置位 + 编辑态路由 + handler.activate（同步快路径与异步补全路径共用，DRY）
  function runActivated() {
  // 编辑态 settings 优先判断：此时即使 kind 是 external（小程序/文章），实际只打开本地
  // 设置面板、不会真的外跳，拿不到 onShow/fail 解锁，必须用短闸门自动解锁，不能上长闸门。
  if (editSettings) {
    jumpGate.beginShort(page, 600);
  } else if (isExternal && cap.needsTapState) {
    jumpGate.begin(page);                        // 外跳：长闸门，靠 fail/cancel/onShow 解锁
  } else if (!isExternal && cap.gateMs > 0) {
    jumpGate.beginShort(page, cap.gateMs);       // 内置：短闸门，定时自动解锁
  }

  // 编辑态：声明式路由，不写 kind 名。必须真的打开设置面板。
  // system / folder 声明 editBehavior==='activate'，编辑态仍走各自 activate（保持现状）。
  if (editSettings) {
    if (page && typeof page.openSetting === 'function') {
      page.openSetting(JSON.parse(JSON.stringify(item)));
    }
    return { action: 'settings' };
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
  } // end runActivated
}

module.exports = {
  activate: activate
};
