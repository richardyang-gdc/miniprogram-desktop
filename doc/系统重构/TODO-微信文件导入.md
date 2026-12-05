# 微信文件导入（导出→聊天→导入闭环）实施方案

> 状态：**阶段 1 + 阶段 2 已完成；阶段 3 真机验收进行中——桌面错位 bug 已修复并验收通过，导出命名 + 通用底部滑出面板组件已验收通过（2026-12-05 20:39 用户确认）；导入二次确认已取消、选中模式即直接导入（20:55），导入前自动备份标签改为完整日期时间（21:00），均出码待复验；剩余逐项验收见第 7 节**（前置技术债 + timer 改名均已验收通过并提交 `c52958c`）（2026-12-05 21:00）  
> 适用分支：`f/1205_import`  
> 基线提交：`3833512 自动解析名称`（功能起点）；**红线基线：`c52958c 重构timer 为minimalist_timer`（改名前的技术债与改名已合法提交，红线 diff 以此为准）**  
> 目标：把已有的「导出布局到微信聊天」补齐为闭环——从微信聊天选回 JSON 文件，支持「增量导入 / 覆盖导入」两种模式，完整还原布局与自定义图标。  
> 确认记录：见第 3 节（2026-12-05 三轮问答 + 17:44 评审后补充规则，用户已拍板全部规则）。  
> 评审记录：见第 9 节（17:44 对方案本身的 review，问题已逐条修入本文）。  
> 进度更新方式：**完成一项即把对应 `- [ ]` 改成 `- [x]`**，并在第 10 节状态日志追加一行。

---

## 0. 前置技术债（已完成，真机验收通过）

用户要求先清理 appid 兼容分支 + 升级图标 id 为 GUID，再进行导入功能。已于 2026-12-05 完成：

- [x] 新建 `src/utils/id.js`：`makeItemId(prefix)` 生成 `时间戳36 + 随机数 + 进程序号`，按 `app_` / `folder_` 区分前缀；3 条单测（格式/200 次无重复/缺省前缀）
- [x] 清理 appid 兼容分支（9 处）：`launcher.js` 只留 shortLink、`index.js` 删 saveSetting/openSetting 的 appid 推导、`app-item.js` 删 appid 镜像字段、`item-kinds.js` 与 `manifest` 校验改「必须有 link」、`desktop-init.js` 删 appid 补空、`placeholder-cleanup.js` 简化为「有 link 即有效」、`app.json` 删跳转白名单、测试断言同步改写
- [x] 动态新建 id 全改 GUID：`index.js` 三处、`drag.js` 文件夹、`app-item.js` 兜底
- [x] 出厂配置 17 个普通图标 id 全改 GUID 字面量（含 Dock 3 个），10 个图标资源文件同步 `git mv` 改名；内置功能 id（settings / minimalist_timer）仍用注册表固化值，不动
- [x] 全量校验：state **123 PASS / 1 SKIP / 0 FAIL**、geometry 18 PASS、A 27 JS 语法、B WXML 平衡、C WXSS 196/196；WXML/WXSS/gesture 零改动；manifest 签名由 `m902tls` 变为 **`my5wgt4`**（配置 GUID 化的预期结果）
- [x] 真机验收通过（2026-12-05 用户确认）：新建图标 id 为 GUID、快速连续新建不撞、改名/拖动/备份恢复、短链跳转正常、出厂图标不被 sync 重复补、自定义图标显示正常

**对后续导入的影响**：普通图标与文件夹的 `item.id` 是本机 GUID，仅作本机识别，**绝不用于跨机比对**（同一链接在不同手机 GUID 不同；文件夹干脆不参与判重，只按名称定位）。内置图标另设「出厂固化 GUID」作为跨机唯一标识，见 3.1。

---

## 1. 背景与现状

### 1.1 已有能力

| 能力 | 位置 | 现状 |
| --- | --- | --- |
| 导出完整桌面到聊天 | `src/features/backup.js` `doExport()` | ✅ 已完整；2026-12-05 新增短名 + 同款底部滑出菜单（第 13 节） |
| 完整载荷（布局 + 自定义图标） | `buildExportText()`：`snapshotText(state)` + 顶层 `customIcons` | ✅ 已完整 |
| 自定义图标收集 | `collectCustomIconPaths()`：递归扫描桌面 / 文件夹 children / Dock 的 `wxfile://` 路径 | ✅ 已完整 |
| 自定义图标读成 base64 | `readCustomIcons()`：`readFileSync(p,'base64')`，单张失效跳过不阻断 | ✅ 已完整 |
| 从聊天选文件 | 定时器页 `src/pages/minimalist_timer/index.js` 已有 `wx.chooseMessageFile` 现成用法（993-1001） | ✅ 可直接复用 |
| 解析 + 校验 + 迁移链 | `storage.importState()`（236-281） | ⚠️ 校验+落盘一体、只做全量覆盖、忽略 `customIcons`；**但其中的出厂签名提升与占位清理标记提升必须照搬到导入解析层**（见 4.1） |
| 操作前自动快照 | `storage.autoSnapshot()`（288-304，未导出）／`backup.addSnapshot()`（64-75，纯函数） | ✅ 可直接复用；注意快照必须并入**最终落盘的那个 state**，否则「恢复」里找不到（见第 6 节） |

**结论：导出载荷一直完整；导入侧缺口已在阶段 1/2 补齐，2026-12-05 追加导出命名交互（见第 13 节）。**

### 1.2 待补齐

- [x] 从微信聊天读取导出的 JSON 文件（阶段 2 完成）
- [x] 模式选择（增量 / 覆盖），选中即直接导入（阶段 2 完成；20:55 按用户要求取消二次确认）
- [x] 增量导入：**图标驱动**——逐个图标判重，已存在跳过、不存在才导入；桌面按**名称**匹配并按导出顺序重排，文件夹按名称定位、不存在才新建（阶段 1 + 阶段 3 修复完成）
- [x] 完整还原自定义图标（base64 写回 + 路径重映射，避免覆盖本机同名图片）（阶段 2 完成）
- [x] 内置图标获得「出厂固化 GUID」，作为跨机唯一标识（与本机 `item.id` 分离）（阶段 1 完成）

---

## 2. 架构评估：分层扩展，但需按 SOLID 约束实施

四个现成能力直接复用：

1. **导出载荷已完整**——完整导出一直是全量 state + `customIcons`；仅文件名与交互可按用户要求独立调整，不改载荷。
2. **数据层统一**——权威字段与镜像字段由 `appItem.sync()`（82-134）保持一致，合并后走 `storage.saveState()`（174-217）一次落盘，不会字段分叉。
3. **增量算法有范本**——`src/services/desktop-init.js` 的 `syncMissing()`（177-238）+ `collect()`（149-162）+ `findOrCreatePage()`（98-119）就是「比对→只补不删→不移动现有图标」的成熟实现，照搬结构、只把比对键从本机 `id` 换成 3.1 定义的跨机键。  
   （注意：路径是 `src/services/desktop-init.js`，**不是** `src/config/desktop.init.js`，后者只有 74 行纯数据。）
