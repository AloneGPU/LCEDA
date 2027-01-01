"""R21 T2u single unified atomic terminal group map (r21u_groups.py).

Used identically across candidate generation, training folds, inference, reranking,
recovery, and final verification. Keyed strictly by (board, pcb, ref).
Extends r21t_groups cleanly WITHOUT blindly merging board-specific straps (EN/CE/VE/G):
  - Frozen strict symbol-metadata groups (exact identical GND/VDD/VCC/VIN/VOUT/L1/L2/LX/SW, single-gate FET S/D)
  - Multi-pin SMD LED exact identical 'A' / 'K' bundles (when package/footprint confirms LED; fixes 1628!)
  - Verified USB-C dual-orientation {DP1, DP2} & {DN1, DN2} ONLY when symbol confirms all 4 pins
  - Verified datasheet bundles from r21u_knowledge.json
  - Atomic veto propagation helper
"""
from collections import defaultdict
import json
import re
from pathlib import Path

import r21n_model as n
from r21u_topology import is_usb_c_dual, norm

KB_DOC = json.loads(Path(__file__).with_name("r21u_knowledge.json").read_bytes())
KB = KB_DOC["entries"]
LED_CFG = KB_DOC["led_parallel_rules"]


def match_kb(c):
    spec = KB.get(c.get("lcscPart"))
    if not spec:
        return None
    model, pkg, pins, _, _ = spec
    names = {str(p["number"]): norm(p["name"]) for p in (c.get("pins") or [])}
    if (
        len(names) == len(c.get("pins") or [])
        and c.get("name") == model
        and str(c.get("footprint", "")).startswith(pkg)
        and all(names.get(p) == name for p, name in pins.items())
    ):
        return spec
    return False


def groups(syms):
    """Build single unified atomic group map keyed by (board, pcb, ref)."""
    result = n.group_map_strict(syms)
    for key, parts in syms.items():
        if len(parts) != 1:
            continue
        c = parts[0]
        g = dict(result.get(key, {}))
        occupied = {p for grp in g.values() for p in grp}

        # 1. USB-C dual-orientation DP1/DP2 & DN1/DN2 ONLY when symbol confirms all 4
        if is_usb_c_dual(c):
            by_name = defaultdict(list)
            for p in c.get("pins") or []:
                by_name[norm(p.get("name"))].append(str(p["number"]))
            dp = sorted(set(by_name["DP1"]) | set(by_name["DP2"]))
            dn = sorted(set(by_name["DN1"]) | set(by_name["DN2"]))
            if len(dp) == 2 and not occupied.intersection(dp):
                g["USBC_PAIR_DP"] = dp
                occupied.update(dp)
            if len(dn) == 2 and not occupied.intersection(dn):
                g["USBC_PAIR_DN"] = dn
                occupied.update(dn)

        # 2. Multi-pin LED exact identical A / K bundles (e.g., 6-pin 5050 LED1..LED13 in 1628)
        fp = str(c.get("footprint", "")).upper()
        pins = c.get("pins") or []
        if len(pins) >= LED_CFG["min_pins"] and re.search(r"\bLED\b|LED[-_]", fp):
            by_ak = defaultdict(list)
            for p in pins:
                nm = norm(p.get("name"))
                if nm in LED_CFG["exact_names"]:
                    by_ak[nm].append(str(p["number"]))
            for ak, nums in by_ak.items():
                nums = sorted(set(nums))
                if len(nums) >= 2 and not occupied.intersection(nums):
                    g[f"LED_EXACT_{ak}"] = nums
                    occupied.update(nums)

        # 3. Verified datasheet bundles from r21u_knowledge.json
        spec = match_kb(c)
        if spec:
            for ids in spec[3]:
                used = set(ids)
                g = {k: v for k, v in g.items() if not used.intersection(v)}
                g["verified_" + ids[0]] = list(ids)
        result[key] = g
    return result


def propagate_atomic_veto(task, group_dict):
    """If ANY pin in an atomic group is vetoed, mark ALL pins in that group vetoed."""
    num_to_idx = {str(num): i for i, num in enumerate(task["numbers"])}
    cands = [dict(c) for c in task["candidates"]]
    for members in group_dict.values():
        idxs = [num_to_idx[m] for m in members if m in num_to_idx]
        if not idxs:
            continue
        if len(idxs) < len(members) or any(cands[i]["veto"] for i in idxs):
            for i in idxs:
                cands[i]["veto"] = True
    return dict(task, candidates=cands)


def is_atomic_complete(choice, group_dict):
    """True iff choice contains zero partial overlaps with any atomic group."""
    if not choice:
        return True
    ch = set(choice)
    for members in group_dict.values():
        ms = set(members)
        if ch & ms and not ms <= ch:
            return False
    return True
