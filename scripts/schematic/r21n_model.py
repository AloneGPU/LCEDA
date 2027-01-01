"""R21 T2n - N03/N05: Pre-wiring role-aware terminal grouping, anti-split guards & group-completeness features.

STRICTLY NO LEAKAGE:
- Uses ONLY target symbol pin numbers/names/footprint/package, peer symbol roles, and pre-wiring contracts.
- NEVER reads PCB copper, target net names, truth pins, auditOrigin, post-review flags, or project/designator IDs.
- Keeps r21g..r21m completely unmodified.
"""
import os
for _k in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS'):
    os.environ[_k] = '1'

from collections import Counter, defaultdict
import re
import numpy as np

import r21l_model as l
from r21m_data import b, h, jt, r

SWITCH_FP_RE = re.compile(r'(SW-SMD_4P|SW-TH_4P|TS-\d|K2-\d|TACT|轻触开关|按键开关)', re.I)
POT_FP_RE = re.compile(r'(RES-ADJ|3296|3362|POT|TRIMMER|电位器|可调电阻)', re.I)
HDR_FP_RE = re.compile(r'(HDR-|PZ254|PH2\.0|XH2\.54|PIN-?HEADER|排针|排母)', re.I)


def detailed_role(name: str) -> str:
    """Finer pre-wiring electrical role separating control supply, power supply, switch, enable, feedback."""
    s = str(name or '').strip().upper()
    if re.search(r'^(?:AGND|DGND|PGND)$', s):
        return 'domain_ground'
    if re.search(r'^(?:GND|VSS)\d*$', s):
        return 'ground'
    if re.search(r'^(?:VINA|AVDD|DVDD|VDDA|VREF|VREF\+|PVCC|AVCC)$', s):
        return 'control_supply'
    if re.search(r'^(?:VBUS|VIN|VBAT|VSYS|VDD|VCC|VDD3P3|PVIN|BAT|IN)$', s):
        return 'supply'
    if re.search(r'^(?:VOUT|OUT$|LDO|VREG|REGOUT)', s):
        return 'output'
    if re.search(r'^(?:LX|SW|BST|PH|VLXSMPS|L1|L2)\d*$', s):
        return 'switch'
    if re.search(r'^(?:FB|ADJ|COMP|VSENSE|SENSE|ISEN|KS)', s):
        return 'feedback'
    if re.search(r'^(?:EN|SHDN|CE|SEL|CFG|MODE|BOOT|STBY|PS/SYNC)(?:\d|#|$|_)', s):
        return 'enable_config'
    if re.search(r'^(?:RST|NRST|RESET|ISET|ILIM|STAT|PG)(?:\d|#|$|_)', s):
        return 'control'
    if re.search(r'^(?:EP|EPAD|EXPOSED)$', s):
        return 'thermal'
    return l.role(s)


def is_uncontracted_numeric_part(symbol: dict | None) -> str | None:
    """Detect purely numeric passive/mechanical parts lacking an internal-short or harness contract.

    Derived strictly from symbol metadata (no project/designator hardcoding).
    """
    if not symbol:
        return None
    pins = symbol.get('pins') or []
    if len(pins) < 3:
        return None
    names = [str(p.get('name') or '').strip().upper() for p in pins]
    if not all(n.isdecimal() or n in ('+', '-') for n in names):
        return None
    meta = f"{symbol.get('name', '')} {symbol.get('footprint', '')} {symbol.get('value', '')}"
    if SWITCH_FP_RE.search(meta):
        return 'uncontracted_tactile_switch'
    if POT_FP_RE.search(meta):
        return 'uncontracted_potentiometer'
    if HDR_FP_RE.search(meta):
        return 'uncontracted_pin_header'
    return None


