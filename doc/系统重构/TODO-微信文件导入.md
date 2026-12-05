# 微信文件导入（导出→聊天→导入闭环）实施方案

> 状态：**前置技术债已完成后待真机验收；导入功能待实施**（2026-12-05）  
> 适用分支：`f/1205_import`  
> 基线提交：`3833512 自动解析名称`（功能起点）；**红线基线：`edeeb9d 重构appid 为GUID`（前置技术债完成点，红线 diff 以此为准）**  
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
| 导出完整桌面到聊天 | `src/features/backup.js` `doExport()`（194-232） | ✅ 已完整 |
| 完整载荷（布局 + 自定义图标） | `buildExportText()`（187-191）：`snapshotText(state)` + 顶层 `customIcons` | ✅ 已完整 |
| 自定义图标收集 | `collectCustomIconPaths()`（143-162）：递归扫描桌面 / 文件夹 children / Dock 的 `wxfile://` 路径 | ✅ 已完整 |
| 自定义图标读成 base64 | `readCustomIcons()`（165-178）：`readFileSync(p,'base64')`，单张失效跳过不阻断 | ✅ 已完整 |
| 从聊天选文件 | 定时器页 `src/pages/minimalist_timer/index.js` 已有 `wx.chooseMessageFile` 现成用法（993-1001） | ✅ 可直接复用 |
| 解析 + 校验 + 迁移链 | `storage.importState()`（236-281） | ⚠️ 校验+落盘一体、只做全量覆盖、忽略 `customIcons`；**但其中的出厂签名提升与占位清理标记提升必须照搬到导入解析层**（见 4.1） |
| 操作前自动快照 | `storage.autoSnapshot()`（288-304，未导出）／`backup.addSnapshot()`（64-75，纯函数） | ✅ 可直接复用；注意快照必须并入**最终落盘的那个 state**，否则「恢复」里找不到（见第 6 节） |

**结论：导出侧完全不用改；缺口全部在导入侧。**

### 1.2 待补齐

- [ ] 从微信聊天读取导出的 JSON 文件
- [ ] 模式选择（增量 / 覆盖）+ 各自后果警告
- [ ] 增量导入：**图标驱动**——逐个图标判重，已存在跳过、不存在才导入；按「桌面序号 → 文件夹名」定位落位，文件夹不存在才新建
- [ ] 完整还原自定义图标（base64 写回 + 路径重映射，避免覆盖本机同名图片）
- [ ] 内置图标获得「出厂固化 GUID」，作为跨机唯一标识（与本机 `item.id` 分离）

---

## 2. 架构评估：分层扩展，但需按 SOLID 约束实施

四个现成能力直接复用：

1. **导出侧已完整**——「完整导出」无需改代码。
2. **数据层统一**——权威字段与镜像字段由 `appItem.sync()`（82-134）保持一致，合并后走 `storage.saveState()`（174-217）一次落盘，不会字段分叉。
3. **增量算法有范本**——`src/services/desktop-init.js` 的 `syncMissing()`（177-238）+ `collect()`（149-162）+ `findOrCreatePage()`（98-119）就是「比对→只补不删→不移动现有图标」的成熟实现，照搬结构、只把比对键从本机 `id` 换成 3.1 定义的跨机键。  
   （注意：路径是 `src/services/desktop-init.js`，**不是** `src/config/desktop.init.js`，后者只有 74 行纯数据。）
4. **feature 机制解耦**——新增按钮 = `backup.js` 加一个 action + WXML 加一个 chip；`src/registry/features.js` 的 `getActions()`（22-32）自动过滤 hidden，`getAction()`（35-43）供页面按 id 内部触发。  
   （注意：注册表在 `src/registry/features.js`，**不存在** `src/features/index.js`。）

两个风险点（均可控）：

