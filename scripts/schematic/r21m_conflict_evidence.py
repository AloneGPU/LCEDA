"""Read-only postmortem of frozen T2m proposals. Never import from training."""
import csv
import hashlib
import json
from pathlib import Path
import r21m_ep as ep

root = Path('.cache/r21m')


def write(name, rows):
    with (root/name).open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def main():
    review = json.loads((root/'post-review.json').read_bytes())
    claims, changes = [], []
    groups = 0
    for i in range(901, 950):
        file = root/f'test/{i}-scores.json'
        if not file.exists():
            continue
        rows = json.loads(file.read_bytes())
        cases = review[str(i)]['cases']
        assert len(rows) == len(cases)
        for t, case in zip(rows, cases):
            assert all(case[k] == v for k, v in t.items())
            expected = set(t['gold'])
            if i == 906 and (set(t['l']) == expected) != (set(t['m']) == expected):
                changes.append(dict(change='lost' if set(t['l']) == expected else 'gain', **t))
            if len(expected) < 2:
                continue
            owners = [q for q in cases if q['pcb'] == t['pcb'] and q['target'] == t['target']
                      and expected.intersection(q['m'])]
            if len(owners) < 2:
                continue
            src = Path(f'.cache/r21-blind{i}-input')
            manifest = json.loads((src/'manifest.jsonl').read_bytes())
            raw = (src/manifest['fileName']).read_bytes()
            assert hashlib.sha256(raw).hexdigest() == manifest['sourceHash']
            doc = ep.documents(raw)['PCB', t['pcb']]
            refs = ep.attrs(doc)
            nets = {}
            for k, v in doc['PAD_NET'].items():
                _, parent, num, pid = json.loads(k)
                if refs[parent].get('Designator') == t['target']:
                    net = v['padNet']
                    assert nets.setdefault(str(num), net) == net
            net = nets[t['gold'][0]]
            assert net and {p for p, n in nets.items() if n == net} == expected
            groups += 1
            print(i, t['target'], net, t['gold'], len(owners))
            for q in owners:
                claims.append(dict(index=i, pcb=t['pcb'], ref=t['target'], trueNet=net,
                                   expected=t['gold'], assigned=q['m'], claimedFor=q['gold'],
                                   functions=q.get('functions'), flags=q.get('flags'),
                                   sourceHash=manifest['sourceHash']))
    assert groups == 5
    losses = sum(c['change'] == 'lost' for c in changes)
    print('claims, flagged, losses, gains', len(claims), sum(bool(c['flags']) for c in claims),
          losses, len(changes)-losses)
    assert 2*losses-len(changes) == 17
    write('split5.csv', claims)
    write('906-regression.csv', changes)


if __name__ == '__main__':
    main()
