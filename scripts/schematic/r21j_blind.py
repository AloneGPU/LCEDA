"""R21 T2j - J08: Brand-new independent blind test harness (strict pre-read freeze).

Usage:
  python scripts/schematic/r21j_blind.py freeze
  python scripts/schematic/r21j_blind.py fetch
  python scripts/schematic/r21j_blind.py score

Strict rules:
- Historical sets 1..37, 423, r21-unit1, takeover-clean-final are NEVER scored as J08 blind
  and ALL their source hashes + endpoint signatures are excluded/checked.
- Freeze manifest (.cache/r21j/blind/freeze.json) MUST be written BEFORE fetching any .epro blob.
- Scored results (.cache/r21j/blind/results/j{idx}.json) are opened in 'x' mode (immutable).
"""
from collections import Counter, defaultdict
import hashlib
import io
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path
import numpy as np

from r21j_runtime import load_frozen_pipeline
from r21j_assign import allocate_grouped, check_allocation_invariants, contract_terminal_groups
from r21j_diagnose_lost import board_key, load_json, load_jsonl, net_sig
from r21j_train import j07_features, pin_category, score_raw_top1_top3
import r21i_assign

run, h, b = load_frozen_pipeline()
root = Path('.cache')
j_dir = root / 'r21j'
blind_dir = j_dir / 'blind'
res_dir = blind_dir / 'results'
lock_path = blind_dir / 'freeze.json'
selected_path = j_dir / 'j08-selected-repos.json'
forbid_re = re.compile(r'智慧交通|51.*最小|最小.*51')

