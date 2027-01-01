"""R21 T2j - J08 Batch 2: Independent pre-frozen blind test harness.

Reuses frozen scoring/allocator/pipeline functions from r21j_blind, r21j_assign, r21j_train
WITHOUT modifying any Batch 1 frozen files.

Usage:
  python scripts/schematic/r21j_blind_batch2.py freeze
  python scripts/schematic/r21j_blind_batch2.py fetch
  python scripts/schematic/r21j_blind_batch2.py score
"""
import json
import re
import subprocess
import sys
import zipfile
import io
from pathlib import Path
import numpy as np

import r21j_blind as b1
from r21j_assign import allocate_grouped, check_allocation_invariants
from r21j_diagnose_lost import load_json, load_jsonl, net_sig
from r21j_train import j07_features, score_raw_top1_top3
import r21i_assign

root = b1.root
j_dir = b1.j_dir
b2_dir = j_dir / 'blind-batch2'
res_dir = b2_dir / 'results'
lock_path = b2_dir / 'freeze.json'
selected_path = j_dir / 'j08-batch2-selected.json'
b1_lock = b1.lock_path
forbid_re = b1.forbid_re


def all_prior_hashes() -> set[str]:
    hashes = set()
    for p in [root / 'takeover-clean-final/manifest.jsonl', *root.glob('r21-blind*-input/manifest.jsonl')]:
        if re.search(r'r21-blind5[2-9]\d-input', str(p)):
            continue
        if p.exists():
            for row in load_jsonl(p):
                if row.get('sourceHash'):
                    hashes.add(row['sourceHash'].lower())
    return hashes


def all_prior_repos() -> set[str]:
    repos = set(b1.historical_repos())
    if b1_lock.exists():
        for p in load_json(b1_lock)['projects']:
            repos.add(p['repo'].lower().removesuffix('.git'))
    for p in root.glob('r21-blind50*-input/manifest.jsonl'):
        for row in load_jsonl(p):
            if row.get('projectName'):
                repos.add(row['projectName'].lower().removesuffix('.git'))
    return repos


def batch2_hashes() -> dict[str, str]:
    out = dict(b1.code_and_model_hashes())
    out[str(Path(__file__)).replace('\\', '/')] = b1.sha256_file(Path(__file__))
    out[str(b1_lock).replace('\\', '/')] = b1.sha256_file(b1_lock)
    return out


def verify_freeze() -> dict:
    freeze = load_json(lock_path)
    cur = batch2_hashes()
    assert cur == freeze['hashes'], 'Batch 2 freeze hash mismatch!'
    return freeze


def do_freeze():
    assert not lock_path.exists(), f'Batch 2 freeze already exists: {lock_path}'
    sel = load_json(selected_path)
    projects = sel['projects']
    assert len(projects) >= 1, 'No Batch 2 projects selected'
    old_repos = all_prior_repos()
    seen_slugs = set()
    seen_owners = set()
    for p in projects:
        slug = p['repo'].lower()
        owner = slug.split('/')[0]
        assert slug not in old_repos, f'Repo overlaps prior/Batch1: {slug}'
        assert slug not in seen_slugs, f'Duplicate repo: {slug}'
        assert owner not in seen_owners, f'Duplicate owner in Batch 2: {owner}'
        seen_slugs.add(slug)
        seen_owners.add(owner)
        assert not forbid_re.search(p['repo']) and not forbid_re.search(p['path']), f'Forbidden project: {p}'
    payload = {
        'batch': 2,
        'createdBy': 'scripts/schematic/r21j_blind_batch2.py',
        'selectionCriteria': sel['criteria'],
        'projects': projects,
        'primaryModel': 't2j',
        'baselineModels': ['rules', 't2h', 't2i', 't2j_assign_only'],
        'historicalExclusions': 'All 43 .cache/*.git repos + Batch 1 freeze + takeover-clean-final + r21-blind1..37/423/501..507 + r21-unit1',
        'hashes': batch2_hashes(),
    }
    b1.write_once_json(lock_path, payload)
    print(f'FROZEN BATCH 2: {len(projects)} brand-new projects -> {lock_path} (SHA256: {b1.sha256_file(lock_path)})')