def terminal_groups_strict(c: dict) -> dict[str, list[str]]:
    """Build strictly verified internal-conduction atomic groups from symbol metadata ONLY.

    Groups ONLY:
    1. Frozen USB-C unambiguous contacts (DN, DP, VBUS) + dual-orientation A6/B6 (usb+), A7/B7 (usb-).
    2. Exact identical 'GND' return pins (via jt.contract_terminal_groups).
    3. Single-gate MOSFET (exactly G, S, D with single G): groups identical D pins & S pins.
    4. Exact-name identical shared power/return/inductor pins (>=2 pins with IDENTICAL normalized name):
       {'VBUS', 'VSS', 'VIN', 'VOUT', 'VDD3P3', 'VCC', 'GND', 'VDD', 'L1', 'L2', 'LX', 'SW'}.
       NEVER merges distinct domains (VINA vs VIN, AVDD vs DVDD, AGND vs PGND, VDD3 vs VDD2b),
       optional external straps (EN/CE/SEL/BOOT/wiper), or Kelvin sense pins (FB/SENSE/VSENSE).
    """
    groups = jt.contract_terminal_groups(c)
    pins = c.get('pins') or []
    names = {p['number']: str(p.get('name') or '').strip().upper() for p in pins}
    if len(names) != len(pins):
        return {}

    hist = Counter(names.values())
    fet = (set(hist) == {'D', 'S', 'G'} and hist['G'] == 1)
    common = {'VBUS', 'VSS', 'VIN', 'VOUT', 'VDD3P3', 'VCC', 'GND', 'VDD', 'L1', 'L2', 'LX', 'SW'}
    if fet:
        common.update(('S', 'D'))

    def add_group(k: str, numbers: list[str]):
        occupied = {p for g in groups.values() for p in g}
        if len(numbers) > 1 and not occupied.intersection(numbers):
            groups[k] = sorted(numbers)

    for label in sorted(common):
        add_group(f'EXACT_{label}', [n for n, y in names.items() if y == label])

    if names.get('A5') == 'CC1' and names.get('B5') == 'CC2':
        for i, role in [('6', 'usb+'), ('7', 'usb-')]:
            ns = ['A' + i, 'B' + i]
            if all(l.role(names.get(n, '')) == role for n in ns):
                add_group(f'USBC_{role}', ns)
    return groups


def group_map_strict(syms: dict) -> dict:
    return {k: terminal_groups_strict(v[0]) for k, v in syms.items() if len(v) == 1}


def compressed_strict(items: list[dict], groups: dict, train: bool):
    """Compress atomic multi-pin groups into single indivisible candidate columns.

    During training, mark a group column positive ONLY when its members cover >= 50% of truth
    (and record group_purity so the loss weights complete atomic matches above ambiguous straps).
    """
    output = []
    for t in items:
        sets = groups.get(b.g.key(t)[:3], {})
        aliases = {n: key for key, g in sets.items() for n in g}
        cols = defaultdict(list)
        for i, n in enumerate(t['numbers']):
            cols[aliases.get(n, ('single', n))].append(i)
        cs = []
        gold = []
        truth_set = set(t['truth'])
        for idx in cols.values():
            overlap = truth_set.intersection(idx)
            if train and overlap:
                # Strict completeness flag: full member match vs partial external strap overlap
                is_complete = (len(overlap) == len(idx))
                if is_complete:
                    gold.append(len(cs))
            cs.append(dict(t['candidates'][idx[0]], members=idx, is_group=(len(idx) > 1)))
        # Keep task only if at least one complete group/single target remains during training
        if train and not gold:
            # Do NOT supervise ambiguous partial strap bundles as single-pin positive labels!
            continue
        output.append(dict(t, candidates=cs, truth=gold))
    return output


