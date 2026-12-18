# miniapp-manager 开发快速参考（AI 索引手册）

> 面向后续接手的 AI：本文件只做**索引 + 操作要点**，不复制实现细节。
> 动手前仍需读对应源码，并遵守 `doc/系统重构/重构TODO清单.md` 第 0 节协作协议。
> 项目为**原生微信小程序**（无云开发 / 无后端 / 无 npm / 无框架），AppID `wx0163d972713c9274`。

---

## 0. 三十秒速查

| 问题 | 答案 |
|---|---|
| 新增一个普通图标 | 只改 `src/config/desktop.init.js` 的 `icons` 加一行 → 上传 → 用户冷启动自动补 |
| 隐藏一个系统功能 | 该行改为 `visible: false`（去掉 `desktop`/`dock`），老桌面已有那份会被一并删 |
| 新增一个系统功能 | ① `system-features.js` 注册行为 ② 有页面则建页面并改 `app.json` ③ `desktop.init.js` 加一行 |
| 新增一个设置面板按钮 | 写 `features/xxx.js` 的 `actions`，再在 `registry/features.js` 注册；**会改变按钮数，须先确认** |
| 恢复出厂设置的入口 | 设置面板「重置」按钮 → `storage.resetToManifest()`，重建前自动留快照，可从「恢复」回退 |
| 数据落在哪 | 权威 `home_state_v3`（version 4）；7 个旧 key 始终双写，`real_apps_v1` 恒为 `true` |
| 唯一读取 / 初始化入口 | `src/services/storage.js` 的 `loadState()`，只在冷启动 / 页面重载 / 恢复备份后走 |
| 交付铁律 | 每轮结束必须重新生成 `preview-qrcode.jpg` 并呈现；真机验收通过才提交 |

**当前基线**（`f/timer`，HEAD `2f17335 finish refactor`；起点 tag `refactor-r-start`，完成 tag `refactor-r-done` 指向 `237dc17`）：
JS 语法 OK、WXML/WXSS 平衡、`state.test.js` 80 PASS/1 SKIP、`geometry.test.js` 18 PASS（以实跑为准）。
出厂配置已从手机布局转换（3 桌面 + 文章 + 文件夹 + Dock），设置面板可见动作 3 个（备份 / 恢复 / 重置），
另有隐藏 action「导出」。**这些数值随迭代变化，以实跑为准。**

---

## 1. 系统整体架构

### 1.1 分层与依赖方向

依赖**只向下**，页面在最上层；下层不得 require 上层（避免循环依赖）：

```
pages/index/index.js       页面：手势 / 编辑态 / 布局渲染，不含功能-specific 分支
        ↓
registry/*                 注册表：features / system-features / item-kinds（唯一扩展点）
        ↓
features/*                 业务插件：theme / backup / desktop-init
        ↓
services/*                 纯逻辑：storage / desktop-init / placeholder-cleanup / migrator / launcher / geometry / drag / gesture / names
        ↓
model/*                    数据结构：app-item（镜像字段）/ page（v4 页对象）/ manifest（配置校验）
        ↓
config/desktop.init.js     出厂基线数据（维护者唯一编辑的发布配置）
```

三条关键约束：
- `registry/system-features.js` **不 require 任何 feature / storage / model**，`launch` 只调 wx API 与 page 方法。
- `model/manifest.js` 只 require 配置与注册表，可被任意层引用。
- `services/storage.js` 不 require `features/backup.js`（会循环），自动快照逻辑在 storage 内自带 `autoSnapshot()`。

### 1.2 文件索引（一行一职责）

