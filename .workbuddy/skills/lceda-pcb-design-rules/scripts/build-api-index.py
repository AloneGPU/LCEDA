#!/usr/bin/env python3
"""Build a searchable index of the official LCEDA API catalog.

Source (project side, owned by Antigravity):
    src/lib/officialApiCatalog.generated.json  (227 KB, generated 2026-12-09)
Output (this skill, self-contained for distribution):
    references/api-methods-index.md

Usage:
    python scripts/build-api-index.py
    python scripts/build-api-index.py --catalog /path/to/officialApiCatalog.generated.json

The generated index is a compact, line-oriented text file so `lookup.py --api`
can grep it without loading the full 227 KB JSON into an LLM context.
"""
import argparse
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT = os.path.abspath(os.path.join(ROOT, "..", "..", ".."))
DEFAULT_CATALOG = os.path.join(PROJECT, "src", "lib", "officialApiCatalog.generated.json")
OUT = os.path.join(ROOT, "references", "api-methods-index.md")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--catalog", default=DEFAULT_CATALOG)
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args()

    with open(args.catalog, encoding="utf-8") as fh:
        d = json.load(fh)

    stats = d.get("stats", {})
    classes = d.get("classes", [])
    types = d.get("types", [])
    runtime = d.get("runtime", {})
    signatures = d.get("signatures", {})

    lines = [
        "# 官方 API 方法索引（可检索）",
        "",
        f"> 源：`src/lib/officialApiCatalog.generated.json` · generatedAt `{d.get('generatedAt', '')}`",
        f"> 口径：{stats.get('methodCount', 0)} 方法 / {stats.get('classCount', 0)} 类 / "
        f"{stats.get('namespaceCount', 0)} 命名空间 / {stats.get('typeCount', 0)} 类型；"
        f"有中文注释的类 {stats.get('documentedClasses', 0)} 个。",
        f"> 完整签名只有 {sum(len(v) for v in signatures.values())} 个方法（{', '.join(signatures) or '无'}）随目录导出，"
        "其余方法只有名称 + 中文注释；**不要假装有参数签名**，需要时回源 JSON 或 `lceda-pro doc api` 查。",
        "> 检索：`python scripts/lookup.py --api <关键词>`；本文件按行组织，一行一个方法/类型。",
        "",
        "## 方法索引（namespace.method）",
        "",
    ]

    n_methods = 0
    for c in classes:
        ns = c.get("ns", "")
        doc_class = c.get("docClass", "")
        title = (c.get("title") or "").replace("\n", " ").strip()
        comments = c.get("methodComments") or {}
        vis = c.get("methodVisibility") or {}
        for m in c.get("methods", []):
            note = (comments.get(m) or "").replace("\n", " ").strip()
            mv = vis.get(m, "")
            suffix = f" [visibility: {mv}]" if mv and mv != "public" else ""
            lines.append(f"- `{ns}.{m}` | {note or '(无中文注释)'} | {doc_class} — {title}{suffix}")
            n_methods += 1

    lines += ["", "## 类型索引（714）", ""]
    for t in types:
        name = t.get("name", "")
        comment = (t.get("comment") or "").replace("\n", " ").strip()
        lines.append(f"- `[TYPE] {name}` | {comment or '(无中文注释)'}")

    lines += ["", "## 命名空间 / runtime 索引（119）", ""]
    for k in sorted(runtime):
        kind = (runtime[k] or {}).get("kind", "")
        lines.append(f"- `[NS] {k}` | kind: {kind}")

    lines += [
        "",
        "## 完整签名（目录内仅此一项）",
        "",
    ]
    for cls, methods in signatures.items():
        for m, sig in methods.items():
            params = ", ".join(
                f"{p.get('name')}:{p.get('type')}{'(必填)' if p.get('required') else ''}"
                for p in sig.get("params", [])
            )
            ret = (sig.get("returns") or {}).get("type", "")
            lines.append(f"- `{cls}.{m}` | 参数: {params or '无'} | 返回: {ret}")
            title = (sig.get("title") or "").replace("\n", " ").strip()
            if title:
                lines.append(f"  - 说明: {title}")

    lines += [
        "",
        "---",
        f"生成口径校验：方法 {n_methods} / 类型 {len(types)} / 命名空间 {len(runtime)} / 类 {len(classes)}",
    ]

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")

    print(f"wrote {args.out}")
    print(f"methods={n_methods} types={len(types)} namespaces={len(runtime)} classes={len(classes)}")
    print(f"bytes={os.path.getsize(args.out)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
