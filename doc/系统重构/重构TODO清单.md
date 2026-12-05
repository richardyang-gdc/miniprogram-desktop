# 系统重构 TODO 清单 v2（AI 可安全执行版）

> 修订日期：2026-12-02。相对 v1 补齐了 11 项执行缺口，并把「内置功能」升级为 Feature 插件机制。
> 目标：**符合 SOLID、易维护、易扩展**。新增图标类型、新增设置项、新增内置功能（导入导出 / 备份 / 主题等）都只做「加一个文件 + 注册一行」，不改原功能代码。
> 协同方式：AI 每步先说明 → 用户确认 → AI 执行并校验 → 每阶段人工真机验收 → 通过才提交并推进。

---

## 0. 协作与安全协议（AI 必须遵守）

### 0.1 每步标准动作

```
1. AI 先说明：本步改哪些文件、为什么、风险点 → 等用户确认后再动手
2. 动手前确认 git 工作区干净；若脏，先让用户决定提交还是暂存
3. 每完成一个任务：跑对应校验 → 报告 diff 摘要 → 失败立即停止，禁止进入下一任务
4. 每完成一个阶段：跑全局回归 → 生成预览二维码 → 写验收记录 → 交用户真机验收
5. 用户明确说「通过，继续」后才提交该阶段并进入下一阶段
```

### 0.2 硬性红线

- ❌ 不改任何**尺寸、间距、动画时长、颜色**（`duration="200"` / `easing-function="linear"` / 116rpx / 主题色值全部保持）
- ❌ 不改已确认交互语义：Dock 互斥归属、名称全局唯一、设置图标全局唯一且不可删、三区编辑态同步、上滑无响应、左右滑翻页、下滑进搜索、取消跳转静默
- ❌ 阶段一、二期间旧 storage key **只读不删且持续双写**（回退保护）；阶段三验收通过后才允许清理
- ❌ 不引入云开发、后端、npm 依赖、框架；不写 `.ps1/.bat`；不用 `rm -rf`
- ❌ 不「顺手优化」无关代码；单次 diff 过大就拆分
- ❌ **图标渲染绑定不改**（用镜像字段方案，见 1.4）；设置面板允许为 Feature 化做两次结构改造：阶段一加 actions 渲染区、阶段二统一为 rows/fields 动态渲染，除此之外不动 WXML

### 0.3 校验命令（每阶段复用；任何一条失败即停止）

```bash
cd /Users/Richard/Projects/miniprogram-manager

# A. 全部 JS 语法（新文件出现后按需追加路径）
node --check src/pages/index/index.js && node --check src/utils/apps.js

# B. WXML 标签平衡
python3 - <<'PY'
import re
s=open('src/pages/index/index.wxml',encoding='utf-8').read()
stack=[]; void={'image','input','icon'}
for m in re.finditer(r'<(/?)([a-zA-Z][\w-]*)([^>]*?)(/?)>',s):
    close,tag,attrs,self=m.groups()
    if tag in void or self or tag.startswith('wx:'): continue
    if close:
        if not stack or stack[-1]!=tag: print('MISMATCH',tag); break
        stack.pop()
    else: stack.append(tag)
else: print('wxml balance:', 'OK' if not stack else 'UNBALANCED '+str(stack))
PY

# C. WXSS 括号平衡
python3 - <<'PY'
s=open('src/pages/index/index.wxss',encoding='utf-8').read()
print('wxss braces:',s.count('{'),s.count('}'),'balanced' if s.count('{')==s.count('}') else 'UNBALANCED')
PY

# D. 逻辑测试（阶段一后新增，见 P0.3）
node tests/state.test.js && node tests/geometry.test.js

# E. 真机预览码
/Applications/wechatwebdevtools.app/Contents/MacOS/wechatide -c project-action create_preview_qrcode \
  --project /Users/Richard/Projects/miniprogram-manager \
  --qr-format image --qr-output /Users/Richard/Projects/miniprogram-manager/preview-qrcode.jpg
```

> 预览码生成若返回待授权状态：先轮询授权任务结果，不要反复重试命令。

