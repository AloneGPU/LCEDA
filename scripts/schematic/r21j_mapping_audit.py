"""R21 T2j - J05: Audit .cache/r21i-mapping400.json (#22/#23/#26/#27/#28) & zero-task boards (#30/#31/#33/#34/#37).

Strict policy: NEVER stitch mismatched commits or files. Inspect local git caches read-only.
Also protects #23's 6 already-recovered nets in any future mapping derivative.
"""
from collections import Counter
import json
from pathlib import Path
import subprocess

root = Path('.cache')
out_dir = root / 'r21j'
out_dir.mkdir(parents=True, exist_ok=True)


def load_json(p: Path):
    return json.loads(p.read_bytes())


def load_jsonl(p: Path):
    return [json.loads(l) for l in p.read_bytes().splitlines() if l.strip()]


def inspect_git_repo_epros(git_dir: Path, commit: str):
    if not git_dir.exists():
        return {'exists': False, 'files': []}
    try:
        out = subprocess.check_output(
            ['git', f'--git-dir={git_dir}', 'ls-tree', '-rz', '--name-only', commit],
            stderr=subprocess.DEVNULL,
        ).decode('utf8', errors='replace')
        files = [p for p in out.split('\0') if p.endswith(('.epro', '.epro2', '.esch', '.epcb'))]
        return {'exists': True, 'commit': commit, 'files': files}
    except Exception as e:
        return {'exists': True, 'error': str(e), 'files': []}


def analyze_review_json(board_id: int):
    d = root / f'r21-blind{board_id}'
    rep_path = d / 'review.json'
    if not rep_path.exists():
        return None
    rep = load_json(rep_path)
    out = {
        'pages': rep.get('pages'),
        'summary': rep.get('summary'),
        'issuesCount': len(rep.get('issues', [])),
        'issueKinds': dict(Counter(x.get('kind') or x.get('type') or 'unknown' for x in rep.get('issues', []))),
        'sampleIssues': rep.get('issues', [])[:10],
    }
    return out


def analyze_qualify_log(board_id: int):
    p = root / f'r21-blind{board_id}-qualify-networks.log'
    return p.read_text('utf8', errors='replace').strip() if p.exists() else None


def analyze_extract_log(board_id: int):
    p = root / f'r21-blind{board_id}-extract-real-pages.log'
    return p.read_text('utf8', errors='replace').strip() if p.exists() else None


def analyze_pin_state_breakdown(board_id: int):
    d = root / f'r21-blind{board_id}'
    epro_files = list(d.glob('epro*.json'))
    if not epro_files:
        return None
    doc = load_json(epro_files[0])
    pins = doc.get('pins', [])
    states = Counter(p.get('state', 'unknown') for p in pins)
    unresolved_reasons = Counter()
    for p in pins:
        if p.get('state') != 'match':
            unresolved_reasons[p.get('reason') or p.get('state') or 'unknown'] += 1
    issues = doc.get('issues', [])
    issue_kinds = Counter(x.get('type') or x.get('kind') or x.get('code') or str(list(x.keys())[:2]) for x in issues)
    return {
        'boardId': doc.get('pages', [{}])[0].get('source', {}).get('boardId'),
        'pageCount': len(doc.get('pages', [])),
        'totalPins': len(pins),
        'pinStates': dict(states),
        'unresolvedReasons': dict(unresolved_reasons),
        'issueCount': len(issues),
        'issueKinds': dict(issue_kinds),
        'sampleIssues': issues[:8],
    }


def analyze_qualified_rejections(board_id: int):
    d = root / f'r21-blind{board_id}'
    for name in ('verified.json', 'blind.json', 'review.json'):
        p = d / name
        if p.exists():
            data = load_json(p)
            if isinstance(data, dict) and ('rejected' in data or 'excluded' in data or 'reasons' in data):
                return {k: v for k, v in data.items() if k in ('rejected', 'excluded', 'reasons', 'counts', 'summary')}
    return None


