#!/usr/bin/env python3
"""
按关键词检索已蒸馏的子电路模板与布局先验（避免把所有模板塞爆大模型上下文）。
用法：python tools/search_knowledge.py "stm32 typec buck"
"""
import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent / "knowledge"


def main():
    if len(sys.argv) < 2:
        print("用法: python tools/search_knowledge.py <关键词1 [关键词2 ...]>")
        sys.exit(1)

    query_tokens = [t.lower() for arg in sys.argv[1:] for t in arg.split() if t.strip()]
    index_path = BASE_DIR / "index.json"
    priors_path = BASE_DIR / "layout-priors.json"

    index_data = json.loads(index_path.read_text(encoding="utf-8"))
    matches = []

    for item in index_data.get("subcircuits", []):
        haystack = " ".join([
            item.get("id", ""),
            item.get("title", ""),
            item.get("description", ""),
            " ".join(item.get("keywords", [])),
        ]).lower()
        score = sum(1 for tok in query_tokens if tok in haystack)
        if score > 0:
            sub_path = BASE_DIR / item["path"]
            payload = json.loads(sub_path.read_text(encoding="utf-8")) if sub_path.exists() else {}
            matches.append({"score": score, "meta": item, "template": payload})

    matches.sort(key=lambda m: m["score"], reverse=True)
    priors = json.loads(priors_path.read_text(encoding="utf-8")) if priors_path.exists() else {}

    out = {
        "query": query_tokens,
        "matchedSubcircuits": matches[:5],
        "layoutPriors": priors,
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