### 0.4 回退策略

- 阶段开始前打 tag：`git tag refactor-sN-start`；验收通过后提交再打 `refactor-sN-done`。
- 失败只在当前阶段内回退，禁止跨阶段回退。
- 阶段一、二保持旧 key 双写，任何时候回退到旧代码都能读到 legacy 结构数据。

### 0.5 验收记录（人工闸门必须留痕）

新建 `doc/系统重构/验收记录.md`，每个阶段追加一段：

```markdown
## 阶段 N · 2026-XX-XX · 机型：______ · 基础库：______
| # | 验收项 | 结果(通过/失败) | 备注 |
|---|--------|----------------|------|
| 1 | ...    |                |      |
结论：□ 通过，继续　□ 不通过，停留修复
签署：______
```

AI 不得代替用户勾选；只有记录里写「通过」才推进。

---

## 1. 目标架构（SOLID 落地方式）

### 1.1 分层与依赖方向（依赖只向下，页面在最上层）

```
pages/index/index.js   ── 只做编排：读 state → 调 registry/services → setData
        │
        ├── registry/features.js     Feature 注册表（内置功能扩展点）
        ├── registry/item-kinds.js   图标类型注册表（图标扩展点）
        ├── registry/widgets.js      组件型图标注册表
        ├── services/storage.js      唯一持久化入口（隔离 wx.storage）
        ├── services/migrator.js     版本化迁移（纯函数）
        ├── services/launcher.js     按 kind 分发跳转
        ├── services/names.js        名称唯一校验
        ├── modules/gesture.js       手势识别
        ├── modules/geometry.js      几何判定（纯函数）
        ├── modules/drag.js          拖拽编排
        └── model/app-item.js        统一图标模型 + 镜像同步
```

### 1.2 SOLID 对照

| 原则 | 落地方式 |
|---|---|
| SRP | storage 只管读写、migrator 只管升级、names 只管名称、launcher 只管跳转、drag 只管拖拽；Page 只编排 |
| OCP | 加图标类型 = 加 kind handler + 注册一行；加内置功能 = 加 feature 文件 + 注册一行 |
| LSP | 所有 kind handler 实现同一契约；所有 Feature 实现同一契约，可互换 |
| ISP | 能力按接口拆分：Feature 可只实现 `settingsRows`、或只实现 `actions`、或只实现 `hooks`；widget 无需实现 `launch` |
| DIP | 业务层依赖 `services/*` 抽象，不直接出现 `wx.setStorageSync` 或 key 字符串；微信 API 隔离在 services/features 底层 |

### 1.3 内置功能插件机制（本轮修订核心）

**每一个内置功能都是一个独立文件，导出同一份 Feature 契约**：

```js
// src/features/theme.js（示例）
module.exports = {
  id: 'theme',                 // 全局唯一
  title: '外观',
  order: 10,                   // 面板排序
  settingsRows: [              // 设置面板动态行（可选）
    {
      id: 'theme', type: 'choice', title: '主题', options: ['dark', 'light'],
      get: function (state) { return state.settings.theme; },
      set: function (draft, value) { draft.settings.theme = value; }
    }
  ],
  actions: [],                 // 操作型入口（可选），如导出/备份
  hooks: {
    onStateLoad: function (state) {}, // 可选：加载后恢复本功能运行时状态
    onStateSave: function (draft) {   // 可选：保存前把本功能数据写入 draft.features
      draft.features['theme'] = draft.features['theme'] || {}; // 用字面量 id，不依赖 this
    },
    onUnload: function () {}          // 可选：清理定时器
  }
};
```

页面侧只有三处与 Feature 打交道，且都是遍历，不含任何功能-specific 分支：

```js
const features = require('../registry/features');
// 设置面板：settingsRows = features.flatMap(f => f.settingsRows || []).sort(byOrder)
// 动作入口：actions      = features.flatMap(f => f.actions || [])
// 生命周期：onLoad / _commit / onUnload 分别 forEach 调 hooks 对应方法
```