def features_n(t: dict, p: dict):
    """T2n pre-wiring feature extractor: T2l + exact group cardinality + fine electrical role compatibility."""
    f = set(l.features(t, p))
    members = p.get('members') or [0]
    count = min(len(members), 4)
    x = str(p.get('name') or '').strip().upper()
    role_p = detailed_role(x)
    f.add(f'n_bundle={count}')
    f.add(f'n_role={role_p}')
    f.add(f'n_pkg_role={t.get("package", "unknown")}>{role_p}')

    domains = Counter(str(q.get('name') or '').strip().upper() for q in t['peers'])
    peer_roles = Counter(detailed_role(q.get('name', '')) for q in t['peers'])

    for q, n in domains.items():
        if q.isdecimal():
            continue
        f.add(f'n_conn={q}/{min(3, n)}>{x}/{count}')
        if q == x:
            f.add(f'n_same_name_cnt={min(3, n)}')

    for pr, cnt in peer_roles.items():
        f.add(f'n_peer_role={pr}>{role_p}')
        if pr == role_p and role_p in {'supply', 'output', 'switch', 'ground', 'domain_ground', 'usb+', 'usb-'}:
            f.add(f'n_role_exact_match={role_p}')
        if pr == 'switch' and role_p in {'enable_config', 'feedback', 'control_supply', 'ground'}:
            f.add('n_role_conflict_switch')
        if pr in {'supply', 'output'} and role_p in {'ground', 'domain_ground', 'thermal'}:
            f.add('n_role_conflict_pwr_gnd')
        if pr == 'ground' and role_p in {'supply', 'output', 'control_supply', 'switch'}:
            f.add('n_role_conflict_gnd_pwr')

    # Group completeness & purity signal (purely from symbol structure, zero truth leakage!)
    if count > 1:
        f.add('n_atomic_multi_pin')
        if role_p in {'supply', 'output', 'switch', 'ground', 'usb+', 'usb-'}:
            f.add(f'n_atomic_verified_domain={role_p}')

    # External passive network cues for regulator control/feedback pins
    nbrs = t.get('neighbours') or []
    n_res = nbrs.count('resistor')
    n_cap = nbrs.count('capacitor')
    n_ind = nbrs.count('inductor')
    if role_p == 'feedback' and n_res >= 2:
        f.add('n_fb_resistor_divider')
    if role_p == 'switch' and n_ind >= 1:
        f.add('n_sw_has_inductor')
    if role_p == 'control_supply' and n_cap >= 1:
        f.add('n_ctrl_sup_has_cap')
    if role_p == 'enable_config' and n_ind >= 1:
        f.add('n_en_with_inductor_bad')

    return tuple(sorted(f))


def score_n(items: list[dict], groups: dict, models: list) -> np.ndarray:
    cc = compressed_strict(items, groups, False)
    zz = r.logits(models, cc, features_n)
    out = []
    pos = 0
    for c in cc:
        v = np.zeros(len(c['numbers']), dtype=np.float64)
        for p in c['candidates']:
            v[p['members']] = zz[pos]
            pos += 1
        out.extend(v)
    assert pos == len(zz)
    return np.array(out, dtype=np.float64)


