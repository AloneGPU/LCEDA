#!/usr/bin/env python3
"""
解析 lceda-pro 返回的 ERC / DRC JSON，按错误类型与网络聚类，生成大模型可直接逐条修复的任务清单。
用法：python tools/parse_drc.py tmp/drc_raw.json
"""
import json
import sys
from collections import defaultdict
from pathlib import Path


def normalize_items(raw):
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        for key in ("value", "errors", "violations", "problems", "items", "list"):
            if isinstance(raw.get(key), list):
                return raw[key]
            if isinstance(raw.get(key), dict):
                nested = normalize_items(raw[key])
                if nested:
                    return nested
    return []


def main():
    if len(sys.argv) < 2:
        print("用法: python tools/parse_drc.py <drc_or_erc_output.json>")
        sys.exit(1)

    raw = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    items = normalize_items(raw)

    grouped = defaultdict(list)
    for item in items:
        if not isinstance(item, dict):
            grouped["UNKNOWN"].append({"message": str(item)})
            continue
        rule = str(item.get("type") or item.get("rule") or item.get("code") or "GENERAL")
        grouped[rule].append({
            "message": item.get("message") or item.get("desc") or "",
            "net": item.get("net") or item.get("netName"),
            "location": item.get("location") or item.get("pos"),
            "objects": item.get("objects") or item.get("primitives"),
        })

    report = {
        "passed": len(items) == 0,
        "totalViolations": len(items),
        "byCategory": {k: {"count": len(v), "samples": v[:10]} for k, v in grouped.items()},
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(0 if report["passed"] else 2)


if __name__ == "__main__":
    main()
