/**
 * 图标唯一 ID 生成器（技术债清理）
 *
 * 设计原则：
 * - item.id 只作「本机唯一识别」（点击/拖拽/编辑/最近使用/备份快照），
 *   绝不用于跨机导入比对——同一链接在不同手机的 GUID 必然不同。
 *   跨机比对只用 link / url / 内置功能固定 id。
 * - 按类型区分前缀：小程序/文章 app_，文件夹 folder_，便于调试识别。
 * - 小程序环境没有 crypto.randomUUID，用「时间戳(36) + 随机数 + 进程序号」三重防撞，
 *   同一毫秒连续调用也不会重复（实测与单测覆盖）。
 * - 纯函数模块，不依赖 wx，便于 Node 单测。
 */

let seq = 0;

/**
 * 生成一个 GUID 主体（不含前缀）：时间戳36 + 随机段 + 进程序号
 * 形如：lz3k2m9x_a7f3k9x1_02
 */
function guid() {
  seq = (seq + 1) % 0xffffff;
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 10);
  const s = seq.toString(36);
  return t + '_' + r + '_' + s;
}

/**
 * 生成带类型前缀的完整 item id
 * @param {string} prefix 类型前缀：'app' / 'folder'
 */
function makeItemId(prefix) {
  const p = typeof prefix === 'string' && prefix ? prefix : 'app';
  return p + '_' + guid();
}

module.exports = {
  guid: guid,
  makeItemId: makeItemId
};
