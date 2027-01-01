"""R21 T2j - J02: Replay & diagnose all 13 lost recommendations, 4 gained hits, and full 261-task buckets.

auditOrigin and actual are used ONLY for post-hoc scoring/diagnosis, never as model/allocator inputs.
"""
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
import numpy as np
from scipy.optimize import linear_sum_assignment

from r21j_runtime import load_frozen_pipeline
run, h, b = load_frozen_pipeline()

root = Path('.cache')
out_dir = root / 'r21j'
out_dir.mkdir(parents=True, exist_ok=True)

INCOMPAT = {
    ('ground', 'supply'), ('supply', 'ground'),
    ('dp', 'dm'), ('dm', 'dp'),
    ('SCL', 'SDA'), ('SDA', 'SCL'),
}
LINK_SAME = {'SCL', 'SDA', 'SWCLK', 'SWDIO', 'MISO', 'MOSI', 'SCK', 'dp', 'dm', 'ground'}


def load_json(p: Path):
    return json.loads(p.read_bytes())


def load_jsonl(p: Path):
    return [json.loads(l) for l in p.read_bytes().splitlines() if l.strip()]


def board_key(t):
    return t['board'], t.get('pcb'), t['target'], tuple(t['origin'])


def net_sig(n):
    return tuple(sorted((e['part'], e['pin']) for e in n['endpoints']))


def get_logits_for_board(i: int, items: list[dict]):
    h.prepare(items)
    known = {tuple(map(tuple, s)) for s in load_json(root / 'r21-family1/signatures.json')}
    for t in items:
        t['novel'] = t['signature'] not in known

    def _logits(file_path: Path, fn, ts=items):
        return run.logits(load_json(file_path), ts, fn)

    z = (
        _logits(root / 'r21-transfer1/compact-members.json', b.x.compact)
        + _logits(root / 'r21-transfer1/context-members.json', b.v.contextual)
    ) / 2
    a, w = load_json(b.fit / 'selection.json')['selected']['weights']
    z = (1 - a) * z + a * _logits(b.fit / 'intent-models.json', run.features)
    z = (1 - w) * z + w * run.joint(items, z)

    use = lambda t: h.numeric(t) and len(t['numbers']) >= 8
    nums = [t for t in items if use(t)]
    if nums:
        assert load_json(b.hfit / 'selection.json')['chosen']['joint'] == 0
        hs = _logits(b.hfit / 'numeric.json', h.features, nums)
    else:
        hs = np.array([])

    rows = []
    start = pos = 0
    for t in items:
        n = len(t['numbers'])
        if use(t):
            z[start:start + n] = hs[pos:pos + n]
            pos += n
        peers = {run.classify(p) for p in t['peers']} - {'other', 'num', 'gpio'}
        peer_role = next(iter(peers)) if len(peers) == 1 else None
        rows.append({
            'board': t['board'],
            'pcb': t['pcb'],
            'target': t['target'],
            'scope': board_key(t)[:3],
            'pins': list(t['numbers']),
            'pinNames': [p['name'] for p in t['candidates']],
            'roles': [run.classify(p) for p in t['candidates']],
            'peer': peer_role,
            'peerNames': [p['name'] for p in t['peers']],
            'scores': [float(v) for v in z[start:start + n]],
            'blocked': [bool(p['veto']) for p in t['candidates']],
            'truth': [t['numbers'][j] for j in t['truth']],
            'origin': list(t['origin']),
            'novel': bool(t['novel']),
            'numeric': bool(h.numeric(t)),
        })
        start += n
    assert start == len(z)
    return rows, z