**导入导出「无损扩展」的关键约定**（必须严格执行）：

- 统一状态新增 `features: {}` 字段：`{ version, pages, dock, recent, settings, features }`
- 任何新功能通过 `hooks.onStateSave(draft)` 把自己的持久化数据写进 `draft.features[feature.id]`，通过 `onStateLoad(state)` 读回。
- `exportState()` **只序列化整个 state**，因此自动包含现在和将来所有功能的数据，**不需要修改 import-export.js**。
- 导入时先按同样规则恢复，再调用各 feature 的 `onStateLoad`。新增备份、统计、时钟配置等都不碰导入导出代码。

已规划的内置功能（每个一个文件，注册一行）：

| 文件 | 功能 | 阶段 |
|---|---|---|
| `features/theme.js` | 深色/浅色 | 二（从现有逻辑迁入） |
| `features/import-export.js` | 导出/导入配置 | 一（从现有逻辑迁入） |
| `features/backup.js` | 多份本地快照备份 | 四 |
| `features/icon-style.js` | 统一图标样式 | 四 |

### 1.4 图标对象抽象（本轮修订核心）

统一模型 `AppItem`：`{ id, name, kind, icon, style:{glyph,from,to}, data }`
`kind`：`miniapp | official | article | system | folder | widget`

handler 契约（`registry/item-kinds.js`）：

```js
{
  label, defaults(), validate(data), fields: [],
  launch(item),        // 可选：widget 可不实现
  canDelete: bool,
  toView(item)         // 可选：自定义视图镜像
}
```

**WXML 零改动方案（阶段二必须采用，避免大改渲染层）**：

- `model/app-item.js` 提供 `sync(item)`：把权威字段（`kind/data/style`）同步成一份**同名镜像字段**到对象顶层：`name, icon, glyph, from, to, type('app'|'folder'), children, link, appid, demo, system`。
- 所有写入 state 的图标对象都必须经过 `sync()`（三个出口：`services/storage.saveState`、页面 `_commit`、`saveSetting` 写回后）。
- WXML 继续读 `item.icon / item.glyph / item.type === 'app' / item.children / child.icon / setting.name ...`，**一行不改**（主题面板除外）。
- 逻辑层判定统一改用 `item.kind`，不再新增 `type/system/demo` 判断。`type/system/demo` 只作为镜像兼容字段保留。

旧字段映射（迁移逐条对应，不能丢）：

| 旧字段 | 新位置 / 镜像 |
|---|---|
| `id` / `name` / `icon` | 同名顶层 |
| `link` / `appid` | `data.link` / `data.appid`，`kind='miniapp'`，镜像同名 |
| `type='folder'` + `children` | `kind='folder'`，`data.children:[AppItem]`，镜像 `type/children` |
| `system:true` + `id='settings'` | `kind='system'`，`data.action='theme'`，镜像 `system:true` |
| `glyph` / `from` / `to` | `style.*`，镜像同名 |
| `demo:true` | `data.demo`，由 miniapp handler 判定不真跳，镜像同名 |

### 1.5 目标目录

```
src/
  model/app-item.js          # 模型 + create/sync/validate/fromLegacy/toLegacy
  registry/features.js       # 内置功能注册（唯一扩展点）
  registry/item-kinds.js     # 图标类型注册
  registry/widgets.js        # 组件图标注册
  features/theme.js  features/import-export.js  features/backup.js  features/icon-style.js
  services/storage.js  migrator.js  launcher.js  names.js
  modules/gesture.js  geometry.js  drag.js
  components/widget-host/  components/widget-clock/
  pages/index/index.js       # 只剩编排
tests/
  state.test.js  geometry.test.js          # Node 逻辑测试（mock wx）
doc/系统重构/
  基线快照.md  验收记录.md
```

---

## P0. 执行前置准备（所有阶段之前，必须先完成）