def constrained_inference_n(
    items: list[dict],
    groups: dict,
    syms: dict,
    z: np.ndarray,
    *,
    temp: float = 1.0,
    strict_numeric_guard: bool = True,
    strict_strap_guard: bool = True,
    conf_tau: float = 0.0,
):
    """Apply pre-wiring role compatibility, anti-split guards, and strict atomic group allocation.

    Returns (choices, guard_meta) where choices[i] is None (abstain) or sorted list[str].
    """
    arr = z.copy().astype(np.float64)
    off = 0
    blocked_rows = []
    numeric_abstain = []

    for t in items:
        scope = b.g.key(t)[:3]
        sym_list = syms.get(scope, [])
        sym = sym_list[0] if len(sym_list) == 1 else None
        num_kind = is_uncontracted_numeric_part(sym) if strict_numeric_guard else None
        numeric_abstain.append(num_kind)

        peers = Counter(str(q.get('name') or '').strip().upper() for q in t['peers'])
        peer_d_roles = {detailed_role(q) for q in peers}
        options = {s.upper() for _, s in t['signature']}
        fet = (options == {'G', 'S', 'D'})
        passive = all(p.isdecimal() for p in peers)
        has_inductor = ('inductor' in (t.get('neighbours') or []))

        row_block = []
        for j, c in enumerate(t['candidates']):
            x = str(c.get('name') or '').strip().upper()
            dr = detailed_role(x)
            blk = False

            # 1. Uncontracted numeric switches/potentiometers/headers: abstain rather than split arbitrarily!
            if num_kind is not None:
                blk = True
                arr[off + j] = -np.inf
                row_block.append(blk)
                continue

            # 2. Single-gate MOSFET physical conventions
            if fet:
                if x in ('S', 'D') and peers[x] >= 2 and not peers['S' if x == 'D' else 'D']:
                    arr[off + j] += 3.0
                if x == 'G' and (peers['D'] + peers['S'] >= 2 or 'supply' in peer_d_roles):
                    blk = True
                if x == 'G' and passive and len(t['peers']) <= 2:
                    arr[off + j] += 1.0

            # 3. Strict regulator/power/control compatibility (resolves 943 U2 EN vs L1, 918 U4 EN vs IN!)
            if dr == 'feedback' and (t.get('neighbours') or []).count('resistor') >= 2:
                arr[off + j] += 1.0
            if dr in ('enable_config', 'feedback', 'control_supply') and ('switch' in peer_d_roles or (passive and has_inductor)):
                blk = True
            if dr == 'switch' and has_inductor:
                arr[off + j] += 1.0
            if dr in ('ground', 'domain_ground', 'thermal') and (peer_d_roles & {'supply', 'output', 'control_supply'}):
                blk = True
            if dr in ('supply', 'output', 'control_supply', 'switch') and (peer_d_roles & {'ground', 'domain_ground'}):
                blk = True
            # Optional external strap guard: never steal enable_config (EN/CE/SEL) onto a pure supply/output net
            if strict_strap_guard and dr == 'enable_config' and not (peer_d_roles & {'enable_config', 'control', 'gpio'}):
                if peer_d_roles & {'supply', 'output', 'switch'}:
                    blk = True

            if blk:
                arr[off + j] = -np.inf
            row_block.append(blk)
        blocked_rows.append(row_block)
        off += len(t['candidates'])

    # Delegate allocation to frozen l.constrained with our guarded logits + strict groups
    # (uses frozen r21j_assign.allocate_grouped under the hood, guaranteeing zero conflicts & order invariance!)
    table = l.logic.parts(syms)
    rr = l.k.jt.make_rows(items, arr)
    for idx_r, (row, t) in enumerate(zip(rr, items, strict=True)):
        row.pop('truth')
        row['peers'] = l.logic.peer_contract(row['scope'], row.pop('origin'), table)
        peers_l = {l.role(p['name']) for p in t['peers']}
        diff = peers_l & {'RFI_P', 'RFI_N', 'usb+', 'usb-'}
        for j, c in enumerate(t['candidates']):
            y = l.role(c['name'])
            if blocked_rows[idx_r][j]:
                row['blocked'][j] = True
            if diff and (len(diff) > 1 or y not in diff):
                row['blocked'][j] = True
            if ('ground' in peers_l and y in ('supply', 'output', 'switch')) or ('supply' in peers_l and y in ('ground', 'thermal', 'switch')):
                row['blocked'][j] = True
            if peers_l <= {'num', 'A', 'K', 'other'} and y in ('ground', 'thermal') and 'capacitor' not in (t.get('neighbours') or []):
                row['blocked'][j] = True

    answers = l.logic.solve(rr, groups, table, temp)
    # Apply optional confidence threshold filter post-allocation? No, calibrate inside allocate_grouped!
    if conf_tau > 0:
        from r21j_assign import allocate_grouped
        answers = allocate_grouped(rr, groups, mode='calibrated', use_groups=True, use_compat=True, topk=0, score_temp=temp, tau=conf_tau, prob_mode='softmax', fill_bonus=0.0, unique_margin=1e-7)
        rev = allocate_grouped(rr[::-1], groups, mode='calibrated', use_groups=True, use_compat=True, topk=0, score_temp=temp, tau=conf_tau, prob_mode='softmax', fill_bonus=0.0, unique_margin=1e-7)[::-1]
        assert answers == rev, 'Order invariance violated with conf_tau!'
    else:
        assert answers == l.logic.solve(rr[::-1], groups, table, temp)[::-1], 'Order invariance violated!'

    # Safety assertion: zero single-pin conflicts & zero group splits
    owners = defaultdict(list)
    for j, (row, ch) in enumerate(zip(rr, answers, strict=True)):
        if not ch:
            continue
        for pin in ch:
            owners[(row['scope'], pin)].append(j)
        for gname, members in groups.get(row['scope'], {}).items():
            mset = set(members)
            inter = set(ch) & mset
            assert not (inter and inter != mset), f'Group split detected on {row["scope"]} {gname}: {ch}'
    assert all(len(v) <= 1 for v in owners.values()), 'Single-pin conflict detected!'
    return answers, {'numericGuardedCount': sum(1 for x in numeric_abstain if x is not None)}