def do_fetch():
    freeze = verify_freeze()
    old_hashes = all_prior_hashes()
    exclusions = []
    fetched = []

    for idx, p in enumerate(freeze['projects'], start=1):
        tag = f'r21-blind{520 + idx}'
        guard_tag = f'r21-guard2{520 + idx}'
        in_dir = root / f'{tag}-input'
        if in_dir.exists() and (root / tag).exists():
            print(f'[B2-{idx}] SKIP existing {p["repo"]}', flush=True)
            continue
        try:
            raw = subprocess.check_output(
                ['git', '--git-dir=' + p['gitDir'], 'show', f"{p['commit']}:{p['path']}"],
                timeout=90
            )
            data, ext = b1.unwrap_epro_bytes(raw, p['path'])
            if ext != '.epro':
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'reason': f'unsupported_ext_{ext}'})
                continue
            digest = b1.sha256_bytes(data)
            if digest.lower() in old_hashes:
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'reason': 'source_hash_matches_prior_or_batch1'})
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
                    print(f'[B2-{idx}] EXCLUDE {p["repo"]} (esch={esch_n}, epcb={epcb_n})', flush=True)
                    continue

            in_dir.mkdir(parents=True, exist_ok=True)
            f = in_dir / f'{digest}{ext}'
            f.write_bytes(data)
            meta = {
                'boardId': f'epro_{digest[:12]}',
                'sourceHash': digest,
                'familyId': f"j08b2_{p['repo'].split('/')[0].lower()}",
                'fileName': f.name,
                'projectName': p['repo'],
                'sourceKind': 'epro',
                'split': 'blind',
                'commit': p['commit'],
                'original': p['path'],
                'eschCount': esch_n,
                'epcbCount': epcb_n,
            }
            (in_dir / 'manifest.jsonl').write_text(json.dumps(meta, ensure_ascii=False) + '\n', encoding='utf8')
            (in_dir / 'sources.json').write_text(json.dumps({'sources': [{'sourcePath': str(f)}]}, ensure_ascii=False), encoding='utf8')

            ok, status = b1.run_node_pipeline(tag, guard_tag)
            if not ok:
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'sourceHash': digest, 'reason': f'pipeline_failed:{status}'})
                print(f'[B2-{idx}] PIPELINE FAIL {p["repo"]}: {status}', flush=True)
                continue

            out_dir = root / tag
            if not (out_dir / 'blind.jsonl').exists():
                exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'sourceHash': digest, 'reason': 'zero_qualified_networks'})
                print(f'[B2-{idx}] EXCLUDE {p["repo"]}: zero qualified networks', flush=True)
                continue

            n_nets = len(load_jsonl(out_dir / 'blind.jsonl'))
            n_tasks = len(load_jsonl(out_dir / 'tasks-blind.jsonl')) if (out_dir / 'tasks-blind.jsonl').exists() else 0
            fetched.append({'idx': idx, 'repo': p['repo'], 'sourceHash': digest, 'qualifiedNets': n_nets, 'rawTasks': n_tasks})
            old_hashes.add(digest.lower())
            print(f'[B2-{idx}] READY {p["repo"]} | nets={n_nets} | rawTasks={n_tasks}', flush=True)
        except Exception as e:
            exclusions.append({'idx': idx, 'repo': p['repo'], 'path': p['path'], 'reason': f'fetch_or_zip_error:{str(e)[:120]}'})
            print(f'[B2-{idx}] ERROR {p["repo"]}: {str(e)[:120]}', flush=True)

    excl_path = b2_dir / 'fetch-summary.json'
    b2_dir.mkdir(parents=True, exist_ok=True)
    excl_path.write_text(json.dumps({'fetched': fetched, 'exclusions': exclusions}, indent=2, ensure_ascii=False), encoding='utf8')
    print(f'BATCH 2 FETCH DONE: {len(fetched)} ready, {len(exclusions)} excluded -> {excl_path}')