| 文件 | 职责 |
|---|---|
| `config/desktop.init.js` | **维护者唯一编辑**：桌面列表 + 图标清单（含系统图标显隐），随代码包发布 |
| `model/manifest.js` | 配置校验 / 归一化 / 内容签名（FNV-1a）/ 生成 systemPolicy；失败返回 `{ok:false,error}` |
| `services/desktop-init.js` | 初始化引擎 `full`（首次）/ `sync`（增量）/ `reset`（重置调用），纯函数不碰 storage |
| `services/placeholder-cleanup.js` | 8 个历史 demo 占位图标的一次性清理（严格匹配 + 保护规则） |
| `services/storage.js` | **唯一持久化 + 唯一初始化入口**；权威 key + 7 旧 key 双写；导出导入 / 自动快照 / reset |
| `services/migrator.js` | 版本迁移链 v1→v2→v3→v4 + 系统图标归一化；不写死任何图标数据 |
| `services/launcher.js` | 跳转：短链 `shortLink` 优先、AppID 兜底；取消跳转静默 |
| `services/geometry.js` `drag.js` `gesture.js` | 拖拽 / 落点 / 手势（几何数值冻结，见基线快照第 1–3 节） |
| `services/names.js` | 图标 / 桌面名称全局唯一校验 |
| `model/app-item.js` | 图标对象抽象：权威 `{id,name,kind,icon,style,data}` + 扁平镜像字段，WXML 只读镜像 |
| `model/page.js` | v4 页对象 `{id,name,key,items}`；`key` = 桌面ID（可选，老页无 key 按序号兼容） |
| `registry/item-kinds.js` | 图标类型注册表：`miniapp` / `system` / `folder` / `article` / `widget` / `unknown`（timer 遗留兼容已删，定时器按 system 系统功能实现） |
| `registry/system-features.js` | 系统功能注册表：`settings` / `minimalist_timer`，管显示信息 + 点击行为 `launch` + 显隐归一化 |
| `registry/features.js` | 内置 Feature 注册表：收集 `actions` / `settingsRows` / `hooks` 给页面遍历 |
| `features/theme.js` `backup.js` `desktop-init.js` | 主题（含 hidden action）、本地快照备份、出厂基线数据槽 |
| `pages/index/` | 主页面（`index.wxml:609` 用 `wx:for` 渲染设置面板按钮） |
| `pages/minimalist_timer/` | 极简定时独立页面 |
| `tests/state.test.js` `geometry.test.js` | 数据层 / 几何回归（Node 直接跑，无需框架） |

### 1.3 冷启动数据流（理解初始化的关键）

```
storage.loadState()
  ├─ manifest.load()                 配置校验；失败 → policy=undefined、引擎跳过（零副作用、不白屏）
  ├─ 权威 key 合法？ → migrator.migrate(raw, policy)
  │    否则          → 读旧 key → migrate → （首次安装标记 fresh）
  ├─ system-features(policy)         系统图标：visible:false 删全部副本；visible:true 原位保留 + 去重 + 字段还原
  │                                  （全局缺失补到已有页，绝不新建页 / rebuild 归位）
  ├─ placeholder-cleanup（仅已有数据、仅一次）  删占位前 autoSnapshot 留底 + done 标记
  ├─ desktop-init.apply              fresh → full；否则签名变化 → sync（签名一致直接跳过）
  └─ saveState                       权威 key + 7 旧 key 双写
```

**三层状态模型**：配置（出厂基线，只读）／`home_state_v3`（用户当前层）／
`features['desktop-init']`（`signature` + `appliedIds` + `lastInitAt`）与
`features['placeholder-cleanup']`（`done` + `removed`）两个标记槽。

### 1.4 数据模型速记

- `state = { version:4, pages:[{id,name,key?,items:[]}], dock:[], recent:[], settings:{theme}, features:{} }`
- 每页最多 **24** 图标（`HOME_PAGE_SIZE`，4 列 × 6 行），Dock 最多 **4**，Dock 与桌面图标互斥归属。
- 图标权威字段 `data/style` 与扁平字段 `link/appid/name/glyph/from/to/demo` **镜像双写**；改链接必须同时改 `data.link`（见 `desktop-init.js:159-172`），否则被权威字段反向覆盖。
- `settings` 全局唯一、不可删；系统图标不可删、可移动、可进文件夹、不进「新增」面板；名称全局唯一。
- 旧 key（`LEGACY_KEYS` 7 个）**只读不删且持续双写**，回退旧版不重复补图标——这是硬红线。