def replay_scope(indices: list[int], all_rows: list[dict], review_records: list[dict]):
    slots = sorted({n for i in indices for n in all_rows[i]['pins']})
    pos = {n: j for j, n in enumerate(slots)}
    k = len(slots)
    m = len(indices)
    cost = np.full((m, k + m), np.inf)
    row_meta = []

    for j, i in enumerate(indices):
        r = all_rows[i]
        cost[j, k + j] = 0.0
        compat_blocked = []
        valid_raw = []
        for idx_p, (n, s, role, blocked) in enumerate(zip(r['pins'], r['scores'], r['roles'], r['blocked'])):
            peer = r['peer']
            if blocked or not np.isfinite(s):
                continue
            if (peer, role) in INCOMPAT:
                compat_blocked.append({'pin': n, 'name': r['pinNames'][idx_p], 'role': role, 'peer': peer, 'score': round(s, 4)})
                continue
            link = (peer, role) in {('TX', 'RX'), ('RX', 'TX')} or (peer == role and role in LINK_SAME)
            valid_raw.append((pos[n], n, s, s + int(link), role, int(link)))
        vals = sorted((v[3] for v in valid_raw), reverse=True)
        cutoff = vals[3] if len(vals) > 3 else None
        kept = []
        dropped_top3 = []
        for col, n, raw_s, adj_s, role, link in valid_raw:
            if cutoff is not None and adj_s <= cutoff + 1e-8:
                dropped_top3.append({'pin': n, 'rawScore': round(raw_s, 4), 'adjScore': round(adj_s, 4), 'role': role, 'link': link})
                continue
            cost[j, col] = -(1.0 + np.exp(max(-30.0, adj_s - vals[0])))
            kept.append({'pin': n, 'col': col, 'rawScore': round(raw_s, 4), 'adjScore': round(adj_s, 4), 'cost': round(float(cost[j, col]), 6), 'role': role, 'link': link})
        row_meta.append({
            'rowIdx': i,
            'compatBlocked': compat_blocked,
            'cutoffVal': round(cutoff, 4) if cutoff is not None else None,
            'topVal': round(vals[0], 4) if vals else None,
            'kept': sorted(kept, key=lambda x: x['cost']),
            'droppedTop3': sorted(dropped_top3, key=lambda x: -x['adjScore']),
        })

    a, col_sel = linear_sum_assignment(cost)
    best_total = float(cost[a, col_sel].sum())
    per_row = {}
    for j, col in zip(a, col_sel):
        i = indices[j]
        r = all_rows[i]
        rec = review_records[i]
        assigned = slots[col] if col < k else None
        alt_total = None
        alt_delta = None
        alt_pin = None
        if col < k:
            saved = cost[j, col]
            cost[j, col] = np.inf
            aa, bb = linear_sum_assignment(cost)
            alt_total = float(cost[aa, bb].sum())
            alt_delta = alt_total - best_total
            alt_c = int(bb[list(aa).index(j)])
            alt_pin = slots[alt_c] if alt_c < k else None
            cost[j, col] = saved
        # Also compute best pin ignoring assignment competition (post-filter top-1)
        kept = row_meta[j]['kept']
        solo_best = kept[0]['pin'] if kept else None
        solo_tied_top = len([x for x in kept if abs(x['adjScore'] - kept[0]['adjScore']) <= 1e-8]) > 1 if kept else False
        # Find who took the actual truth pin(s) if reassigned/abstained
        taken_by = {}
        for tpin in r['truth']:
            tcol = pos.get(tpin)
            if tcol is not None:
                owners = [all_rows[indices[jj]] for jj, cc in zip(a, col_sel) if cc == tcol]
                if owners:
                    taken_by[tpin] = [{'origin': o['origin'], 'peer': o['peer'], 'peerNames': o['peerNames'], 'truth': o['truth']} for o in owners]
        # Verify exact replay against frozen review.json
        assert (assigned if (col < k and alt_delta is not None and alt_delta > 1e-7) else None) == rec['proposed'], (
            f"Replay mismatch at {r['scope']} {r['origin']}"
        )
        per_row[i] = {
            'scopeSize': m,
            'rawBaseline': rec['mlp']['choice'][0] if rec['mlp']['covered'] else None,
            'rawTop3': rec['mlp']['choice'],
            'rawCovered': bool(rec['mlp']['covered']),
            'rawHit': bool(rec['mlp']['hit']),
            'soloBestPostFilter': solo_best,
            'soloTiedTop': solo_tied_top,
            'lsaAssigned': assigned,
            'finalProposed': rec['proposed'],
            'altPin': alt_pin,
            'altDelta': round(alt_delta, 6) if alt_delta is not None else None,
            'bestTotal': round(best_total, 6),
            'takenBy': taken_by,
            'meta': row_meta[j],
            'peer': r['peer'],
            'peerNames': r['peerNames'],
            'actualTruth': r['truth'],
            'origin': r['origin'],
            'novel': r['novel'],
            'numeric': r['numeric'],
        }
    return per_row


