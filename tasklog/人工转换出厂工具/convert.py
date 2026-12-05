#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
人工转换出厂设置工具 —— 纯本地工具，不属于小程序项目代码。

位置在 tasklog/ 下（miniprogramRoot 是 src/），不会打进小程序包，不占包体积。
只做三件事：把手机导出的布局转成出厂配置 → 校验 → 通过后写入真实配置。

用法（一行命令）：
    cd /Users/Richard/Projects/miniprogram-manager && python3 tasklog/人工转换出厂工具/convert.py

把导出文件 wedeskbackup-YYMMDDhhmmss.json 放到本脚本同目录即可；也可显式传路径：
    python3 tasklog/人工转换出厂工具/convert.py /path/to/wedeskbackup-261205194643.json

预览模式（只生成报告，不写入真实配置）：加 --dry-run。
写入前自动备份原配置到本目录 backups/；任何校验失败都会自动回滚。
"""

import base64
import binascii
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TARGET = ROOT / "src" / "config" / "desktop.init.js"
ASSET_DIR = ROOT / "src" / "assets" / "icons"
BACKUP_DIR = HERE / "backups"
EXPORT_GLOBS = ("wedeskbackup-*.json", "wedesk-backup-*.json")
LEGACY_NAME = "desktop-layout-backup.json"
FAKE_APPID = re.compile(r"^wx0{15}[0-9a-fA-F]$")
TAG_RE = re.compile(r"<(/?)([a-zA-Z][\w-]*)([^>]*?)(/?)>")

# 由导出文件 customIcons 生成的「wxfile路径 → 项目内 /assets/icons/xxx」映射，run 时填充
ICON_MAP = {}

DEFAULT_COLORS = {
    "miniapp": ("应", "#A9C6B4", "#779F85"),
    "article": ("文", "#A6BBD0", "#718FA8"),
}


def js_str(value):
    """输出安全的 JS 单引号字符串字面量。"""
    s = "" if value is None else str(value)
    return "'" + s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n") + "'"


def find_export(explicit):
    if explicit:
        p = Path(explicit).expanduser()
        if not p.is_file():
            raise SystemExit("找不到导出文件：" + str(p))
        return p
    # 新命名按修改时间取最新一份；兼容上一版带连字符的命名与单个任意 JSON
    candidates = []
    for pattern in EXPORT_GLOBS:
        candidates.extend(HERE.glob(pattern))
    candidates = sorted(set(candidates), key=lambda p: p.stat().st_mtime, reverse=True)
    if candidates:
        return candidates[0]
    legacy = HERE / LEGACY_NAME
    if legacy.is_file():
        return legacy
    singles = sorted(HERE.glob("*.json"))
    if len(singles) == 1:
        return singles[0]
    if singles:
        raise SystemExit("本目录有多个 JSON，请明确传入要转换的文件：\n  " +
                         "\n  ".join(str(p) for p in singles))
    raise SystemExit("请先把导出的 wedeskbackup-YYMMDDhhmmss.json 放到目录：\n  " + str(HERE))


def is_fake(appid):
    return bool(appid and FAKE_APPID.match(str(appid)))


def style_of(raw, kind):
    st = raw.get("style") if isinstance(raw.get("style"), dict) else {}
    d_glyph, d_from, d_to = DEFAULT_COLORS.get(kind, DEFAULT_COLORS["miniapp"])
    glyph = st.get("glyph") or raw.get("glyph") or d_glyph
    frm = st.get("from") or raw.get("from") or d_from
    to = st.get("to") or raw.get("to") or d_to
    icon = raw.get("icon") or ""
    if isinstance(icon, str) and icon.startswith("wxfile://"):
        # 有随导出文件带过来的 base64 → 已落地为项目内图标；否则剔除（本机路径不能发布）
        icon = ICON_MAP.get(icon, "")
    return glyph, frm, to, icon


def decide(raw):
    """返回 (配置dict或None, 说明)。不处理归属，由调用方加。"""
    if not isinstance(raw, dict):
        return None, "非法数据"
    rid = str(raw.get("id") or "").strip()
    name = str(raw.get("name") or "").strip()
    kind = raw.get("kind") or ("folder" if isinstance(raw.get("children"), list) else "miniapp")
    if not rid or not name:
        return None, "缺少 id 或 name"

    # demo:true 一律剔除；settings 是唯一例外（设置面板唯一入口）
    if raw.get("demo") is True and rid != "settings":
        return None, "demo:true 无效占位"

    if kind == "system":
        cfg = {"id": rid, "kind": "system", "name": name}
        return cfg, None

    if kind == "folder":
        return {"id": rid, "kind": "folder", "name": name}, None

    url = str(raw.get("url") or "").strip()
    link = str(raw.get("link") or "").strip()
    appid = str(raw.get("appid") or "").strip()

    # 假 AppID 与「链接就是假 AppID」都视为无效
    if is_fake(appid) or is_fake(link):
        if rid == "settings":
            return {"id": rid, "kind": "system", "name": name}, None
        return None, "假 AppID"

    # 公众号文章链接写在 miniapp.link 上 → 转成 article
    if kind == "miniapp" and link.lower().startswith(("http://", "https://")):
        kind = "article"
        url = link
        link = ""
    if kind == "article":
        if not url:
            return None, "文章无 url"
        glyph, frm, to, icon = style_of(raw, "article")
        cfg = {"id": rid, "kind": "article", "name": name, "url": url,
               "glyph": glyph, "from": frm, "to": to}
        if icon:
            cfg["icon"] = icon
        return (cfg, "miniapp → article（公众号链接）"
                if raw.get("kind") == "miniapp" else None)
    if kind != "miniapp":
        return None, "不支持的 kind：" + str(kind)

    if not link and not appid:
        return None, "无有效 link / appid（只有公众号 username）"
    glyph, frm, to, icon = style_of(raw, "miniapp")
    cfg = {"id": rid, "kind": "miniapp", "name": name}
    if link:
        cfg["link"] = link
    if appid:
        cfg["appid"] = appid
    cfg.update({"glyph": glyph, "from": frm, "to": to})
    if icon:
        cfg["icon"] = icon
    return cfg, None


def convert(state, source):
    pages = state.get("pages") or []
    dock = state.get("dock") or []
    if not isinstance(pages, list) or not pages:
        raise SystemExit("导出文件里没有 pages，可能不是桌面布局备份。")

    desktops = [{"id": i + 1, "name": str(p.get("name") or ("桌面" + str(i + 1)))}
                for i, p in enumerate(pages) if isinstance(p, dict)]
    kept, dropped, adjusted = [], [], []

    def handle(raw, placement, where):
        cfg, note = decide(raw)
        label = "%s · %s(%s)" % (where, (raw.get("name") if isinstance(raw, dict) else "?"),
                                 (raw.get("id") if isinstance(raw, dict) else "?"))
        if cfg is None:
            dropped.append((label, note))
            return
        if note:
            adjusted.append((label, note))
        # settings 固定 Dock，忽略来源
        if cfg["id"] == "settings":
            cfg["dock"] = True
        else:
            cfg.update(placement)
        if cfg["kind"] == "folder":
            children = []
            for c in (raw.get("children") or []):
                child_cfg, child_note = decide(c)
                child_label = "%s/%s" % (where, c.get("name") if isinstance(c, dict) else "?")
                if child_cfg is None:
                    dropped.append((child_label, child_note))
                    continue
                if child_cfg["kind"] == "system":
                    dropped.append((child_label, "文件夹内不能放系统功能"))
                    continue
                if child_note:
                    adjusted.append((child_label, child_note))
                children.append(child_cfg)
            if not children:
                dropped.append((label, "空文件夹，已剔除"))
                return
            cfg["children"] = children
        kept.append(cfg)

    for i, page in enumerate(pages):
        if not isinstance(page, dict):
            continue
        for raw in (page.get("items") or []):
            handle(raw, {"desktop": i + 1}, "桌面" + str(i + 1))
    for raw in dock:
        handle(raw, {"dock": True}, "Dock")

    # 重名 / 重复 id 会让 manifest 校验失败，提前报出来
    ids, names = {}, {}
    for cfg in kept:
        stack = [cfg]
        while stack:
            cur = stack.pop()
            for key, seen in (("id", ids), ("name", names)):
                v = str(cur.get(key, "")).lower()
                if v in seen:
                    raise SystemExit("转换结果存在重复 %s：%s（请先手动改名或删除重复项）" % (key, v))
                seen[v] = True
            stack.extend(cur.get("children") or [])

    return {"desktops": desktops, "icons": kept}, {"kept": kept, "dropped": dropped, "adjusted": adjusted, "source": source}


def render_icon(cfg, indent="    "):
    order = ["id", "kind", "name", "desktop", "dock", "link", "appid", "url", "icon", "glyph", "from", "to"]
    parts = []
    for key in order:
        if key not in cfg:
            continue
        val = cfg[key]
        if key == "dock":
            parts.append("dock: true")
        elif key == "desktop":
            parts.append("desktop: " + str(val))
        else:
            parts.append(key + ": " + js_str(val))
    if cfg.get("children"):
        lines = [render_icon(c, indent + "  ") for c in cfg["children"]]
        return (indent + "{ " + ", ".join(parts) + ", children: [\n" +
                ",\n".join(lines) + "\n" + indent + "] }")
    return indent + "{ " + ", ".join(parts) + " }"


def render_js(config, source):
    header = ""
    if TARGET.is_file():
        old = TARGET.read_text(encoding="utf-8")
        header = re.split(r"\bmodule\.exports\b", old, maxsplit=1)[0].rstrip("\n") + "\n"
    if not header.strip():
        header = "/**\n * 出厂基线配置（维护者唯一需要编辑的文件）\n */\n"
    lines = ["module.exports = {", "  desktops: ["]
    lines += ["    " + "{ id: " + str(d["id"]) + ", name: " + js_str(d["name"]) + " }" +
              ("," if i < len(config["desktops"]) - 1 else "")
              for i, d in enumerate(config["desktops"])]
    lines += ["  ],", "", "  icons: ["]

    def group_of(cfg):
        if cfg.get("dock"):
            return "dock"
        if "desktop" in cfg:
            return "desktop:" + str(cfg["desktop"])
        return "other"

    desktop_names = {d["id"]: d["name"] for d in config["desktops"]}
    prev_group = None
    icons = config["icons"]
    for i, cfg in enumerate(icons):
        group = group_of(cfg)
        if group != prev_group:
            if prev_group is not None:
                lines.append("")
            if group == "dock":
                lines.append("    // ── Dock ──")
            elif group.startswith("desktop:"):
                did = int(group.split(":")[1])
                lines.append("    // ── 桌面%d %s ──" % (did, desktop_names.get(did, "")))
            prev_group = group
        lines.append(render_icon(cfg) + ("," if i < len(icons) - 1 else ""))
    lines += ["  ]", "};", ""]
    return header + "\n".join(lines)


def run(cmd):
    try:
        r = subprocess.run(cmd, shell=True, cwd=str(ROOT), capture_output=True, text=True, timeout=180)
        return r.returncode == 0, (r.stdout or "") + (r.stderr or "")
    except Exception as exc:
        return False, str(exc)


def validate():
    """返回 [(名称, 是否通过, 说明)]。"""
    results = []

    ok, out = run("node -e \"const m=require('./src/model/manifest.js').load(); "
                  "if(!m.ok){console.log(m.error);process.exit(1)} "
                  "console.log('SIG='+m.signature+' ICONS='+m.icons.length+' DESKTOPS='+m.desktops.length)\"")
    results.append(("manifest 配置校验", ok, out.strip().splitlines()[-1] if out.strip() else ""))

    bad = []
    for js in sorted(list((ROOT / "src").rglob("*.js")) + list((ROOT / "tests").rglob("*.js"))):
        ok, out = run("node --check " + str(js))
        if not ok:
            bad.append(str(js) + "：" + out.strip()[:200])
    results.append(("A 全量 JS 语法", not bad, "；".join(bad[:3]) if bad else "全部通过"))

    bad = []
    for wxml in sorted((ROOT / "src").rglob("*.wxml")):
        s = re.sub(r"<!--.*?-->", "", wxml.read_text(encoding="utf-8"), flags=re.S)
        stack = []
        for m in TAG_RE.finditer(s):
            closing, tag, _attrs, selfclose = m.groups()
            if selfclose:
                continue
            if closing:
                if not stack or stack.pop() != tag:
                    bad.append(str(wxml) + " 标签不匹配：" + tag)
                    break
            else:
                stack.append(tag)
        if stack and not bad:
            bad.append(str(wxml) + " 未闭合：" + str(stack))
    results.append(("B WXML 标签平衡", not bad, "；".join(bad[:3]) if bad else "全部通过"))

    bad = []
    for wxss in sorted((ROOT / "src").rglob("*.wxss")):
        depth = 0
        for ch in wxss.read_text(encoding="utf-8"):
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            if depth < 0:
                break
        if depth != 0:
            bad.append(str(wxss) + " 括号不平衡：" + str(depth))
    results.append(("C WXSS 括号平衡", not bad, "；".join(bad[:3]) if bad else "全部通过"))

    for name, script in (("D state 测试", "tests/state.test.js"),
                         ("D geometry 测试", "tests/geometry.test.js")):
        ok, out = run("node " + script)
        tail = out.strip().splitlines()[-1] if out.strip() else ""
        ok = ok and "FAIL=0" in out
        results.append((name, ok, tail))
    return results


def refresh_qrcode():
    ide = Path("/Applications/wechatwebdevtools.app/Contents/MacOS/wechatide")
    if not ide.is_file():
        return False, "未找到微信开发者工具 CLI，请手动刷新二维码"
    return run(str(ide) + " -c project-action create_preview_qrcode --project " + str(ROOT) +
               " --qr-format image --qr-output " + str(ROOT / "preview-qrcode.jpg") + " >/dev/null 2>&1")


def load_custom_icons(raw, state, dry_run):
    """把导出文件顶层 customIcons 的 base64 落地为项目内图标，填充 ICON_MAP。
    返回 (落地文件列表, 报告行列表)。文件名按图标 id 派生，稳定可复现。"""
    global ICON_MAP
    ICON_MAP = {}
    assets = raw.get("customIcons") if isinstance(raw, dict) else None
    if not isinstance(assets, dict) or not assets:
        return [], []

    # wxfile 路径 → 图标 id（从 state 里反查，用于稳定命名）
    path_to_id = {}
    def visit(item):
        if not isinstance(item, dict):
            return
        icon = item.get("icon") or ""
        if isinstance(icon, str) and icon.startswith("wxfile://") and item.get("id"):
            path_to_id.setdefault(icon, str(item["id"]))
        for c in (item.get("children") or []):
            visit(c)
    for p in (state.get("pages") or []):
        for it in (p.get("items") or []):
            visit(it)
    for it in (state.get("dock") or []):
        visit(it)

    written, notes = [], []
    used_names = set()
    for path, b64 in assets.items():
        if not isinstance(path, str) or not path.startswith("wxfile://") or not isinstance(b64, str):
            continue
        try:
            data = base64.b64decode(b64, validate=True)
        except (binascii.Error, ValueError):
            notes.append("解码失败，已跳过：" + path)
            continue
        # 嗅探扩展名（png/jpg/gif/webp），未知则按 png
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            ext = "png"
        elif data[:3] == b"\xff\xd8\xff":
            ext = "jpg"
        elif data[:6] in (b"GIF87a", b"GIF89a"):
            ext = "gif"
        elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            ext = "webp"
        else:
            ext = "png"
        iid = re.sub(r"[^A-Za-z0-9_-]", "_", path_to_id.get(path, "custom")) or "custom"
        name = "custom_" + iid + "." + ext
        if name in used_names:
            notes.append("同名图标已存在，已跳过：" + name)
            continue
        used_names.add(name)
        if not dry_run:
            if not ASSET_DIR.is_dir():
                ASSET_DIR.mkdir(parents=True, exist_ok=True)
            (ASSET_DIR / name).write_bytes(data)
            written.append(ASSET_DIR / name)
        ICON_MAP[path] = "/assets/icons/" + name
        notes.append(path + " → /assets/icons/" + name + "（" + str(len(data)) + " 字节）")
    return written, notes


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry_run = "--dry-run" in sys.argv
    export = find_export(args[0] if args else None)
    print("导出文件：" + str(export))

    raw = json.loads(export.read_text(encoding="utf-8"))
    state = raw.get("state") if isinstance(raw, dict) else None
    if not isinstance(state, dict):
        raise SystemExit("导出文件缺少 state 字段，可能不是桌面布局备份。")
    written_assets, icon_notes = load_custom_icons(raw, state, dry_run)
    if icon_notes:
        print("\n──── 自定义图标 ────")
        for n in icon_notes:
            print("  " + n)
    config, report = convert(state, export.name)

    print("\n──── 转换报告 ────")
    print("桌面：%d 个 ｜ 保留图标：%d（含文件夹子项）" %
          (len(config["desktops"]), len(config["icons"])))
    print("丢弃 %d 项：" % len(report["dropped"]))
    for label, reason in report["dropped"]:
        print("  - [%s] %s" % (reason, label))
    if report["adjusted"]:
        print("类型调整 %d 项：" % len(report["adjusted"]))
        for label, note in report["adjusted"]:
            print("  - [%s] %s" % (note, label))

    content = render_js(config, export.name)
    if dry_run:
        preview = HERE / "preview-desktop.init.js"
        preview.write_text(content, encoding="utf-8")
        print("\n预览模式：已写出 " + str(preview) + "，未改动真实配置，未写入图标文件。")
        return

    if not BACKUP_DIR.is_dir():
        BACKUP_DIR.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = BACKUP_DIR / ("desktop.init.js." + stamp)
    if TARGET.is_file():
        shutil.copy2(TARGET, backup)
        print("\n原配置已备份：" + str(backup))
    original = TARGET.read_text(encoding="utf-8") if TARGET.is_file() else None
    TARGET.write_text(content, encoding="utf-8")

    print("\n──── 校验 ────")
    results = validate()
    for name, ok, detail in results:
        print("  %s %s%s" % ("✅" if ok else "❌", name, ("  " + detail) if detail else ""))
    failed = [name for name, ok, _ in results if not ok]

    if failed:
        if original is not None:
            TARGET.write_text(original, encoding="utf-8")
            print("\n❌ 校验失败，已回滚原配置。失败项：" + "、".join(failed))
        else:
            TARGET.unlink(missing_ok=True)
            print("\n❌ 校验失败，已删除新配置。失败项：" + "、".join(failed))
        for asset in written_assets:
            try:
                asset.unlink()
            except OSError:
                pass
        if written_assets:
            print("   同时已清理本次写入的 " + str(len(written_assets)) + " 张图标。")
        sys.exit(1)

    print("\n✅ 全部校验通过，配置已写入：" + str(TARGET))
    ok, msg = refresh_qrcode()
    print("二维码：" + ("已刷新 " + str(ROOT / "preview-qrcode.jpg") if ok else msg))
    print("下一步：真机扫码验收 → 手动提交 → 上传发布。")


if __name__ == "__main__":
    main()
