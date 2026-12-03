/**
 * 出厂基线配置（维护者唯一需要编辑的文件）
 *
 * 随代码包发布：上传新版本后，用户首次冷启动会按本文件自动初始化桌面。
 * 只放数据、不写逻辑；一行一个图标，复制一行改几个字即可批量加图标。
 *
 * ── 桌面 ────────────────────────────────────────────────────────────
 * desktops: [{ id, name }]，id 为桌面ID（1,2,3…），name 是新装时的桌面名称。
 *   注意：name 只作用于「首次安装 / 清缓存」；老用户升级后名称一律不覆盖。
 *
 * ── 图标（icons 数组，每行一个）────────────────────────────────────
 * 必填：id / kind / name / 归属三选一
 *   kind: 'miniapp' 普通小程序   |   'system' 代码里已开发并注册的系统功能
 *   归属三选一（必须且只能写一个）：
 *     desktop: N   放到桌面ID = N
 *     dock: true   放到 Dock
 *     visible: false  不发布显示（仅系统图标可用；老桌面已有的那份会一并删除）
 *
 * 普通小程序可选：link（短链，优先）/ appid（兜底）/ icon / glyph / from / to
 *   必须有 link 或 appid；禁止写 demo 字段（出厂图标一律有效，杜绝空链接）。
 * 系统功能必填：name（覆盖注册表显示名）；icon/glyph/颜色由注册表提供，不必写。
 *   系统功能图标默认 desktop: 1（复制下面示例行即可批量加）；
 *   settings 例外：固定 dock:true、强制保留、不允许 visible:false（设置面板唯一入口）。
 *   id 必须是 src/registry/system-features.js 里已注册的功能（settings / timer / …），
 *   不能凭空新增；新增功能请先写代码注册，再在这里加一行。
 *
 * ── 升级语义 ────────────────────────────────────────────────────────
 * 首次安装 / 清缓存：full 全量按本文件建桌面与图标。
 * 发版（本文件内容变化）：sync 增量——只补新增 id 与空链接，
 *   不移动已有图标、不改桌面名称、不覆盖用户手填链接、不把用户删掉的补回来。
 * 已经发布过的老桌面，系统图标保持用户当前位置（原来在 Dock 就在 Dock）。
 */

module.exports = {
  desktops: [
    { id: 1, name: '桌面1' },
    { id: 2, name: '桌面2' }
  ],

  icons: [
    // ── 普通小程序：有效链接随配置发布，不再写死在代码里 ──
    { id: 'qqmusic', kind: 'miniapp', name: 'QQ音乐',     desktop: 1, link: '#小程序://QQ音乐/yAL3uh9Z4NUxI2d', icon: '/assets/icons/qqmusic.png',   glyph: 'Q', from: '#5CC99A', to: '#2E9E6B' },
    { id: 'music',   kind: 'miniapp', name: '网易云音乐', desktop: 1, link: '#小程序://网易云音乐听歌/OmQUwB4mHH166eH', appid: 'wx32431e4d2e38cc7b', glyph: '云', from: '#EE6B72', to: '#C62F3C' },
    { id: 'wedevhelper',   kind: 'miniapp', name: '微信开发者助手', desktop: 1, link: '#小程序://开发者助手/xufQM4uBxlsyzfx', appid: '', glyph: '助', from: '#EE6B72', to: '#C62F3C' },
    
    // ── 桌面2 出厂图标（保留桌面2 声明，避免空页被收拢）──
    { id: 'workbuddy', kind: 'miniapp', name: 'WorkBuddy', desktop: 2, link: '#小程序://WorkBuddy/KHMgUNZRaIJJeMk', glyph: 'W' },

    // ── 系统功能：只配显示信息与初始归属，点击行为仍由注册表提供 ──
    { id: 'settings', kind: 'system', name: '设置',     dock: true   },  // 强制保留、不可隐藏；老桌面原位不动
    { id: 'timer',    kind: 'system', name: '极简定时', desktop: 1  },  // 新装放桌面1（系统功能默认桌面）；升级后保持用户已有位置

    // 隐藏示例：把上面 timer 那行改成下面这行，发布后老桌面上的 timer 会被一并删除
    // { id: 'timer', kind: 'system', name: '极简定时', visible: false },
    // 新增系统功能示例（先在 system-features.js 注册，再取消注释）：
    // { id: 'newFeature', kind: 'system', name: '新功能', desktop: 1 },
  ]
};