- **路径重映射**：导出文件里的 `wxfile://.../icon_时间戳.png` 直接写回会覆盖本机同名文件，必须生成新文件名并改写 state 里的 `icon` 字段。
- **大文件读取**：含 base64 的 JSON 可能几 MB，必须用异步 `readFile`，并先检查 size。

### 2.1 SOLID 实施约束（评审后新增，必须遵守）

- **SRP（函数级）**：`doImport()` 只做编排，不超过 40 行；文件选择/读取拆到 `pickAndReadFile()`，模式选择与警告拆到 `confirmMode()`，数据合并与落盘拆到 `applyImport()`。三个内部函数各自单一职责。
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
       1) 定桌面：图标所在页序号 → 本机对应桌面；Dock 来源 → 桌面1
       2) 定容器：
          · 桌面顶层图标 → 追加到该桌面 items 末尾
          · 文件夹内图标 → 按「文件夹名」在该桌面找同名文件夹
              ├─ 找到 → 追加到其 children 末尾（本机原有 children 不动）
              ├─ 该桌面没有、其他桌面有同名 → 新建「原名（导入）」（占用则递增「（导入2）」），toast 提示
              └─ 全局都没有 → 在该桌面原名新建
       3) 把新图标比对键加入集合（防止同一次导入内重复图标被加两次）
       4) 写回该图标的自定义图片（路径重映射）
