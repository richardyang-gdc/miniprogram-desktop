# 项目长期规则（miniprogram-manager）

## 交付规则（强制）

- **只有改动代码（JS / WXML / WXSS / JSON 配置 / 资源）时才必须提供可直接真机扫码预览的二维码**；只改文档、纯分析、只读排查**不需要**重新生成。用户要用真机验收的是代码行为，文档类交付看内容即可。（2026-12-04 用户明确要求：没改代码不用重新生成二维码）
- 生成命令（在项目根目录执行）：

```bash
/Applications/wechatwebdevtools.app/Contents/MacOS/wechatide -c project-action create_preview_qrcode \
  --project /Users/Richard/Projects/miniprogram-manager \
  --qr-format image --qr-output /Users/Richard/Projects/miniprogram-manager/preview-qrcode.jpg
```

- 生成后必须用 present_files 把 `preview-qrcode.jpg` 呈现给用户，确保用户能直接扫。
- 若命令返回待授权状态：轮询授权任务结果，**不要反复重试命令**。
- `preview-qrcode.*` 已在 `.gitignore`，不入库；每次生成会覆盖旧图。
- 二维码有时效性，过期的码不能算交付，需重新生成。

## 协作约定

- 每一步先说明要改的文件、原因和风险，等用户确认后再动手；每个阶段要用户真机验收通过才提交并推进。
- **涉及体验取舍时必须先停下确认**：若修复方案会降低便利性、增加操作步骤或改变已确认的交互方式（例如为绕开微信系统提示而把自动读剪贴板改成手动粘贴），即使技术上可行也禁止自作主张实施；先说明取舍并向用户确认，否则保持原实现。
- **重构 TODO 清单里预先规划的功能不等于用户已授权**：即使文档列了任务（如 4.2 图标样式），实施前也必须先确认"这一项本身要不要做"，不能因文档写了就直接实现。用户 2026-12-02 明确批评过这点并删除了 4.2 的「经典/简约」。
- **合规红线（2026-12-06 用户明确要求）：绝不碰灰色**。产品后续要过审发布上线，禁止模拟点击 / 无障碍 / 插件 / 爬虫 / 逆向微信客户端去读取或操作微信数据（如微信收藏夹）；只走官方公开接口，拿不准先查官方文档与审核规范。（用户级长期记忆已同步）
- 硬性红线见 `doc/系统重构/重构TODO清单.md` 第 0.2 节：不改尺寸/间距/动画/颜色，不改已确认交互语义，阶段一二旧 storage key 双写，不引入云开发/后端/npm 依赖。
- 校验命令 A/B/C/D 见该文档第 0.3 节；基线见 `doc/系统重构/基线快照.md`。

## 当前进度（换会话前必看）

- 分支 `f/timer`；R1 `267b605`、R2 `9f016cf`、R2.5 `237dc17 refactor reset feature` 均已真机验收通过、手动提交并推送 origin/f/timer。
- **2026-12-03 13:05：R3 收尾总验收完成，tag `refactor-r-done` 已打**（起点 `refactor-r-start`）。本轮无功能代码改动：全量 A/B/C/D 全绿（state 72 PASS/1 SKIP、geometry 18 PASS、25 个 JS 语法、WXML/WXSS 平衡），端到端 7 场景回归全过；`doc/系统重构/基线快照.md` 第 4/5/6 节按 R 轮后现状重写，`验收记录.md` 追加 R3 表。
- **红线证据**：`git diff refactor-r-start..HEAD` → `index.wxml`/`index.wxss`/`pages/timer/**` 零改动，`linear`/`duration="200"` 仍在原行；旧 key 双写 7/7、`real_apps_v1=true`；设置面板仍只有「备份/恢复」2 个按钮。
- 当前配置签名 `m6ocsak`（6 图标：qqmusic/music/wedevhelper@桌面1、workbuddy@桌面2、settings@Dock、timer@桌面1）；`app.json` 白名单仅 `wx32431e4d2e38cc7b`。
- 用户拍板已全部落地：数据层清理**接入**；桌面2 出厂保留（放 WorkBuddy）；`resetLayout()`＝恢复出厂设置，**不开放给用户**（保持死代码、不新增按钮）。三项遗留决策已清零，无待办开发任务。
- **唯二未提交**：本轮 4 个文档改动（基线快照、验收记录、MEMORY.md、今日日志）——按惯例由用户手动提交；`验收记录.md` R2 / R2.5 / R3 表结论与签署仍空白，按约定不代签，待用户勾选。
- 验收细项与累积待验清单见 `doc/系统重构/验收记录.md`、`doc/定时器/验收记录.md`（累积项 1–66）；每日进展见 `.workbuddy/memory/<日期>.md`。