def classify_loss_reason(diag: dict) -> tuple[str, bool, str]:
    base = diag['rawBaseline']
    actual_set = set(diag['actualTruth'])
    kept_pins = {x['pin'] for x in diag['meta']['kept']}
    dropped_pins = {x['pin'] for x in diag['meta']['droppedTop3']}
    compat_pins = {x['pin'] for x in diag['meta']['compatBlocked']}

    if base not in actual_set:
        return 'not_lost', False, ''
    if base in compat_pins:
        return 'compat_filter_vetoed_truth', False, '电气极性/角色兼容过滤否决了原真值脚（需核查器件与对端角色定义）'
    if base in dropped_pins:
        return 'top3_cutoff_boundary_tie', True, '原真值在进入前三截断边界（vals[3]+1e-8）时因并列被整体裁掉，属截断规则误伤'
    if base not in kept_pins:
        return 'missing_after_filter', False, '原真值经拦截或非有限分值后缺失'
    if diag['lsaAssigned'] is None:
        return 'lsa_unassigned_due_to_competition', True, '同范围竞争下 LSA 未分配给本任务（多为 fill bonus=-1 挤占或等价解）'
    if diag['lsaAssigned'] == base and diag['finalProposed'] is None:
        return 'tie_unique_check_abstained', True, f"LSA 选出了真值 {base}，但次优解 delta={diag['altDelta']} <= 1e-7（等价最优解）触发拒答；若用校准置信度/整组约束有望打破平局"
    if diag['finalProposed'] is not None and diag['finalProposed'] not in actual_set:
        who = diag['takenBy'].get(base, [])
        if who:
            return 'reassigned_truth_taken_by_peer_task', True, f"真值脚 {base} 被同器件另一任务 {who[0]['origin']} (peer={who[0]['peerNames']}) 抢占，本任务被迫改派至 {diag['finalProposed']}（典型 1+exp 填满奖励误伤）"
        return 'reassigned_other_pin', True, f"LSA 为提高总填满奖励改派至 {diag['finalProposed']}（原真值 {base} 未被抢占或等价）"
    if diag['lsaAssigned'] != base and diag['finalProposed'] is None:
        who = diag['takenBy'].get(base, [])
        if who:
            return 'abstained_after_truth_taken_and_tie', True, f"真值脚 {base} 被同器件任务 {who[0]['origin']} 抢占后，本任务替代方案 {diag['lsaAssigned']} 出现等价最优解 (delta={diag['altDelta']}) 而拒答"
        return 'abstained_after_reassignment_tie', True, f"LSA 改派至 {diag['lsaAssigned']} 且次优解等价 (delta={diag['altDelta']})，最终拒答"
    return 'other', False, '其他未分类原因'