```

- **桌面序号**：「桌面序号」指 `state.pages` 的**数组下标**（导入第 N 页 → 本机第 N 页），不是 `page.key`（桌面ID）；桌面不足时 `pageModel.create([], { key, name })` 同时写 key 与导入文件名，与 `desktop-init.js` 的 `findOrCreatePage()` 一致。
- **Dock 来源**（含 Dock 里的文件夹）一律落到桌面1。
- **重名后缀规则**：项目硬约定「名称全局唯一（`src/services/names.js` + `index.js` 468-471：全桌面 + 文件夹递归 + Dock 不允许重名）」。只有在新图标需要落位、且该桌面没有同名文件夹时，才处理重名：其他桌面有同名 → 新建「X（导入）」，占用则递增「X（导入2）」。**绝不重命名本机已有文件夹**。
- **幂等来源**：二次导入时图标全部命中 → 全部跳过 → 不创建任何文件夹、不写任何图片。**不需要 `importName`、`importKeyForFolder` 等任何标记字段**，文件夹名称就是落位依据。
- **空桌面 / 空文件夹不存在**（2026-12-05 用户确认）：系统对移动/删除图标会自动清理空容器（`index.js` 删除时清页、`_cleanupFolderIfEmpty()`、`system-features.js` 归一化），导出文件里天然不含空容器，导入侧无需为其设计规则。
- 原有图标、文件夹、布局、名称、顺序全部不动；跳过的不写回图片。
- 增量导入**不替换**本机 `settings` / `recent` / `features`（含备份历史）。

### 3.4 覆盖导入

用导入的 state 全量替换现有所有图标与布局（含桌面、Dock、文件夹、设置、自定义图标）。约束：

- 操作前自动留一份快照，可在「恢复」里回退；快照条目必须并入**最终落盘的 state**，且**本机原有 snapshots 列表必须保留**（导出文件按 `snapshotText` 规则排除了 backup，不会自带历史）。
- 与 `storage.importState` 一致：提升出厂签名、置位占位清理完成标记，保证「导入后所见即所得」，下次冷启动不再补图标 / 重跑清理。

### 3.5 模式警告文案

- 增量：「保留现有全部图标与布局，逐图标判重，只追加本机没有的新图标；需要落位时才按名称复用或新建文件夹，重名文件夹加「（导入）」后缀；Dock 新图标进桌面1。」
- 覆盖：「替换当前全部桌面、Dock、设置；已自动留快照可回退。」

---

## 4. 改动清单

> 每项完成勾选 `- [x]`。行数为预计量级，实际以落地为准。

- [ ] **改 `src/registry/system-features.js`**（~6 行）
  - [ ] 两个内置功能 `FEATURES` 条目加固化的 `importId`（值见 3.1，禁止再生成）
  - [ ] `makeItem()` / `applyFields()` 把 `importId` 写进图标对象，随 saveState 落盘
- [ ] **改 `src/registry/item-kinds.js`**（~30 行）
  - [ ] 每个 handler 增加 `importKey(item)` 声明（规则见 2.1 OCP），`buildKeySet` 由注册表驱动
- [ ] **新建 `src/services/layout-import.js`**（~160 行，纯函数，不碰 wx）
  - [ ] `parseImportText(text)`：JSON 解析 + 结构校验 + migrator + **出厂签名提升 + 占位清理标记提升**（照搬 `storage.importState` 251-277 行逻辑），**只解析校验不落盘**，返回 `{ ok, state, customIcons, error }`
  - [ ] `buildKeySet(state)`：全量扫描桌面 / 文件夹 children（递归） / Dock 的**图标**，按 3.1 规则建比对键集合；文件夹不进集合
  - [ ] `mergeIncremental(current, incoming)`：**图标驱动**——遍历导入图标，命中跳过、未命中才按 3.3「桌面序号 → 文件夹名」落位；文件夹仅在需落位时按名称复用 / 新建（重名加「（导入）」后缀），返回 `{ state, added, skipped, createdFolders }`
  - [ ] `remapIconPaths(state, customIcons)`：为写回图片生成新文件名（含扩展名，避免覆盖本机同名），改写 state 里的 `icon` 路径，返回改写后的 state（IO 留给 feature 层）
  - [ ] 不修改 `storage.importState`（快照恢复仍走它，保持向后兼容）
- [ ] **改 `src/features/backup.js`**（~110 行）
  - [ ] 加 `doImport(page)`：只做编排，内部拆 `pickAndReadFile()` / `confirmMode()` / `applyImport()`（见 2.1 SRP）
  - [ ] 大文件检查 + 异步 `readFile` + 失败/取消静默或明确提示
  - [ ] 快照构造在二次确认**之后**，且并入最终落盘 state（见第 6 节）
  - [ ] 加 hidden action `importLayout`（不占「备份恢复」行的 chip 位）
- [ ] **改 `src/pages/index/index.js`**（~5 行）
  - [ ] 加 `onImportLayout()`，同 `onExportLayout()`（1462-1465）的按 id 取 action 写法
- [ ] **改 `src/pages/index/index.wxml`**（1 行）
  - [ ] 「导出布局」行（639-646）加一个「导入」chip，`catchtap="onImportLayout"`
- [ ] **改 `tests/state.test.js`**（~100 行）
  - [ ] 比对键：小程序 link / 文章 url / **内置 importId（固化值逐字断言）** / 不用 appid / 不用本机 GUID id；文件夹不进集合；widget/unknown 跳过
  - [ ] 图标驱动：命中跳过 / 未命中才导入 / 桌面序号对应 / 桌面不存在新建 / Dock 来源进桌面1
  - [ ] 落位：同名文件夹命中则追加 children / 该文件桌无同名则新建 / 嵌套递归 / 本机原有 children 不动 / 跨桌面重名新建「（导入）」后缀 / **图标全命中时不新建任何文件夹**
  - [ ] 连续两次导入：第二次全部命中跳过，不新建文件夹、不写图片（幂等，无标记字段）
  - [ ] 路径重映射：生成新名、不覆盖原路径、state.icon 同步改写
  - [ ] 覆盖导入：全量替换、签名与清理标记提升、保留本机备份历史、快照可回退
  - [ ] WXML 静态断言：导入 chip 就位

---

## 5. 实施阶段

### [ ] 阶段 1：纯函数层 + 注册表（行为零变化，可单测）

- [ ] 改 `system-features.js` / `item-kinds.js`，新建 `layout-import.js`
- [ ] 补对应单测，state 测试全绿；**内置 importId 固化值逐字断言**
- [ ] A/B/C/D 校验全绿、红线核对（此阶段对现有行为零影响）

### [ ] 阶段 2：导入流水线与 UI 接线

- [ ] `backup.js` 的 `doImport()` 全流水线（见第 6 节）
- [ ] `index.js` + `index.wxml` 接线（导入 chip）
- [ ] 补流水线相关测试（模式选择、警告、快照并入、失败分支）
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
  → parseImportText(text)：JSON 解析 + 结构校验 + migrator + 出厂标记提升（不落盘）
  → wx.showActionSheet({ itemList: ['增量导入', '覆盖导入'] })
      → 选中后 wx.showModal 显示 3.5 警告 + 二次确认
  → 二次确认通过后，先以操作前的 current state 构造快照条目并生成快照文本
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
- [ ] 导入桌面2 的新图标 → 追加到本机桌面2；本机无桌面2 时新建（名称按导入文件）
- [ ] 导入文件 Dock 里的新图标 → 追加到桌面1
- [ ] 文件夹内新图标 → 命中该桌面同名文件夹则追加 children，本机原有 children 不动
- [ ] 该桌面无同名文件夹 → 新建同名文件夹并追加；嵌套文件夹递归按名称匹配 / 新建
- [ ] 该桌面无同名、其他桌面有同名 → 新建「X（导入）」并 toast 提示，本机原有文件夹名称不变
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

- [ ] 模式选择弹窗与两种警告文案正确
- [ ] 取消选文件 / 取消模式选择 → 静默、无副作用、不留快照
- [ ] 非法 JSON / 超大文件 / 损坏图片 → 明确提示且不破坏现有数据
- [ ] 深浅主题下导入 chip 可点

---

## 8. 红线与校验

### 8.1 红线（不得触碰）

- [ ] `src/pages/index/index.wxml` 图标渲染区零改动（仅设置面板加 1 个 chip）
- [ ] `src/pages/index/index.wxss` 零改动（复用现有 setting-chip 样式）
- [ ] `src/services/drag.js`、`src/services/gesture.js` 零改动（注：前置技术债已改过 drag.js 的 id 生成，导入阶段不得再动）
- [ ] `src/config/desktop.init.js` 零改动（注：前置技术债已做 GUID 化，导入阶段不得再动；内置 `importId` 加在 `system-features.js`，不动本文件）
- [ ] 旧 key 双写结构不变（含 `real_apps_v1` 始终写 true）
- [x] `manifest.load().signature` 固定为 `mtg16s3`（内置 id `timer` → `minimalist_timer` 改名后的新基线，导入功能实施期间不得再变）
- [ ] 不修改 `storage.importState` 的现有语义

### 8.2 校验命令

- [ ] A：`for f in $(find src -name '*.js'); do node --check "$f"; done`
- [ ] B：WXML 标签平衡
- [ ] C：WXSS 花括号平衡
- [ ] D：`node tests/state.test.js` + `node tests/geometry.test.js` 全绿
- [ ] **红线：`git diff edeeb9d..HEAD -- <红线文件>` 为空**（基线必须是 `edeeb9d`；用 `3833512` 会把前置技术债的合法改动误判为违规）

---

## 9. 评审记录（2026-12-05 17:44）

对初版方案做完整评审，发现的问题与本版处理如下：

| # | 问题 | 本版处理 |
| --- | --- | --- |
| 1 | `parseImportText` 漏掉出厂签名提升与占位清理标记提升，导入后下次冷启动会补回图标 | 1.1 / 4 / 7.3 节明确照搬 `storage.importState` 251-277 行逻辑 |
| 2 | 快照改的是 current state，最终落盘的是 incoming state，快照丢失 | 第 6 节改为「二次确认后构造快照 → 并入最终落盘 state」，7.4 加取消不留快照 |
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

> 每完成一个阶段 / 一次验收，在此表追加一行，并同步勾选对应 checkbox。