def do_score():
    freeze = verify_freeze()
    freeze_sha = b1.sha256_file(lock_path)
    res_dir.mkdir(parents=True, exist_ok=True)

    # Exclude ALL historical endpoint signatures + ALL Batch 1 endpoint signatures!
    seen = set()
    hist_paths = [root / 'r21-unit1/train.jsonl', root / 'r21-unit1/val.jsonl']
    for j in [*range(1, 38), 423, *range(501, 520)]:
        hist_paths.append(root / f'r21-blind{j}/blind.jsonl')
    for hp in hist_paths:
        if hp.exists():
            for n in load_jsonl(hp):
                seen.add(net_sig(n))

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
        tag = f'r21-blind{520 + idx}'
        guard_tag = f'r21-guard2{520 + idx}'
        src_dir = root / tag
        in_dir = root / f'{tag}-input'
        if not (src_dir / 'blind.jsonl').exists():
            continue
        meta = load_jsonl(in_dir / 'manifest.jsonl')[0]
        assert b1.sha256_file(in_dir / meta['fileName']) == meta['sourceHash']
        nets = load_jsonl(src_dir / 'blind.jsonl')
        assert all(n['sourceHash'] == meta['sourceHash'] for n in nets)

        blocked_nets = {(n.get('pcbId'), tuple(e['id'] for e in n['endpoints'])) for n in nets if net_sig(n) in seen}
        b1.b.v.src = src_dir
        b1.b.g.store = root / guard_tag
        items, guard_stats = b1.b.g.dataset('blind')
        items = [t for t in items if t.get('pcb') and (t['pcb'], tuple(t['origin'])) not in blocked_nets]
        seen.update(map(net_sig, nets))

        if not items:
            score_exclusions.append({'idx': idx, 'repo': p['repo'], 'reason': 'zero_nontrivial_tasks_after_guard_and_dedup', 'dedupNets': len(blocked_nets)})
            print(f'[B2-{idx}] EXCLUDE {p["repo"]}: 0 nontrivial tasks after guard/dedup', flush=True)
            continue

        b1.h.prepare(items)
        for t in items:
            t['novel'] = t['signature'] not in known_sigs

        z_rules = np.array([float(c['rule']) for t in items for c in t['candidates']], dtype=np.float64)
        z_c = b1.run.logits(compact_mods, items, b1.b.x.compact)
        z_x = b1.run.logits(context_mods, items, b1.b.v.contextual)
        z_i = b1.run.logits(intent_mods, items, b1.run.features)
        z_t2h = (1 - a_w) * ((z_c + z_x) / 2.0) + a_w * z_i
        z_t2h = (1 - w_j) * z_t2h + w_j * b1.run.joint(items, z_t2h)

        nums = [t for t in items if b1.h.numeric(t) and len(t['numbers']) >= 8]
        if nums:
            hs = b1.run.logits(numeric_mods, nums, b1.h.features)
            start = pos = 0
            for t in items:
                n = len(t['numbers'])
                if b1.h.numeric(t) and n >= 8:
                    z_t2h[start:start + n] = hs[pos:pos + n]
                    pos += n
                start += n
            assert pos == len(hs)

        z_j_only = b1.run.logits(t2j_mods, items, j07_features)
        z_t2j = (1.0 - blend_w) * z_t2h + blend_w * z_j_only

        groups = b1.build_symbol_groups(next(src_dir.glob('epro*.json')))

        rows_rules = b1.make_rows(items, z_rules)
        rows_t2h = b1.make_rows(items, z_t2h)
        rows_t2j = b1.make_rows(items, z_t2j)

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
            assert inv['singlePinConflicts'] == 0 and inv['groupSplits'] == 0, f'{tag_name} invariant failed on B2-{idx}: {inv}'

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
            'batch': 2,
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
        b1.write_once_json(out_file, payload)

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
        print(f'[B2-{idx}] SCORED {p["repo"]} | {summary}', flush=True)

    summary_path = b2_dir / 'score-summary.json'
    summary_path.write_text(
        json.dumps({'batch': 2, 'freezeSha256': freeze_sha, 'scored': scored_projects, 'exclusions': score_exclusions}, indent=2, ensure_ascii=False),
        encoding='utf8'
    )
    print(f'BATCH 2 SCORING DONE: {len(scored_projects)} valid projects, total tasks={sum(s["n"] for s in scored_projects)} -> {summary_path}')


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
