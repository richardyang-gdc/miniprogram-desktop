/**
 * 出厂基线配置（维护者唯一需要编辑的文件）
 *
 * 随代码包发布：上传新版本后，用户首次冷启动会按本文件自动初始化桌面。
 * 只放数据、不写逻辑；一行一个图标，复制一行改几个字即可批量加图标。
 * 本版由 2026-12-03 手机导出的 desktop-layout-backup.json 转换而来：
 * 保留 3 个桌面名称、文件夹结构与 Dock；剔除空链接/本地图片路径的无效图标。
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
 *   id 必须是 src/registry/system-features.js 里已注册的功能，不能凭空新增。
 *
 * ── 升级语义 ────────────────────────────────────────────────────────
 * 首次安装 / 清缓存：full 全量按本文件建桌面与图标。
 * 发版（本文件内容变化）：sync 增量——只补新增 id、空链接、空文章地址与文件夹缺失子图标，
 *   不移动已有图标、不改桌面名称、不覆盖用户手填链接、不把用户删掉的补回来。
 */
module.exports = {
  desktops: [
    { id: 1, name: '～常用～' },
    { id: 2, name: '生活与购物' },
    { id: 3, name: '文章收藏' },
    { id: 4, name: '游戏' }
  ],

  icons: [
    // ── 桌面1 ～常用～ ──
    { id: 'minimalist_timer', kind: 'system', name: '极简定时', desktop: 1 },
    { id: 'app_mxa6czf1_y5qehf2v_1', kind: 'miniapp', name: '腾讯文档', desktop: 1, link: '#小程序://腾讯文档/d9H9xhdlPgkYuVD', icon: '/assets/icons/custom_app_mxa6czf1_y5qehf2v_1.png', glyph: '腾', from: '#AACBE2', to: '#76A5C9' },
    { id: 'app_mxa6czf5_uebrwz0c_2', kind: 'miniapp', name: '腾讯药箱', desktop: 1, link: '#小程序://腾讯健康药箱/n0g11Cv4yqAgAOk', icon: '/assets/icons/custom_app_mxa6czf5_uebrwz0c_2.png', glyph: '药', from: '#ADBFBC', to: '#7C9A95' },
    { id: 'app_mxa6czf5_6we9icde_3', kind: 'miniapp', name: '网易云音乐', desktop: 1, link: '#小程序://网易云音乐听歌/OmQUwB4mHH166eH', icon: '/assets/icons/custom_music.png', glyph: '云', from: '#EE6B72', to: '#C62F3C' },
    { id: 'app_mxa6czf5_x3ratu6e_4', kind: 'miniapp', name: '吃药打卡', desktop: 1, link: '#小程序://按时吃药/B4AGeY6HYzpvc1n', icon: '/assets/icons/custom_app_mxa6czf5_x3ratu6e_4.png', glyph: '药', from: '#C2C6C9', to: '#949A9F' },
    { id: 'app_mxa6czf5_58xsz61k_5', kind: 'miniapp', name: '微信开发者助手', desktop: 1, link: '#小程序://开发者助手/xufQM4uBxlsyzfx', icon: '/assets/icons/custom_wedevhelper.png', glyph: '助', from: '#ADBFBC', to: '#7C9A95' },
    { id: 'app_mxa6czf5_4j1hphxs_6', kind: 'miniapp', name: '坐忘境', desktop: 1, link: '#小程序://坐忘境/vETsjz1L5e9oBgJ', icon: '/assets/icons/custom_app_mxa6czf5_4j1hphxs_6.jpg', glyph: '坐', from: '#C2C6C9', to: '#949A9F' },
    { id: 'app_mxa6czf5_1bsm9tf1_7', kind: 'miniapp', name: '助眠冥想', desktop: 1, link: '#小程序://助眠冥想/Utbl0wkqnbmOL1c', icon: '/assets/icons/custom_app_mxa6czf5_1bsm9tf1_7.png', glyph: '应', from: '#A9C6B4', to: '#779F85' },

    // ── 桌面2 生活与购物 ──
    { id: 'app_mxa6czf5_jjzvz8ui_8', kind: 'miniapp', name: '程序员收纳盒', desktop: 2, link: '#小程序://程序收纳盒/5SLHeGuI7w82szh', icon: '/assets/icons/custom_app_mxa6czf5_jjzvz8ui_8.png', glyph: '应', from: '#A9C6B4', to: '#779F85' },

    // ── 桌面3 文章收藏 ──
    { id: 'app_mxa6czf5_lje9fu6m_9', kind: 'article', name: '潜规则', desktop: 3, url: 'https://mp.weixin.qq.com/s/_kKrIOTVTgrV6TT8Mf8MiQ', glyph: '文', from: '#A6BBD0', to: '#718FA8' },
    { id: 'app_mxa6czf5_b6anpxs9_a', kind: 'article', name: '坐忘推广', desktop: 3, url: 'https://mp.weixin.qq.com/s/DYLjYthB6XFCsIshCWx5lA', icon: '/assets/icons/custom_app_mxa6czf5_b6anpxs9_a.jpg', glyph: '文', from: '#A6BBD0', to: '#718FA8' },
    { id: 'app_mxa6czf5_60j8408d_b', kind: 'article', name: 'Buffet', desktop: 3, url: 'https://mp.weixin.qq.com/s/MxCV1OLFLUeHR5BhMYJDUA', glyph: '文', from: '#A6BBD0', to: '#718FA8' },
    { id: 'app_mxa6czf5_96pffjgf_c', kind: 'article', name: '钢琴', desktop: 3, url: 'https://mp.weixin.qq.com/s/VQ0GJ2fmomd5GFlYF_mhjQ', glyph: '文', from: '#A6BBD0', to: '#718FA8' },
    { id: 'app_mxa6czf5_xcn0ppdx_d', kind: 'article', name: '音乐', desktop: 3, url: 'https://mp.weixin.qq.com/s/lStYZjsuJIEa5tyawiMlHw', glyph: '文', from: '#A6BBD0', to: '#718FA8' },

    // ── 桌面4 游戏 ──
    { id: 'app_mxa6czf5_37xom1ga_e', kind: 'miniapp', name: '跳一跳', desktop: 4, link: '#小程序://跳一跳/BxR1cocnYsYQqnJ', icon: '/assets/icons/custom_app_mxa6czf5_37xom1ga_e.png', glyph: '跳', from: '#A9C6B4', to: '#779F85' },

    // ── Dock ──
    { id: 'settings', kind: 'system', name: '设置', dock: true },
    { id: 'app_mxa6i0w9_uwi1g88d_1', kind: 'miniapp', name: '跑步记录助手', dock: true, link: '#小程序://跑步记录助手/rvBnXfXAgiZM8rg', icon: '/assets/icons/custom_app_mxa6i0w9_uwi1g88d_1.png', glyph: '跑', from: '#A9C6B4', to: '#779F85' },
    { id: 'app_mxa6i0we_xdorgklb_2', kind: 'miniapp', name: '智惠充电', dock: true, link: '#小程序://智惠充电/lqyuuoqaEpss9tH', icon: '/assets/icons/custom_app_mxa6i0we_xdorgklb_2.png', glyph: '电', from: '#E2B1B6', to: '#C27C84' },
    { id: 'app_mxa6i0we_pmnqdlr0_3', kind: 'miniapp', name: 'QQ音乐', dock: true, link: '#小程序://QQ音乐/yAL3uh9Z4NUxI2d', icon: '/assets/icons/custom_qqmusic.png', glyph: '应', from: '#E2B1B6', to: '#C27C84' }
  ]
};