## 关键事实

- AppID：`wx0163d972713c9274`；原生小程序，无云开发。
- 跳转优先短链 `shortLink`，AppID 兜底；用户取消跳转静默。
- Dock 与桌面图标互斥归属；设置图标全局唯一且不可删；名称全局唯一。
- 桌面图标拖入程序坞（2026-12-06）：悬停在普通 Dock 图标上显示按压阴影（`dock-replace-target`），松手调用 `_replaceDockItem` 替换该格；被替换的 Dock 图标追加到当前桌面末尾（满 20 则新建承接页），设置图标因固定程序坞原位不参与替换。落在空白处仍走原 `_addToDock` 插入逻辑（满位静默）。悬停目标只由 `drag.js` 写入 `dockReplaceIndex`，页面层不写微信 API 调用。
- 出厂基线：维护者唯一编辑 `src/config/desktop.init.js`（.js 模块导出纯数据，一行一个图标）；可配桌面ID、普通/系统图标、系统图标显隐（`visible:false` 连老桌面已有那份一并删）；**系统功能图标默认 `desktop: 1`**，settings 例外固定 `dock:true`、永不隐藏且原位保留。归属三选一 `desktop:N`/`dock:true`/`visible:false` 必须且只能写一个，name 必填，未注册系统 id 会被拦下，校验失败零副作用不白屏。新增普通图标只需改此文件+上传；改已有行的名称/链接/归属不会推给老用户；仅用 appid 兜底需加 `app.json` 白名单；新系统功能须先在 `registry/system-features.js` 注册。
- 初始化唯一入口 `storage.loadState()`：首次安装 full 全量铺桌面；发版配置签名变化走 sync 增量（只补新增 id 与空链接，不覆盖手填、不移动图标、appliedIds 防补回）；签名一致跳过。系统图标显隐由 policy 每次归一化，不依赖 sync。
- 数据层占位清理（R2.5）：`services/placeholder-cleanup.js`，仅 8 个弃用 id + 原名 + 无短链/真实 AppID 才删；系统图标/文件夹/改名/有效链接一律保留。仅非首次安装跑一次，删前自动留快照（设置→恢复可还原），`features['placeholder-cleanup'].done` 防重复；恢复备份后 done 提升 true（所见即所得）。桌面2 出厂放 WorkBuddy（短链，无需白名单）。
- 备份恢复：快照存 `state.features.backup.snapshots`（最多 5 条），设置面板「备份/恢复」两个入口；恢复走 `storage.importState` 并提升出厂签名；**不走剪贴板**（微信强制系统提示无法关闭）。`manager-config.json` 旧入口已于 2026-12-02 删除，勿再引用。
- R2 清理后：`utils/apps.js` 只留 `HOME_PAGE_SIZE/chunk/flatten/detachItem/loadRecent`；`migrator.js` 不再写死链接清单；`app.json` 白名单只留配置里真实兜底 AppID；`resetLayout()` 死代码改调 `storage.resetToManifest()`（重建前自动留快照）。**旧 storage key 双写全部保留**，含 `real_apps_v1` 继续写 true，删了回退旧版会重复补图标。
- 重构 tag：`refactor-s0-ready`（P0 完成，工作区干净）。

## 微信官方能力与点击态（2026-12-06 核对，后续复用）

- 点击态：敏感 API 校验「当前调用是否来自用户点击」。点击态只在**当前事件回调所在宏任务**内有效；同步代码与同宏任务微任务有效，`setTimeout` / 真实异步回调后失效。`wx.shareFileMessage`、`wx.addFileToFavorites` 都要求点击态，要连续调用必须在同一 tap 中同步发起。
- `wx.addFileToFavorites`（基础库 2.16.1）：只接受本地路径/临时路径 + 可选 fileName；文档未描述系统选择面板，社区示例调用后由开发者自行 toast，按**静默写入微信收藏**处理。不读取/整理用户原生收藏夹。
- `wx.shareFileMessage`（基础库 2.16.1）：转发本地文件到聊天，仍弹现有「选择聊天」面板；用户取消静默。
- 导出/分享面板架构：两个选项（分享到聊天 / 备份到微信收藏）默认都勾，至少选一项确认才可用；文件名仍取输入框内容。页面只 setData 与勾选状态，执行统一走 `backup.js` hidden action，两个系统动作各自成功/失败并用状态闩汇总提示。
- UI 选择控件统一约定（2026-12-06 用户确认）：主题设置、程序坞「显示应用名称」、分享窗口两个选项，一律用 `setting-chip / setting-chip-active / setting-chip-check` 胶囊 + 绿色 `✓`；不再使用自定义方形 checkbox 或微信原生 `<checkbox>`。多选语义（分享两项）和开关语义（程序坞）分别保留。

