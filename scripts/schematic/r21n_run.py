"""R21 T2n - N08: Brand-new pre-frozen independent blind test harness (strict zero-peek).

Usage:
  python scripts/schematic/r21n_run.py freeze
  python scripts/schematic/r21n_run.py get
  python scripts/schematic/r21n_run.py test

Critical rules:
- Uses staging tags r21-blind1001.. / r21-guard21001.. (completely disjoint from 1..949!).
- Writes .cache/r21n/lock.json in 'x' mode BEFORE fetching any .epro2/.epro blob.
- Evaluates FIRST-ROUND results strictly immutably ('x' mode) into .cache/r21n/test/{i}-scores.json.
- Never modifies any frozen script (r21g..r21m) or historical cache.
"""
from collections import Counter, defaultdict
import hashlib
import json
import re
import subprocess
import sys
import traceback
from pathlib import Path
import numpy as np

import r21l_model as l
import r21m_ep as ep
import r21m_model as m
import r21n_model as n
from r21m_data import read, root, sig, b, h, jt, r
from r21k_logic import parts, peer_contract, solve
from r21n_train import compute_base_t2k_scores

n_dir = root / 'r21n'
test_dir = n_dir / 'test'
lock_path = n_dir / 'lock.json'
selected_path = n_dir / 'n08-selected.json'
forbid_re = re.compile(r'智慧交通|51.*最小|最小.*51')


def sha_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def sha_file(p: Path) -> str:
    return sha_bytes(p.read_bytes())