4. **feature 机制解耦**——新增按钮 = `backup.js` 加一个 action + WXML 加一个 chip；`src/registry/features.js` 的 `getActions()`（22-32）自动过滤 hidden，`getAction()`（35-43）供页面按 id 内部触发。  
   （注意：注册表在 `src/registry/features.js`，**不存在** `src/features/index.js`。）

两个风险点（均可控）：

- **路径重映射**：导出文件里的 `wxfile://.../icon_时间戳.png` 直接写回会覆盖本机同名文件，必须生成新文件名并改写 state 里的 `icon` 字段。
- **大文件读取**：含 base64 的 JSON 可能几 MB，必须用异步 `readFile`，并先检查 size。

### 2.1 SOLID 实施约束（评审后新增，必须遵守）

- **SRP（函数级）**：`doImport()` 只做编排，不超过 40 行；文件选择/读取拆到 `pickAndReadFile()`，模式选择拆到 `selectMode()`（20:55 起选中即回调，不再弹警告确认），数据合并与落盘拆到 `applyImport()`。三个内部函数各自单一职责。
- **OCP（比对键注册表化）**：比对键不得在 `layout-import.js` 里写死 `if (kind === 'miniapp') ...`。在 `src/registry/item-kinds.js` 的每个 handler 上声明 `importKey(item)`，返回跨机比对键或 `null`：
  - `miniapp` → `link`（trim）
  - `article` → `url`（trim）
  - `system` → `item.importId`（出厂固化 GUID）
  - `folder` → 返回 `null`（**文件夹不参与图标判重**，它只是图标的落位容器；文件夹的定位走 3.3 的「桌面 → 文件夹名」规则）
  - `widget` / `unknown` → 返回 `null`（跳过、不追加）；`timer` 已重构为系统功能 `minimalist_timer`，走 `importId` 比对
  
  `buildKeySet()` 遍历注册表调用 `importKey()`；新增 kind 只改注册表，不改导入代码。判重只在**图标**层进行，文件夹是图标落位时按需创建/复用的容器。
- **DIP（可测性）**：`wx.chooseMessageFile` / `wx.getFileSystemManager().readFile` / `wx.showActionSheet` / `wx.showModal` 等 IO 收敛到 `backup.js` 内的适配函数，纯函数层（`layout-import.js`）不出现 `wx`，可完整单测。
- **模块级职责**：`backup.js` 继续承载「本地数据生命周期」动作（备份/恢复/重置/导出/导入），不新建 feature 文件，符合项目现有约定。

---

## 3. 已确认的行为规则（用户拍板，勿擅自变更）

### 3.1 比对键（2026-12-05 17:44 用户修订）

| 图标类型 | 比对键 | 说明 |
| --- | --- | --- |
| 小程序 | `link`（trim 后严格相等） | **不用 appid**；同一链接在不同手机 id 不同，只看链接 |
| 文章 | `url`（trim 后严格相等） | 取 `item.url` 或 `item.data.url` |
| 内置功能（设置 / 极简定时 minimalist_timer / 系统功能） | **出厂固化 GUID：`item.importId`** | 见下方「内置 GUID 规则」；**不用本机 `item.id`** |
| 文件夹 | **不参与判重** | 文件夹只是图标的落位容器，定位规则见 3.3；绝不按本机 GUID id 比对 |
| `widget` / `unknown` | 无比对键 → **跳过、不追加** | 防止每次导入都重复追加脏数据；定时器已重构为系统功能走 `importId` |

**判重只作用于图标**：文件夹本身不进比对键集合、也不是导入单位。二次导入时，若图标全部已存在 → 全部跳过 → **不会创建任何文件夹**（这正是幂等的来源，不需要 `importName` 之类的标记字段）。

**内置 GUID 规则（用户强调，硬性）**：

- 内置图标的跨机唯一标识是 `importId`，格式为 `sys_<uuid>`，**出厂生成一次后永久固化，以后任何升级都不得变化**，作为全球不同手机之间识别同一内置功能的唯一 ID。
- 本次固化的两个值（已生成，写入后禁止改动）：
  - 设置：`sys_7f34f3ac-53f1-495b-a9ee-551ccfef9758`
  - 极简定时（`minimalist_timer`）：`sys_993fd31a-cbf4-42b0-8fc5-e9305e6ad34b`
- 落地位置：`src/registry/system-features.js` 的 `FEATURES` 条目增加 `importId` 字段；`systemFeatures.makeItem()` / `applyFields()` 把 `importId` 写入图标对象。
- **`item.id` 保持 `settings` / `minimalist_timer` 不变**（系统注册表键、本地行为分发用），不参与跨机比对；`importId` 只是附加的跨机标识字段。
- 禁止行为：不得在本机按 GUID 算法动态生成内置 `importId`（那样跨机就对不上）；不得在升级时重新生成或改写已固化值。
- 未来新增系统功能时，**必须同步固化一个新的 `importId` 并写入注册表**，禁止留空或本机生成；该值同样跨机一致、升级不变。

### 3.2 比对范围

桌面顶层 + 文件夹内 children（递归，含嵌套文件夹） + Dock **全量扫描图标**，按 3.1 规则建立比对键集合。文件夹不进集合，只在某个图标判定为「需导入」时按 3.3 定位落点。

### 3.3 增量落位（2026-12-05 18:02 用户改为**图标驱动**，取代原文件夹比对方案）

**核心：以图标为单位遍历，判重优先，文件夹只是落位容器。**

```
遍历导入文件全部图标（桌面顶层 + 文件夹 children 递归 + Dock）：
  ├─ 无比对键（widget / unknown）→ 跳过
  ├─ 比对键命中本机集合 → 跳过（不导入、不写图片、不创建文件夹）
  └─ 未命中 → 导入：
       1) 定桌面：按**桌面名称**匹配本机桌面（见下方「桌面对齐规则」）；Dock 来源 → 第一个桌面
       2) 定容器：
          · 桌面顶层图标 → 追加到该桌面 items 末尾
          · 文件夹内图标 → 按「文件夹名」在该桌面找同名文件夹
              ├─ 找到 → 追加到其 children 末尾（本机原有 children 不动）
              ├─ 该桌面没有、其他桌面有同名 → 新建「原名（导入）」（占用则递增「（导入2）」），toast 提示
              └─ 全局都没有 → 在该桌面原名新建
       3) 把新图标比对键加入集合（防止同一次导入内重复图标被加两次）
       4) 写回该图标的自定义图片（路径重映射）
```

