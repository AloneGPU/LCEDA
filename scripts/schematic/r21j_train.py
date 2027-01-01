"""R21 T2j - J07: Retrain T2j candidate strictly on training folds (r21-unit1/train.jsonl).

Compares rules, frozen T2h, T2i, and T2j (enhanced bus-domain/contract-role interaction + numeric
bank features + J04 training-CV-selected calibrated group-first allocator).
Physical directory separation:
  - Training metadata & models: .cache/r21j/train-data/ & .cache/r21j/j07-models/
  - Historical regression 1..37: NEVER mixed into training!
"""
from collections import Counter, defaultdict
import hashlib
import json
import re
from pathlib import Path
import numpy as np

from r21j_runtime import load_frozen_pipeline
from r21j_assign import allocate_grouped, check_allocation_invariants, contract_terminal_groups
from r21j_diagnose_lost import board_key, load_json, load_jsonl

run, h, b = load_frozen_pipeline()
root = Path('.cache')
out_dir = root / 'r21j'
train_data_dir = out_dir / 'train-data'
models_dir = out_dir / 'j07-models'
train_data_dir.mkdir(parents=True, exist_ok=True)
models_dir.mkdir(parents=True, exist_ok=True)

SEEDS = [42, 137]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def pin_category(t: dict) -> str:
    """Categorize task for J07 per-bucket OOF breakdown (uses truth ONLY for evaluation!)."""
    roles = {run.classify(t['candidates'][j]) for j in t['truth']}
    if roles & {'ground', 'supply'}:
        return 'power_ground'
    if roles & {'control', 'regulate'}:
        return 'control'
    return 'digital'


def j07_features(t: dict, p: dict):
    """T2j feature extractor: builds on T2h numeric/role features + pre-wiring electrical contract interactions.

    STRICTLY NO target net names, truth pin numbers, PCB copper, or project/designator IDs.
    """
    f = set(h.features(t, p))
    role = run.classify(p)
    qroles = Counter(map(run.classify, t['peers']))
    name_u = str(p.get('name', '')).strip().upper()

    # Exact bus-domain & contract role compatibility indicators (derived purely from symbol pin names!)
    if re.match(r'^GND$', name_u):
        f.add('contract=exact_gnd')
    if re.match(r'^VBUS$', name_u):
        f.add('contract=exact_vbus')
    if re.match(r'^(SCL|SDA|TX|RX|MOSI|MISO|SCK|SWCLK|SWDIO)', name_u):
        f.add('contract=serial_or_bus')

    # Directional / domain compatibility pairs with peer symbol roles
    for qrole, cnt in qroles.items():
        if (qrole, role) in {('TX', 'RX'), ('RX', 'TX')}:
            f.add('contract=uart_crossover_ok')
        elif qrole == role and role in {'SCL', 'SDA'}:
            f.add('contract=i2c_same_line_ok')
        elif (qrole, role) in {('SCL', 'SDA'), ('SDA', 'SCL')}:
            f.add('contract=i2c_cross_bad')
        elif qrole == role and role in {'dp', 'dm'}:
            f.add('contract=usb_diff_same_ok')
        elif (qrole, role) in {('dp', 'dm'), ('dm', 'dp')}:
            f.add('contract=usb_diff_cross_bad')
        elif qrole == role and role in {'SWCLK', 'SWDIO', 'MISO', 'MOSI', 'SCK'}:
            f.add('contract=sync_bus_same_ok')
        elif (qrole, role) in {('ground', 'supply'), ('supply', 'ground')}:
            f.add('contract=pwr_gnd_short_bad')
        elif qrole == 'ground' and role == 'ground':
            f.add('contract=return_match_ok')
        elif qrole == 'supply' and role == 'supply':
            f.add('contract=supply_match_ok')
        elif qrole == 'control' and role in {'control', 'gpio'}:
            f.add('contract=ctrl_to_ctrl_or_gpio')
        f.add(f'contract_peer_cnt={qrole}:{min(2, cnt)}>{role}')

    # Candidate count / arity bucket (symbol structure only)
    n_opt = len(t['numbers'])
    f.add('cand_bucket=' + ('small' if n_opt <= 4 else 'med' if n_opt <= 12 else 'large'))
    return tuple(sorted(f))


