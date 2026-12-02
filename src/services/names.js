/**
 * 名称唯一校验（阶段二收口）
 *
 * 覆盖桌面（含文件夹递归 children）+ Dock；excludeId 用于重命名时排除自身。
 * 文件夹只允许一层嵌套（folder 内禁止再放 folder），由 exists 的调用方约束。
 */

function collect(items, result) {
  (items || []).forEach(function (item) {
    if (!item) return;
    result.push(item);
    if (item.kind === 'folder' || item.type === 'folder') {
      collect(item.children || [], result);
    }
  });
  return result;
}

function allItems(pages, dock) {
  const result = [];
  (pages || []).forEach(function (page) { collect(page || [], result); });
  collect(dock || [], result);
  return result;
}

/**
 * exists(name, excludeId, pages, dock)
 * 前两个参数与页面旧签名 _nameExists(name, excludeId) 一致；
 * pages/dock 可由调用方传入，缺省时返回 false（不做全局状态读取）。
 */
function exists(name, excludeId, pages, dock) {
  const target = (name || '').trim().toLowerCase();
  if (!target) return false;
  return allItems(pages, dock).some(function (item) {
    return item.id !== excludeId &&
      ((item.name || '').trim().toLowerCase()) === target;
  });
}

module.exports = {
  exists: exists,
  allItems: allItems,
  collect: collect
};