- [ ] P0.1 提交本文档：`git add doc/ && git commit -m "docs: 重构 TODO 清单 v2"`，确保工作区干净
- [ ] P0.2 创建 `doc/系统重构/基线快照.md`：记录阶段三前几何判定的固定样例（至少 6 组 rects + 触点 + 期望 index）与关键交互场景；由当前代码实测得出，作为阶段三回归基准
- [ ] P0.3 创建 `tests/state.test.js` 与 `tests/geometry.test.js` 骨架（Node + mock `global.wx`）：未填充的测试用 skip 标记且退出码 0，保证阶段零校验可跑；真实断言分别在阶段一、三填充，断言失败时进程非 0 退出
- [ ] P0.4 创建 `doc/系统重构/验收记录.md`（模板见 0.5）
- [ ] P0.5 定死存储优先级：**`home_state_v3` 存在且 version 合法时为权威；缺失/损坏才回退旧 key 并走 migrator**；旧 key 始终双写，内容必须是 legacy 结构（由 `toLegacy` 生成）
  - 注意：`toLegacy/fromLegacy` 在阶段一先以「身份映射（原样返回）」的临时版本实现，阶段二再扩展为真正的模型转换，避免阶段一引用尚不存在的函数
- [ ] P0.6 确认 `dock_ids_v1` 仍在双写列表内（当前 `_commit` 每次都调 `saveDock`，`index.js:305`，不可遗漏）
- [ ] P0.7 打 tag `refactor-s0-ready`

**验收**：A/B/C/D 命令全通过；工作区干净。**用户确认后进入阶段一。**

---

## 阶段一：存储层 + 版本化迁移 + 导入导出（低风险）

### 1.1 `services/storage.js`

- [ ] 先建 `model/app-item.js` 临时版：只实现 `toLegacy / fromLegacy` 身份映射（原样返回），供双写使用；阶段二再扩展为完整模型
- [ ] 新建 `services/storage.js`，导出 `loadState / saveState / exportState / importState`
- [ ] state 形状：`{ version:3, pages:[[AppItem]], dock:[AppItem]≤4, recent:[{id,time}], settings:{theme}, features:{} }`；阶段一 AppItem 就是现有扁平对象（身份映射），阶段二才切换为 `kind/data/style` 结构，避免一次改太多
- [ ] `loadState()`：按 P0.5 优先级读取；旧 key 全清单：`home_pages_v1`、`home_layout_v2`、`dock_items_v1`、`dock_ids_v1`、`recent_apps_v1`、`real_apps_v1`、`home_theme_v1`
- [ ] `saveState(s)`：写 `home_state_v3`；同时用 `toLegacy` 把 pages/dock 写回旧 key（含 `dock_ids_v1`、`home_layout_v2`），主题写回 `home_theme_v1`
- [ ] 主题键接入：页面的 `loadTheme / saveTheme`（`index.js:26-34`）改为读写 `state.settings.theme`，删除独立读写，但双写仍保留 `home_theme_v1`

### 1.2 `services/migrator.js`

- [ ] 把 `upgradeRealApps / normalizeSystemApps / normalizeSettings` 与 `onLoad` 中的 Dock 迁移（`index.js:232-252`）改写为纯函数迁移链 `STEPS = {1:v1to2, 2:v2to3}`
- [ ] 规则原样保留：设置图标全局唯一（Dock 有则清桌面含文件夹，Dock 无则桌面保留一个，全无补回 Dock）；空页/空文件夹清理（至少一页）；Dock 最多 4 个
- [ ] 迁移函数不改 storage，只返回新 state

### 1.3 `features/import-export.js`（作为 Feature 实现，不是散落代码）