- **桌面对齐规则（2026-12-05 19:30 用户拍板，取代原「页序号对应」）**：导出桌面按**名称**（trim + 忽略大小写）匹配本机桌面——名称存在则导入到该桌面，不存在则新建；**桌面顺序严格按导出文件排列**（用户明确选择「完全按导出顺序」，接受已有桌面被重排的代价）。
  - 空名桌面：`names.js` 明确允许多个空名页，故空名不参与名称匹配，改用 `page.key` 兜底；key 也无则按序号兜底，避免多个空名页合并。
  - 新建桌面：导出 key 已被本机别的桌面占用时**不写 key**（防止下次出厂 sync 按 key 把图标塞错桌面）；名称被占则加「（导入）」后缀。
  - 本机多出来的桌面（导出文件里没有）保留，按原相对顺序置于末尾，不丢用户数据。
  - 每页 20 个图标上限：满了按现有 UI 规则在当前页后新建承接页，图标不丢失。
- **Dock 来源**（含 Dock 里的文件夹）一律落到第一个桌面（重排后 `state.pages[0]`）。
- **重名后缀规则（2026-12-05 18:26 用户拍板方案 A：一律加后缀，保住名称全局唯一）**：项目硬约定「名称全局唯一（`src/services/names.js` + `index.js` 468-471：全桌面 + 文件夹递归 + Dock 不允许重名）」，而 `mergeIncremental()` 追加项不经过 UI 的 `isNameTaken()` 校验，因此导入侧必须自己保证唯一。三类重名**统一加「（导入）」后缀、占用则递增「（导入2）」、toast 提示**，绝不重命名本机已有项：
  1. **文件夹**（3.3 既有规则）：新图标需落位、该桌面无同名文件夹、其他桌面有同名 → 新建「X（导入）」。
  2. **图标**：新图标判重未命中（链接/URL/importId 都不同）但名称已被本机占用 → 追加时改名为「X（导入）」，占用则递增；**判重仍只看链接，名称不参与判重**（同名不同链的两个图标可以并存，只是后者改显示名）。
  3. **桌面**：按名称匹配不到、需新建时，若该名已被本机某桌面占用 → 新桌面命名「X（导入）」，占用则递增。
- 重名改名只作用于**本次新建的项**；被跳过（判重命中）的图标不改名、不重命名本机任何已有项。
- **幂等来源**：二次导入时图标全部命中 → 全部跳过 → 不创建任何文件夹、不写任何图片。**不需要 `importName`、`importKeyForFolder` 等任何标记字段**，文件夹名称就是落位依据。
- **空桌面 / 空文件夹不存在**（2026-12-05 用户确认）：系统对移动/删除图标会自动清理空容器（`index.js` 删除时清页、`_cleanupFolderIfEmpty()`、`system-features.js` 归一化），导出文件里天然不含空容器，导入侧无需为其设计规则。
- 原有**图标与文件夹**的内容、名称、顺序全部不动；**桌面顺序按导出文件重排**（用户已知代价）；跳过的不写回图片。
- 增量导入**不替换**本机 `settings` / `recent` / `features`（含备份历史）。

### 3.4 覆盖导入

用导入的 state 全量替换现有所有图标与布局（含桌面、Dock、文件夹、设置、自定义图标）。约束：

- 操作前自动留一份快照，可在「恢复」里回退；快照条目必须并入**最终落盘的 state**，且**本机原有 snapshots 列表必须保留**（导出文件按 `snapshotText` 规则排除了 backup，不会自带历史）。
- 该自动快照标签固定为 `YYYY-MM-DD HH:mm:ss 导入前自动备份的布局`（如 `2026-12-05 21:00:34 导入前自动备份的布局`，时间用半角冒号）；「恢复」菜单直接显示该标签，不再额外补「的布局」。手动备份标签统一为同一时间格式 `YYYY-MM-DD HH:mm:ss`（此前只有月-日）；重置 / 清理自动备份本来就是完整日期，不变。
- 与 `storage.importState` 一致：提升出厂签名、置位占位清理完成标记，保证「导入后所见即所得」，下次冷启动不再补图标 / 重跑清理。

### 3.5 模式选择与后果（2026-12-05 20:55 调整：选中即导入）

- `wx.showActionSheet({ itemList: ['增量导入', '覆盖导入'] })` 选中后**直接执行导入**，不再弹二次确认窗口；取消模式选择静默、无副作用。原先的 `WARN_INCREMENTAL` / `WARN_OVERWRITE` 常量与逐字断言已删除。
- 两种模式的后果仍作为设计约束保留（不再展示给用户）：
  - 增量：保留现有全部图标，逐图标判重，只追加本机没有的新图标；桌面按名称对应、顺序按导入文件排列（已有桌面会被重排）；重名的图标 / 文件夹 / 桌面统一加「（导入）」后缀；Dock 新图标进第一个桌面。
  - 覆盖：替换当前全部桌面、Dock、设置；操作前自动留快照，可在「恢复」里回退。

---

## 4. 改动清单

> 每项完成勾选 `- [x]`。行数为预计量级，实际以落地为准。

- [x] **改 `src/registry/system-features.js`**（阶段 1 完成）
  - [x] 两个内置功能 `FEATURES` 条目加固化的 `importId`（值见 3.1，禁止再生成）
  - [x] `makeItem()` / `applyFields()` 把 `importId` 写进图标对象，随 saveState 落盘
- [x] **改 `src/registry/item-kinds.js`**（阶段 1 完成）
  - [x] 每个 handler 增加 `importKey(item)` 声明（规则见 2.1 OCP），`buildKeySet` 由注册表驱动
- [x] **新建 `src/services/layout-import.js`**（阶段 1 完成，纯函数不碰 wx）
  - [x] `parseImportText(text)`：JSON 解析 + 结构校验 + migrator + **出厂签名提升 + 占位清理标记提升**（照搬 `storage.importState` 251-277 行逻辑），**只解析校验不落盘**，返回 `{ ok, state, customIcons, error }`
  - [x] `buildKeySet(state)`：全量扫描桌面 / 文件夹 children（递归） / Dock 的**图标**，按 3.1 规则建比对键集合；文件夹不进集合
  - [x] `mergeIncremental(current, incoming)`：**图标驱动**——先 `alignPages()` 按名称匹配桌面并按导出顺序重排，再遍历导入图标，命中跳过、未命中才按 3.3「桌面 → 文件夹名」落位；文件夹仅在需落位时按名称复用 / 新建；**图标 / 文件夹 / 桌面三类重名统一按 3.3 方案 A 加「（导入）」后缀（递增、toast），返回改名清单供提示**，返回 `{ state, added, skipped, createdFolders, renamed }`
  - [x] `remapIconPaths(state, customIcons, only)`：为写回图片生成新文件名（含扩展名，避免覆盖本机同名），改写 state 里的 `icon` 路径，返回 `{ state, writes }`（IO 留给 feature 层）；第三参 `only` 用于增量只重映射新增图标（阶段 2 补）
  - [x] 不修改 `storage.importState`（快照恢复仍走它，保持向后兼容）
