/**
 * 图标激活管线（阶段 1 骨架 = 行为零变化过渡态）
 *
 * 两个页面入口只做事件守卫（id / dragging / longPress / 同触摸去重 / 找到 item），
 * 分派全部收口到这里，按 ctx.container 原样复刻现状顺序：
 *   container !== 'folder'：system → folder → editing → launch
 *   container === 'folder'：system → folderEditing → launch（无 folder 分支）
 *
 * 阶段 1 约束（不要越界）：
 * - handler 尚未搬入注册表，分派是逐字复刻，不是 handler.activate；
 * - 闸门仍由 page.launchApp 的检查 + launcher 内置位持有，管线不碰；
 * - 不改 WXML / drag.js / gesture.js / storage / onShow。
 * 阶段 2 才把分派换成 handler、切换闸门主人。
 */

const appItem = require('../model/app-item.js');
const systemFeatures = require('../registry/system-features.js');

function clone(item) {
  return JSON.parse(JSON.stringify(item));
}

function activate(page, item, ctx) {
  if (!item) return { action: 'ignored' };
  const c = ctx || {};
  const kind = appItem.detectKind(item);

  // 系统功能图标：行为由 system-features 注册表 launch 决定，编辑态也不进设置
  if (kind === 'system') {
    const feature = systemFeatures.get(item.id);
    if (feature && typeof feature.launch === 'function') {
      feature.launch(page, item);
      return { action: 'system' };
    }
    return { action: 'ignored' };
  }

  // 文件夹：只有非文件夹容器才打开面板；文件夹内无此分支（原入口不允许嵌套）
  if (c.container !== 'folder' && kind === 'folder') {
    page.setFolder(clone(item), { editing: c.editing });
    return { action: 'folder' };
  }

  // 编辑态：打开设置面板（桌面用 data.editing，文件夹用 data.folderEditing）
  if (c.editing) {
    page.openSetting(clone(item));
    return { action: 'settings' };
  }

  // 非编辑态：跳转仍走 page.launchApp，闸门保持现状（阶段 2 才收口）
  if (page && typeof page.launchApp === 'function') return page.launchApp(item);
  return { action: 'ignored' };
}

module.exports = {
  activate: activate
};
