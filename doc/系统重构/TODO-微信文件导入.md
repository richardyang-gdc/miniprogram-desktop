# 微信文件导入（导出→聊天→导入闭环）实施方案

> 状态：**前置技术债已完成后待真机验收；导入功能待实施**（2026-12-05）  
> 适用分支：`f/1205_import`  
> 基线提交：`3833512 自动解析名称`（本文引用的行号以此提交为准，实施后会漂移）  
> 目标：把已有的「导出布局到微信聊天」补齐为闭环——从微信聊天选回 JSON 文件，支持「增量导入 / 覆盖导入」两种模式，完整还原布局与自定义图标。  
> 确认记录：见第 3 节（2026-12-05 三轮问答，用户已拍板全部规则）。  
> 进度更新方式：**完成一项即把对应 `- [ ]` 改成 `- [x]`**，并在第 9 节状态日志追加一行。

---

## 0. 前置技术债（已完成，待真机验收）

用户要求先清理 appid 兼容分支 + 升级图标 id 为 GUID，再进行导入功能。已于 2026-12-05 完成：

- [x] 新建 `src/utils/id.js`：`makeItemId(prefix)` 生成 `时间戳36 + 随机数 + 进程序号`，按 `app_` / `folder_` 区分前缀；3 条单测（格式/200 次无重复/缺省前缀）
- [x] 清理 appid 兼容分支（9 处）：`launcher.js` 只留 shortLink、`index.js` 删 saveSetting/openSetting 的 appid 推导、`app-item.js` 删 appid 镜像字段、`item-kinds.js` 与 `manifest` 校验改「必须有 link」、`desktop-init.js` 删 appid 补空、`placeholder-cleanup.js` 简化为「有 link 即有效」、`app.json` 删跳转白名单、测试断言同步改写
- [x] 动态新建 id 全改 GUID：`index.js` 三处、`drag.js` 文件夹、`app-item.js` 兜底
- [x] 出厂配置 17 个普通图标 id 全改 GUID 字面量（含 Dock 3 个），10 个图标资源文件同步 `git mv` 改名；内置功能 id（settings/timer）仍用注册表固化值，不动
- [x] 全量校验：state **123 PASS / 1 SKIP / 0 FAIL**、geometry 18 PASS、A 27 JS 语法、B WXML 平衡、C WXSS 196/196；WXML/WXSS/gesture 零改动；manifest 签名由 `m902tls` 变为 **`my5wgt4`**（配置 GUID 化的预期结果）
- [ ] 真机验收：新建图标 id 为 GUID、快速连续新建不撞、改名/拖动/备份恢复、短链跳转正常、出厂图标不被 sync 重复补、自定义图标显示正常

**对后续导入的影响**：比对键本就是 link/url/内置 id，与本次 id GUID 化无关；`item.id` 仅作本机识别，绝不用于跨机比对（同一链接在不同手机 GUID 不同）。

---

## 1. 背景与现状

### 1.1 已有能力

| 能力 | 位置 | 现状 |
| --- | --- | --- |
| 导出完整桌面到聊天 | `src/features/backup.js` `doExport()`（194-232） | ✅ 已完整 |
| 完整载荷（布局 + 自定义图标） | `buildExportText()`（187-191）：`snapshotText(state)` + 顶层 `customIcons` | ✅ 已完整 |
| 自定义图标收集 | `collectCustomIconPaths()`（143-162）：递归扫描桌面 / 文件夹 children / Dock 的 `wxfile://` 路径 | ✅ 已完整 |
| 自定义图标读成 base64 | `readCustomIcons()`（165-178）：`readFileSync(p,'base64')`，单张失效跳过不阻断 | ✅ 已完整 |
| 从聊天选文件 | 定时器页 `src/pages/timer/index.js` 已有 `wx.chooseMessageFile` 现成用法 | ✅ 可直接复用 |
| 解析 + 校验 + 迁移链 | `storage.importState()`（236-281） | ⚠️ 校验+落盘一体、只做全量覆盖、忽略 `customIcons` |
| 操作前自动快照 | `storage.autoSnapshot()`（288-304，未导出）／`backup.addSnapshot()`（64-75，纯函数） | ✅ 可直接复用 |

**结论：导出侧完全不用改；缺口全部在导入侧。**

### 1.2 待补齐

- [ ] 从微信聊天读取导出的 JSON 文件
- [ ] 模式选择（增量 / 覆盖）+ 各自后果警告
- [ ] 增量导入：全量比对、只追加新图标、按桌面序号落位
- [ ] 完整还原自定义图标（base64 写回 + 路径重映射，避免覆盖本机同名图片）

---

## 2. 架构评估：**易扩展，无需大改**

四个现成能力直接复用：