- [x] **改 `src/features/backup.js`**（阶段 2 完成）
  - [x] 加 `doImport(page)`：只做编排，内部拆 `pickAndReadFile()` / `selectMode()` / `applyImport()`（见 2.1 SRP；20:55 起选中模式即直接导入）
  - [x] 大文件检查（10MB）+ 异步 `readFile` + 失败/取消静默或明确提示
  - [x] 快照构造在模式选中**之后**、合并**之前**，且并入最终落盘 state（见第 6 节）
  - [x] 加 hidden action `importLayout`（不占「备份恢复」行的 chip 位）
- [x] **改 `src/pages/index/index.js`**（阶段 2 完成）
  - [x] 加 `onImportLayout()`，同 `onExportLayout()` 的按 id 取 action 写法
- [x] **改 `src/pages/index/index.wxml`**（阶段 2 完成）
  - [x] 「布局互传」行（原「导出布局」）加「导入」chip，`catchtap="onImportLayout"`；label 文案由「导出布局」改为「布局互传」（一行两 chip 的配套调整，图标渲染区零改动）
- [x] **改 `tests/state.test.js`**（阶段 1 补 16 条、阶段 2 补 9 条、阶段 3 修复补 6 条、导出命名补 6 条、导入备份标签补 1 条；最终 161 PASS / 1 SKIP / 0 FAIL）
  - [x] 比对键：小程序 link / 文章 url / **内置 importId（固化值逐字断言）** / 不用 appid / 不用本机 GUID id；文件夹不进集合；widget/unknown 跳过
  - [x] 图标驱动：命中跳过 / 未命中才导入 / 桌面按名称匹配并按导出顺序重排 / 桌面不存在新建 / Dock 来源进第一个桌面
  - [x] 落位：同名文件夹命中则追加 children / 该文件桌无同名则新建 / 嵌套递归 / 本机原有 children 不动 / 跨桌面重名新建「（导入）」后缀 / **图标全命中时不新建任何文件夹**
  - [x] 重名（方案 A）：同名不同链图标追加时改名「X（导入）」/ 占用递增 / 图标名不参与判重（同名不同链可并存）；桌面名重名新建时改名；**不重命名本机任何已有项**；改名清单进入结果供 toast
  - [x] 连续两次导入：第二次全部命中跳过，不新建文件夹、不写图片（幂等，无标记字段）
  - [x] 路径重映射：生成新名、不覆盖原路径、state.icon 同步改写
  - [x] `parseImportText` 解析 + 签名 / 清理标记提升、不落盘、非法输入 ok:false（阶段 1 已覆盖提升链部分）
  - [x] 覆盖导入流水线：全量替换、保留本机备份历史、快照并入落盘 state、快照可回退（阶段 2 完成）
  - [x] WXML 静态断言：导入 chip 就位（阶段 2 完成）

---

## 5. 实施阶段

### [x] 阶段 1：纯函数层 + 注册表（行为零变化，可单测）

- [x] 改 `system-features.js` / `item-kinds.js`，新建 `layout-import.js`
- [x] 补对应单测（16 条），state 139 PASS / 1 SKIP / 0 FAIL；**内置 importId 固化值逐字断言**
- [x] A/B/C/D 校验全绿（28 JS / WXML 2 / WXSS 3 / geometry 18）、红线相对 `c52958c` 零改动（此阶段对现有行为零影响）
- 实施记录：系统图标 `FEATURES` 加 `importId` 并经 `makeItem/applyFields` 落盘；6 个 handler 全部声明 `importKey`（miniapp/article/system 有键，folder/widget/unknown 返回 null）；比对键带类型前缀（`miniapp:` / `article:` / `system:`）避免跨类型碰撞；`mergeIncremental` 原地改 current 并返回 `{state, added, skipped, createdFolders, renamed}`；`ensurePage` 按各自页序号取导入页的 name/key，避免新建中间页时复用末页信息；实测签名保持 `mtg16s3`

### [x] 阶段 2：导入流水线与 UI 接线

- [x] `backup.js` 的 `doImport()` 全流水线（见第 6 节）
- [x] `index.js` + `index.wxml` 接线（导入 chip）
- [x] 补流水线相关测试（模式选择、无二次确认、快照并入、失败分支）
- [x] A/B/C/D 全绿、红线核对
- 实施记录：`doImport` 编排 + `pickAndReadFile`/`selectMode`/`applyImport`/`writeImportImages` 四函数；工作副本 clone 保证写图失败不污染 `page._state`；快照在 merge 前基于操作前 state 构造并并入落盘 state（含本机备份历史）；`remapIconPaths` 加可选 `only` 参数使增量只写新增图标图片（验收 7.2）。20:55 按用户要求删除二次确认与警告常量，选中模式即直接导入。state 148 PASS / 1 SKIP / 0 FAIL（本轮更新后 160 PASS）、geometry 18 PASS；签名保持 `mtg16s3`；红线零改动

### [ ] 阶段 3：真机验收闭环

- [x] 生成预览码（2026-12-05 20:36 生成 `preview-qrcode.jpg`，已用于导出命名 + 面板组件真机验收并通过；闭环逐项验收见下）
- [ ] 验收清单见第 7 节，逐项勾选（用户 20:45 确认：先逐项真机验，验完报结果再勾）
- [ ] 验收通过后提交并打 tag（建议 `import-s1`）——按惯例由用户手动提交，未代提交

---

## 6. 导入流水线（阶段 2 实现契约）

```
设置→导入
  → wx.chooseMessageFile({ count:1, type:'file', extension:['json'] })
  → 检查 tempFiles[0].size（>10MB 提示）
  → 异步 wx.getFileSystemManager().readFile({ filePath, encoding:'utf8' })
  → parseImportText(text)：JSON 解析 + 结构校验 + migrator + 出厂标记提升（不落盘）
  → wx.showActionSheet({ itemList: ['增量导入', '覆盖导入'] })
      → 选中后直接执行，不再弹二次确认（取消选择则静默结束）
  → 模式选中后，先以操作前的 current state 构造快照条目并生成快照文本（标签：YYYY-MM-DD HH:mm:ss 导入前自动备份的布局）
      （用 backup.addSnapshot 的条目结构；快照文本排除 backup 自身；
       必须在 mergeIncremental 之前完成——该函数会原地修改 current）
  → 增量：mergeIncremental(current, incoming)
      覆盖：直接用 incoming.state
  → 把「新快照 + 本机原有 snapshots」写入结果 state 的 features.backup.snapshots
  → remapIconPaths() + 写回图片（base64 → 新文件名 → 改写 state.icon）
      （必须先全部写文件成功；失败则中止，不落盘 state）
  → storage.saveState() → page.reloadFromStorage() → 结果汇总 toast
```

失败分支：取消选文件 / 取消模式选择 → 静默、**不构造快照、不落盘**；size 超限 / 解析失败 / 写回失败 → 明确 modal 提示，不破坏现有数据。

---

## 7. 真机验收清单

### 7.1 完整导出