SEEDS = [42, 137]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_once_json(p: Path, data: dict):
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open('x', encoding='utf8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def historical_hashes() -> set[str]:
    hashes = set()
    for p in [root / 'takeover-clean-final/manifest.jsonl', *root.glob('r21-blind*-input/manifest.jsonl')]:
        if re.search(r'r21-blind5\d\d-input', str(p)):
            continue
        if p.exists():
            for row in load_jsonl(p):
                if row.get('sourceHash'):
                    hashes.add(row['sourceHash'].lower())
    return hashes


def historical_repos() -> set[str]:
    repos = set()
    for g in root.glob('*.git'):
        try:
            u = subprocess.check_output(['git', '-C', str(g), 'config', '--get', 'remote.origin.url'], text=True).strip()
            m = re.search(r'github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)', u)
            if m:
                repos.add(m.group(1).lower().removesuffix('.git'))
        except Exception:
            pass
    for p in root.glob('r21-blind*-input/manifest.jsonl'):
        if re.search(r'r21-blind5\d\d-input', str(p)):
            continue
        for row in load_jsonl(p):
            if row.get('projectName'):
                repos.add(row['projectName'].lower().removesuffix('.git'))
    return repos


def code_and_model_hashes() -> dict[str, str]:
    files = [
        Path(__file__),
        Path(__file__).with_name('r21j_runtime.py'),
        Path(__file__).with_name('r21j_assign.py'),
        Path(__file__).with_name('r21j_train.py'),
        Path(__file__).with_name('r21j_diagnose_lost.py'),
        j_dir / 'j07-models/t2j-contract-members.json',
        j_dir / 'j07-models/t2j-config.json',
        j_dir / 'j07-train-manifest.json',
        j_dir / 'j04-cv-ablation.json',
        root / 'r21-family1/freeze.json',
        root / 'r21-hbus/freeze.json',
        root / 'r21i/freeze.json',
        root / 'r21-transfer1/compact-members.json',
        root / 'r21-transfer1/context-members.json',
        root / 'r21-gfit/intent-models.json',
        root / 'r21-gfit/selection.json',
        root / 'r21-hbus/numeric.json',
        root / 'r21-hbus/selection.json',
        root / 'r21-family1/signatures.json',
    ]
    out = {}
    for f in files:
        assert f.exists(), f'Missing frozen dependency: {f}'
        out[str(f).replace('\\', '/')] = sha256_file(f)
    return out


def verify_freeze() -> dict:
    freeze = load_json(lock_path)
    cur = code_and_model_hashes()
    assert cur == freeze['hashes'], 'Freeze hash mismatch! Code or models changed after freeze.'
    return freeze


def do_freeze():
    assert not lock_path.exists(), f'Freeze already exists: {lock_path}'
    sel = load_json(selected_path)
    projects = sel['projects']
    assert len(projects) >= 4, f'Need at least 4 candidate projects, got {len(projects)}'
    old_repos = historical_repos()
    seen_slugs = set()
    for p in projects:
        slug = p['repo'].lower()
        assert slug not in old_repos, f'Repo overlaps historical cache: {slug}'
        assert slug not in seen_slugs, f'Duplicate repo in selection: {slug}'
        seen_slugs.add(slug)
        assert not forbid_re.search(p['repo']) and not forbid_re.search(p['path']), f'Forbidden project: {p}'
    payload = {
        'createdBy': 'scripts/schematic/r21j_blind.py',
        'selectionCriteria': sel['criteria'],
        'projects': projects,
        'primaryModel': 't2j',
        'baselineModels': ['rules', 't2h', 't2i', 't2j_assign_only'],
        'historicalExclusions': 'All 43 .cache/*.git repos + takeover-clean-final + r21-blind1..37 + r21-blind423 + r21-unit1',
        'hashes': code_and_model_hashes(),
    }
    write_once_json(lock_path, payload)
    print(f'FROZEN {len(projects)} brand-new projects -> {lock_path} (SHA256: {sha256_file(lock_path)})')


def run_node_pipeline(tag: str, guard_tag: str) -> tuple[bool, str]:
    steps = [
        ('extract-real-pages', [tag]),
        ('qualify-networks', [tag, 'blind', 'blind', 'units']),
        ('build-pin-tasks', [tag]),
        ('build-pin-guard', [guard_tag, tag]),
    ]
    for step, args in steps:
        log = root / f'{tag}-{step}.log'
        with log.open('wb') as f:
            proc = subprocess.run(
                ['node', '--import', 'tsx', f'scripts/schematic/{step}.mjs', *args],
                stdout=f, stderr=f, timeout=180
            )
        if proc.returncode != 0:
            return False, f'{step}_exit_{proc.returncode}'
    return True, 'ready'


def unwrap_epro_bytes(raw: bytes, orig_path: str) -> tuple[bytes, str]:
    """Return raw .epro/.epro2 bytes, unwrapping .epro.zip only if it holds exactly one archive."""
    if orig_path.lower().endswith('.epro.zip'):
        with zipfile.ZipFile(io.BytesIO(raw)) as outer:
            inner = [n for n in outer.namelist() if n.lower().endswith(('.epro', '.epro2'))]
            if len(inner) != 1:
                raise ValueError(f'outer_zip_has_{len(inner)}_epro_files')
            data = outer.read(inner[0])
            ext = '.epro2' if inner[0].lower().endswith('.epro2') else '.epro'
            return data, ext
    ext = '.epro2' if orig_path.lower().endswith('.epro2') else '.epro'
    return raw, ext


def do_fetch():
    freeze = verify_freeze()
    old_hashes = historical_hashes()
    exclusions = []
    fetched = []

    for idx, p in enumerate(freeze['projects'], start=1):
        tag = f'r21-blind{500 + idx}'
        guard_tag = f'r21-guard2{500 + idx}'
        in_dir = root / f'{tag}-input'
        if in_dir.exists() and (root / tag).exists():
            print(f'[{idx}] SKIP existing {p["repo"]}', flush=True)
            continue
        try:
            raw = subprocess.check_output(
                ['git', '--git-dir=' + p['gitDir'], 'show', f"{p['commit']}:{p['path']}"],
                timeout=90
            )
            data, ext = unwrap_epro_bytes(raw, p['path'])
            digest = sha256_bytes(data)
            if digest.lower() in old_hashes:
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'reason': 'source_hash_matches_historical'})
                continue
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                names = z.namelist()
                total_sz = sum(t.file_size for t in z.infolist())
                if total_sz >= 200_000_000:
                    raise ValueError('uncompressed_exceeds_200MB')
                if any(forbid_re.search(n) for n in names):
                    raise ValueError('forbidden_content_name')
                if z.testzip() is not None:
                    raise ValueError('zip_crc_corrupt')
                esch_n = sum(1 for n in names if n.lower().endswith('.esch'))
                epcb_n = sum(1 for n in names if n.lower().endswith('.epcb'))
                if esch_n == 0 or epcb_n == 0:
                    exclusions.append({
                        'idx': idx, 'repo': p['repo'], 'path': p['path'], 'sourceHash': digest,
                        'reason': f'incomplete_archive_esch={esch_n}_epcb={epcb_n}',
                    })
                    print(f'[{idx}] EXCLUDE {p["repo"]} (esch={esch_n}, epcb={epcb_n})', flush=True)
                    continue

            in_dir.mkdir(parents=True, exist_ok=True)
            f = in_dir / f'{digest}{ext}'
            f.write_bytes(data)
            meta = {
                'boardId': f'epro_{digest[:12]}',
                'sourceHash': digest,
                'familyId': f"j08_{p['repo'].split('/')[0].lower()}",
                'fileName': f.name,
                'projectName': p['repo'],
                'sourceKind': ext.lstrip('.'),
                'split': 'blind',
                'commit': p['commit'],
                'original': p['path'],
                'eschCount': esch_n,
                'epcbCount': epcb_n,
            }
            (in_dir / 'manifest.jsonl').write_text(json.dumps(meta, ensure_ascii=False) + '\n', encoding='utf8')
            (in_dir / 'sources.json').write_text(json.dumps({'sources': [{'sourcePath': str(f)}]}, ensure_ascii=False), encoding='utf8')

            ok, status = run_node_pipeline(tag, guard_tag)
            if not ok:
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'sourceHash': digest, 'reason': f'pipeline_failed:{status}'})
                print(f'[{idx}] PIPELINE FAIL {p["repo"]}: {status}', flush=True)
                continue

            out_dir = root / tag
            if not (out_dir / 'blind.jsonl').exists():
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'sourceHash': digest, 'reason': 'zero_qualified_networks'})
                print(f'[{idx}] EXCLUDE {p["repo"]}: zero qualified networks', flush=True)
                continue

            n_nets = len(load_jsonl(out_dir / 'blind.jsonl'))
            n_tasks = len(load_jsonl(out_dir / 'tasks-blind.jsonl')) if (out_dir / 'tasks-blind.jsonl').exists() else 0
            fetched.append({'idx': idx, 'repo': p['repo'], 'sourceHash': digest, 'qualifiedNets': n_nets, 'rawTasks': n_tasks})
            old_hashes.add(digest.lower())
            print(f'[{idx}] READY {p["repo"]} | nets={n_nets} | rawTasks={n_tasks}', flush=True)
        except Exception as e:
            exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'reason': f'fetch_or_zip_error:{str(e)[:120]}'})
            print(f'[{idx}] ERROR {p["repo"]}: {str(e)[:120]}', flush=True)

    excl_path = blind_dir / 'fetch-summary.json'
    excl_path.write_text(json.dumps({'fetched': fetched, 'exclusions': exclusions}, indent=2, ensure_ascii=False), encoding='utf8')
    print(f'FETCH DONE: {len(fetched)} ready, {len(exclusions)} excluded -> {excl_path}')