1. **导出侧已完整**——「完整导出」无需改代码。
2. **数据层统一**——权威字段与镜像字段由 `appItem.sync()`（82-134）保持一致，合并后走 `storage.saveState()`（174-217）一次落盘，不会字段分叉。
3. **增量算法有范本**——`desktop-init.js` 的 `syncMissing()`（177-238）+ `collect()`（149-162）+ `findOrCreatePage()`（98-119）就是「比对→只补不删→不移动现有图标」的成熟实现，照搬结构、只把比对键从 `id` 换成链接即可。
4. **feature 机制解耦**——新增按钮 = `backup.js` 加一个 action + WXML 加一个 chip；`features.getActions()`（22-32）自动过滤 hidden，`getAction()`（35-43）供页面按 id 内部触发。

两个风险点（均可控）：

- **路径重映射**：导出文件里的 `wxfile://.../icon_时间戳.png` 直接写回会覆盖本机同名文件，必须生成新文件名并改写 state 里的 `icon` 字段。
- **大文件读取**：含 base64 的 JSON 可能几 MB，必须用异步 `readFile`，并先检查 size。

---

## 3. 已确认的行为规则（用户拍板，勿擅自变更）

### 3.1 比对键

| 图标类型 | 比对键 | 说明 |
| --- | --- | --- |
| 小程序 | `link`（trim 后严格相等） | **不用 appid**——用户明确「链接相同 appid 可能不同」的判断无效，只看链接 |
| 文章 | `url`（trim 后严格相等） | |
| 内置功能（设置 / 定时器 / 系统功能） | 唯一标识符 `id` | |
| 文件夹 | 不列入比对条件 | 无链接；文件夹结构本身不参与比对 |

### 3.2 比对范围

桌面顶层 + 文件夹内 children + Dock **全量扫描**，建立比对键集合；导入文件里任一图标命中集合即跳过。

### 3.3 增量落位

- 按**桌面序号对应**：导入桌面1 → 本机桌面1 末尾，导入桌面2 → 本机桌面2 末尾……
- 本机桌面数量不足时**新建桌面**，桌面名称也在导入范围内（沿用导入文件的名称）。
- **Dock 来源的新图标一律追加到桌面1**。
- 原有图标、布局、名称、顺序全部不动，只追加未命中的新图标。
- 跳过的不写回图片；只为新命中的图标写回自定义图片。

### 3.4 覆盖导入

用导入的 state 全量替换现有所有图标与布局（含桌面、Dock、设置、自定义图标）。操作前自动留一份快照，可在「恢复」里回退。

### 3.5 模式警告文案

- 增量：「保留现有全部图标与布局，只追加新链接图标；Dock 新图标进桌面1。」
- 覆盖：「替换当前全部桌面、Dock、设置；已自动留快照可回退。」

---

## 4. 改动清单

> 每项完成勾选 `- [x]`。红色字段为预计量级，实际以落地为准。

- [ ] **新建 `src/services/layout-import.js`**（~120 行，纯函数，不碰 wx）
  - [ ] `parseImportText(text)`：JSON 解析 + 结构校验 + migrator，**只解析校验不落盘**，返回 `{ ok, state, customIcons, error }`
  - [ ] `buildKeySet(state)`：全量扫描桌面 / 文件夹 children / Dock，按 3.1 规则建比对键集合
  - [ ] `mergeIncremental(current, incoming)`：按 3.2 比对、按 3.3 落位归并，返回 `{ state, added, skipped }`
  - [ ] `remapIconPaths(state, customIcons)`：为写回图片生成新文件名，改写 state 里的 `icon` 路径，返回改写后的 state（IO 留给 feature 层）
  - [ ] 不修改 `storage.importState`（快照恢复仍走它，保持向后兼容）

- [ ] **改 `src/features/backup.js`**（~90 行）
  - [ ] 加 `doImport(page)`：完整流水线（见第 5 节）
  - [ ] 加 hidden action `importLayout`（不占「备份恢复」行的 chip 位）
  - [ ] 大文件检查 + 异步 `readFile` + 失败/取消静默或明确提示

- [ ] **改 `src/pages/index/index.js`**（~5 行）
  - [ ] 加 `onImportLayout()`，同 `onExportLayout()`（1464-1467）的按 id 取 action 写法

- [ ] **改 `src/pages/index/index.wxml`**（1 行）
  - [ ] 「导出布局」行（639-646）加一个「导入」chip，`catchtap="onImportLayout"`

- [ ] **改 `tests/state.test.js`**（~60 行）
  - [ ] 增量：命中跳过 / 未命中追加 / 桌面序号对应 / 桌面不存在新建 / Dock 来源进桌面1
  - [ ] 比对键：小程序 link / 文章 url / 内置功能 id / 不用 appid
  - [ ] 路径重映射：生成新名、不覆盖原路径、state.icon 同步改写
  - [ ] 覆盖导入：全量替换语义、保留快照可回退
  - [ ] WXML 静态断言：导入 chip 就位

---

## 5. 实施阶段

### [ ] 阶段 1：纯函数层（行为零变化，可单测）