---

## 2. 新增图标维护方法

### 2.1 普通小程序图标（只改配置，不用改代码）

在 `src/config/desktop.init.js` 的 `icons` 里复制一行改字段：

```js
{ id: 'xxx', kind: 'miniapp', name: '某应用', desktop: 1, link: '#小程序://某应用/xxxx' },
```

规则：
- `id` 全局唯一且**发布后不改**；`name` 必填且全局唯一。
- 归属**三选一且只能写一个**：`desktop: N` / `dock: true` / `visible: false`（普通图标不支持 `visible:false`，不发布就直接删行）。
- `link` 短链优先、**无需白名单**；只写 `appid` 兜底时须把 AppID 加进 `src/app.json` 的 `navigateToMiniProgramAppIdList`。
- 禁止 `demo` 字段；`link`/`appid` 至少一个非空；每页 ≤20、Dock ≤4。
- 可选外观：`icon` / `glyph` / `from` / `to`（不写则用默认色）。

**升级语义（务必记住）**：sync 只补「配置里**新增**的 id」与「已有但 link/appid 都为空的图标」。
改**已有行**的 name / link / desktop **不会推给老用户**；用户主动删掉的图标被 `appliedIds` 记住、不会补回。
想全量覆盖用 `reset`（设置面板「重置」按钮，走 `storage.resetToManifest()`，重建前自动备份，可从「恢复」回退）。

**自定义图标图片**：手机上设的 `wxfile://` 图片不会写进布局导出 JSON 的 state，而是随新版「导出」以 base64 写进顶层 `customIcons`。把手机布局转成出厂设置用 `tasklog/人工转换出厂工具/convert.py`（详见 `doc/系统设计/出厂设置转换说明.md`），工具会自动把图片落地到 `src/assets/icons/` 并改写配置的 `icon` 字段。

### 2.2 系统图标显隐（发布 / 隐藏已开发功能）

**2026-12-08 起：出厂配置只放 `settings`，其余内置功能一律不预置。**
是否显示由云端功能目录（`runtime_config.featureCatalog` → 本机 `pay_catalog_cache`）决定，
在系统管理页「功能上架」勾选，用户下次冷启动生效。`desktop.init.js` 不再控制内置功能显隐
（即使写了 `desktop:1`，只要本机有目录缓存，仍以目录为准）。

```js
// src/config/desktop.init.js —— 当前出厂配置（签名 m8meky7）
desktops: [{ id: 1, name: '～常用～' }],
icons: [
  { id: 'settings', kind: 'system', name: '设置', dock: true }   // 唯一出厂图标，固定 Dock、永不隐藏
]
```

- 新增内置功能：在 `system-features.js` 的 `FEATURES` 注册一条 + 在 `pay.config.js` 的 `catalogBaseline` 加一行（`published:false`），无需碰 `desktop.init.js`、不改签名。
- `id` 必须是 `system-features.js` 里**已注册**的功能，否则校验失败、整套出厂能力失效。
- `name` 必填（覆盖注册表显示名）；`icon/glyph/颜色` 由注册表提供，不写。
- `settings` 例外：**固定 `dock:true`、强制可见、不可隐藏**，老桌面原位不动（原来在 Dock 就在 Dock）。
- 显隐由 policy 在**每次** `loadState()` 生效，**不受签名约束**——目录变化后冷启动即生效。
- `重置 / 恢复 / 导入` 三条路径都按当前目录归一化落盘，不会把已下架图标带回来。

### 2.3 改完自检（必做）

```bash
node -e "const m=require('./src/model/manifest.js').load(); console.log(m.ok, m.error||'', m.signature)"
node tests/state.test.js && node tests/geometry.test.js
```

