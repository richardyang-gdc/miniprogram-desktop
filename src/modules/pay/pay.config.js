/**
 * 支付模块配置（按项目改这个文件即可复用，见设计 v6 §3.1）
 *
 * 当前只有一个 scope：layout-tools（恢复 + 导入共用一份权益）。
 * products[] 结构按「多个」搭好，将来新增单独售卖的功能只加一条，不改核心逻辑。
 */
module.exports = {
  // 云开发环境（与 app.js 一致；前端只调云函数，不直连数据库）
  env: 'cloud1-d0g9wlc2c184c5ce4',

  // 云函数名（云函数侧集合名/校验在其自身代码里，前端不感知）
  functions: {
    entitlement: 'queryEntitlement',
    admin: 'adminConfig'
  },

  // ★v6：商品数组。当前仅一项；featureId 对应内置功能注册 id，scope 是权益范围
  products: [
    {
      scope: 'layout-tools',
      featureId: 'restore-import',
      label: '备份与导入',
      productId: '',        // MP 后台道具 ID，第二批支付开通后填
      goodsPrice: 190,      // 分，与 MP 后台道具价一致（价格镜像）
      priceLabel: '1.9 元',
      chargeMode: 'pay'     // pay / video / free；运行时以云端 featureCatalog 为准
    }
  ],

  // 出厂默认 / 云端不可达回退（运行时以云端 runtime_config 为准）
  defaultChannels: { pay: false, video: false },

  // 本机存储 key（独立于 state，不碰 storage.js / 旧 key 双写）
  vipStorageKey: 'pay_vip_state',       // 按 scope 的 map
  adminStorageKey: 'pay_is_admin',      // 仅图标显隐，不参与授权
  openidCacheKey: 'pay_openid',         // 内存优先、本机缓存兜底（供暗号1复制）
  singleTokenKey: 'pay_single_token',   // 看视频一次性 token
  gateEnabledKey: 'pay_gate_enabled',   // ★解锁体系总开关的本机缓存（默认 false=直通）
  // 24 小时本机缓存窗口（秒）：冷启动以云端结果权威重建；窗口内功能点零云调用。
  // 从 7 天缩短为 24 小时：撤销/停用时最多 24 小时即回云端复核，同时防住连点刷调用。
  vipTTL: 24 * 3600,

  // 暗号（全等匹配，不写进任何 UI 文案）
  activationPhrase: '我要激活码',       // 暗号1：复制本机 openid 发管理员
  adminPhrase: '我是管理员',            // 暗号2：校验管理员 → 显示系统管理入口

  // ★可上架内置功能基线（设计 §4.8/§5.8）：注册表里参与上架显隐的功能。
  //   系统管理页上架列表 = 此基线 ∪ 云端 featureCatalog（云端覆盖）；
  //   普通用户/无目录时按此基线显示（settings 恒显、system_admin 不参与上架）。
  //   ★2026-12-08：除 settings 外所有内置功能出厂均 published:false，
  //     上架状态一律以云端目录为准；出厂配置 desktop.init.js 不再预置任何内置功能图标。
  catalogBaseline: [
    { featureId: 'minimalist_timer', scope: 'layout-tools', published: false, chargeMode: 'free', productId: '', goodsPrice: 0, priceLabel: '' },
    { featureId: 'palette',           scope: 'layout-tools', published: false, chargeMode: 'free', productId: '', goodsPrice: 0, priceLabel: '' },
    { featureId: 'idphoto',           scope: 'layout-tools', published: false, chargeMode: 'free', productId: '', goodsPrice: 0, priceLabel: '' }
  ]
};
