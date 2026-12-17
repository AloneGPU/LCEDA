#!/usr/bin/env python3
"""按需检索 pcb-revision-release 语料，避免把 388 KB 全文塞进上下文。

用法：
  python scripts/lookup.py "<关键词>"              # 全文检索，输出 行号:片段
  python scripts/lookup.py --anchor ccc-product     # 定位 <a id> 锚点所在行
  python scripts/lookup.py --chapter "布线"         # 查 chapter-index.md 标题行
  python scripts/lookup.py --script kicad           # 查 manifest.json 脚本条目
  python scripts/lookup.py --max 40 "<关键词>"     # 调整最大命中数（默认 20）

设计约定：只输出命中与行号，不加载全文；定位后用
  sed -n "<起始>,<结束>p" references/source-full.md
读取需要的行段。命中过多时先收窄关键词。
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FULL = ROOT / 'references' / 'source-full.md'
INDEX = ROOT / 'references' / 'chapter-index.md'
MANIFEST = ROOT / 'scripts' / 'manifest.json'


def load_lines(path):
    return path.read_text(encoding='utf-8').split('\n')


def clip(text, width=160):
    text = re.sub(r'\s+', ' ', text).strip()
    return text[:width] + '…' if len(text) > width else text


def search_full(keyword, max_hits):
    lines = load_lines(FULL)
    hits = [(i, l) for i, l in enumerate(lines, 1) if keyword in l]
    print(f'# 全文命中 {len(hits)} 条（关键词：{keyword}），显示前 {min(max_hits, len(hits))} 条')
    for i, l in hits[:max_hits]:
        print(f'{i}: {clip(l)}')
    if hits:
        first = hits[0][0]
        print(f'\n# 建议只读行段：sed -n "{max(1, first - 3)},{first + 18}p" references/source-full.md')
    if len(hits) > max_hits:
        print(f'# 还有 {len(hits) - max_hits} 条未显示，请收窄关键词或加 --max')
    return 0 if hits else 1


def search_anchor(keyword):
    lines = load_lines(FULL)
    found = []
    for i, l in enumerate(lines, 1):
        m = re.match(r'^<a id="([^"]+)"', l)
        if m and keyword in m.group(1):
            found.append((m.group(1), i))
    print(f'# 锚点命中 {len(found)} 条')
    for name, i in found:
        nxt = next((j for j, t in enumerate(lines[i:], i + 1)
                    if re.match(r'^#{1,6}\s', t)), i + 4)
        print(f'{name:28s} 行 {i}  下一标题行 {nxt}  {clip(lines[nxt-1] if nxt <= len(lines) else "", 90)}')
    return 0 if found else 1


def search_chapter(keyword, max_hits):
    lines = load_lines(INDEX)
    hits = [(i, l) for i, l in enumerate(lines, 1)
            if keyword in l and l.startswith('| H')]
    print(f'# 章节命中 {len(hits)} 条，显示前 {min(max_hits, len(hits))} 条')
    for i, l in hits[:max_hits]:
        print(f'index:{i}: {clip(l, 200)}')
    return 0 if hits else 1


def search_script(keyword):
    doc = json.loads(MANIFEST.read_text(encoding='utf-8'))
    hits = [s for s in doc['scripts']
            if keyword in s['path'] or keyword in s['usage'] or keyword in s['run_check']]
    print(f'# 脚本命中 {len(hits)} 条')
    for s in hits:
        flag = ''
        if s.get('hash_matches_original') is True:
            flag = ' [原文哈希一致]'
        elif s.get('hash_matches_original') is False:
            flag = ' [哈希不一致!]'
        print(f"{s['path']}  kind={s['kind']}  lines={s['source_lines']}"
              f"  bytes={s['bytes']}{flag}")
        print(f"    用法: {s['usage']}")
        print(f"    实测: {s['run_check']}")
    return 0 if hits else 1


def main():
    ap = argparse.ArgumentParser(description='pcb-revision-release 按需检索')
    ap.add_argument('keyword', nargs='?', default='', help='关键词')
    ap.add_argument('--anchor', metavar='ID', help='按锚点名检索')
    ap.add_argument('--chapter', metavar='KW', help='按章节标题检索')
    ap.add_argument('--script', metavar='KW', help='按脚本名/用法检索')
    ap.add_argument('--max', type=int, default=20, dest='max_hits')
    a = ap.parse_args()
    if a.anchor:
        return search_anchor(a.anchor)
    if a.chapter:
        return search_chapter(a.chapter, a.max_hits)
    if a.script:
        return search_script(a.script)
    if not a.keyword:
        ap.print_help()
        return 2
    return search_full(a.keyword, a.max_hits)


if __name__ == '__main__':
    sys.exit(main())