def build_symbol_groups(epro_json_path: Path) -> dict[tuple, dict[str, list[str]]]:
    doc = load_json(epro_json_path)
    syms = defaultdict(list)
    for pg in doc.get('pages', []):
        bid = pg.get('source', {}).get('boardId')
        pcb = pg.get('source', {}).get('pcb')
        for c in pg.get('components', []):
            syms[(bid, pcb, c['designator'])].append(c)
    out = {}
    for scope, sl in syms.items():
        if len(sl) == 1:
            g = contract_terminal_groups(sl[0])
            if g:
                out[scope] = g
    return out


def make_rows(items: list[dict], scores: np.ndarray) -> list[dict]:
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
        })
        start += n
    assert start == len(scores)
    return rows


def do_score():
    freeze = verify_freeze()
    freeze_sha = sha256_file(lock_path)
    res_dir.mkdir(parents=True, exist_ok=True)

    # Build seen endpoint signatures from ALL historical train/val/blind 1..37 + 423
    seen = set()
    hist_paths = [root / 'r21-unit1/train.jsonl', root / 'r21-unit1/val.jsonl']
    for j in [*range(1, 38), 423]:
        hist_paths.append(root / f'r21-blind{j}/blind.jsonl')
    for hp in hist_paths:
        if hp.exists():
            for n in load_jsonl(hp):
                seen.add(net_sig(n))

    # Load frozen models ONCE
    compact_mods = load_json(root / 'r21-transfer1/compact-members.json')
    context_mods = load_json(root / 'r21-transfer1/context-members.json')
    intent_mods = load_json(root / 'r21-gfit/intent-models.json')
    numeric_mods = load_json(root / 'r21-hbus/numeric.json')
    t2j_mods = load_json(j_dir / 'j07-models/t2j-contract-members.json')
    t2j_cfg = load_json(j_dir / 'j07-models/t2j-config.json')
    j04_params = load_json(j_dir / 'j04-cv-ablation.json')['selectedParams']
    a_w, w_j = load_json(root / 'r21-gfit/selection.json')['selected']['weights']
    known_sigs = {tuple(map(tuple, s)) for s in load_json(root / 'r21-family1/signatures.json')}
    blend_w = float(t2j_cfg['blendWeightT2jOnly'])

    score_exclusions = []
    scored_projects = []

    for idx, p in enumerate(freeze['projects'], start=1):
        tag = f'r21-blind{500 + idx}'
        guard_tag = f'r21-guard2{500 + idx}'
        src_dir = root / tag
        in_dir = root / f'{tag}-input'
        if not (src_dir / 'blind.jsonl').exists():
            continue
        meta = load_jsonl(in_dir / 'manifest.jsonl')[0]
        assert sha256_file(in_dir / meta['fileName']) == meta['sourceHash']
        nets = load_jsonl(src_dir / 'blind.jsonl')
        assert all(n['sourceHash'] == meta['sourceHash'] for n in nets)

        blocked_nets = {(n.get('pcbId'), tuple(e['id'] for e in n['endpoints'])) for n in nets if net_sig(n) in seen}
        b.v.src = src_dir
        b.g.store = root / guard_tag
        items, guard_stats = b.g.dataset('blind')
        items = [t for t in items if t.get('pcb') and (t['pcb'], tuple(t['origin'])) not in blocked_nets]
        seen.update(map(net_sig, nets))

        if not items:
            score_exclusions.append({'idx': idx, 'repo': p['repo'], 'reason': 'zero_nontrivial_tasks_after_guard_and_dedup', 'dedupNets': len(blocked_nets)})
            print(f'[{idx}] EXCLUDE {p["repo"]}: 0 nontrivial tasks after guard/dedup', flush=True)
            continue

        h.prepare(items)
        for t in items:
            t['novel'] = t['signature'] not in known_sigs

        # Compute scores for rules, frozen T2h, and J07 T2j
        z_rules = np.array([float(c['rule']) for t in items for c in t['candidates']], dtype=np.float64)
        z_c = run.logits(compact_mods, items, b.x.compact)
        z_x = run.logits(context_mods, items, b.v.contextual)
        z_i = run.logits(intent_mods, items, run.features)
        z_t2h = (1 - a_w) * ((z_c + z_x) / 2.0) + a_w * z_i
        z_t2h = (1 - w_j) * z_t2h + w_j * run.joint(items, z_t2h)

        nums = [t for t in items if h.numeric(t) and len(t['numbers']) >= 8]
        if nums:
            hs = run.logits(numeric_mods, nums, h.features)
            start = pos = 0
            for t in items:
                n = len(t['numbers'])
                if h.numeric(t) and n >= 8:
                    z_t2h[start:start + n] = hs[pos:pos + n]
                    pos += n
                start += n
            assert pos == len(hs)

        z_j_only = run.logits(t2j_mods, items, j07_features)
        z_t2j = (1.0 - blend_w) * z_t2h + blend_w * z_j_only

        groups = build_symbol_groups(next(src_dir.glob('epro*.json')))

        rows_rules = make_rows(items, z_rules)
        rows_t2h = make_rows(items, z_t2h)
        rows_t2j = make_rows(items, z_t2j)

        ch_rules, t3_rules = score_raw_top1_top3(rows_rules)
        ch_t2h, t3_t2h = score_raw_top1_top3(rows_t2h)
        ch_t2i = [[x] if x is not None else None for x in r21i_assign.allocate(rows_t2h)]
        assert ch_t2i == [[x] if x is not None else None for x in r21i_assign.allocate(rows_t2h[::-1])[::-1]]

        ch_t2j_ao = allocate_grouped(rows_t2h, groups, mode='calibrated', use_groups=True, use_compat=True, **j04_params)
        assert ch_t2j_ao == allocate_grouped(rows_t2h[::-1], groups, mode='calibrated', use_groups=True, use_compat=True, **j04_params)[::-1]

        ch_t2j = allocate_grouped(rows_t2j, groups, mode='calibrated', use_groups=True, use_compat=True, **j04_params)
        assert ch_t2j == allocate_grouped(rows_t2j[::-1], groups, mode='calibrated', use_groups=True, use_compat=True, **j04_params)[::-1]
        _, t3_t2j = score_raw_top1_top3(rows_t2j)

        for tag_name, rs, ch in [('t2j_assign_only', rows_t2h, ch_t2j_ao), ('t2j', rows_t2j, ch_t2j)]:
            inv = check_allocation_invariants(rs, ch, groups)
            assert inv['singlePinConflicts'] == 0 and inv['groupSplits'] == 0, f'{tag_name} invariant failed on {idx}: {inv}'

        records = []
        for idx_t, t in enumerate(items):
            records.append({
                'board': t['board'],
                'pcb': t.get('pcb'),
                'target': t['target'],
                'origin': list(t['origin']),
                'truth': [t['numbers'][j] for j in t['truth']],
                'novel': bool(t['novel']),
                'category': rows_t2j[idx_t]['category'],
                'pins': list(t['numbers']),
                'roles': list(rows_t2j[idx_t]['roles']),
                'blocked': list(rows_t2j[idx_t]['blocked']),
                'peer': rows_t2j[idx_t]['peer'],
                'predictions': {
                    'rules': ch_rules[idx_t],
                    't2h': ch_t2h[idx_t],
                    't2i': ch_t2i[idx_t],
                    't2j_assign_only': ch_t2j_ao[idx_t],
                    't2j': ch_t2j[idx_t],
                },
                'top3': {
                    'rules': t3_rules[idx_t],
                    't2h': t3_t2h[idx_t],
                    't2i': t3_t2h[idx_t],
                    't2j_assign_only': t3_t2h[idx_t],
                    't2j': t3_t2j[idx_t],
                },
            })

        out_file = res_dir / f'j{idx}.json'
        payload = {
            'idx': idx,
            'tag': tag,
            'guardTag': guard_tag,
            'freezeSha256': freeze_sha,
            'meta': meta,
            'guardStats': guard_stats,
            'dedupBlockedNets': len(blocked_nets),
            'groups': {'|'.join(map(str, k)): v for k, v in groups.items()},
            'records': records,
        }
        write_once_json(out_file, payload)

        def quick_hit(m):
            return sum(1 for r in records if r['predictions'][m] is not None and set(r['predictions'][m]) == set(r['truth']))

        summary = {
            'idx': idx, 'repo': p['repo'], 'n': len(records),
            'rulesHit': quick_hit('rules'),
            't2hHit': quick_hit('t2h'),
            't2iHit': quick_hit('t2i'),
            't2jAssignOnlyHit': quick_hit('t2j_assign_only'),
            't2jHit': quick_hit('t2j'),
        }
        scored_projects.append(summary)
        print(f'[{idx}] SCORED {p["repo"]} | {summary}', flush=True)

    summary_path = blind_dir / 'score-summary.json'
    summary_path.write_text(
        json.dumps({'freezeSha256': freeze_sha, 'scored': scored_projects, 'exclusions': score_exclusions}, indent=2, ensure_ascii=False),
        encoding='utf8'
    )
    print(f'SCORING DONE: {len(scored_projects)} valid projects, total tasks={sum(s["n"] for s in scored_projects)} -> {summary_path}')


if __name__ == '__main__':
    action = sys.argv[1]
    if action == 'freeze':
        do_freeze()
    elif action == 'fetch':
        do_fetch()
    elif action == 'score':
        do_score()
    else:
        raise ValueError(f'Unknown action: {action}')
