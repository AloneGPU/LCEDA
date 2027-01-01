"""R21 T2n - N04: Deep audit of the old 13 lost recommendations across projects 21, 25, 32, 36."""
import csv
import json
import re
import subprocess
from pathlib import Path

root = Path('.cache')
m_dir = root / 'r21m'
n_dir = root / 'r21n'
n_dir.mkdir(parents=True, exist_ok=True)


def load_json(p: Path):
    return json.loads(p.read_text(encoding='utf8'))


def load_jsonl(p: Path):
    return [json.loads(line) for line in p.read_bytes().splitlines() if line.strip()]


def inspect_repo_docs(repo_slug: str):
    """Search local bare git repo for README/docs/config/firmware mentioning pin/header/harness."""
    owner = repo_slug.split('/')[0]
    matches = list(root.glob(f'r21*-{owner}.git'))
    if not matches:
        return {'repo': repo_slug, 'gitDir': None, 'hits': []}
    git_dir = str(matches[0])
    try:
        raw = subprocess.check_output(['git', '--git-dir=' + git_dir, 'ls-tree', '-rz', '--name-only', 'HEAD'], timeout=15).decode('utf8', 'replace')
        paths = [p for p in raw.split('\0') if p and re.search(r'(readme|\.md$|\.h$|\.c$|\.cpp$|\.py$|\.txt$|pin|config|harness)', p, re.I)]
        hits = []
        for p in paths[:25]:
            if re.search(r'\.(md|h|txt|py)$', p, re.I):
                try:
                    blob = subprocess.check_output(['git', '--git-dir=' + git_dir, 'show', f'HEAD:{p}'], timeout=10).decode('utf8', 'replace')
                    if len(blob) < 60000 and re.search(r'(pin|gpio|header|swd|uart|i2c|spi|pwm|adc|h1|h2|h3|h4|j\d)', blob, re.I):
                        snippet = [ln.strip() for ln in blob.splitlines() if re.search(r'(pin|gpio|h[1-4]|u[0-9]+|uart|i2c|spi|swd|pwm|adc|bat|en|rst)', ln, re.I)][:6]
                        hits.append({'path': p, 'snippets': snippet})
                except Exception:
                    pass
        return {'repo': repo_slug, 'gitDir': git_dir.replace('\\', '/'), 'candidateDocCount': len(paths), 'hits': hits[:6]}
    except Exception as e:
        return {'repo': repo_slug, 'gitDir': git_dir.replace('\\', '/'), 'error': str(e)[:120], 'hits': []}


def main():
    lost_rows = list(csv.DictReader((m_dir / 'lost13.csv').open(encoding='utf-8-sig')))
    pinset = load_json(m_dir / 'pinset.json')
    pinset_set = set()
    if isinstance(pinset, dict):
        for v in pinset.get('checked', []) + pinset.get('matches', []):
            if isinstance(v, str):
                pinset_set.add(v)
            elif isinstance(v, list):
                pinset_set.add(','.join(map(str, v)))

    # Project metadata for 21, 25, 32, 36
    proj_meta = {}
    doc_scans = {}
    for idx in sorted({int(r['batch']) for r in lost_rows}):
        mf = root / f'r21-blind{idx}-input/manifest.jsonl'
        meta = load_jsonl(mf)[0]
        proj_meta[idx] = meta
        doc_scans[idx] = inspect_repo_docs(meta['projectName'])

    cases = []
    for r in lost_rows:
        idx = int(r['batch'])
        origin = r['origin']
        author_verified_32 = (idx == 32 and origin in {'U26.37,H1.5', 'U26.22,H3.17', 'U26.17,H3.14', 'U26.11,H3.8'})
        # Inspect target component & peer pin names from epro JSON
        epro = load_json(next((root / f'r21-blind{idx}').glob('epro*.json')))
        comps = {}
        for pg in epro['pages']:
            if pg['source']['pcb'] == r['pcb']:
                for c in pg['components']:
                    comps[c['designator']] = c
        tc = comps.get(r['target'], {})
        t_pin_map = {p['number']: p['name'] for p in tc.get('pins', [])}
        gold_name = t_pin_map.get(r['gold'], '')
        peer_info = []
        for ep_str in origin.split(','):
            pref, _, ppin = ep_str.rpartition('.')
            if pref == r['target']:
                continue
            pc = comps.get(pref, {})
            pmap = {p['number']: p['name'] for p in pc.get('pins', [])}
            peer_info.append({'ep': ep_str, 'part': pc.get('name'), 'pinName': pmap.get(ppin)})

        def status(pred):
            if not pred:
                return 'abstain'
            return 'hit' if pred == r['gold'] else 'wrong'

        cases.append({
            'batch': idx,
            'repo': proj_meta[idx]['projectName'],
            'pcb': r['pcb'],
            'target': r['target'],
            'targetPart': tc.get('name'),
            'goldPin': r['gold'],
            'goldName': gold_name,
            'origin': origin,
            'peers': peer_info,
            'k': r['k'], 'kStatus': status(r['k']),
            'l': r['l'], 'lStatus': status(r['l']),
            'grouped': r['grouped'], 'groupedStatus': status(r['grouped']),
            'm': r['m'], 'mStatus': status(r['m']),
            'authorDiagramVerifiedOnly': author_verified_32,
            'previouslyRecoveredIn': [ver for ver in ('k', 'l', 'grouped') if r[ver] == r['gold']],
        })

    # Print compact report
    print(f'=== N04 OLD 13 LOST CASES ===')
    for c in cases:
        print(f"  [{c['batch']}] {c['target']}.{c['goldPin']} ({c['goldName']}) | k={c['k'] or '-'}({c['kStatus']}) "
              f"l={c['l'] or '-'}({c['lStatus']}) grp={c['grouped'] or '-'}({c['groupedStatus']}) m={c['m'] or '-'}({c['mStatus']}) "
              f"| prevRec={c['previouslyRecoveredIn']} | author32={c['authorDiagramVerifiedOnly']} | peers={c['peers']}")

    print('\n=== REPO DOC SCANS (21, 25, 32, 36) ===')
    for idx, ds in doc_scans.items():
        print(f"  [{idx}] {ds['repo']} | git={ds.get('gitDir')} | docHits={len(ds.get('hits', []))}")
        for h in ds.get('hits', [])[:3]:
            print(f"    {h['path']}: {h['snippets'][:2]}")

    out = {'cases': cases, 'docScans': doc_scans}
    (n_dir / 'n04-lost13-audit.json').write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding='utf8')
    print('\nSAVED -> .cache/r21n/n04-lost13-audit.json')


if __name__ == '__main__':
    main()
