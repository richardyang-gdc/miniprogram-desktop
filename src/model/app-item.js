/**
 * 统一图标模型（阶段一临时版）
 *
 * 阶段一：toLegacy / fromLegacy 为身份映射（原样返回），保证旧存储结构与现网完全一致。
 * 阶段二：扩展为完整 AppItem { id, name, kind, icon, style, data } 与 sync 镜像字段。
 * 这里先建立稳定入口，让阶段一的 storage 双写不依赖尚不存在的阶段二函数。
 */

// 阶段一：身份映射，原样返回（不做任何字段改写）
function toLegacy(item) {
  return item;
}
function fromLegacy(item) {
  return item;
}

// 数组版：逐项映射，保持引用语义与顺序
function toLegacyList(list) {
  return (list || []).map(toLegacy);
}
function fromLegacyList(list) {
  return (list || []).map(fromLegacy);
}

module.exports = {
  toLegacy: toLegacy,
  fromLegacy: fromLegacy,
  toLegacyList: toLegacyList,
  fromLegacyList: fromLegacyList
};
