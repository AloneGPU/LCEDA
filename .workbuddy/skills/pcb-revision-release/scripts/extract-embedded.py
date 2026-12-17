#!/usr/bin/env python3
"""按原文附录 E 的提取规则，从 source-full.md 恢复内嵌脚本并校验 SHA-256。

用法：
  python scripts/extract-embedded.py --verify-only
  python scripts/extract-embedded.py --output-dir ./extracted-tools
  python scripts/extract-embedded.py --output-dir ./extracted-tools --with-samples
  python scripts/extract-embedded.py --output-dir ./extracted-tools --only cli_connect.py

规则（原文附录 E）：
  1. 仅提取所选 EDA 需要的脚本；AD 两段必须同放 <root>/scripts/。
  2. 按 BEGIN/END EMBEDDED SCRIPT 标记定位，取二者之间唯一代码块原始正文，
     排除标记与代码围栏；不从排版网页复制，不执行 Markdown，不用 shell 插值。
  3. 统一 LF 换行，保留末尾换行。Python/Pascal 用 UTF-8 无 BOM；
     PowerShell 用 UTF-8 带 BOM（兼容 Windows PowerShell 5.1）。
  4. 保存后算 SHA-256，与标记及附录 D「脚本身份」表核对；
     不相同先核提取、换行和编码，不得沿用旧实测结论。
  5. 仅写入尚不存在的文件；不覆盖不明已有文件。

本工具只做「文本提取 + 哈希校验」，不安装软件、不启动 EDA、不改用户工程。
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FULL = ROOT / 'references' / 'source-full.md'
MANIFEST = ROOT / 'scripts' / 'manifest.json'
BEGIN = re.compile(r'^<!-- BEGIN EMBEDDED SCRIPT: (\S+) encoding=(\S+) sha256=([0-9a-f]{64}) -->$')
END = re.compile(r'^<!-- END EMBEDDED SCRIPT: (\S+) -->$')


def parse_embedded():
    lines = FULL.read_text(encoding='utf-8').split('\n')
    out = []
    i = 0
    while i < len(lines):
        m = BEGIN.match(lines[i])
        if not m:
            i += 1
            continue
        rel, enc, sha = m.groups()
        j = i + 1
        while j < len(lines) and not END.match(lines[j]):
            j += 1
        if j >= len(lines) or END.match(lines[j]).group(1) != rel:
            raise RuntimeError(f'END 标记缺失或不匹配: {rel}')
        block = lines[i + 1:j]
        fences = [k for k, l in enumerate(block) if l.startswith('```')]
        if len(fences) != 2:
            raise RuntimeError(f'代码块围栏异常: {rel}')
        code = '\n'.join(block[fences[0] + 1:fences[1]])
        if not code.endswith('\n'):
            code += '\n'
        out.append({'rel': rel, 'encoding': enc, 'sha256': sha,
                    'data': code.encode('utf-8-sig' if enc == 'utf-8-sig' else 'utf-8'),
                    'start': i + 1, 'end': j + 1})
        i = j + 1
    return out


def parse_samples():
    doc = json.loads(MANIFEST.read_text(encoding='utf-8'))
    lines = FULL.read_text(encoding='utf-8').split('\n')
    out = []
    for s in doc['scripts']:
        if s['kind'] != 'sample':
            continue
        a, b = (int(x) for x in s['source_lines'].split('-'))
        block = lines[a - 1:b]
        fences = [k for k, l in enumerate(block) if l.startswith('```')]
        if len(fences) != 2:
            raise RuntimeError(f'样例围栏异常: {s["path"]}')
        code = '\n'.join(block[fences[0] + 1:fences[1]])
        if not code.endswith('\n'):
            code += '\n'
        out.append({'rel': Path(s['path']).name, 'encoding': 'utf-8',
                    'sha256': hashlib.sha256(code.encode('utf-8')).hexdigest(),
                    'data': code.encode('utf-8'), 'start': a, 'end': b,
                    'sample': True})
    return out


def main():
    ap = argparse.ArgumentParser(description='按附录 E 提取内嵌脚本')
    ap.add_argument('--output-dir', default='./extracted-tools')
    ap.add_argument('--verify-only', action='store_true')
    ap.add_argument('--with-samples', action='store_true')
    ap.add_argument('--only', help='只处理该文件名')
    a = ap.parse_args()

    items = parse_embedded() + (parse_samples() if a.with_samples else [])
    if a.only:
        items = [x for x in items if Path(x['rel']).name == a.only]
    if not items:
        print('没有匹配的脚本', file=sys.stderr)
        return 1

    failures = []
    for it in items:
        got = hashlib.sha256(it['data']).hexdigest()
        ok = got == it['sha256']
        print(f"{it['rel']:34s} enc={it['encoding']:11s} bytes={len(it['data']):6d}"
              f" lines={it['start']}-{it['end']} sha={got[:16]} "
              f"{'OK' if ok else 'MISMATCH'}")
        if not ok:
            failures.append(it['rel'])
        if a.verify_only:
            continue
        dest = Path(a.output_dir) / 'scripts' / Path(it['rel']).name
        if dest.exists():
            print(f'  跳过：目标已存在 {dest}')
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        with open(dest, 'wb') as f:
            f.write(it['data'])
        print(f'  已写入 {dest}')
    if failures:
        print('哈希不一致：' + ', '.join(failures), file=sys.stderr)
        return 1
    print(f'完成：{len(items)} 段，全部与原文声明哈希一致' if not a.verify_only
          else f'校验完成：{len(items)} 段，全部一致')
    return 0


if __name__ == '__main__':
    sys.exit(main())