- [ ] 新建文件，实现 Feature 契约：`actions` 提供「导出配置」「导入配置」两个入口
- [ ] `exportState()`：JSON 含 `{ app:'miniprogram-manager', version, exportedAt, state }`；**直接序列化整个 state（含 `features`），不列举字段**
- [ ] `importState(text)`：解析 → 结构校验 → migrator → 落盘；错误返回明确文案且不改现有数据
- [ ] ~~**导入前必须二次确认**：弹窗显示「将替换当前 N 个图标、M 个 Dock 图标及全部设置」，用户取消则不动数据~~ **已作废（2026-12-05 20:55 用户拍板）**：导入改为选中「增量 / 覆盖」即直接执行，不再二次确认；操作前自动留快照可回退。见 `TODO-微信文件导入.md` 3.5 / 第 6 节
- [ ] 剪贴板：`wx.getClipboardData` 失败或需授权时，提供「手动粘贴 JSON」输入框兜底；导出 JSON 超过 100KB 时提示分批或不导出并报错，不静默截断
- [ ] 注册到 `registry/features.js`；阶段一在设置面板加一个由 `actions` 数组驱动的渲染区（`wx:for` 按钮），阶段二再统一进 Feature 化面板

### 1.4 页面接入

- [ ] `onLoad` 精简为 `storage.loadState()` + 遍历 feature hooks；删除内联迁移代码
- [ ] `_commit / applyLayout / setDockItems` 的落盘统一走 `storage.saveState`（保留 `saveDock` 双写）
- [ ] `apps.js` 旧函数保留并标 `@deprecated`，本阶段不删
- [ ] 填充 `tests/state.test.js`：往返无损、无重复 id/name、4 种设置重复场景、导入垃圾数据不变、导出 JSON 含 `features` 字段（覆盖确认属 UI，放入真机验收）

### ✅ 阶段一人工验收（真机，逐项写入验收记录）

1. 冷启动后图标/Dock/文件夹/主题与重构前完全一致
2. 设置图标全局仍只有 1 个，不可删
3. Dock 拖到桌面无重复；拖回当前桌面落点正确
4. 导出 → 清缓存 → 重启 → 导入，布局、主题、Dock 顺序全部恢复
5. 导入非法内容、取消确认均不破坏现有数据

**用户确认通过 → 写验收记录 → 提交 `refactor: 收拢存储层并支持导入导出` → 进入阶段二**

---

## 阶段二：`AppItem` + 类型注册表 + Feature 化设置面板（中风险）

### 2.1 模型与镜像

- [ ] 新建 `model/app-item.js`：`create / validate / sync / fromLegacy / toLegacy`
- [ ] `sync(item)` 按 1.4 映射表生成镜像字段；只在 `saveState` 与 `_commit` 两个出口调用
- [ ] 验收：`tests/state.test.js` 增加「现有默认 APPS 全量 fromLegacy → sync → toLegacy 往返无损」断言

### 2.2 类型注册表与跳转

- [ ] 新建 `registry/item-kinds.js`，首期注册 `miniapp / system / folder`；`official / article / widget` 只注册空壳（本阶段不实现功能）
- [ ] 契约见 1.4；未注册 kind 有兜底，不白屏
- [ ] 新建 `services/launcher.js`；`launchApp / _handleItemTap / _handleFolderItemTap / onDockTap` 的跳转分支统一改为 `launcher.launch(item)`；`onDockTap` 遇到 `kind==='system'` 时通过 Feature 注册表找到 `theme` 功能并触发其 action，不再硬编码 `openThemePanel()`
- [ ] 保持：短链优先、AppID 兜底、`demo` 不真跳、`errMsg` 含 `cancel` 静默

### 2.3 设置面板 Feature 化

- [ ] 新建 `features/theme.js`，把 `openThemePanel / closeThemePanel / setTheme / _applyThemeBg` 迁入，通过 `settingsRows` 暴露主题选项
- [ ] 主题面板 WXML 改为 `wx:for` + `wx:if="{{row.type==='choice'}}"`（**唯一允许的 WXML 改动**），外观与行为不变
- [ ] 导入导出入口从写死按钮迁到 `features/import-export.js` 的 `actions`，阶段一的临时 actions 渲染区合并进统一面板（仍是 `wx:for`，不是写死按钮）
- [ ] 设置面板的表单仍用 `setting.*` 镜像字段：`openSetting` 直接复制经 `sync()` 的镜像字段，`saveSetting` 用 `fromLegacy` 把 `setting.*` 写回权威字段并再次 `sync()`，WXML 不改
- [ ] 图标编辑面板加一个由 `kind.fields` 元数据驱动的字段区（`wx:for`），现有 miniapp 的 name/link/icon/glyph/色块字段保持不变；这样阶段四新增类型时只加 `fields` 配置，不改 WXML