校验失败时日志为 `[desktop-init] 出厂配置校验失败…`，此时**不要发版**：`manifest.validate()` 的常见拦截是
归属写了两个 / 缺 `name` / 带 `demo` / 系统 id 未注册 / 普通图标用 `visible:false` / 名称或 id 重复。

### 2.4 易踩的坑

- 隐藏行写成 `desktop: 1, visible: false` → `count=2` 校验失败，**隐藏没生效且其他出厂能力全废**。
- 注释里的示例行照抄前先补 `name`（示例已修正，但仍需确认）。
- 配置放在代码包里，必须**重新上传 + 用户彻底杀进程冷启动**才生效；热更新不触发 `loadState()`。
- 数据层占位清理 `services/placeholder-cleanup.js` 有独立的 8 个弃用 id 清单（`STALE`）：
  只有「id 在清单 + 名字仍是原名 + 无短链无真实 AppID + 非系统」才删；改过名或填过链接的一律保留。
  老用户升级删前会 `autoSnapshot` 留一份快照（设置→恢复可还原）。

---

## 3. 新增系统功能方法

系统功能 = 代码里已开发好的产品出厂功能（如极简定时），**用户不能凭空新增**。
涉及 4 个注册点，别混：

| 注册点 | 文件 | 管什么 |
|---|---|---|
| 系统图标 | `src/registry/system-features.js` 的 `FEATURES` | 显示信息 + 点击行为 `launch` + 无 policy 时的补位策略 |
| 独立页面 | `src/app.json` 的 `pages` + `src/pages/x/` | 有 UI 才需要；图标资源放 `src/assets/icons/` |
| 出厂发布 | `src/config/desktop.init.js` | 是否发布、显示名、初始归属（不配 = 不发布） |
| 内置 Feature | `src/features/x.js` + `src/registry/features.js` | 需要设置行 / 按钮 / hooks 时才需要 |

### 3.1 操作步骤

1. **写页面**（有 UI 才需要）：建 `src/pages/x/index.{js,wxml,wxss,json}`，在 `app.json` 的 `pages` 加 `"pages/x/index"`。
2. **注册系统图标**：在 `system-features.js` 的 `FEATURES` 加一条：
   ```js
   x: {
     id: 'x', name: 'X功能', icon: '/assets/icons/x.png', glyph: 'X',
     from: '#C2C6C9', to: '#949A9F',
     restore: 'keep', home: 'desktop',   // 无 policy 的回退路径用
     launch: function (page, item) {
       wx.navigateTo({ url: '/pages/x/index' });  // 或调 features.getAction(...).run(page)
     }
   }
   ```
   点击分发由页面自动完成（`index.js:1016-1017` / `1585-1586` 调 `systemFeatures.get(item.id).launch`），**不改页面代码**。
   `launch` 里跳转失败要区分「用户取消」（静默）与其他失败（Toast）。
3. **（可选）内置 Feature**：需要设置行 / 按钮 / hooks 时建 `features/x.js`，导出
   `{ id, title, order, settingsRows:[], actions:[], hooks:{} }`，再到 `registry/features.js` 顶部 require 并加进数组。
   `actions` 经 `getActions()` + `index.wxml:609` 的 `wx:for` 自动渲染；`hidden:true` 的 action 不渲染、仅供内部触发。
   **新增可见按钮会改变按钮数量（触红线），必须先向用户确认。**
4. **出厂配置加一行**：`{ id: 'x', kind: 'system', name: 'X功能', desktop: 1 },`
   发布才加；不发布就不要加（注册表里存在但未列入配置 = 不发布，老桌面已有那份会被 policy 删）。
5. **自检 + 补测试**：跑 2.3 的命令；建议补一条单测断言 full 后含新图标、`visible:false` 时不含。
6. **发版**：重新编译 → 上传 → 审核发布 → 用户冷启动：新增 id 走 sync 补位，policy 同时应用显隐。

### 3.2 语义边界

