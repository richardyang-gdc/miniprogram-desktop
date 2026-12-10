/**
 * 出厂基线配置（维护者唯一需要编辑的文件）
 *
 * 随代码包发布：上传新版本后，用户首次冷启动会按本文件自动初始化桌面。
 * 只放数据、不写逻辑；一行一个图标，复制一行改几个字即可批量加图标。
 * 提审版（2026-12-06）：仅保留系统功能图标，清除全部预置第三方小程序与文章链接，
 *   避免「小程序导航 / 推荐第三方小程序」观感（常见拒绝情形 3.1.7、运营规范 2.5.10）。
 *   用户可在编辑模式下自行添加图标，也可从自己的备份文件恢复布局。
 *
 * ── 桌面 ────────────────────────────────────────────────────────────
 * desktops: [{ id, name }]，id 为桌面ID（1,2,3…），name 是新装时的桌面名称。
 *   注意：name 只作用于「首次安装 / 清缓存」；老用户升级后名称一律不覆盖。
 *
 * ── 图标（icons 数组，每行一个）────────────────────────────────────
 * 必填：id / kind / name / 归属三选一
 *   kind: 'miniapp' 普通小程序 | 'system' 已注册系统功能
 *       | 'article' 公众号文章（需 url） | 'folder' 文件夹（需 children）
 *   归属三选一（必须且只能写一个）：
 *     desktop: N   放到桌面ID = N
 *     dock: true   放到 Dock
 *     visible: false  不发布显示（仅系统图标可用；老桌面已有的那份会一并删除）
 *
 * miniapp 必填：link（短链）；可选 icon / glyph / from / to
 *   禁止写 demo 字段（出厂图标一律有效，杜绝空链接）。技术债清理后无 appid 兜底。
 * article 必填：url（微信官方接口打开，基础库 3.4.8+）；可选 glyph/from/to/icon。
 * folder 必填：children 数组；子元素用 id/kind/name + link 或 url，不写归属（位置随父文件夹）。
 *   子图标只允许 miniapp / article / folder，不放 system；id 与 name 仍需全局唯一。
 * system 必填：name（覆盖注册表显示名）；icon/glyph/颜色由注册表提供，不必写。
 *   system 默认 desktop: 1；settings 例外：固定 dock:true、永不隐藏、原位保留。
 *   ★2026-12-10 方案 A：内置系统功能出厂即列出（visible 由 desktop:N 决定），
 *     保证「云端不可达 / pay_catalog_cache 缺失」时也有 4 图标可见，不会只剩设置（缺口 B 修复）。
 *     联机版云端目录可达时仍以 pay_catalog_cache 的 published 覆盖显隐（下架照常生效）；
 *     单机版不读云端，出厂配置就是最终显隐策略。
 *   id 必须是 src/registry/system-features.js 里已注册的功能，不能凭空新增。
 *
 * ── 升级语义 ────────────────────────────────────────────────────────
 * 首次安装 / 清缓存：full 全量按本文件建桌面与图标。
 * 发版（本文件内容变化）：sync 增量——只补新增 id、空链接、空文章地址与文件夹缺失子图标，
 *   不移动已有图标、不改桌面名称、不覆盖用户手填链接、不把用户删掉的补回来。
 */
module.exports = {
  desktops: [
    { id: 1, name: '～常用～' }
  ],

  icons: [
    // ── 桌面1 ～常用～ ──（系统功能出厂全列出，见上方方案 A 说明）
    { id: 'minimalist_timer', kind: 'system', name: '极简定时', desktop: 1 },
    { id: 'palette',          kind: 'system', name: '调色板',   desktop: 1 },
    { id: 'idphoto',          kind: 'system', name: '证件照',   desktop: 1 },
    // system_admin 不列：单机版隐藏，联机版由管理员本机标记提升，不进出厂配置。

    // ── Dock ──
    { id: 'settings', kind: 'system', name: '设置', dock: true }
  ]
};