def build_train_groups():
    syms = defaultdict(list)
    for ep in root.glob('r21-unit1/epro*.json'):
        doc = load_json(ep)
        for pg in doc.get('pages', []):
            bid = pg.get('source', {}).get('boardId')
            pcb = pg.get('source', {}).get('pcb')
            for c in pg.get('components', []):
                syms[(bid, pcb, c['designator'])].append(c)
    groups = {}
    for scope, sl in syms.items():
        if len(sl) == 1:
            g = contract_terminal_groups(sl[0])
            if g:
                groups[scope] = g
    return groups


def make_rows(items: list[dict], scores: np.ndarray):
    rows = []
    start = 0
    for t in items:
        n = len(t['numbers'])
        peers = {run.classify(p) for p in t['peers']} - {'other', 'num', 'gpio'}
        peer_role = next(iter(peers)) if len(peers) == 1 else None
        rows.append({
            'board': t['board'],
            'pcb': t.get('pcb'),
            'target': t['target'],
            'scope': board_key(t)[:3],
            'pins': list(t['numbers']),
            'roles': [run.classify(p) for p in t['candidates']],
            'peer': peer_role,
            'scores': [float(v) for v in scores[start:start + n]],
            'blocked': [bool(p['veto']) for p in t['candidates']],
            'truth': [t['numbers'][j] for j in t['truth']],
            'origin': list(t['origin']),
            'novel': bool(t.get('novel', False)),
            'category': pin_category(t),
            'fold': b.v.fold(t),
        })
        start += n
    assert start == len(scores)
    return rows


def score_raw_top1_top3(rows: list[dict]):
    ans1, top3 = [], []
    for r in rows:
        safe = [(n, s) for n, s, bl in zip(r['pins'], r['scores'], r['blocked']) if not bl and np.isfinite(s)]
        safe.sort(key=lambda x: -x[1])
        if not safe:
            ans1.append(None)
            top3.append([])
            continue
        # Strict tie handling matching train-pin-v1
        def pick(k):
            j = min(len(safe), k)
            while j and j < len(safe) and abs(safe[j - 1][1] - safe[j][1]) < 1e-8:
                j -= 1
            return [x[0] for x in safe[:j]]
        one = pick(1)
        ans1.append([one[0]] if one else None)
        top3.append(pick(3))
    return ans1, top3


def summarize(rows: list[dict], choices: list[list[str] | None], groups: dict, top3_list: list[list[str]] | None = None):
    inv = check_allocation_invariants(rows, choices, groups)
    cats = {'all': Counter(), 'digital': Counter(), 'control': Counter(), 'power_ground': Counter(), 'novel': Counter()}
    fold_hits = defaultdict(list)

    for idx_r, (r, ch) in enumerate(zip(rows, choices)):
        actual = set(r['truth'])
        issued = ch is not None
        full_hit = issued and set(ch) == actual
        t3_hit = bool(top3_list and (set(top3_list[idx_r]) & actual))
        buckets = ['all', r['category']] + (['novel'] if r['novel'] else [])
        for bk in buckets:
            cats[bk].update(n=1, issued=int(issued), abstain=int(not issued), fullHit=int(full_hit), top3Hit=int(t3_hit))
        fold_hits[r['fold']].append(int(full_hit))

    out = {}
    for bk, cnt in cats.items():
        n = max(1, cnt['n'])
        out[bk] = {
            **dict(cnt),
            'hitRate': round(cnt['fullHit'] / n, 4),
            'top3Rate': round(cnt['top3Hit'] / n, 4),
            'coverage': round(cnt['issued'] / n, 4),
        }
    out['macroHitRate'] = round(float(np.mean([np.mean(v) for v in fold_hits.values()])), 4)
    out.update(inv)
    return out