## 底部滑出面板与主题可扩展（2026-12-06）

- 通用底座 `src/components/bottom-sheet`：只做遮罩/上滑进出/上边缘圆角/贴底安全区/slot，页面只塞内容。直接使用者：导出命名、导入模式、恢复备份列表；确认类走下面的 `confirm-sheet`。新增面板一律复用，不要再写系统弹窗或自建外壳。
- **通用确认组件 `src/components/confirm-sheet`（2026-12-06 新增）**：从 `bottom-sheet` 派生的第二层组件，内部嵌 `bottom-sheet` + 标题（居中）/正文（左对齐 `white-space:pre-line`）/按钮。对外参数 `show/theme/maskClosable/title/content/confirmText/cancelText/showConfirm/showCancel/danger`，只抛 `confirm`/`cancel` 两个事件，**不含任何业务**。页面**只有一个实例**，三处确认共用：重置（resetOpen 填参 confirmKind=reset）、恢复二次确认（confirmRestore 填参 confirmKind=restore）、图标删除（页面 confirmDelete 填参 confirmKind=delete + 回调存 `page._confirmHandler`）。逻辑在 `backup.js`：`confirmOk` hidden action 按 `confirmKind` 分发（delete→回调、restore→applyRestore、其余→performReset），`confirmCancel` 复用 `closeConfirmPanel` 清 kind 与暂存且收起；2026-12-06 14:17 起**所有滑窗统一点遮罩即取消**：confirm-sheet 也不再传 `mask-closable="{{false}}"`，走组件默认 `true`；点遮罩 → `onShellClose` → `cancel` 事件 → `onConfirmCancel` → `confirmCancel` 清暂存并收起，三个场景都不会误执行。以后新增确认场景：填一组 confirm* 参数 + 在 confirmOk 加一个 kind 分支即可，不用新建组件或弹窗。"是/否"用 `confirmText/cancelText` 改文案即可，单按钮用 `showConfirm/showCancel`。组件主题走自己的 `sheet-{{theme}}` 规则（样式隔离，页面 `.screen.theme-*` 进不到组件内），新增主题色要在本组件 wxss 也加一组 `.sheet-<值> .confirm-*`。
- 三处确认/选择已从系统弹窗改为 `bottom-sheet`：① 重置确认（原 `wx.showModal`，正文左对齐 `.confirm-sheet-body`，执行走 hidden action `resetOpen/resetConfirm/resetCancel`，仍调 `storage.resetToManifest`）；② 恢复备份列表（原 `wx.showActionSheet`，hidden action `restorePick/restoreCancel`，选中后二次确认仍保留）；③ 增量/覆盖导入（本就是面板，代码链路正确，真机看到系统菜单多为旧码，重新出码即可）。页面只做薄接线，逻辑在 `backup.js`。
- **主题可扩展单一数据源**：`src/config/themes.js` 注册表（value/label/swatchClass/bg）。`theme.js` 的 `settingsRows`/`applyThemeBg`/`set` 与 `storage.js` 三处 theme 校验全部走注册表 `normalize/get`，不再写死 `theme === 'light' ? ... : ...`。页面根 class 为 `screen theme-{{theme}}`，bottom-sheet 为 `sheet-{{theme}}`。**新增主题色只需**：注册表加一项 + `index.wxss` 加 `.screen.theme-<值>` 规则 + `bottom-sheet/index.wxss` 加 `.sheet-<值>` 规则，JS 逻辑不用改。
- 无页面上下文（测试/非页面调用）时 `selectMode`/`doRestore` 保留原生菜单兜底，真实页面一律走面板；导出/备份 toast 文案仍短（长文案会被微信截断）。
- 过审边界：官方公开写接口 + 用户主动勾选/确认，不触碰 3.2.1 诱导分享、3.1.6 仿微信功能、3.2.10 未授权转交；文案保持「备份到微信收藏」「分享到聊天」。