def main():
    mapping400 = load_json(root / 'r21i-mapping400.json')
    report = {
        'mapping400': {},
        'gitChecks': {},
        'zeroTaskBoards': {},
        'protected23Nets': [],
    }

    # Check #23 protected 6 nets
    nets_423 = load_jsonl(root / 'r21-blind423/blind.jsonl')
    report['protected23Nets'] = [
        {'net': n.get('netName') or n.get('net'), 'endpoints': sorted(e['id'] for e in n['endpoints'])}
        for n in nets_423
    ]
    assert len(report['protected23Nets']) == 6, f"Expected 6 protected nets in 423, got {len(report['protected23Nets'])}"

    # Analyze #22 (422), #23 (423), #27 (427)
    for orig, derived in [(22, 422), (23, 423), (27, 427)]:
        m_info = mapping400.get(str(orig), {})
        orig_log = analyze_extract_log(orig)
        der_extract = analyze_extract_log(derived)
        der_qual = analyze_qualify_log(derived)
        pin_info = analyze_pin_state_breakdown(derived)
        rej_info = analyze_qualified_rejections(derived)
        report['mapping400'][str(orig)] = {
            'derivedRun': derived,
            'status': m_info.get('status'),
            'aliasesCount': len(m_info.get('aliases', [])),
            'graphicsFiltered': m_info.get('graphics', {}),
            'origExtractLog': orig_log,
            'derivedExtractLog': der_extract,
            'derivedQualifyLog': der_qual,
            'pinBreakdown': pin_info,
            'rejections': rej_info,
        }

    # Check #26 (BTRemote) & #28 (SXM2) same-commit git caches
    for idx, git_name in [(26, 'r21h-dorisoy.git'), (28, 'r21h-3890p.git')]:
        meta = load_json(root / f'r21-blind{idx}-input/manifest.jsonl')
        ginfo = inspect_git_repo_epros(root / git_name, meta['commit'])
        report['gitChecks'][str(idx)] = {
            'repo': meta['projectName'],
            'commit': meta['commit'],
            'original': meta['original'],
            'mappingStatus': mapping400.get(str(idx), {}).get('status'),
            'gitFilesSameCommit': ginfo,
            'verdict': 'no_same_commit_paired_archive_do_not_stitch',
        }

    # Analyze zero-task boards: 30, 31, 33, 34, 37
    for idx in (30, 31, 33, 34, 37):
        meta = load_json(root / f'r21-blind{idx}-input/manifest.jsonl')
        ext_log = analyze_extract_log(idx)
        qual_log = analyze_qualify_log(idx)
        task_log_p = root / f'r21-blind{idx}-build-pin-tasks.log'
        task_log = task_log_p.read_text('utf8', errors='replace').strip() if task_log_p.exists() else None
        pin_info = analyze_pin_state_breakdown(idx)
        # Count post-guard eligible tasks if tasks exist
        tasks_p = root / f'r21-blind{idx}/tasks-blind.jsonl'
        guard_p = root / f'r21-guard2{idx}/blind.jsonl'
        raw_tasks = len(load_jsonl(tasks_p)) if tasks_p.exists() else 0
        guard_note = None
        if tasks_p.exists() and guard_p.exists():
            ts = load_jsonl(tasks_p)
            gs = load_jsonl(guard_p)
            kept = sum(
                1 for t, g in zip(ts, gs)
                if len(set(t['numbers']) - set(g.get('componentReasons', []))) > len(t['truth'])
            )
            guard_note = {'rawTasks': raw_tasks, 'afterGuardNonTrivial': kept}
        report['zeroTaskBoards'][str(idx)] = {
            'repo': meta['projectName'],
            'commit': meta['commit'],
            'original': meta['original'],
            'extractLog': ext_log,
            'qualifyLog': qual_log,
            'taskLog': task_log,
            'guardCheck': guard_note,
            'pinBreakdown': pin_info,
        }

    (out_dir / 'j05-mapping-audit.json').write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding='utf8'
    )

    lines = [
        '# R21 T2j · J05 `r21i-mapping400.json` 与零有效任务工程逐项复核报告',
        '',
        '## 一、受保护样本：`#23 Four-MOS`（派生 `423`）已恢复的 6 个合格网络',
        '',
        '| # | 网络名 | 端点 |',
        '|---:|---|---|',
    ]
    for i_n, n in enumerate(report['protected23Nets'], 1):
        lines.append(f"| {i_n} | `{n['net']}` | `{', '.join(n['endpoints'])}` |")

    lines += ['', '## 二、`r21i-mapping400.json` 5 个归档逐项诊断', '']
    for k in ('22', '23', '27'):
        info = report['mapping400'][k]
        pb = info['pinBreakdown'] or {}
        lines += [
            f"### #{k}（派生 `{info['derivedRun']}`，状态：`{info['status']}`）",
            f"- 别名重构数：{info['aliasesCount']}；过滤纯图形空引用：{info['graphicsFiltered']}",
            f"- 提取日志：`{info['derivedExtractLog']}`",
            f"- 筛查日志：`{info['derivedQualifyLog']}`",
            f"- 引脚状态：{pb.get('pinStates')}；未匹配原因：{pb.get('unresolvedReasons')}；原理图问题：{pb.get('issueCount')}（{pb.get('issueKinds')}）",
            '',
        ]

    for k in ('26', '28'):
        info = report['gitChecks'][k]
        lines += [
            f"### #{k} `{info['repo']}`（状态：`{info['mappingStatus']}`）",
            f"- 同提交 `{info['commit'][:12]}` 全部工程文件：`{info['gitFilesSameCommit'].get('files')}`",
            f"- 裁决：**禁止跨版本拼接**（同提交无配对原理图+PCB 原件）",
            '',
        ]

    lines += ['## 三、`#30, #31, #33, #34, #37` 无有效任务原因清单', '', '| 编号 | 仓库 | 提取日志 | 筛查/任务日志 | 原理图解析问题 | 守卫后非平凡任务 |', '|---:|---|---|---|---|---|']
    for idx in ('30', '31', '33', '34', '37'):
        z = report['zeroTaskBoards'][idx]
        pb = z['pinBreakdown'] or {}
        gc = z['guardCheck'] or {}
        lines.append(
            f"| {idx} | `{z['repo']}` | `{z['extractLog']}` | `{z['qualifyLog']}` | {pb.get('issueCount', '-')} ({pb.get('issueKinds', {})}) | {gc} |"
        )

    (out_dir / 'j05-mapping-report.md').write_text('\n'.join(lines) + '\n', encoding='utf8')
    print('J05 DONE | protected23:', len(report['protected23Nets']))
    for k in ('22', '23', '27'):
        print(f"  #{k} ({report['mapping400'][k]['status']}):", report['mapping400'][k]['derivedQualifyLog'].splitlines()[0] if report['mapping400'][k]['derivedQualifyLog'] else None)
    for idx in ('30', '31', '33', '34', '37'):
        print(f"  #{idx} ({report['zeroTaskBoards'][idx]['repo']}):", (report['zeroTaskBoards'][idx]['qualifyLog'] or '').splitlines()[0], report['zeroTaskBoards'][idx]['guardCheck'])


if __name__ == '__main__':
    main()