- [ ] 导出文件含布局（多桌面名称、Dock、文件夹 children、颜色/glyph）
- [ ] 导出文件含全部自定义图标（base64）
- [ ] 导出文件里内置图标带固化的 `importId`

### 7.2 增量导入

- [ ] 已有相同链接的小程序 → 跳过，本机原图标不动
- [ ] 已有相同 url 的文章 → 跳过
- [ ] 已有相同 `importId` 的内置功能 → 跳过（即使本机 `item.id` 因版本不同而变化也能命中）
- [ ] 新链接图标 → 追加到对应桌面末尾，原有顺序不变
- [x] 桌面按**名称**匹配：导入桌面2 的新图标 → 追加到本机名为「桌面2」的桌面；本机无同名桌面则新建
- [x] **回归场景**：本机先删掉桌面2，再导入含桌面1/2/3 的文件 → 桌面2 被重建、图标进桌面2、不再串到桌面3，桌面顺序为 1→2→3
- [x] **完全按导出顺序**：已有桌面会被重排（用户已知并接受）；本机额外桌面保留置后
- [x] key 相同但名称不同 → 不得误命中，按名称规则新建（key 冲突时不写 key）
- [x] 空名桌面按 key 兜底，多个空名页不互相合并
- [x] 桌面满 20 图标 → 新建承接页，图标不丢失
- [x] 导入文件 Dock 里的新图标 → 追加到第一个桌面
- [ ] 文件夹内新图标 → 命中该桌面同名文件夹则追加 children，本机原有 children 不动
- [ ] 该桌面无同名文件夹 → 新建同名文件夹并追加；嵌套文件夹递归按名称匹配 / 新建
- [ ] 该桌面无同名、其他桌面有同名 → 新建「X（导入）」并 toast 提示，本机原有文件夹名称不变
- [ ] **同名不同链的新图标 → 追加时改名「X（导入）」（占用递增），toast 提示，本机原图标不变；同名图标仍按链接判重（同名同链跳过）**
- [x] **按名称匹配不到、需新建的桌面名与本机重名 → 改名「X（导入）」并提示**
- [ ] 文件夹里图标已全部存在时 → 不创建任何文件夹（包括导入文件里本机没有的文件夹）
- [ ] `widget` / `unknown` 图标不追加
- [ ] 连续导入两次同一文件 → 第二次图标全部命中跳过，无重复图标、**无任何新建文件夹**
- [ ] 被跳过图标的自定义图片不被新图片覆盖
- [ ] 新图标的自定义图片正确显示（路径重映射生效）

### 7.3 覆盖导入

- [ ] 全量替换桌面 / Dock / 文件夹 / 设置 / 自定义图标
- [ ] 操作前快照可在「恢复」里找回原布局；本机原有备份历史仍在
- [ ] 导入后重启 App 不再补出厂图标、不再重跑占位清理（签名与清理标记提升生效）

### 7.4 通用

- [ ] 模式选择弹窗正确；选中即直接导入、无二次确认；取消模式选择静默无副作用
- [ ] 取消选文件 / 取消模式选择 → 静默、无副作用、不留快照
- [ ] 非法 JSON / 超大文件 / 损坏图片 → 明确提示且不破坏现有数据
- [ ] 深浅主题下导入 chip 可点

---

## 8. 红线与校验

### 8.1 红线（不得触碰）

- [x] `src/pages/index/index.wxml` 图标渲染区零改动（仅设置面板行 + 组件节点；相对 `c52958c` 的 diff 只在设置面板区）
- [x] `src/pages/index/index.wxss` **既有样式零改动**（用户 20:05 明确允许新增专用类；diff 全为 `export-sheet-*` 新增行，无删除/修改既有行）
- [x] `src/services/drag.js`、`src/services/gesture.js` 零改动（注：前置技术债已改过 drag.js 的 id 生成，导入阶段不得再动）
- [x] `src/config/desktop.init.js` 零改动（注：前置技术债已做 GUID 化、改名已把内置 `timer` 改为 `minimalist_timer`，这两次合法改动均已提交在 `c52958c` 及之前；导入阶段不得再动本文件；内置 `importId` 加在 `system-features.js`）
- [x] 旧 key 双写结构不变（含 `real_apps_v1` 始终写 true）
- [x] `manifest.load().signature` 固定为 `mtg16s3`（内置 id `timer` → `minimalist_timer` 改名后的新基线，导入功能实施期间不得再变）
- [x] 不修改 `storage.importState` 的现有语义

### 8.2 校验命令

- [x] A：`for f in $(find src tests -name '*.js'); do node --check "$f"; done`（含新组件，全绿）
- [x] B：WXML 标签平衡（`index.wxml` + 组件 `index.wxml` 均平衡）
- [x] C：WXSS 花括号平衡（页面 211/211、组件 8/8）
- [x] D：`node tests/state.test.js` + `node tests/geometry.test.js` 全绿（161 PASS / 1 SKIP / 0 FAIL；geometry 18 PASS）
- [x] **红线：`git diff c52958c..HEAD -- <红线文件>` 核对通过**（基线必须是 `c52958c` 改名提交；用 `3833512` / `edeeb9d` 会把已验收通过的技术债与改名合法改动误判为违规）。注：`index.wxss` 例外——用户 20:05 允许新增 `export-sheet-*` 类，diff 全为新增行；`drag.js / gesture.js / desktop.init.js` 零改动

---

## 9. 评审记录（2026-12-05 17:44）

对初版方案做完整评审，发现的问题与本版处理如下：

| # | 问题 | 本版处理 |
| --- | --- | --- |
| 1 | `parseImportText` 漏掉出厂签名提升与占位清理标记提升，导入后下次冷启动会补回图标 | 1.1 / 4 / 7.3 节明确照搬 `storage.importState` 251-277 行逻辑 |
| 2 | 快照改的是 current state，最终落盘的是 incoming state，快照丢失 | 第 6 节改为「模式选中后、合并前构造快照 → 并入最终落盘 state」，7.4 加取消不留快照（20:55 取消二次确认后快照时机不变） |
| 3 | 覆盖导入会清空本机备份历史 | 3.4 节明确保留本机 snapshots |
| 4 | 增量导入没有文件夹语义 | 3.1 / 3.2 / 3.3 / 7.2 按用户新规则补齐：文件夹按名称比对、按名称匹配 / 新建、嵌套递归 |
| 5 | 比对键表漏 `widget` / `unknown` | 3.1 明确「跳过、不追加」，2.1 OCP 用注册表 `importKey` 统一 |
| 6 | 红线基线 `3833512` 会把前置技术债的合法改动误判 | 8.2 改为 `edeeb9d`，8.1 注明两个例外文件 |
| 7 | `desktop-init.js` / `features/index.js` 路径错误 | 第 2 节改为 `src/services/desktop-init.js` / `src/registry/features.js` |
| 8 | `doImport` 职责过载、比对键硬编码、wx 直接依赖 | 2.1 新增 SOLID 实施约束（SRP 拆分 / OCP 注册表化 / DIP IO 适配） |
| 9 | 7.2 缺少幂等、内置 GUID、文件夹相关验收 | 7.2 补齐对应项 |
| 10 | 用户新规则：内置图标跨机唯一标识 | 3.1 新增「出厂固化 GUID `importId`」及两个固定值，4.1 / 4.2 增改文件，7.2 / 7.3 验收项 |

