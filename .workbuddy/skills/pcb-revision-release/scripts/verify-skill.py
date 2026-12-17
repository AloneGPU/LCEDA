#!/usr/bin/env python3
"""pcb-revision-release 整包完整性自检。

用法：
  python scripts/verify-skill.py              # 静态校验（默认）
  python scripts/verify-skill.py --run-samples  # 追加 3 个不依赖第三方库的样例自测

校验：frontmatter、原文全文字节/行/编码/换行、标题与锚点计数、章节索引、
脚本清单与 SHA-256（含与原文附录 D「脚本身份」表逐条比对）、资源齐备。
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FULL = ROOT / 'references' / 'source-full.md'
MANIFEST = ROOT / 'scripts' / 'manifest.json'
EXPECTED_BYTES = 388819
EXPECTED_LINES = 3203
EXPECTED_HEADINGS = 120
EXPECTED_ANCHORS = 37
REQUIRED = [
    'SKILL.md',
    'references/source-full.md',
    'references/chapter-index.md',
    'references/execution-contracts.md',
    'references/acceptance-samples.md',
    'references/platform-notes.md',
    'scripts/manifest.json',
    'scripts/lookup.py',
    'scripts/verify-skill.py',
    'scripts/extract-embedded.py',
]

errors = []
notes = []


def check(cond, msg):
    if cond:
        notes.append('OK   ' + msg)
    else:
        errors.append('FAIL ' + msg)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--run-samples', action='store_true')
    a = ap.parse_args()

    for rel in REQUIRED:
        check((ROOT / rel).is_file(), f'资源存在 {rel}')

    skill = (ROOT / 'SKILL.md').read_text(encoding='utf-8')
    lines = skill.split('\n')
    check(lines[0] == '---', 'SKILL.md frontmatter 起始分隔符独立成行')
    check('---' in lines[1:], 'SKILL.md frontmatter 结束分隔符')
    check(any(l.startswith('name: ') for l in lines[:12]), 'frontmatter 有 name')
    check(any(l.startswith('description:') for l in lines[:12]), 'frontmatter 有 description')

    raw = FULL.read_bytes()
    check(len(raw) == EXPECTED_BYTES, f'原文全文 {len(raw)} B = {EXPECTED_BYTES} B')
    check(raw.count(b'\n') == EXPECTED_LINES, f'原文 {raw.count(b"\n")} 行 = {EXPECTED_LINES} 行')
    check(b'\r' not in raw, '原文统一 LF（无 CR）')
    check(not raw.startswith(b'\xef\xbb\xbf'), '原文 UTF-8 无 BOM')
    text = raw.decode('utf-8')
    ls = text.split('\n')

    fence = False
    heads = 0
    for l in ls:
        if l.startswith('```'):
            fence = not fence
            continue
        if not fence and re.match(r'^#{1,6}\s+', l):
            heads += 1
    check(heads == EXPECTED_HEADINGS, f'围栏外标题 {heads} = {EXPECTED_HEADINGS}')
    anchors = re.findall(r'^<a id="([^"]+)"', text, re.M)
    check(len(anchors) == EXPECTED_ANCHORS, f'锚点 {len(anchors)} = {EXPECTED_ANCHORS}')
    begin = re.findall(r'^<!-- BEGIN EMBEDDED SCRIPT: (\S+) encoding=(\S+) sha256=([0-9a-f]{64}) -->', text, re.M)
    check(len(begin) == 5, f'附录 E 内嵌脚本标记 {len(begin)} = 5')
    declared = {Path(r).name: (e, s) for r, e, s in begin}
    identity = re.findall(r'^\| `scripts/([^`]+)`\s+\| `([0-9a-f]{64})` \|', text, re.M)
    check(len(identity) == 5, f'附录 D 脚本身份表 {len(identity)} 行 = 5')
    identity_map = {Path(n).name: h for n, h in identity}

    idx = (ROOT / 'references' / 'chapter-index.md').read_text(encoding='utf-8')
    check(len([l for l in idx.split('\n') if l.startswith('| H')]) == EXPECTED_HEADINGS,
          f'chapter-index.md 收录 {EXPECTED_HEADINGS} 个标题')

    doc = json.loads(MANIFEST.read_text(encoding='utf-8'))
    check(doc['skill'] == 'pcb-revision-release', 'manifest skill 名一致')
    check(doc['source_bytes'] == EXPECTED_BYTES and doc['source_lines'] == EXPECTED_LINES,
          'manifest 记录的原文体积一致')
    check(doc['headings_outside_fences'] == EXPECTED_HEADINGS and doc['anchors'] == EXPECTED_ANCHORS,
          'manifest 记录的标题/锚点数一致')

    for s in doc['scripts']:
        p = ROOT / s['path']
        if not p.is_file():
            errors.append('FAIL 脚本缺失 ' + s['path'])
            continue
        b = p.read_bytes()
        got = hashlib.sha256(b).hexdigest()
        check(got == s['sha256'], f"脚本哈希 {s['path']} ({got[:12]})")
        check(len(b) == s['bytes'], f"脚本字节数 {s['path']}")
        if s['kind'] == 'embedded':
            name = Path(s['path']).name
            check(name in declared and declared[name][0] == s['encoding'],
                  f'编码与附录 E 标记一致 {name}')
            check(s.get('declared_sha256') == declared.get(name, ('', ''))[1],
                  f'声明哈希与标记一致 {name}')
            check(identity_map.get(name) == s['sha256'],
                  f'附录 D 身份表一致 {name}')
            check(s.get('hash_matches_original') is True,
                  f'原文哈希一致标记 {name}')
            if s['encoding'] == 'utf-8-sig':
                check(b.startswith(b'\xef\xbb\xbf'), f'PowerShell 保留 BOM {name}')
            else:
                check(not b.startswith(b'\xef\xbb\xbf'), f'无 BOM {name}')
            check(b'\r' not in b, f'LF 换行 {name}')
            check(b.endswith(b'\n'), f'末尾换行 {name}')

    if a.run_samples:
        cases = [
            ('check_allegro_constraints.py', [], '预期约束缺失'),
            ('check_adc_upgrade.py', [], '冲突待决'),
            ('check_hdi_stack.py', ['--self-test'], '符合预期'),
        ]
        for name, args, expect in cases:
            r = subprocess.run([sys.executable, str(ROOT / 'scripts' / name)] + args,
                               capture_output=True, text=True, timeout=60)
            check(r.returncode == 0 and expect in (r.stdout + r.stderr),
                  f'样例自测 {name}（期望含「{expect}」）')

    for n in notes:
        print(n)
    for e in errors:
        print(e, file=sys.stderr)
    print(f'\n结果：{len(notes)} 项通过 / {len(errors)} 项失败')
    if not a.run_samples:
        print('（静态校验；加 --run-samples 可追加 3 个无第三方依赖的样例自测）')
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