### 2.4 名称唯一校验收口

- [ ] 新建 `services/names.js`，`exists(name, excludeId)` 覆盖桌面 + 文件夹（含递归 children）+ Dock
- [ ] `saveSetting / saveFolder / 新建文件夹` 统一调用；冲突时面板不关闭、红字提示保留；文件夹只允许一层嵌套，禁止 folder 放入 folder
- [ ] `openNewSetting` 必须用 `create('miniapp')` 生成新对象，不再手写旧字段

### 2.5 验收

- [ ] A/B/C/D 通过；生成预览码
- [ ] 真机逐项：所有图标显示正常（设置齿轮图、QQ音乐本地图）；桌面/Dock/文件夹点击行为不变；主题切换与重启保持；导入导出可用；重名被拦截

**用户确认通过 → 写验收记录 → 提交 `refactor: 统一图标模型与功能注册机制` → 进入阶段三**

---

## 阶段三：抽离手势 / 几何 / 拖拽（最高风险，分三次提交）

> 只有在阶段一、二均通过后才开始。每一步先填 `基线快照.md`，再用 `tests/geometry.test.js` 验证。

### 3.1 模块接口契约（必须先按此签名实现，禁止自由发挥）

```js
// gesture.js：显式传 page，避免 this/behavior 陷阱（原生 Page 不支持 behavior）
gesture.onItemTouchStart(page, e)
gesture.onItemTouchMove(page, e)      // 返回 {action:'none'|'flip'|'search'|'swallow'|'drag'}
gesture.onItemTouchEnd(page, e)
gesture.onFolderItemTouchMove(page, e)
gesture.detectSwipe(start, e)         // 纯函数：horizontal(|dx|>=24 且 |dx|>|dy|*1.2) / down / up / none
// 长按定时器继续挂在 page._longPressTimer / page._itemDidLongPress，字段名不变

// geometry.js：全部纯函数，不读 this，不调 setData
findDropIndex(rects, ids, x, y, selfIndex)
findDockDropIndex(dockRects, x, y, selfIndex)
findCoverIndex(rects, ids, x, y, selfId)
findFolderDropIndex(rects, ids, x, y, selfIndex)
judgePoint(x, y) -> { x, y }

// drag.js：显式传 page，ctx 即 page 实例
drag.onItemTouchStart/Move/End(page, e)
drag.onDockTouchStart/Move/End(page, e)
drag.onFolderItemTouchStart/Move/End(page, e)
drag._finishSamePage(page, start, point, pages, reset, fromPage, fromIndex, ids)
drag._moveFolderItemToDesktop(page, id, point, reset)
// 页面薄封装：onItemTouchMove(e){ return drag.onItemTouchMove(this, e); }
```

### 3.2 分步任务

- [ ] 3.2.1 抽 `gesture.js`：三处入口改为薄封装，逐处验收；上滑抑制带 `!_itemDidLongPress`
- [ ] 3.2.2 抽 `geometry.js`：用 `基线快照.md` 的 6 组样例填充 `tests/geometry.test.js`，断言与基线完全一致后才继续
- [ ] 3.2.3 抽 `drag.js`：保持实时预览数组、`wx:key="id"`、swiper `change` 的 600ms 守卫与 `dragging` 守卫；`index.js` 只留薄封装
- [ ] 每次子任务结束单独提交：`refactor: 抽离手势识别` / `refactor: 抽离几何判定` / `refactor: 抽离拖拽编排`

### 3.3 真机回归（必须逐项，缺一不可）

1. 同页拖拽让位（左半插前、右半插后）
2. 中心覆盖合并 + 文件夹命名
3. 跨桌面所见即所得、可来回切
4. Dock 内排序；桌面拖入 Dock；Dock 拖回当前桌面且无重复
5. 文件夹内只排序、拖出面板外才移到桌面、空文件夹自动清理
6. 三区编辑态同步；Dock 普通图标有减号、设置没有
7. 上滑图标无响应；按住 1 秒后仍可向上移动
8. 翻页仍为 `linear` 200ms、无振动
9. 跳转/取消静默、主题、导入导出回归