def put_once(p: Path, data):
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open('x', encoding='utf8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def prior_owners_and_hashes():
    owners = set()
    hashes = set()
    for p in [root / 'takeover-clean-final/manifest.jsonl', *root.glob('r21-blind*-input/manifest.jsonl')]:
        if re.search(r'r21-blind1\d\d\d-input', str(p)):
            continue
        if p.exists():
            for row in b.g.rows(p):
                if row.get('sourceHash'):
                    hashes.add(row['sourceHash'].lower())
                if row.get('projectName') and '/' in row['projectName']:
                    owners.add(row['projectName'].split('/')[0].lower())
    for p in (root / 'r21m/train.json', root / 'r21m/test.json'):
        if p.exists():
            for row in read(p):
                slug = row.get('slug') or row.get('repo') or ''
                if '/' in slug:
                    owners.add(slug.split('/')[0].lower())
    for p in (root / 'r21j/blind/freeze.json', root / 'r21j/blind-batch2/freeze.json'):
        if p.exists():
            for row in read(p)['projects']:
                slug = row.get('repo') or row.get('slug') or ''
                if '/' in slug:
                    owners.add(slug.split('/')[0].lower())
    return owners, hashes


def prior_sigs(before_idx: int = 1001) -> set:
    files = [root / f'r21-unit1/{s}.jsonl' for s in ('train', 'val')]
    for p in root.glob('r21-blind*/blind.jsonl'):
        num_s = p.parent.name[9:]
        if num_s.isdigit() and int(num_s) < before_idx:
            files.append(p)
    return {sig(net) for p in files if p.exists() for net in b.g.rows(p)}


def frozen_hashes() -> dict[str, str]:
    files = [
        Path(__file__),
        Path(__file__).with_name('r21n_model.py'),
        Path(__file__).with_name('r21n_train.py'),
        Path(__file__).with_name('r21m_model.py'),
        Path(__file__).with_name('r21m_ep.py'),
        Path(__file__).with_name('r21m_data.py'),
        Path(__file__).with_name('r21l_model.py'),
        Path(__file__).with_name('r21j_assign.py'),
        Path(__file__).with_name('r21k_logic.py'),
        Path(__file__).with_name('build-pin-tasks.mjs'),
        Path(__file__).with_name('build-pin-guard.mjs'),
        n_dir / 'models.json',
        n_dir / 'model-manifest.json',
        n_dir / 'cv-selection.json',
        n_dir / 'train-manifest.json',
        root / 'r21m/models.json',
        root / 'r21l/models.json',
        root / 'r21-transfer1/compact-members.json',
        root / 'r21-transfer1/context-members.json',
        root / 'r21-gfit/intent-models.json',
        root / 'r21-gfit/selection.json',
        root / 'r21-hbus/numeric.json',
    ]
    return {str(f).replace('\\', '/'): sha_file(f) for f in files}


def check_lock() -> dict:
    lock = read(lock_path)
    cur = frozen_hashes()
    assert cur == lock['hashes'], 'N08 lock hash mismatch! Code or models modified after freeze.'
    return lock


def do_freeze():
    assert not lock_path.exists(), f'Lock already exists: {lock_path}'
    sel = read(selected_path)
    projects = sel['projects']
    assert len(projects) >= 4, f'Need >= 4 brand-new projects, got {len(projects)}'
    old_owners, _ = prior_owners_and_hashes()
    seen_owners = set()
    for p in projects:
        slug = p['slug']
        owner = slug.split('/')[0].lower()
        assert owner not in old_owners, f'Owner already used in prior sets (<=949): {slug}'
        assert owner not in seen_owners, f'Duplicate owner in N08 selection: {slug}'
        seen_owners.add(owner)
        assert not forbid_re.search(slug + p['path']), f'Forbidden project: {slug}'
    lock = {
        'batch': 'r21n-blind-1001',
        'criteria': sel['criteria'],
        'projects': projects,
        'primaryModel': 't2n_strict',
        'ablationModel': 't2n_no_num_guard',
        'baselines': ['k', 'l', 'm', 'grouped_n'],
        'modelConfig': read(n_dir / 'model-manifest.json'),
        'exclusionPolicy': 'Exclude all prior owners (<=949, 801-839, r21-unit1, takeover-clean-final), sourceHashes, endpoint signatures, and 智慧交通/51最小系统板. Check BOM Jaccard near-duplicates (>=0.45) in audit.',
        'hashes': frozen_hashes(),
    }
    put_once(lock_path, lock)
    print(f'N08 FROZEN {len(projects)} brand-new projects -> {lock_path} SHA256={sha_file(lock_path)}')


def ingest_epro2(i: int, x: dict, raw: bytes, digest: str, boards: list):
    tag = f'r21-blind{i}'
    src = root / tag
    inp = root / f'{tag}-input'
    pages, pins, nets, summaries = [], [], [], []
    bid = f'epro_{digest[:12]}'
    family = f"n08_{x['slug'].split('/')[0].lower()}"
    meta = dict(
        boardId=bid, familyId=family, sourceHash=digest, sourceKind='epro2',
        projectName=x['slug'], commit=x['commit'], original=x['path'],
        fileName=f'{digest}.epro2', split='blind',
    )
    for a in boards:
        pcb = a['pcb']
        summaries.append({k: v for k, v in a.items() if type(v) in (str, int)})
        if a['direct'] != a['consistent']:
            continue
        inv = a['inventory']
        by = defaultdict(set)
        for p in a['bound']:
            by[p['page']].add(p['ref'])
            pins.append(dict(pcbId=pcb, id=f"{p['ref']}.{p['num']}", page=p['page'], wireGroup=p['cluster']))
        for pg, refs in by.items():
            pages.append(dict(source=dict(**meta, pcb=pcb, page=pg), components=[inv[k] for k in sorted(refs)]))
        for group in a['valid']:
            ends = []
            for p in group:
                c = inv[p['ref']]
                if not c.get('uid') or not re.fullmatch(r'C[0-9]+', c['lcscPart'] or '') or not p['name']:
                    break
                ends.append(dict(
                    id=f"{p['ref']}.{p['num']}", page=p['page'], part=c['lcscPart'],
                    symbol=c['symbol'], unit=c['part'], pin=p['num'], name=p['name'],
                ))
            else:
                nets.append(dict(boardId=bid, pcbId=pcb, family=family, split='blind', sourceHash=digest, endpoints=ends))
    put_once(test_dir / f'{i}-geometry.json', summaries)
    if not nets:
        return 'no_eligible_network'
    src.mkdir(parents=True, exist_ok=True)
    inp.mkdir(parents=True, exist_ok=True)
    (inp / 'manifest.jsonl').write_text(json.dumps(meta, ensure_ascii=False) + '\n', encoding='utf8')
    (inp / f'{digest}.epro2').write_bytes(raw)
    put_once(src / f'{bid}.json', dict(pages=pages, pins=pins))
    (src / 'blind.jsonl').write_text(''.join(json.dumps(net, ensure_ascii=False) + '\n' for net in nets), encoding='utf8')
    for action, args in [('build-pin-tasks', [tag]), ('build-pin-guard', [f'r21-guard2{i}', tag])]:
        with (test_dir / f'{i}-{action}.log').open('xb') as log:
            if subprocess.run(['node', '--import', 'tsx', f'scripts/schematic/{action}.mjs', *args], stdout=log, stderr=log, timeout=180).returncode:
                return f'{action}_failed'
    return 'ready'


def do_get():
    lock = check_lock()
    test_dir.mkdir(parents=True, exist_ok=True)
    _, old_hashes = prior_owners_and_hashes()
    states = {}
    for i, x in enumerate(lock['projects'], start=1001):
        try:
            def git(*args):
                return subprocess.check_output(['git', '--git-dir=' + x['gitDir'], *args], timeout=90)
            assert git('rev-parse', 'HEAD').decode().strip() == x['commit']
            assert not forbid_re.search(x['slug'] + x['path'])
            raw = git('show', f"{x['commit']}:{x['path']}")
            if raw.startswith(b'version https://git-lfs.github.com/spec/v1'):
                states[str(i)] = 'lfs_pointer_only'
                print(f'[{i}] EXCLUDE {x["slug"]}: lfs_pointer_only', flush=True)
                continue
            digest = sha_bytes(raw)
            if digest.lower() in old_hashes:
                states[str(i)] = 'duplicate_source_hash'
                print(f'[{i}] EXCLUDE {x["slug"]}: duplicate_source_hash', flush=True)
                continue
            old_hashes.add(digest.lower())
            put_once(test_dir / f'{i}-source.json', dict(source=digest, project=x['slug'], commit=x['commit'], path=x['path']))
            boards = list(ep.extract_all(raw))
            status = ingest_epro2(i, x, raw, digest, boards)
            states[str(i)] = status
            print(f'[{i}] {status.upper()} {x["slug"]} (boards={len(boards)})', flush=True)
        except Exception:
            (test_dir / f'{i}-error.txt').write_text(traceback.format_exc(), encoding='utf8')
            states[str(i)] = 'error'
            print(f'[{i}] ERROR {x["slug"]}', flush=True)
    put_once(test_dir / 'states.json', states)
    print('N08 GET SUMMARY:', Counter(states.values()))


def do_test():
    lock = check_lock()
    cfg = lock['modelConfig']
    mods_n = read(n_dir / 'models.json')
    mods_l = read(root / 'r21l/models.json')
    mods_m = read(root / 'r21m/models.json')
    prior = prior_sigs(1001)
    states = read(test_dir / 'states.json')

    for i_s, status in states.items():
        i = int(i_s)
        f = root / f'r21-blind{i}/blind.jsonl'
        if status == 'ready':
            try:
                items, syms = m.sample(i, prior)
                if not items:
                    print(f'[{i}] 0 nontrivial new tasks after dedup', flush=True)
                    continue
                z_k = compute_base_t2k_scores(items)
                z_l = r.logits(mods_l, items, l.features)
                groups_old = {k: jt.contract_terminal_groups(v[0]) for k, v in syms.items() if len(v) == 1}
                groups_m = m.group_map(syms)
                groups_n = n.group_map_strict(syms)
                z_m_part = m.scores(items, groups_m, mods_m)
                z_n_part = n.score_n(items, groups_n, mods_n)

                tab = parts(syms)
                rr_k = jt.make_rows(items, z_k)
                for row in rr_k:
                    row.pop('truth')
                    row['peers'] = peer_contract(row['scope'], row.pop('origin'), tab)

                ws = cfg['weights']
                temp = cfg['temp']
                z_n_blend = ws['w_k'] * z_k + ws['w_l'] * z_l + ws['w_n'] * z_n_part

                preds = {
                    'k': solve(rr_k, groups_old, tab, 2),
                    'l': l.constrained(items, z_l, groups_old, syms, 0.5),
                    'm': m.inference(items, groups_m, syms, 0.75 * z_k + 0.25 * z_m_part),
                    'grouped_n': n.constrained_inference_n(items, groups_n, syms, z_k, temp=temp, strict_numeric_guard=True, strict_strap_guard=True)[0],
                    't2n_strict': n.constrained_inference_n(items, groups_n, syms, z_n_blend, temp=temp, strict_numeric_guard=True, strict_strap_guard=True)[0],
                    't2n_no_num_guard': n.constrained_inference_n(items, groups_n, syms, z_n_blend, temp=temp, strict_numeric_guard=False, strict_strap_guard=True)[0],
                }
                # Capture Top-3 rankings for z_k / z_l / z_n_blend
                def top3_of(arr):
                    out = []
                    off = 0
                    for t in items:
                        ln = len(t['numbers'])
                        sc = arr[off:off + ln]
                        order = [t['numbers'][ix] for ix in np.argsort(-sc)[:3]]
                        out.append(order)
                        off += ln
                    return out
                t3_k = top3_of(z_k)
                t3_l = top3_of(z_l)
                t3_m = top3_of(0.75 * z_k + 0.25 * z_m_part)
                t3_n = top3_of(z_n_blend)

                cases = []
                for j, t in enumerate(items):
                    cases.append({
                        'pcb': t['pcb'],
                        'target': t['target'],
                        'origin': list(t['origin']),
                        'gold': sorted(t['numbers'][ix] for ix in t['truth']),
                        'peerRoles': sorted({n.detailed_role(p['name']) for p in t['peers']}),
                        'candRoles': [n.detailed_role(c['name']) for c in t['candidates']],
                        'pins': list(t['numbers']),
                        'veto': [bool(c['veto']) for c in t['candidates']],
                        **{mk: sorted(preds[mk][j] or []) for mk in preds},
                        'top3': {'k': t3_k[j], 'l': t3_l[j], 'm': t3_m[j], 'grouped_n': t3_k[j], 't2n_strict': t3_n[j], 't2n_no_num_guard': t3_n[j]},
                    })
                put_once(test_dir / f'{i}-scores.json', cases)
                print(f"[{i}] SCORED n={len(cases)} | " + ' '.join(f"{mk}={sum(c[mk]==c['gold'] for c in cases)}" for mk in preds), flush=True)
            except Exception:
                (test_dir / f'{i}-score-error.txt').write_text(traceback.format_exc(), encoding='utf8')
                print(f'[{i}] SCORE ERROR', flush=True)
        elif f.exists():
            prior.update(map(sig, b.g.rows(f)))


if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'freeze':
        do_freeze()
    elif mode == 'get':
        do_get()
    elif mode == 'test':
        do_test()
    else:
        raise ValueError(f'Unknown mode: {mode}')
