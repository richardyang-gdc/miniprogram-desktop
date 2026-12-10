/**
 * 发行形态开关（联机版 / 单机版）——全项目唯一形态开关
 *
 * 切换发行形态 = 改本文件的 mode + src/app.json 的 pages 注册，共两处（见 doc/系统重构/单机版支持改造.md §2.1/§12）。
 * - online     联机版：调用云函数、云目录叠加出厂策略、云端闸门/VIP。
 * - standalone 单机版：零云调用、只读出厂配置、本地闸门/激活码。
 *
 * 红线：
 * - 不写入 storage、不提供给用户切换；用户能切就会切出不一致状态并引入审核风险。
 * - 不再有 reviewMode 字段（第六轮废弃）：审核包即线上包，写死"审核直通"会让线上也无门槛。
 *   联机版过审靠云端闸门（提审关、过审开），单机版靠新装 30 天试用期（§3.3）。
 */
var MODE = 'online'; // 'online' | 'standalone' —— 切形态发版时只改这一行

function isStandalone() {
  return MODE === 'standalone';
}

function cloudAllowed() {
  return MODE === 'online';
}

module.exports = {
  mode: MODE,
  isStandalone: isStandalone,
  cloudAllowed: cloudAllowed
};