**全部通过 → 写验收记录 → 打 tag `refactor-s3-done` → 进入阶段四。**

---

## 阶段四：扩展功能（每项一个 Feature，独立验收、独立提交）

> 本阶段每一项都只做「新增文件 + `registry/features.js` 或 `registry/item-kinds.js` 注册一行」，不改已有功能文件。

- [ ] 4.1 公众号 / 文章类型：在 `registry/item-kinds.js` 补 `official`（`data:{appid,page}`）、`article`（`data:{url}`）的完整 handler；设置面板的类型选择由 `kind.fields` 元数据渲染，新增类型只加配置不改 WXML；不能直开时走「复制链接 + 提示」兜底
- [ ] 4.2 `features/icon-style.js`：统一图标样式（选择项），数据写入 `draft.features['icon-style']`，自动被导出/导入覆盖；默认样式与现状完全一致，用户不选就不变
- [ ] 4.3 `features/backup.js`：多份本地快照（最多 5 条，带时间），actions 提供「备份」「恢复」；数据同样写 `features.backup`，无需改 import-export
- [ ] 4.4 组件图标：`registry/widgets.js` + `components/widget-host/` + `components/widget-clock/`；widget 不实现 `launch`；`onUnload` 由 feature/widget 清理定时器；拖拽/文件夹/Dock 对 widget 一视同仁
- [ ] 4.5 每完成一项：A/B/C/D → 真机验证 → 写验收记录 → 单独提交

---

## 全局回归基线（每阶段结束必跑，结果写入验收记录）

| # | 场景 | 期望 |
|---|---|---|
| 1 | 冷启动 | 图标、Dock、文件夹、主题与上一阶段一致 |
| 2 | 长按空白进编辑 | 桌面 + 文件夹 + Dock 同时抖动 |
| 3 | 编辑态点图标 | 弹设置面板（改名、链接、图标） |
| 4 | 编辑态点设置图标 | 进主题面板，无减号、不可删 |
| 5 | 名称改成已有名字 | 拦截、红字提示、面板不关 |
| 6 | 桌面拖 Dock | 桌面消失、Dock 出现，无重复 |
| 7 | Dock 拖回桌面 | Dock 消失、出现在当前页落点 |
| 8 | 覆盖合并 / 命名 | 文件夹生成并自动取唯一名 |
| 9 | 左右滑 / 下滑 / 上滑 | 翻页 / 进搜索 / 无响应 |
| 10 | 翻页手感 | `linear` 200ms，无弹射、无振动 |
| 11 | 跳转与取消 | 短链优先、取消静默、demo 不真跳 |
| 12 | 主题与导入导出 | 深/浅切换、重启保持、导出导入完整 |
| 13 | 新功能无损扩展 | 新 Feature 的数据随导出/导入完整往返，未改 import-export.js |

---

## 完成定义（DoD）

一个任务/阶段只有同时满足以下四条才算完成：

1. 对应校验命令全部退出码 0，测试断言全绿
2. diff 只涉及本任务声明的文件，无无关改动
3. 真机验收表逐项填写且结论为「通过」
4. 已提交并打 tag（阶段级）

**任何阶段验收不通过：停在当前阶段修复，不推进后续阶段。**

---

## 执行节奏

```
P0 前置准备（基线/测试骨架/验收记录/存储优先级）→ 提交
阶段一 存储+迁移+导入导出(Feature) → 真机验收 → 提交
阶段二 AppItem+类型注册+Feature 化设置 → 真机验收 → 提交
阶段三 手势 → 几何 → 拖拽（三次独立提交） → 逐项真机回归
阶段四 公众号/文章 → 图标样式 → 备份 → 组件图标（每项一提交）
```

**当前状态：文档已自审完成，P0 前置准备是第一步可执行任务；等待用户确认后开始。**
