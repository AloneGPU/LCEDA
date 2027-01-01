"""R21 T2n - N06: Parsing exceptions (727, 732, 939), 801-839 training-only manifest & near-duplicate scan."""
import hashlib
import json
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

root = Path('.cache')
m_dir = root / 'r21m'
n_dir = root / 'r21n'
n_dir.mkdir(parents=True, exist_ok=True)


def load_json(p: Path):
    return json.loads(p.read_text(encoding='utf8'))


def load_jsonl(p: Path):
    return [json.loads(line) for line in p.read_bytes().splitlines() if line.strip()]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def net_sig(n: dict):
    return tuple(sorted((e['part'], e['pin']) for e in n['endpoints']))


def check_parsing_exceptions():
    info = {}
    # 727 duplicate pad ID isolation
    r727 = load_json(m_dir / 'repair727.json')
    info['727'] = {'status': 'isolated_duplicate_pad_id', 'detail': r727, 'trainingEligible': False}

    # 732 missing PCB
    r732 = load_json(m_dir / 'repair732.json')
    info['732'] = {'status': 'missing_pcb_in_archive', 'detail': r732, 'trainingEligible': False}

    # 939 LFS pointer check
    p939 = root / 'r21m/test/939-error.txt'
    t939_list = load_json(m_dir / 'test.json')
    entry939 = t939_list[939 - 901] if len(t939_list) > 38 else None
    lfs_check = {'entry': entry939, 'status': 'lfs_pointer_only', 'trainingEligible': False}
    if p939.exists():
        lfs_check['errorTail'] = p939.read_text(encoding='utf8', errors='replace')[-300:]
    if entry939:
        try:
            blob = subprocess.check_output(
                ['git', '--git-dir=' + entry939['gitDir'], 'show', f"{entry939['commit']}:{entry939['epros'][0]}"],
                timeout=20
            )
            lfs_check['blobSize'] = len(blob)
            lfs_check['isLfsPointer'] = blob.startswith(b'version https://git-lfs.github.com/spec/v1')
            if lfs_check['isLfsPointer']:
                lfs_check['pointerText'] = blob.decode('utf8', 'replace').strip()
        except Exception as e:
            lfs_check['gitError'] = str(e)[:120]
    info['939'] = lfs_check
    return info