- [ ] 新建 `src/services/layout-import.js`，实现 4.1 的四个纯函数
- [ ] 补对应单测，state 测试全绿
- [ ] A/B/C/D 校验全绿、红线核对（此阶段纯新增文件，对现有零影响）

### [ ] 阶段 2：导入流水线与 UI 接线

- [ ] `backup.js` 的 `doImport()` 全流水线（见第 6 节）
- [ ] `index.js` + `index.wxml` 接线（导入 chip）
- [ ] 补流水线相关测试（模式选择、警告、快照、失败分支）
- [ ] A/B/C/D 全绿、红线核对

### [ ] 阶段 3：真机验收闭环

- [ ] 生成预览码，真机走「导出 → 聊天 → 导入」闭环
- [ ] 验收清单见第 7 节，逐项勾选
- [ ] 验收通过后提交并打 tag（建议 `import-s1`）

---

## 6. 导入流水线（阶段 2 实现契约）

```
设置→导入
  → wx.chooseMessageFile({ count:1, type:'file', extension:['json'] })
  → 检查 tempFiles[0].size（>10MB 提示）
  → 异步 wx.getFileSystemManager().readFile({ filePath, encoding:'utf8' })
  → parseImportText(text)：JSON 解析 + 结构校验 + migrator（不落盘）
  → 自动留一份当前布局快照（storage 的 autoSnapshot 逻辑，或 backup.addSnapshot）
  → wx.showActionSheet({ itemList: ['增量导入', '覆盖导入'] })
      → 选中后 wx.showModal 显示 3.5 警告 + 二次确认
  → 增量：mergeIncremental(current, incoming)
      覆盖：直接用 incoming.state
  → remapIconPaths() + 写回图片（base64 → 新文件名 → 改写 state.icon）
  → storage.saveState() → page.reloadFromStorage() → 结果汇总 toast
```

失败分支：取消选文件静默；size 超限 / 解析失败 / 写回失败 → 明确 modal 提示，不破坏现有数据。

---

## 7. 真机验收清单

### 7.1 完整导出

- [ ] 导出文件含布局（多桌面名称、Dock、文件夹 children、颜色/glyph）
- [ ] 导出文件含全部自定义图标（base64）

### 7.2 增量导入

- [ ] 已有相同链接的小程序 → 跳过，本机原图标不动
- [ ] 已有相同 url 的文章 → 跳过
- [ ] 已有相同 id 的内置功能 → 跳过
- [ ] 新链接图标 → 追加到对应桌面末尾，原有顺序不变
- [ ] 导入桌面2 的新图标 → 追加到本机桌面2；本机无桌面2 时新建（名称按导入文件）
- [ ] 导入文件 Dock 里的新图标 → 追加到桌面1
- [ ] 被跳过图标的自定义图片不被新图片覆盖
- [ ] 新图标的自定义图片正确显示（路径重映射生效）

### 7.3 覆盖导入

- [ ] 全量替换桌面 / Dock / 设置 / 自定义图标
- [ ] 操作前快照可在「恢复」里找回原布局

### 7.4 通用

- [ ] 模式选择弹窗与两种警告文案正确
- [ ] 取消选文件静默、无副作用
- [ ] 非法 JSON / 超大文件 / 损坏图片 → 明确提示且不破坏现有数据
- [ ] 深浅主题下导入 chip 可点

---

## 8. 红线与校验

### 8.1 红线（不得触碰）

- [ ] `src/pages/index/index.wxml` 图标渲染区零改动（仅设置面板加 1 个 chip）
- [ ] `src/pages/index/index.wxss` 零改动（复用现有 setting-chip 样式）
- [ ] `src/services/drag.js`、`src/services/gesture.js` 零改动
- [ ] `src/config/desktop.init.js` 零改动
- [ ] 旧 key 双写结构不变（含 `real_apps_v1` 始终写 true）
- [x] `manifest.load().signature` 固定为 `my5wgt4`（GUID 化后的新基线，导入功能实施期间不得再变）
- [ ] 不修改 `storage.importState` 的现有语义

### 8.2 校验命令

- [ ] A：`for f in $(find src -name '*.js'); do node --check "$f"; done`
- [ ] B：WXML 标签平衡
- [ ] C：WXSS 花括号平衡
- [ ] D：`node tests/state.test.js` + `node tests/geometry.test.js` 全绿
- [ ] 红线：`git diff 3833512..HEAD -- <红线文件>` 为空

---

## 9. 状态日志

| 日期 | 事件 |
| --- | --- |
| 2026-12-05 16:10 | 方案确认并落地本文；基线 `3833512`；导入实施项全部 `- [ ]` |
| 2026-12-05 17:00 | 前置技术债完成：appid 兼容分支清理 + 图标 id 全量 GUID 化（含出厂配置与资源文件）；签名 `m902tls` → `my5wgt4`；state 123 PASS / 1 SKIP / 0 FAIL；待真机验收 |

> 每完成一个阶段 / 一次验收，在此表追加一行，并同步勾选对应 checkbox。