def main():
    b.v.src = root / 'r21-unit1'
    b.g.store = root / 'r21-guard6'
    train_items, train_stats = b.g.dataset('train')
    h.prepare(train_items)
    train_groups = build_train_groups()

    # Load CV-selected J04 params
    j04_params = load_json(out_dir / 'j04-cv-ablation.json')['selectedParams']
    a_w, w_j = load_json(b.fit / 'selection.json')['selected']['weights']

    # Save physical training manifest (completely isolated from blind/regression 1..37)
    train_manifest = {
        'trainSource': '.cache/r21-unit1/train.jsonl',
        'trainSha256': sha256_file(root / 'r21-unit1/train.jsonl'),
        'tasksSha256': sha256_file(root / 'r21-unit1/tasks-train.jsonl'),
        'guardSource': '.cache/r21-guard6/train.jsonl',
        'guardSha256': sha256_file(root / 'r21-guard6/train.jsonl'),
        'excludedHistoricalBlind': '1..37 strictly excluded (physical separation)',
        'seeds': SEEDS,
        'allocatorParams': j04_params,
        'totalTasks': len(train_items),
        'uniqueFamilies': sorted({b.v.fold(t) for t in train_items}),
        'trainStats': train_stats,
    }
    (train_data_dir / 'manifest.json').write_text(json.dumps(train_manifest, indent=2, ensure_ascii=False), encoding='utf8')
    (out_dir / 'j07-train-manifest.json').write_text(json.dumps(train_manifest, indent=2, ensure_ascii=False), encoding='utf8')

    # Grouped family-fold OOF evaluation across rules, T2h, T2i, and T2j
    folds = sorted({b.v.fold(t) for t in train_items})
    bucket_rows = {'rules': [], 't2h': [], 't2i': [], 't2j': []}
    bucket_ch = {'rules': [], 't2h': [], 't2i': [], 't2j': []}
    bucket_t3 = {'rules': [], 't2h': [], 't2i': [], 't2j': []}
    per_fold_raw = []

    for f in folds:
        fit_ds = [t for t in train_items if b.v.fold(t) != f]
        ev_ds = [t for t in train_items if b.v.fold(t) == f]
        known = {t['signature'] for t in fit_ds}
        for t in ev_ds:
            t['novel'] = t['signature'] not in known

        # 1. Rules baseline (raw deterministic rule score)
        z_rules = np.array([float(p['rule']) for t in ev_ds for p in t['candidates']], dtype=np.float64)

        # 2. Frozen T2h recipe (compact + context + intent + joint + numeric expert)
        z_parts = []
        for fn in (b.x.compact, b.v.contextual):
            b.m.features = fn
            mods = [b.m.fit(fit_ds, s) for s in SEEDS]
            z_parts.append(run.logits(mods, ev_ds, fn))
        z_base = (z_parts[0] + z_parts[1]) / 2
        b.m.features = run.features
        i_mods = [b.m.fit(fit_ds, s) for s in SEEDS]
        z_t2h = (1 - a_w) * z_base + a_w * run.logits(i_mods, ev_ds, run.features)
        z_t2h = (1 - w_j) * z_t2h + w_j * run.joint(ev_ds, z_t2h)

        nums = [t for t in ev_ds if h.numeric(t) and len(t['numbers']) >= 8]
        if nums:
            b.m.features = h.features
            n_mods = [b.m.fit(fit_ds, s) for s in SEEDS]
            hs = run.logits(n_mods, nums, h.features)
            start = pos = 0
            for t in ev_ds:
                n = len(t['numbers'])
                if h.numeric(t) and n >= 8:
                    z_t2h[start:start + n] = hs[pos:pos + n]
                    pos += n
                start += n

        # 3. T2j candidate (contract-role interaction + numeric features trained on training fold)
        b.m.features = j07_features
        j_mods = [b.m.fit(fit_ds, s) for s in SEEDS]
        z_j_only = run.logits(j_mods, ev_ds, j07_features)
        # Blend 50/50 with T2h base scores (fixed, non-tuned symmetric ensemble!)
        z_t2j = 0.5 * z_t2h + 0.5 * z_j_only

        rows_rules = make_rows(ev_ds, z_rules)
        rows_t2h = make_rows(ev_ds, z_t2h)
        rows_t2j = make_rows(ev_ds, z_t2j)

        ch_rules, t3_rules = score_raw_top1_top3(rows_rules)
        ch_t2h, t3_t2h = score_raw_top1_top3(rows_t2h)
        ch_t2i = allocate_grouped(rows_t2h, train_groups, mode='legacy_cost', use_groups=False, use_compat=True)
        _, t3_t2i = score_raw_top1_top3(rows_t2h)
        ch_t2j = allocate_grouped(rows_t2j, train_groups, mode='calibrated', use_groups=True, use_compat=True, **j04_params)
        _, t3_t2j = score_raw_top1_top3(rows_t2j)

        # Verify reverse-order invariance per fold
        assert ch_t2j == allocate_grouped(rows_t2j[::-1], train_groups, mode='calibrated', use_groups=True, use_compat=True, **j04_params)[::-1]

        for name, rs, ch, t3 in [
            ('rules', rows_rules, ch_rules, t3_rules),
            ('t2h', rows_t2h, ch_t2h, t3_t2h),
            ('t2i', rows_t2h, ch_t2i, t3_t2i),
            ('t2j', rows_t2j, ch_t2j, t3_t2j),
        ]:
            bucket_rows[name].extend(rs)
            bucket_ch[name].extend(ch)
            bucket_t3[name].extend(t3)

        per_fold_raw.append({
            'fold': f,
            'n': len(ev_ds),
            'rulesHit': sum(1 for r, c in zip(rows_rules, ch_rules) if c is not None and set(c) == set(r['truth'])),
            't2hHit': sum(1 for r, c in zip(rows_t2h, ch_t2h) if c is not None and set(c) == set(r['truth'])),
            't2iHit': sum(1 for r, c in zip(rows_t2h, ch_t2i) if c is not None and set(c) == set(r['truth'])),
            't2jHit': sum(1 for r, c in zip(rows_t2j, ch_t2j) if c is not None and set(c) == set(r['truth'])),
        })
        print('  fold', f, per_fold_raw[-1], flush=True)

    ablation = {
        name: summarize(bucket_rows[name], bucket_ch[name], train_groups, bucket_t3[name])
        for name in ('rules', 't2h', 't2i', 't2j')
    }

    # Fit final T2j member models on FULL training set (788 tasks, seeds 42 & 137) and save with SHA-256
    b.m.features = j07_features
    full_t2j_mods = [b.m.fit(train_items, s) for s in SEEDS]
    t2j_path = models_dir / 't2j-contract-members.json'
    t2j_path.write_text(json.dumps(full_t2j_mods, ensure_ascii=False), encoding='utf8')
    t2j_sha = sha256_file(t2j_path)

    # Save blend config & hashes
    cfg = {
        'modelName': 't2j-contract-ensemble-v1',
        'modelPath': str(t2j_path).replace('\\', '/'),
        'modelSha256': t2j_sha,
        'seeds': SEEDS,
        'blendWeightT2jOnly': 0.5,
        'allocatorParams': j04_params,
        'trainManifestSha256': sha256_file(out_dir / 'j07-train-manifest.json'),
    }
    (models_dir / 't2j-config.json').write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding='utf8')

    (out_dir / 'j07-ablation.json').write_text(
        json.dumps({'ablation': ablation, 'perFold': per_fold_raw, 'modelConfig': cfg}, indent=2, ensure_ascii=False),
        encoding='utf8',
    )
    print('\n=== J07 TRAINING OOF (788 tasks, 8 family folds) ===')
    for name, st in ablation.items():
        print(f"  {name:6s} | all={st['all']['fullHit']}/{st['all']['n']} (iss={st['all']['issued']}, t3={st['all']['top3Hit']}) "
              f"| macro={st['macroHitRate']} | dig={st['digital']['fullHit']}/{st['digital']['n']} "
              f"| ctrl={st['control']['fullHit']}/{st['control']['n']} | pwr={st['power_ground']['fullHit']}/{st['power_ground']['n']} "
              f"| novel={st['novel']['fullHit']}/{st['novel']['n']} | conf={st['singlePinConflicts']} split={st['groupSplits']}")
    print('MODEL SAVED:', t2j_path, 'SHA256:', t2j_sha)


if __name__ == '__main__':
    main()
