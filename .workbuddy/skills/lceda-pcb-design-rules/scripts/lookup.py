#!/usr/bin/env python3
"""Keyword lookup across this skill's references.

Usage:
    python scripts/lookup.py 铺铜 过孔              # wiki + references 全文
    python scripts/lookup.py --rule DFM-TRK-01      # 只看规则代码
    python scripts/lookup.py --api 覆铜             # 官方 API 方法索引（893 方法）
    python scripts/lookup.py --api getByLcscIds
    python scripts/lookup.py --list

Prints file:line + a one-line snippet. Never loads the whole corpus into an
LLM context: use this to find the exact file, then read only that file.
"""
import argparse
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REFS = os.path.join(ROOT, "references")
API_INDEX = os.path.join(REFS, "api-methods-index.md")


def files():
    out = []
    for base, _dirs, names in os.walk(REFS):
        for n in sorted(names):
            if n.endswith(".md"):
                out.append(os.path.join(base, n))
    return sorted(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("terms", nargs="*", help="keywords (AND-free: any match)")
    ap.add_argument("--rule", help="look up an engineering rule code, e.g. DFM-TRK-01")
    ap.add_argument("--api", action="store_true",
                    help="search the official API method index (893 methods / 714 types / 119 namespaces) only")
    ap.add_argument("--list", action="store_true", help="list all reference files")
    ap.add_argument("--max", type=int, default=40, help="max hits (default 40)")
    args = ap.parse_args()

    fs = files()
    if args.list:
        for f in fs:
            print(os.path.relpath(f, ROOT))
        return 0

    terms = list(args.terms)
    if args.rule:
        terms = [args.rule]
    if not terms:
        ap.print_help()
        return 1

    if args.api:
        if not os.path.isfile(API_INDEX):
            print(f"missing API index: {API_INDEX}", file=sys.stderr)
            print("run: python scripts/build-api-index.py", file=sys.stderr)
            return 3
        fs = [API_INDEX]

    hits = 0
    for f in fs:
        rel = os.path.relpath(f, ROOT).replace("\\", "/")
        with open(f, encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh, 1):
                low = line.lower()
                if any(t.lower() in low for t in terms):
                    print(f"{rel}:{i}: {line.strip()[:180]}")
                    hits += 1
                    if hits >= args.max:
                        print(f"... (truncated at {args.max} hits; narrow the query)")
                        return 0
    if not hits:
        print("no match", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
