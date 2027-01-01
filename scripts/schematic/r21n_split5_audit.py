"""R21 T2n - N02: Audit exact device metadata, symbol pinouts, and competing tasks for the 5 split groups."""
import csv
import json
from collections import defaultdict
from pathlib import Path
import r21m_ep as ep

root = Path('.cache')
m_dir = root / 'r21m'
n_dir = root / 'r21n'
n_dir.mkdir(parents=True, exist_ok=True)


def load_json(p: Path):
    return json.loads(p.read_text(encoding='utf8'))


def load_jsonl(p: Path):
    return [json.loads(line) for line in p.read_bytes().splitlines() if line.strip()]


def main():
    split_rows = list(csv.DictReader((m_dir / 'split5.csv').open(encoding='utf-8-sig')))
    seen_groups = []
    seen_keys = set()
    for r in split_rows:
        gk = (int(r['index']), r['pcb'], r['ref'])
        if gk not in seen_keys:
            seen_keys.add(gk)
            seen_groups.append(gk)

    report = []
    for idx, pcb, ref in seen_groups:
        in_dir = root / f'r21-blind{idx}-input'
        meta = load_jsonl(in_dir / 'manifest.jsonl')[0]
        src_dir = root / f'r21-blind{idx}'
        epro_doc = load_json(next(src_dir.glob('epro*.json')))

        # Locate exact component symbol
        comp_matches = []
        comp_by_ref = {}
        for pg in epro_doc['pages']:
            if pg['source']['pcb'] != pcb:
                continue
            for c in pg['components']:
                comp_by_ref[c['designator']] = c
                if c['designator'] == ref:
                    comp_matches.append(c)

        # Also inspect raw EPRO2 device metadata for exact manufacturer/LCSC/symbol info
        raw_bytes = (in_dir / meta['fileName']).read_bytes()
        docs = ep.documents(raw_bytes)
        dev_info = {}
        if comp_matches:
            dev_id = comp_matches[0].get('device')
            if dev_id and ('DEVICE', dev_id) in docs:
                dev_info = ep.meta(docs['DEVICE', dev_id])

        # Load tasks and T2m predictions on this component
        tasks = [t for t in load_jsonl(src_dir / 'tasks-blind.jsonl') if t['pcb'] == pcb and t['target'] == ref]
        scores = [t for t in load_json(m_dir / f'test/{idx}-scores.json') if t['pcb'] == pcb and t['target'] == ref]
        score_map = {(t['target'], tuple(t['origin'])): t for t in scores}

        comp_tasks = []
        for t in tasks:
            sc = score_map.get((t['target'], tuple(t['origin'])))
            peers = []
            for p_end in t['origin']:
                pref, _, ppin = p_end.rpartition('.')
                if pref == ref:
                    continue
                pc = comp_by_ref.get(pref, {})
                pmap = {p['number']: p['name'] for p in pc.get('pins', [])}
                peers.append({
                    'endpoint': p_end,
                    'partName': pc.get('name'),
                    'value': pc.get('value'),
                    'lcsc': pc.get('lcscPart'),
                    'pinName': pmap.get(ppin),
                })
            comp_tasks.append({
                'origin': t['origin'],
                'truthPins': [t['numbers'][j] for j in t['truth']],
                'inScoredSet': sc is not None,
                't2k': sc['k'] if sc else None,
                't2l': sc['l'] if sc else None,
                'grouped': sc['grouped'] if sc else None,
                't2m': sc['m'] if sc else None,
                'peers': peers,
            })

        c0 = comp_matches[0] if comp_matches else {}
        attrs = dev_info.get('attributes', {}) if isinstance(dev_info, dict) else {}
        entry = {
            'index': idx,
            'projectName': meta['projectName'],
            'commit': meta['commit'],
            'sourceHash': meta['sourceHash'],
            'pcb': pcb,
            'ref': ref,
            'unitCount': len(comp_matches),
            'name': c0.get('name'),
            'value': c0.get('value'),
            'lcscPart': c0.get('lcscPart'),
            'footprint': c0.get('footprint'),
            'manufacturer': attrs.get('Manufacturer') or attrs.get('Supplier'),
            'manufacturerPart': attrs.get('Manufacturer Part') or dev_info.get('title'),
            'description': attrs.get('Description'),
            'pins': [{'number': p['number'], 'name': p['name'], 'type': p.get('type')} for p in c0.get('pins', [])],
            'tasksOnComponent': comp_tasks,
        }
        report.append(entry)
        print(f"\n=== [{idx}] {meta['projectName']} | {ref} ===")
        print(f"  MPN={entry['manufacturerPart']} | name={entry['name']} | val={entry['value']} | LCSC={entry['lcscPart']} | FP={entry['footprint']}")
        print(f"  Mfr={entry['manufacturer']} | Desc={str(entry['description'])[:120]}")
        print(f"  Pins ({len(entry['pins'])}):", [(p['number'], p['name'], p['type']) for p in entry['pins']])
        for ct in comp_tasks:
            print(f"    TASK truth={ct['truthPins']} | inScored={ct['inScoredSet']} | k={ct['t2k']} l={ct['t2l']} grp={ct['grouped']} m={ct['t2m']} | peers={[(p['endpoint'], p['partName'], p['pinName']) for p in ct['peers']]}")

    (n_dir / 'n02-split5-raw.json').write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding='utf8')
    print('\nSAVED -> .cache/r21n/n02-split5-raw.json')


if __name__ == '__main__':
    main()