def build_train_manifest():
    m_manifest = load_json(m_dir / 'manifest.json')
    entries = []
    # 1. r21-unit1 (788 tasks)
    entries.append({
        'partition': 'r21-unit1',
        'role': 'training_only',
        'neverUseAsBlind': True,
        'path': '.cache/r21-unit1/train.jsonl',
        'sha256': sha256_file(root / 'r21-unit1/train.jsonl'),
        'taskCount': m_manifest['old'],
    })
    # 2. 801-839 (766 tasks, explicitly flagged training-only despite blind-prefixed dir name!)
    added_entries = []
    for idx_s, cnt in sorted(m_manifest['added'].items(), key=lambda x: int(x[0])):
        i = int(idx_s)
        mf = root / f'r21-blind{i}-input/manifest.jsonl'
        meta = load_jsonl(mf)[0] if mf.exists() else {}
        added_entries.append({
            'index': i,
            'stagingDir': f'.cache/r21-blind{i}',
            'projectName': meta.get('projectName'),
            'familyId': meta.get('familyId'),
            'commit': meta.get('commit'),
            'sourceHash': meta.get('sourceHash'),
            'taskCount': cnt,
            'role': 'training_only_staging',
            'neverUseAsBlind': True,
        })
    manifest = {
        'totalTasks': m_manifest['n'],
        'oldUnit1Tasks': m_manifest['old'],
        'added801_839Tasks': sum(e['taskCount'] for e in added_entries),
        'addedProjects': len(added_entries),
        'warning': '801-839 reuse r21-blind* staging naming strictly for archival loader compatibility. They are TRAINING ONLY and must NEVER be used as blind tests.',
        'primaryTrainingFile': entries[0],
        'addedTrainingSources': added_entries,
    }
    (n_dir / 'train-manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding='utf8')
    return manifest


def extract_bom_profile(src_dir: Path):
    ep_files = list(src_dir.glob('epro*.json'))
    if not ep_files:
        return set(), set()
    doc = load_json(ep_files[0])
    lcsc = set()
    syms = set()
    for pg in doc.get('pages', []):
        for c in pg.get('components', []):
            if c.get('lcscPart'):
                lcsc.add(str(c['lcscPart']).strip().upper())
            if c.get('name'):
                syms.add(str(c['name']).strip().upper())
    return lcsc, syms


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def near_duplicate_scan():
    # Collect train projects (r21-unit1 boards + 801-839) and retired test projects
    train_profs = {}
    for ep in sorted((root / 'r21-unit1').glob('epro*.json')):
        doc = load_json(ep)
        lcsc, syms = set(), set()
        for pg in doc.get('pages', []):
            for c in pg.get('components', []):
                if c.get('lcscPart'):
                    lcsc.add(str(c['lcscPart']).strip().upper())
                if c.get('name'):
                    syms.add(str(c['name']).strip().upper())
        train_profs[f'unit1:{ep.stem}'] = (lcsc, syms)

    for p in sorted(root.glob('r21-blind*')):
        if not p.is_dir() or not p.name[9:].isdigit():
            continue
        i = int(p.name[9:])
        if 801 <= i <= 839 and (p / 'blind.jsonl').exists():
            train_profs[f'tr:{i}'] = extract_bom_profile(p)

    test_profs = {}
    for p in sorted(root.glob('r21-blind*')):
        if not p.is_dir() or not p.name[9:].isdigit():
            continue
        i = int(p.name[9:])
        if not (801 <= i <= 839) and (p / 'blind.jsonl').exists():
            test_profs[f'te:{i}'] = extract_bom_profile(p)

    # 1. Within-train near duplicates (Jaccard >= 0.45 on LCSC or >= 0.55 on symbol names)
    train_keys = sorted(train_profs)
    within_train = []
    for a_i in range(len(train_keys)):
        ka = train_keys[a_i]
        la, sa = train_profs[ka]
        for b_i in range(a_i + 1, len(train_keys)):
            kb = train_keys[b_i]
            lb, sb = train_profs[kb]
            jl = jaccard(la, lb)
            js = jaccard(sa, sb)
            if jl >= 0.45 or js >= 0.55:
                within_train.append({'a': ka, 'b': kb, 'lcscJaccard': round(jl, 3), 'symJaccard': round(js, 3), 'sharedLcsc': len(la & lb)})

    # 2. Cross train-vs-retired-test near duplicates
    cross_hits = []
    for kt, (lt, st) in train_profs.items():
        for ke, (le, se) in test_profs.items():
            jl = jaccard(lt, le)
            js = jaccard(st, se)
            if jl >= 0.45 or js >= 0.55:
                cross_hits.append({'train': kt, 'test': ke, 'lcscJaccard': round(jl, 3), 'symJaccard': round(js, 3), 'sharedLcsc': len(lt & le)})

    within_train.sort(key=lambda x: -max(x['lcscJaccard'], x['symJaccard']))
    cross_hits.sort(key=lambda x: -max(x['lcscJaccard'], x['symJaccard']))
    return {
        'trainBoardCount': len(train_profs),
        'retiredTestBoardCount': len(test_profs),
        'withinTrainHighOverlap': within_train,
        'crossTrainTestHighOverlap': cross_hits,
    }


def main():
    exceptions = check_parsing_exceptions()
    manifest = build_train_manifest()
    dups = near_duplicate_scan()
    report = {'exceptions': exceptions, 'trainManifestSummary': {
        'totalTasks': manifest['totalTasks'],
        'oldUnit1Tasks': manifest['oldUnit1Tasks'],
        'added801_839Tasks': manifest['added801_839Tasks'],
        'addedProjects': manifest['addedProjects'],
    }, 'nearDuplicates': dups}
    (n_dir / 'n06-corpus-audit.json').write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding='utf8')
    print('=== N06 EXCEPTIONS ===')
    for k, v in exceptions.items():
        print(f"  [{k}] status={v['status']} eligible={v['trainingEligible']} extra={v.get('isLfsPointer')}")
    print('\n=== N06 TRAIN MANIFEST ===')
    print(json.dumps(report['trainManifestSummary'], indent=2))
    print(f"\n=== N06 NEAR DUPLICATES (train={dups['trainBoardCount']}, retired_test={dups['retiredTestBoardCount']}) ===")
    print(f"  within-train (>=0.45 LCSC or >=0.55 sym): {len(dups['withinTrainHighOverlap'])}")
    for x in dups['withinTrainHighOverlap'][:15]:
        print('   ', x)
    print(f"  cross train-test (>=0.45 LCSC or >=0.55 sym): {len(dups['crossTrainTestHighOverlap'])}")
    for x in dups['crossTrainTestHighOverlap'][:15]:
        print('   ', x)
    print('\nSAVED -> .cache/r21n/n06-corpus-audit.json & .cache/r21n/train-manifest.json')


if __name__ == '__main__':
    main()
