/**
 * 功能目录判定（渲染层过滤）——设计 v6 §1.4 / §4.8
 *
 * 显示公式（渲染层过滤，不改 storage、不动 desktop.init.js 基线）：
 *   显示图标 = 该 scope 在 catalog 里 published=true
 *    settings 固定显示（Dock 原位，永不隐藏、不参与上架）
 *   云端不可达 / 无目录 → 回退 products[] 出厂基线（fail-closed，不默认全显示/全隐藏）
 *
 * 注意：只决定「图标是否可见」，不决定「是否可用」（可用走 unlock-gate）。
 * 下架只藏入口，不回收已购权益。
 */

const config = require('./pay.config.js');

function defaultCatalog() {
  return config.products.map(function (p) {
    return {
      featureId: p.featureId,
      scope: p.scope,
      published: true,
      chargeMode: p.chargeMode,
      productId: p.productId,
      goodsPrice: p.goodsPrice,
      priceLabel: p.priceLabel
    };
  });
}

function normalize(catalog) {
  if (!Array.isArray(catalog)) return defaultCatalog();
  // 有目录就按目录；settings 永远不在目录里也不受影响
  return catalog;
}

// catalog 来自 queryEntitlement 返回；为空/异常回退基线
function resolve(catalog) {
  return normalize(catalog);
}

function findProduct(scope, catalog) {
  const list = resolve(catalog);
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].scope === scope) return list[i];
  }
  // 目录里没有 → 回退代码包 products[]
  return config.products.find(function (p) { return p.scope === scope; }) || null;
}

// 功能是否显示（仅按 published；settings 由调用方保证固定可见）
function isPublished(scope, catalog) {
  const row = findProduct(scope, catalog);
  if (!row) return false;          // 无目录记录 → 视为未上架（设计 §4.8）
  return row.published !== false;  // 缺省视为上架，兼容旧数据
}

// 收费模式：pay / video / free，默认取产品配置
function chargeModeOf(scope, catalog) {
  const row = findProduct(scope, catalog);
  return (row && row.chargeMode) || 'free';
}

module.exports = {
  resolve: resolve,
  findProduct: findProduct,
  isPublished: isPublished,
  chargeModeOf: chargeModeOf,
  defaultCatalog: defaultCatalog
};
