# 项目长期规则（miniprogram-manager）

## 交付规则（强制）

- **每次任务结束都必须提供可直接真机扫码预览的二维码**，不论改动大小，哪怕只改文档也要重新生成并给出。用户要用真机即时验收，不能只靠本地校验。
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
- 硬性红线见 `doc/系统重构/重构TODO清单.md` 第 0.2 节：不改尺寸/间距/动画/颜色，不改已确认交互语义，阶段一二旧 storage key 双写，不引入云开发/后端/npm 依赖。
- 校验命令 A/B/C/D 见该文档第 0.3 节；基线见 `doc/系统重构/基线快照.md`。

## 当前进度（换会话前必看）

- 分支 `f/timer`，最后一次提交 `d69b957 add timer feature`；**工作区有未提交改动**（桌面名称 state v4）。
- 2026-12-03：桌面名称（pages 对象化 + v4 迁移）已实现、本地校验通过，**等真机验收通过后才提交**。
- 验收细项与累积待验清单见 `doc/定时器/验收记录.md`；每日进展见 `.workbuddy/memory/<日期>.md`。

## 关键事实

- AppID：`wx0163d972713c9274`；原生小程序，无云开发。
- 跳转优先短链 `shortLink`，AppID 兜底；用户取消跳转静默。
- Dock 与桌面图标互斥归属；设置图标全局唯一且不可删；名称全局唯一。
- 配置导入导出：写入小程序私有目录固定文件 `manager-config.json`（每次覆盖），导入读同一文件，**不走剪贴板**（微信会强制弹系统提示，无法关闭）；仅同设备同小程序可恢复，不能跨设备。
- 重构 tag：`refactor-s0-ready`（P0 完成，工作区干净）。
