/**
 * 统一图标模型 AppItem（阶段二）
 *
 * 权威结构：{ id, name, kind, icon, style:{glyph,from,to}, data:{...} }
 *
 * 关键约束（红线：不改交互语义 / WXML 图标渲染零改动）：
 * - 现有扁平字段（type/children/link/demo/system/glyph/from/to）作为「镜像字段」
 *   与权威结构共存于同一对象，由 sync() 保持两者一致。
 * - 因此现有数百处读写扁平字段的代码与 WXML 绑定无需改动；
 *   新增逻辑统一用 item.kind 判定，新类型只需在 item-kinds 注册。
 * - toLegacy() 剥离 kind/style/data，供旧 key 双写，保证旧版代码读到原始结构。
 */

const kinds = require('../registry/item-kinds.js');
const systemFeatures = require('../registry/system-features.js');
const idUtil = require('../utils/id.js');

function isObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

// kind.fields 中的自定义字段（如文章 url）同样纳入权威 data，
// 避免只有扁平镜像、导出后新设备读不到。
function extraKeys(kind) {
  const handler = kinds.get(kind);
  if (!handler || !Array.isArray(handler.fields)) return [];
  return handler.fields.map(function (f) { return f && f.key ? f.key : null; }).filter(Boolean);
}

// 判定 kind（阶段 4：未知类型显式化）
// - 显式声明的 kind：已注册则原样返回；未注册则返回 'unknown'（不再静默兜底 miniapp，避免脏数据被当成小程序外跳）。
// - 没有 kind 字段的老数据：继续按旧扁平字段推断并兜底 miniapp（红线：全量老数据依赖这条，不得改成 unknown）。
function detectKind(item) {
  if (!isObject(item)) return 'miniapp';
  if (typeof item.kind === 'string') return kinds.has(item.kind) ? item.kind : 'unknown';
  if (systemFeatures.isSystem(item.id) || item.system === true) return 'system';
  if (item.type === 'folder' || Array.isArray(item.children)) return 'folder';
  return 'miniapp';
}

/**
 * fromLegacy：旧扁平对象 → AppItem。
 * 保留全部旧字段（镜像），补上 kind/style/data 权威字段。
 * 往返无损：fromLegacy → sync → toLegacy 得到与原始扁平对象一致的字段集。
 */
function fromLegacy(item) {
  if (!isObject(item)) return item;
  const kind = detectKind(item);
  const result = clone(item);
  const style = {};
  ['glyph', 'from', 'to'].forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(result, k)) style[k] = result[k];
  });
  const data = {};
  ['link', 'demo'].forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(result, k)) data[k] = result[k];
  });
  extraKeys(kind).forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(result, k)) data[k] = result[k];
  });
  if (kind === 'folder') {
    data.children = Array.isArray(result.children)
      ? result.children.map(fromLegacy) : [];
  }
  if (kind === 'system') {
    // 系统功能的行为由注册表 launch 决定；data.action 仅作旧字段兼容保留
    data.action = result.action || '';
  }
  result.kind = kind;
  result.style = style;
  result.data = data;
  return result;
}

/**
 * sync：权威字段 → 扁平镜像字段（原地同步，幂等）。
 * 只在写入 state 的出口调用：storage.saveState、页面 _commit / saveSetting 写回后。
 */
