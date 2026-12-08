/**
 * 系统管理模块配置（可复用，见设计 v6 §3.2）
 * 当前只做简单实现：管理员单角色，ADMIN_OPENIDS 云函数环境变量为准。
 * 扩展点 configSchema：将来加配置项只加一条，页面按 schema 渲染，云函数通用读写不变。
 */
module.exports = {
  env: 'cloud1-d0g9wlc2c184c5ce4',
  collections: {
    config: 'runtime_config',
    members: 'members'
  },
  adminPhrase: '我是管理员',
  adminStorageKey: 'pay_is_admin',   // 与 pay 共用，仅图标显隐
  systemFeatureId: 'system_admin',

  // ★扩展点：新增配置项只加一条；type:'catalog' 渲染成功能上架表
  // ★ 开关 key 用无点号命名：云数据库 update 会把 'unlock.pay' 这类点号当嵌套路径，
  //   导致写入 unlock 对象、读取字面 key 时错位（历史 bug）。下划线 key 字面存取，读写一致。
  configSchema: [
    { key: 'unlock_enabled', label: '启用解锁体系', type: 'boolean', default: false },
    { key: 'unlock_pay', label: '购买解锁', type: 'boolean', default: false },
    { key: 'unlock_video', label: '看视频解锁', type: 'boolean', default: false },
    { key: 'featureCatalog', label: '功能上架', type: 'catalog', default: [] }
  ]
};