- 配置是系统图标「是否存在」的**唯一来源**，但只管显隐 / 初始归属，不管行为；行为永远归注册表。
- `settings` 不能被隐藏（设置面板唯一入口）；要隐藏它必须另建入口，属功能新增，需单独确认。
- 系统图标默认 `desktop: 1`（`manifest.js` 的 `systemPolicyOf` 生成 `home:'desktop',desktopIndex:0`）。
- 全局缺失补位只落到已有页、不新建桌面页、不 rebuild 归位；老用户已拖好的位置不会被改。

---

## 4. 备份恢复与自动快照（改动前必读）

- 数据槽 `state.features.backup = { snapshots:[{id,time,label,text}] }`，最多 5 条；快照文本用 `storage.exportState` 序列化整个 state（含 features），**不走剪贴板**（微信强制系统提示无法关闭）。
- 恢复走 `storage.importState`：JSON 解析 → 结构校验 → `migrator.migrate` → 落盘；非法数据零副作用。
- 恢复后**提升** `desktop-init.signature` 与 `placeholder-cleanup.done` 为当前值，保证所见即所得、下次冷启动不追加图标；备份列表本身保留。
- 结构性操作（清理占位、reset 重建）由 `storage.autoSnapshot()` 在删前自动留快照，用户可在设置→恢复还原。
- 新增功能若要往 `state.features` 写数据，遵循「无损扩展」：`exportState/importState` 整份序列化自动覆盖，无需改 storage。

---

## 5. 红线与校验

### 5.1 硬红线（`重构TODO清单.md` 0.2）

- 不改尺寸 / 间距 / 动画时长 / 颜色（`duration="200"` / `easing-function="linear"` / 116rpx / 主题色值）。
- 不改已确认交互语义：Dock 互斥、名称全局唯一、设置图标唯一不可删、三区编辑态、上滑无响应、左右滑翻页、下滑进搜索、取消跳转静默。
- 旧 storage key 只读不删且持续双写（含 `real_apps_v1 = true`）；不引入云开发 / 后端 / npm / 框架；不「顺手优化」。
- 图标渲染继续用镜像字段，**不改 WXML 绑定**；新增可见按钮、改交互取舍须先确认。

### 5.2 每阶段校验（任一条失败即停止）

```bash
cd /Users/Richard/Projects/miniprogram-manager
# A 全量语法
for f in $(find src -name "*.js") $(find tests -name "*.js"); do node --check "$f" || exit 1; done
# B WXML 平衡 / C WXSS 括号平衡 / D 逻辑测试（脚本见 重构TODO清单.md 0.3）
node tests/state.test.js && node tests/geometry.test.js
# E 真机预览码
/Applications/wechatwebdevtools.app/Contents/MacOS/wechatide -c project-action create_preview_qrcode \
  --project /Users/Richard/Projects/miniprogram-manager \
  --qr-format image --qr-output /Users/Richard/Projects/miniprogram-manager/preview-qrcode.jpg
```

### 5.3 交付流程（不可跳过）

说明改动文件/原因/风险 → 用户确认 → 动手 → A/B/C/D → 生成二维码并呈现 →
用户真机验收 → **通过后才提交** → 下一阶段。阶段起止打 tag，失败只在当前阶段回退。
二维码若返回待授权状态，轮询授权任务，**不要反复重试命令**。

---

## 6. 延伸阅读（按需查，不必通读）

| 文档 | 用途 |
|---|---|
| `doc/系统重构/重构TODO清单.md` 第 0 节 | 协作协议 / 红线 / 校验命令 / 回退策略（**动手前必读**） |
| `doc/系统重构/基线快照.md` | 几何数值基线（1–3 节）、R 轮后源码参照点（5 节）、收尾基线（6 节） |
| `doc/系统重构/验收记录.md` | 每阶段真机验收项与结论（结论/签署由用户勾选，AI 不代签） |
| `doc/定时器/验收记录.md` | 累积验收项 1–66 |
| `.workbuddy/memory/MEMORY.md` | 项目长期规则、关键事实、当前进度（换会话必读） |
| `.workbuddy/memory/<日期>.md` | 每日工作日志（append-only） |