### 9.1 二次评审（同日，修改后复检）

| # | 问题 | 本版处理 |
| --- | --- | --- |
| 11 | 快照文本若在 `mergeIncremental` 之后生成，会记录合并后的状态，回退失效 | 第 6 节明确「快照文本必须在合并前生成」（`mergeIncremental` 原地修改 current） |
| 12 | 文件夹按名称比对与「名称全局唯一」硬约定冲突（同名文件夹跨桌面） | 17:58 曾拍板方案 C（自动改名 + `importName` 幂等）；**18:02 用户改为图标驱动，文件夹不再参与判重，`importName` 全部移除**，见 9.2 |
| 13 | 「桌面序号」与 `page.key`（桌面ID）语义未在文档区分 | 3.3 明确按页数组下标对应；新建桌面时按 `pageModel.create(..., { key, name })` 写入 key，与 `desktop-init.js` 的 `findOrCreatePage` 保持一致 |
| 14 | 新增系统功能时未规定必须固化 `importId` | 3.1「内置 GUID 规则」补充：未来新增系统功能必须同步固化 `importId`，禁止本机生成 |

### 9.2 三次评审（18:02，用户发现方案 C 二次导入语义不清，改为图标驱动）

**用户原话**：「判断图标是否已经存在，如存在则跳过，不存在则按桌面-文件夹名导入；文件夹名不存在则新建，重名则加后缀『导入』。」

| # | 变更 | 影响 |
| --- | --- | --- |
| 15 | **判重单位从「文件夹 + 图标」改为「只按图标」** | 3.1 文件夹不再进比对键集合；2.1 `folder.importKey` 返回 `null`；4.1 `buildKeySet` 只扫图标 |
| 16 | **落位改为图标驱动**：每个未命中图标才去定位桌面与文件夹，文件夹按需复用 / 新建 | 3.3 整段重写为伪代码流程；4.1 `mergeIncremental` 语义同步 |
| 17 | **删除 `importName` 等所有标记字段** | 幂等来源改为「图标全命中 → 全跳过 → 不创建文件夹」，不再依赖任何跨会话字段；3.3 / 4 / 7.2 中 `importName` 表述全部移除 |
| 18 | 曾写「空文件夹不导入」防御性规则 | 18:17 用户确认系统内不存在空桌面 / 空文件夹（移动时自动清理），导出文件也不会含；3.3 改为「空容器不存在」的事实说明，删除该防御性规则 |
| 19 | 重名后缀规则保留（「X（导入）」递增） | 但触发条件收窄为「有图标需落位且该桌面无同名文件夹」 |

**结论**：本轮改动让方案更简单——判重只在一层（图标），文件夹退化为纯容器，二次导入天然幂等，无新增字段、无持久化链路风险。SOLID 上 `importKey` 注册表仍成立，OCP 未被破坏。

---

## 10. 状态日志

