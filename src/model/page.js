/**
 * 桌面页模型（state v4）
 *
 * v3 及以前：pages 是裸二维数组 `[[item, item], [item]]`，页只以“第几个”存在，
 * 挂不了页级属性（名称）。v4 给每页一个稳定 id：
 *   pages: [{ id, name, items: [AppItem] }]
 * id 的作用是让名称跟着“页”走，而不是跟着“槽位”走：删掉中间的空页后，
 * 后面的页带着自己的名字上移，不会串名。
 *
 * 本模块只做纯函数：创建 / 兼容读取 / 规整 / 默认名，不读全局状态、不碰 storage。
 */

// 与 utils/apps.js 的 HOME_PAGE_SIZE 保持一致（每页 4 × 5）
const HOME_PAGE_SIZE = 20;

let seq = 0;
function makeId() {
  seq = (seq + 1) % 1e6;
  return 'page_' + Date.now().toString(36) + '_' + seq;
}

// 默认名称：桌面1、桌面2……（用户清空后是空串，不再回填）
function defaultName(index) {
  return '桌面' + (index + 1);
}

/**
 * 创建一页。items 缺省为空数组；id 缺省自动生成。
 * options: { id, name }
 */
function create(items, options) {
  const opts = options || {};
  const page = {
    id: opts.id || makeId(),
    name: typeof opts.name === 'string' ? opts.name : '',
    items: Array.isArray(items) ? items : []
  };
  // 可选：出厂基线的桌面ID。老 v4 页没有该字段，按序号兼容，不重排。
  if (opts.key !== undefined) page.key = opts.key;
  return page;
}

// 判定“已经是 v4 页对象”
function isPage(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.items);
}

// 取页内 items：v4 页对象取 items，v3 裸数组原样返回（兼容旧数据与旧调用方）
function itemsOf(page) {
  if (!page) return [];
  if (Array.isArray(page)) return page;
  return Array.isArray(page.items) ? page.items : [];
}

/**
 * 兼容读取：v3 数组 / v4 对象都接受，统一成 v4。
 * - 数组（旧结构）→ 包成页对象，名称为「桌面N」
 * - 对象（新结构）→ 只补缺失字段，不改已有 id，不清空用户设过的名称（含空串）
 * 幂等：v4 输入再跑一遍，除补空外不改任何内容。
 */
function normalize(pages) {
  const list = Array.isArray(pages) ? pages : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const page = list[i];
    if (isPage(page)) {
      const normalized = {
        id: page.id || makeId(),
        name: typeof page.name === 'string' ? page.name : '',
        items: page.items
      };
      // 桌面ID 是可选元数据：老页没有就不补，有则原样保留
      if (page.key !== undefined) normalized.key = page.key;
      out.push(normalized);
    } else {
      // 旧结构：数组本身就是要保留的 items 引用（后续原地改动才能生效）
      out.push(create(Array.isArray(page) ? page : [], { name: defaultName(i) }));
    }
  }
  if (!out.length) out.push(create([], { name: defaultName(0) }));
  return out;
}

// 拍平所有页的 items（搜索、最近使用、名称校验都用得上）
function flatten(pages) {
  const result = [];
  normalize(pages).forEach(function (page) {
    itemsOf(page).forEach(function (item) { result.push(item); });
  });
  return result;
}

module.exports = {
  HOME_PAGE_SIZE: HOME_PAGE_SIZE,
  create: create,
  isPage: isPage,
  itemsOf: itemsOf,
  normalize: normalize,
  flatten: flatten,
  defaultName: defaultName
};