def main():
    seen = {
        net_sig(n)
        for p in [root / 'r21-unit1/train.jsonl', root / 'r21-unit1/val.jsonl']
        for n in load_jsonl(p)
    }
    lost_expected = list(csv.DictReader((root / 'r21i/lost-13.csv').read_text('utf-8-sig').splitlines()))
    lost_keys = {(int(r['index']), r['pcb'], r['target'], r['auditOrigin']) for r in lost_expected}

    all_diags = []
    lost_diags = []
    gained_diags = []
    buckets = Counter()
    loss_reasons = Counter()

    for i in [*range(1, 29), 423, *range(29, 38)]:
        p = root / f'r21-blind{i}'
        if not (p / 'blind.jsonl').exists():
            continue
        nets = load_jsonl(p / 'blind.jsonl')
        excluded = {(n.get('pcbId'), tuple(e['id'] for e in n['endpoints'])) for n in nets if net_sig(n) in seen}
        seen.update(map(net_sig, nets))
        if i not in [21, 24, 25, *range(29, 38)]:
            continue
        b.v.src = root / f'r21-blind{i}'
        b.g.store = root / f'r21-guard2{i}'
        items_ds, _ = b.g.dataset('blind')
        items_ds = [t for t in items_ds if t.get('pcb') and (t['pcb'], tuple(t['origin'])) not in excluded]
        if not items_ds:
            continue

        # Order filtered tasks exactly as review.json
        rep = load_json(root / f'r21-ires{i}/review.json')
        task_map = {board_key(t): t for t in items_ds}
        assert set(task_map.keys()) == {board_key(r) for r in rep['records']}, f'Mismatch at board {i}'
        ordered_items = [task_map[board_key(r)] for r in rep['records']]
        rows, _ = get_logits_for_board(i, ordered_items)

        by_scope = defaultdict(list)
        for idx_r, r in enumerate(rows):
            by_scope[r['scope']].append(idx_r)

        for scope, idxs in by_scope.items():
            res = replay_scope(idxs, rows, rep['records'])
            for idx_r, d in res.items():
                r = rows[idx_r]
                entry = {
                    'index': i,
                    'split': 'regression' if i < 29 else 'blind',
                    'pcb': r['pcb'],
                    'target': r['target'],
                    **d,
                }
                # Bucket classification across all 261 tasks (no truth leakage in assignment)
                if len(d['meta']['kept']) == 0:
                    buckets['insufficient_evidence_no_kept_candidate'] += 1
                elif d['finalProposed'] is not None:
                    buckets['unique_pin_assigned'] += 1
                elif d['lsaAssigned'] is not None and (d['altDelta'] is None or d['altDelta'] <= 1e-7):
                    buckets['conflicting_or_tied_abstain'] += 1
                else:
                    buckets['conflicting_unassigned_abstain'] += 1

                # Raw conflict bucket
                origin_str = ','.join(r['origin'])
                all_diags.append(entry)
                if (i, r['pcb'], r['target'], origin_str) in lost_keys:
                    reason, recoverable, detail = classify_loss_reason(entry)
                    entry['lossReason'] = reason
                    entry['recoverable'] = recoverable
                    entry['detail'] = detail
                    lost_diags.append(entry)
                    loss_reasons[reason] += 1
                elif not d['rawHit'] and d['finalProposed'] in set(d['actualTruth']):
                    entry['gainType'] = (
                        'gained_via_compat_or_link_bonus' if d['rawBaseline'] != d['finalProposed'] else 'gained_from_raw_abstain'
                    )
                    gained_diags.append(entry)

    assert len(all_diags) == 261, f'Expected 261, got {len(all_diags)}'
    assert len(lost_diags) == 13, f'Expected 13 lost, got {len(lost_diags)}'
    assert len(gained_diags) == 4, f'Expected 4 gained, got {len(gained_diags)}'

    summary = {
        'totalTasks': len(all_diags),
        'buckets': dict(buckets),
        'lostCount': len(lost_diags),
        'lostReasons': dict(loss_reasons),
        'gainedCount': len(gained_diags),
        'lost': lost_diags,
        'gained': gained_diags,
    }
    (out_dir / 'j02-lost13-diagnosis.json').write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding='utf8'
    )

    lines = [
        '# R21 T2j · J02 丢失 13 条建议与新增 4 条命中逐例回放报告',
        '',
        f'- **总任务数**：{len(all_diags)}（回归 113 + 盲测 148）',
        f'- **261 条分桶**：',
    ]
    for k, v in buckets.items():
        lines.append(f'  - `{k}`: **{v}**')
    lines += [
        '',
        '## 一、13 条丢失建议根因统计',
        '',
    ]
    for k, v in loss_reasons.items():
        lines.append(f'- `{k}`: **{v}**')
    lines += [
        '',
        '## 二、13 条丢失建议逐条明细',
        '',
        '| # | 工程 | 器件 | 审计源 | 对端 | 原首选(命中) | 改后 | 候选/截断 | LSA/次优差 Δ | 根因分类 | 可否恢复 | 说明 |',
        '|---:|---:|---|---|---|---|---|---|---:|---|---|---|',
    ]
    for idx_l, d in enumerate(sorted(lost_diags, key=lambda x: (x['index'], x['target'], ','.join(x['origin']))), 1):
        base = d['rawBaseline']
        kept_str = ','.join(f"{x['pin']}(c={x['cost']:.2f})" for x in d['meta']['kept'][:4])
        drop_str = f"drop={len(d['meta']['droppedTop3'])}"
        lines.append(
            f"| {idx_l} | {d['index']} | {d['target']} | `{','.join(d['origin'])}` | `{','.join(d['peerNames'])}` ({d['peer'] or '-'}) "
            f"| `{base}` | `{d['finalProposed'] or '拒答'}` | {kept_str}; {drop_str} "
            f"| `{d['lsaAssigned']}` / Δ={d['altDelta']} | `{d['lossReason']}` | {'是' if d['recoverable'] else '否'} | {d['detail']} |"
        )
    lines += [
        '',
        '## 三、4 条新增命中逐条明细',
        '',
        '| # | 工程 | 器件 | 审计源 | 对端 | 原首选(原Top3) | 改后命中 | 类型 | 说明 |',
        '|---:|---:|---|---|---|---|---|---|---|',
    ]
    for idx_g, d in enumerate(sorted(gained_diags, key=lambda x: (x['index'], x['target'])), 1):
        lines.append(
            f"| {idx_g} | {d['index']} | {d['target']} | `{','.join(d['origin'])}` | `{','.join(d['peerNames'])}` ({d['peer'] or '-'}) "
            f"| `{d['rawBaseline'] or '拒答'}` ({d['rawTop3']}) | `{d['finalProposed']}` | `{d['gainType']}` "
            f"| 同范围唯一无冲突分配 + Δ={d['altDelta']} |"
        )
    (out_dir / 'j02-lost13-report.md').write_text('\n'.join(lines) + '\n', encoding='utf8')
    print('J02 DONE | total:', len(all_diags), '| buckets:', dict(buckets))
    print('LOST REASONS:', dict(loss_reasons))
    print('GAINED:', len(gained_diags))


if __name__ == '__main__':
    main()