| 日期 | 事件 |
| --- | --- |
| 2026-12-05 16:10 | 方案确认并落地本文；基线 `3833512`；导入实施项全部 `- [ ]` |
| 2026-12-05 17:00 | 前置技术债完成：appid 兼容分支清理 + 图标 id 全量 GUID 化（含出厂配置与资源文件）；签名 `m902tls` → `my5wgt4`；state 123 PASS / 1 SKIP / 0 FAIL；待真机验收 |
| 2026-12-05 17:44 | 方案评审完成：10 项问题全部修入本文；新增内置图标出厂固化 GUID（settings / minimalist_timer 各一个，永久不变）；文件夹按名称比对 / 同名匹配或新建 / 递归落位；红线基线修正为 `edeeb9d`；新增 2.1 SOLID 实施约束；导入实施项仍全部 `- [ ]` |
| 2026-12-05 17:52 | 二次复检：新增 9.1 节（4 项），修正快照生成时机、桌面序号语义、新功能 GUID 固化要求；**3.3 末尾新增「待拍板边界」——同名文件夹跨桌面冲突，需用户确认 A/B/C 方案后才能实施** |
| 2026-12-05 17:55 | 用户确认前置技术债（GUID 化）真机验收通过，第 0 节验收项勾选完成 |
| 2026-12-05 17:58 | 用户拍板同名文件夹跨桌面冲突采用方案 C（自动改名「X（导入）」+ toast）；已写入 3.3 / 3.5 / 4.1 / 4.5 / 7.2，并补 `importName` 幂等规则 |
| 2026-12-05 18:02 | 用户改为**图标驱动**方案：只按图标判重、已存在跳过、不存在才按桌面-文件夹名导入；文件夹不参与判重、`importName` 全部移除；3.1 / 3.2 / 3.3 / 3.5 / 4 / 7.2 重写，新增 9.2 评审记录。方案更简洁且天然幂等，导入实施项仍全部 `- [ ]` |
| 2026-12-05 18:17 | 用户确认「没有老用户」+「空桌面/空文件夹不存在」+「没有遗留 timer，timer 已按新架构重构」：内置 id `timer` → `minimalist_timer` **完整改名**（系统功能注册表、页面目录/路由、CSS 类、storage key、音频缓存名、出厂配置、测试、文档全同步），删除 `item-kinds.js` 的遗留 timer handler；manifest 签名 `my5wgt4` → **`mtg16s3`**；state 123 PASS / 1 SKIP / 0 FAIL。导入方案正文同步：删空容器防御规则、清遗留 timer 表述、签名改 `mtg16s3`。导入实施项仍全部 `- [ ]` |
| 2026-12-05 18:25 | 改名真机验收通过并提交（`c52958c`），分支 `f/1205_import`。实施前终审：核对导出结构（`payload.state` version=4 + 顶层 `customIcons`）、`pageModel.create` / `migrator.migrate` / `importId` 穿过 `appItem.sync`、红线文件零改动均属实；修正两处事实错误——红线基线 `edeeb9d` → **`c52958c`**（否则把改名合法改动误判违规）、状态行改「已验收通过并提交」；发现 1 个缺口：图标/桌面名称重名处理 |
| 2026-12-05 18:26 | 用户拍板重名采用**方案 A**（图标/文件夹/桌面三类统一加「（导入）」后缀 + toast，判重仍只看链接）；规则写入 3.3 / 3.5 / 4 / 7.2，第 11 节缺口关闭。**审核通过，可开始阶段 1 实施**（改 system-features 加 importId / item-kinds 加 importKey / 新建 layout-import.js 纯函数层 + 单测） |
| 2026-12-05 18:50 | **阶段 1 完成**：`system-features.js` 两个内置功能固化 `importId`（逐字断言）+ `makeItem/applyFields` 落盘；`item-kinds.js` 6 handler 全加 `importKey`（带类型前缀，folder/widget/unknown 返回 null）；新建 `src/services/layout-import.js`（parseImportText / buildKeySet / mergeIncremental / remapIconPaths，纯函数不碰 wx）；补 16 条单测。state 139 PASS / 1 SKIP / 0 FAIL、geometry 18 PASS；A 28 JS、B WXML 2、C WXSS 3 全过；签名保持 `mtg16s3`；红线文件相对 `c52958c` 零改动。**行为零变化，无需真机验收即可进入阶段 2** |
| 2026-12-05 19:05 | **阶段 2 完成**：`backup.js` 加 `doImport` 编排（拆 `pickAndReadFile`/`confirmMode`/`applyImport`/`writeImportImages`）+ hidden action `importLayout`；`remapIconPaths` 加 `only` 参数（增量只写新增图标图片）；`index.js/wxml` 加导入 chip（label 改「布局互传」）；补 9 条流水线测试。state 148 PASS / 1 SKIP / 0 FAIL、geometry 18 PASS；签名 `mtg16s3`；红线零改动（index.wxml 仅设置面板 1 行）。**待阶段 3 真机验收闭环** |
| 2026-12-05 19:30 | **阶段 3 真机反馈修复**：增量导入删除桌面2后图标串到桌面3 → 新增 `alignPages()` 按名称匹配桌面 + 完全按导出顺序重排；补 6 条回归，state 154 PASS。用户随后确认通过 |
| 2026-12-05 20:40 | **导出命名 + 通用底部滑出面板组件完成并验收通过**：文件名短格式 `wedeskbackup-YYMMDDhhmmss`；新建 `src/components/bottom-sheet/` 通用空面板（上边缘圆角、真实上下滑、slot 高度自适应、深浅主题），导出面板首个接入；state 160 PASS / 1 SKIP / 0 FAIL。用户 20:39 确认「很好，通过」 |
| 2026-12-05 20:45 | TODO 文档状态收口：1.2 五项、第 4 节测试父项、8.1/8.2 校验项按事实勾选；8.1 `index.wxss` 条目按用户授权改写为「既有样式零改动，允许新增专用类」；13 节验收标记通过。**第 7 节逐项真机验收清单仍需用户确认，未代勾** |
| 2026-12-05 20:55 | **取消导入二次确认**：用户确认导出面板通过后，要求「增量导入 / 覆盖导入」选中后直接执行。代码删除 `wx.showModal` 确认与 `WARN_*` 常量，`confirmMode` 更名 `selectMode`；测试改为断言无确认弹窗，doImport 全流程直连落盘。state 160 PASS / 1 SKIP / 0 FAIL；出码待真机复验 |
| 2026-12-05 21:00 | **导入前自动备份标签改名**：按用户给定格式改为 `YYYY-MM-DD HH：mm：ss 导入前自动备份的布局`；`addSnapshot` 支持自定义完整标签，仅导入调用传入；「恢复」菜单不再对已含「布局」的标签重复补后缀。手动备份、重置 / 清理备份不变。state 161 PASS / 1 SKIP / 0 FAIL；出码待真机复验 |
| 2026-12-05 21:08 | **时间冒号改半角**：用户要求冒号不用中文，标签格式改为 `YYYY-MM-DD HH:mm:ss 导入前自动备份的布局`（如 `2026-12-05 21:00:34 导入前自动备份的布局`）。`formatImportBackupTime` 与测试断言同步；出码待真机复验 |
| 2026-12-05 21:10 | **备份标签统一带年份**：手动备份此前只有 `MM-DD HH:mm:ss`，改为与导入前自动备份 / 重置自动备份同款 `YYYY-MM-DD HH:mm:ss`；`formatImportBackupTime` 合并回 `formatTime`，测试断言同步。state 161 PASS / 1 SKIP / 0 FAIL；出码待真机复验 |
| 2026-12-05 21:15 | **键盘「完成」不再误触发转发**：微信 `shareFileMessage` 要求 tap 点击态，键盘 confirm 事件无点击态会报「转发未成功」。按用户拍板改为只收键盘 + toast 提示点面板「确认」，新增 hidden action `exportDone` 与两条测试断言。state 162 PASS / 1 SKIP / 0 FAIL；出码待真机复验 |

> 每完成一个阶段 / 一次验收，在此表追加一行，并同步勾选对应 checkbox。

---

## 11. 实施前终审缺口（2026-12-05 18:25，待用户拍板）

**审核方法**：逐条对照现有代码验证实施依据——`backup.js` 导出结构、`storage.importState` 提升链、`desktop-init.js` 的 `collect/syncMissing/findOrCreatePage`、`appItem.sync` 对 `importId` 的保留、`migrator.migrate`、`pageModel.create`、`names.js` 全局唯一校验、红线 diff。

**已验证属实（无问题）**：
- 导出载荷结构 = `{ app, version, exportedAt, state(version=4, features 无 backup), customIcons }`，文档 1.1 / 6 节描述准确。
- `importId` 作为扁平字段挂在图标对象上，**能穿过 `appItem.sync()` / `saveState()` 不丢失**（sync 只动 style/data 镜像，不删未知字段）；`makeItem/applyFields` 注入后随 state 落盘 → 导出文件自然带 `importId`。
- `migrator.migrate()` 内部调 `systemFeatures.normalizeSystemFeatures(pages, dock, policy)`，`importId` 注入链成立；`pageModel.create([], {key, name})` 签名与文档一致。
- 红线文件（index.wxml/wxss、drag、gesture）相对 `c52958c` 零改动；实测签名 `mtg16s3`。
- `onExportLayout` 实际在 `index.js` 1461-1464、WXML「导出布局」行 639-646（文档 178/180 行的 1462-1465、639-646 需实施时按实际行号微调，不影响逻辑）。

**⚠️ 待拍板：图标 / 桌面名称重名的处理规则缺失**

项目有「名称全局唯一」硬约束（`src/services/names.js` + `index.js:471` 的 `isNameTaken()`：全桌面 + 文件夹递归 + Dock 不允许重名），且只在 UI 新建/重命名路径校验。但 `mergeIncremental()` 追加新图标 / 新建桌面时**不经过 UI 校验**；文档 3.3 只定义了「文件夹重名加（导入）后缀」，没有定义：

1. **图标名重名**：导入文件有新链接图标，名称与本机某图标相同（link 不同，命中不了判重）→ 追加后本机出现两个同名图标，违反硬约束，且后续拖拽 / 搜索 / 重命名行为异常。
2. **桌面名重名**：导入文件桌面名称与本机已有桌面重名 → 新建页后两个桌面同名。

**✅ 已拍板（2026-12-05 18:26）：方案 A——图标 / 文件夹 / 桌面三类重名统一加「（导入）」后缀（占用递增）+ toast，保住名称全局唯一硬约束；判重仍只看链接 / URL / importId，名称不参与判重；绝不重命名本机已有项。**