function sync(item) {
  if (!isObject(item)) return item;
  const kind = detectKind(item);
  item.kind = kind;

  const data = isObject(item.data) ? item.data : {};
  const style = isObject(item.style) ? item.style : {};
  const has = function (obj, k) { return Object.prototype.hasOwnProperty.call(obj, k); };

  // 宽松输入兼容：权威字段缺失时，从现有扁平镜像补齐，避免 sync 反向清空数据
  ['glyph', 'from', 'to'].forEach(function (k) {
    if (!has(style, k) && has(item, k)) style[k] = item[k];
  });
  ['link', 'demo'].forEach(function (k) {
    if (!has(data, k) && has(item, k)) data[k] = item[k];
  });
  const extras = extraKeys(kind);
  extras.forEach(function (k) {
    if (!has(data, k) && has(item, k)) data[k] = item[k];
  });
  if (kind === 'folder' && !Array.isArray(data.children) && Array.isArray(item.children)) {
    data.children = item.children;
  }
  if (kind === 'system' && !data.action) data.action = '';
  item.style = style;
  item.data = data;

  // 权威 → 镜像：type 与 style/data 字段
  item.type = kind === 'folder' ? 'folder' : 'app';
  ['glyph', 'from', 'to'].forEach(function (k) {
    if (has(style, k)) item[k] = style[k];
  });
  ['link', 'demo'].forEach(function (k) {
    if (has(data, k)) item[k] = data[k];
  });
  extras.forEach(function (k) {
    if (has(data, k)) item[k] = data[k];
  });
  if (kind === 'folder') {
    // 页面 / 拖拽改的始终是扁平镜像 children（splice / concat / 整体替换），
    // 若这里用 data.children 重建，改动会在下次 saveState 时被覆盖回去：
    // 典型症状＝从文件夹拖出图标后，桌面有了新的一份、文件夹里那份却还在（同名重复）。
    // 所以以 children 为源重建，并让两者共用同一数组，两个视图从此不会分叉。
    const source = Array.isArray(item.children) ? item.children
      : (Array.isArray(data.children) ? data.children : []);
    const synced = source.map(sync);
    item.children = synced;
    data.children = synced;
  }
  if (kind === 'system') item.system = true;

  return item;
}

// 数组版同步：pages 是二维数组 [[item]]，dock 是一维 [item]，都支持
function syncList(list) {
  return (list || []).map(function (entry) {
    if (Array.isArray(entry)) return entry.map(sync);
    return sync(entry);
  });
}

// 页内 items 同步（v4 的 pages 是页对象，items 直接传进来）
function syncItems(items) {
  return (Array.isArray(items) ? items : []).map(sync);
}

/**
 * toLegacy：剥离权威字段，还原旧扁平结构（旧 key 双写用）。
 * 文件夹 children 递归剥离。
 */
function toLegacy(item) {
  if (!isObject(item)) return item;
  const out = {};
  Object.keys(item).forEach(function (k) {
    if (k === 'kind' || k === 'style' || k === 'data') return;
    out[k] = clone(item[k]);
  });
  if (Array.isArray(out.children)) out.children = out.children.map(toLegacy);
  return out;
}

// fromLegacy 数组版：pages 二维 / dock 一维均支持（递归处理文件夹 children）
function fromLegacyList(list) {
  return (list || []).map(function (entry) {
    if (Array.isArray(entry)) return entry.map(fromLegacy);
    return fromLegacy(entry);
  });
}

// toLegacy 数组版：pages 二维 / dock 一维均支持，剥离全部权威字段
function toLegacyList(list) {
  return (list || []).map(function (entry) {
    if (Array.isArray(entry)) return entry.map(toLegacy);
    return toLegacy(entry);
  });
}

/**
 * create：按 kind handler 的 defaults 创建新图标，生成 id 并完成同步。
 */
function create(kind, overrides) {
  const handler = kinds.get(kind) || kinds.get('miniapp');
  const base = handler.defaults();
  // 必须显式带 kind：否则 fromLegacy 会按旧扁平字段推断成 miniapp，
  // 导致新类型的扩展字段进不了权威 data。
  const item = Object.assign({}, base, overrides || {}, { kind: handler.id });
  if (!item.id) item.id = idUtil.makeItemId('app');
  return sync(fromLegacy(item));
}

/**
 * validate：委托 kind handler；未注册 kind 返回明确错误，不白屏。
 */
function validate(item) {
  if (!isObject(item)) return { ok: false, error: '图标数据无效' };
  const handler = kinds.get(item.kind || detectKind(item));
  if (!handler) return { ok: false, error: '未知图标类型' };
  if (typeof handler.validate === 'function') return handler.validate(item);
  return { ok: true };
}

module.exports = {
  detectKind: detectKind,
  create: create,
  validate: validate,
  sync: sync,
  syncList: syncList,
  syncItems: syncItems,
  fromLegacy: fromLegacy,
  fromLegacyList: fromLegacyList,
  toLegacy: toLegacy,
  toLegacyList: toLegacyList
};