规则已写入 3.3 / 3.5 / 4（`mergeIncremental` 返回 `renamed`）/ 7.2，验收项补齐。**缺口已清零，可以开始阶段 1 实施。**

---

## 12. 阶段 3 真机反馈修复：桌面按名称匹配 + 按导出顺序重排（2026-12-05 19:30）

**用户真机反馈**：
1. 全量（覆盖）导入通过。
2. **增量导入 bug**：本机先删除桌面2，再导入含桌面1/2/3 的文件 → 桌面2 没被重建，原本属于桌面2 的图标被追加到了本机桌面3（原页序号1 位置）。

**根因**：`mergeIncremental` 用 `ctx.pageIndex`（导出文件页数组下标）当本机 `state.pages` 下标。删除中间桌面后数组下标已变，导致错位。这与 `page.js` 的设计（名称跟着页走、删页后后面的页带自己的名字上移）相悖。

**用户拍板新规则**（已写入 3.3）：
- 导出桌面按**名称**匹配本机桌面：存在则导入到该桌面，不存在则新建。
- 桌面顺序**严格按导出文件排列**——用户明确选择「完全按导出顺序」，知晓并接受已有桌面会被重排的代价。

**实施**（仅改 `layout-import.js` + `backup.js` 文案 + 测试）：
- 新增 `alignPages()`：名称匹配（trim + 忽略大小写）→ 空名页用 key 兜底 → 序号兜底；新建页 key 冲突则不写 key、重名加「（导入）」；按导出顺序重排 `state.pages`，本机额外桌面置后。
- `mergeIncremental` 图标落位改用 `mapping[ctx.pageIndex].target`，不再用数组下标；Dock 来源进重排后第一页。
- 每页 20 上限防御：满了在当前页后新建承接页，图标与文件夹一起落到承接页。
- 当时为 `WARN_INCREMENTAL` 增加了「桌面按名称对应、顺序按导入文件排列（已有桌面会被重排）」提示；该提示随 20:55 取消二次确认一并从代码移除，桌面重排行为本身不变。

**回归测试**（新增 6 条，state 154 PASS / 1 SKIP / 0 FAIL）：删桌面2后导入 / 完全按导出顺序重排 / key 相同名称不同不误命中 / 空名页不合并 / 额外桌面置后 / 满 20 承接页。

**边界决策记录**：key 兜底最初会误命中「key 相同但名称不同」的桌面（导出桌面2 key=2 命中本机「自定义」key=2），违反用户"按名称，不存在则新建"规则 → 已收窄为**仅空名页用 key 兜底**。

---

## 13. 通用底部滑出面板组件 + 导出命名（2026-12-05 20:40）

**用户要求（最终形态）**：① 文件名短格式 `wedeskbackup-YYMMDDhhmmss`（如 `wedeskbackup-261205194643`）；② 不再给导出面板单独打补丁，先抽一个**通用底部滑出面板基类**：样式对齐系统菜单（**上边缘圆角**、下方整块通栏铺到屏幕底含安全区），动画是**真正的上滑进入 / 下滑退出**，内部只留空插槽、高度由内容自适应，后续可复用继承；③ 导出面板作为第一个使用者，插槽里放「文件名：」输入框 + 左取消右确认横排按钮。

**实现取舍（用户拍板）**：
- 用**自定义组件**实现复用（小程序没有真正的类继承）；范围**只接导出面板**，文件夹长按菜单 / 备份列表仍用原 `action-panel`，不动已验收交互。
- 组件有独立 wxss，`index.wxss` 只保留 slot 内业务控件样式；外壳类已删，相对 `c52958c` 仍只有新增行。
- 关闭不用 `wx:if` 销毁节点（否则没有退出动画），改用 class 切换 `sheet-show / sheet-hide`，`visibility` 延迟 0.3s 收尾。
- 主题从页面 `theme` property 传入（组件样式隔离，拿不到页面 `.screen.theme-light` 祖先选择器）。
- 原生 `wx.showActionSheet` 放不下输入框，仍用自定义面板；动画是手写模拟，接近但不等于系统原生。
- 输入框规则不变：自动补 `.json`、过滤 `\ / : * ? " < > |`、空名回退短名、最长 60 字符。
- **键盘「完成」不触发导出**：微信规定 `wx.shareFileMessage` 必须在 tap 点击态内调用（或 `showModal`/`showActionSheet` 的 success 回调），`bindconfirm` 不算 tap，直接转发会报 `can only be invoked by user TAP gesture` 并弹「转发未成功」。按用户 21:14 拍板，完成键只 `wx.hideKeyboard()` + toast「请点「确认」导出」，保留文件名与面板，用户再点面板「确认」完成转发。
- 21:20 排版微调：文件名行 `.export-sheet-input-row` 四边留白翻倍（`padding: 20rpx 24rpx` → `40rpx 48rpx`），只改本轮新增的 `export-sheet-*` 类，既有样式零改动。

**改动**：
- 新建 `src/components/bottom-sheet/`（index.js / json / wxml / wxss）：通用空面板，properties `show / theme / maskClosable`，点遮罩触发 `close` 事件，`<slot />` 承载内容；外壳含 `translateY(100%) → 0` 进出场、`border-radius: 24rpx 24rpx 0 0`、`env(safe-area-inset-bottom)`。
- `index.json`：新增 `usingComponents.bottom-sheet`。
- `index.wxml`：导出面板换成 `<bottom-sheet show="{{exportPanel}}" theme="{{theme}}" bind:close="onExportCancel">`，内部只保留文件名标签 / 输入框 / 横排按钮。
- `index.wxss`：删除 `.export-sheet-mask / .export-sheet` 外壳类，保留 slot 内容类。
- `backup.js`：`defaultExportName(now)` 短名格式；`normalizeExportName(raw, now)` 回退值同步；`doExport(page, customName)` 用规整后的文件名写本地文件并转发。hidden action：`exportLayout / exportConfirm / exportCancel`。
- `tasklog/人工转换出厂工具/convert.py`：默认找 `wedeskbackup-*.json`（兼容上一版 `wedesk-backup-*` 与旧固定名），按修改时间取最新。
- `doc/系统设计/出厂设置转换说明.md`：导出步骤与短文件名同步。

**校验**：state **160 PASS / 1 SKIP / 0 FAIL**、geometry 18 PASS；A 全部 JS 语法（含新组件）、B 两份 WXML 平衡、C 两份 WXSS（页面 211/211、组件 8/8）全绿；`drag.js / gesture.js / desktop.init.js` 相对 `c52958c` 零改动，`index.wxss` 无删除行。

**真机验收：✅ 已通过**（2026-12-05 20:39 用户确认「很好，通过」）：面板从底部滑入/滑出、上边缘圆角、「文件名：」标签与输入框同排、取消左确认右、默认短名与改名转发、深浅主题配色均符合预期。改动由用户手动提交，未代提交。
