"""R21 T2u two-stage verified contract pre-allocation (r21u_contracts.py).

Extends r21t_contracts cleanly with:
  - Stage 1 `pre_allocate(items, syms, net_idx, gm)` reserving:
      - Panasonic TQ2-24V (C190558) <-> Toshiba ULN2803APG (C5252) coil+/coil-
      - HTC LM1117S-3.3 (C126027) fixed regulator
      - Diodes AL8862SP-13 (C526360) LED driver
      - USB-C 2-hop pass-through role-verified DP/DN/CC1/CC2 (ONLY when unambiguous!)
  - Stage 2 `enforce_post(items, syms, choices)` enforcing:
      - Datasheet guards (FPC numeric, PCA9306, ADA4352-2, AMC1311, INA226)
      - Hard USB-C SBU1/SBU2 exclusion unless peers carry explicit SBU/AUX/audio evidence
      - Strict unique ownership and conflict rejection.
"""
from collections import Counter, defaultdict
import json
from pathlib import Path

import r21p_policy as pbase
from r21u_groups import is_atomic_complete, match_kb
from r21u_topology import (
    has_explicit_sbu_evidence,
    is_usb_connector,
    norm,
    trace_upstream_roles,
    usb_role_of_name,
)

KB_DOC = json.loads(Path(__file__).with_name("r21u_knowledge.json").read_bytes())
KB = KB_DOC["entries"]
RELAY_CFG = KB_DOC["relay_contracts"]["TQ2_ULN2803"]


def relay_proposals_with_trace(tasks, sy):
    """Yield (pair_dict, reason) for verified C190558 <-> C5252 pairs, plus rejection trace."""
    rc = RELAY_CFG
    relay_fp = rc["relay_footprint"]
    relay_lcsc = rc["relay_lcsc"]
    relay_part = rc["relay_part"]
    driver_lcsc = rc["driver_lcsc"]
    driver_part = rc["driver_part"]
    cpos = rc["coil_pos_pin"]
    cneg = rc["coil_neg_pin"]
    out_pins = set(rc["driver_output_pins"])

    pairs = defaultdict(lambda: defaultdict(list))
    rejected = []
    for i, t in enumerate(tasks):
        scope = (t["board"], t.get("pcb"))
        devices = sy.get((*scope, t["target"]), [])
        if len(devices) != 1:
            continue
        u = devices[0]
        if (
            u.get("lcscPart") != relay_lcsc
            or u.get("part") != relay_part
            or u.get("footprint") != relay_fp
            or len(u.get("pins", [])) != rc["relay_pin_count"]
        ):
            continue
        for e in t["origin"]:
            ref, pin = e.rsplit(".", 1)
            if ref == t["target"]:
                continue
            parts = sy.get((*scope, ref), [])
            if len(parts) != 1:
                continue
            d = parts[0]
            if d.get("lcscPart") != driver_lcsc or d.get("part") != driver_part:
                continue
            names = [p["name"] for p in d.get("pins", []) if str(p["number"]) == str(pin)]
            slot = None
            if str(pin) == rc["driver_clamp_pin"] and names == [rc["driver_clamp_name"]]:
                slot = cpos
            elif str(pin) in out_pins and names == ["O" + str(19 - int(pin))]:
                slot = cneg
            if slot:
                if slot in t["numbers"] and not t["candidates"][t["numbers"].index(slot)]["veto"]:
                    pairs[(*scope, t["target"])][slot].append((ref, i))
                else:
                    rejected.append({"task": i, "target": t["target"], "slot": slot, "reason": "vetoed_or_missing_pin"})

    accepted = []
    for (board, pcb, ref), group in pairs.items():
        if not group[cneg] and len({i for _, i in group[cpos]}) == 1:
            i = group[cpos][0][1]
            for e in tasks[i]["origin"]:
                other, pin = e.rsplit(".", 1)
                if other == ref or str(pin) != cpos:
                    continue
                dev = sy.get((board, pcb, other), [])
                if (
                    len(dev) == 1
                    and dev[0].get("lcscPart") == relay_lcsc
                    and dev[0].get("part") == relay_part
                    and dev[0].get("footprint") == relay_fp
                    and len(dev[0].get("pins", [])) == rc["relay_pin_count"]
                ):
                    accepted.append(({i: [cpos]}, "clamp_rail_matching_coil"))
                    break
        if len({i for _, i in group[cpos]}) == 1 and len(group[cneg]) == 1:
            a, b_item = group[cpos][0], group[cneg][0]
            if (b_item[0], a[1]) in group[cpos] and a[1] != b_item[1]:
                accepted.append(({a[1]: [cpos], b_item[1]: [cneg]}, "paired_uln2803_clamp_and_out"))
    return accepted, rejected


def pre_allocate(items, syms, net_idx, gm):
    """Stage 1: reserve verified, non-vetoed, unique contract assignments BEFORE neural scoring."""
    reserved = {}
    reserved_pins = defaultdict(set)
    reserved_scopes_handled = set()
    trace = []

    def try_reserve(task_idx, pins, reason):
        t = items[task_idx]
        scope = (t["board"], t.get("pcb"), t["target"])
        avail = {p for p, c in zip(t["numbers"], t["candidates"], strict=True) if not c["veto"]}
        if not pins:
            return False
        if not set(pins) <= avail:
            trace.append({"idx": task_idx, "target": t["target"], "pins": pins, "status": "rejected_veto", "reason": reason})
            return False
        if not is_atomic_complete(pins, gm.get(scope, {})):
            trace.append({"idx": task_idx, "target": t["target"], "pins": pins, "status": "rejected_partial_group", "reason": reason})
            return False
        if reserved_pins[scope] & set(pins):
            trace.append({"idx": task_idx, "target": t["target"], "pins": pins, "status": "rejected_pin_conflict", "reason": reason})
            return False
        reserved[task_idx] = sorted(pins)
        reserved_pins[scope].update(pins)
        reserved_scopes_handled.add(task_idx)
        trace.append({"idx": task_idx, "target": t["target"], "pins": sorted(pins), "status": "reserved", "reason": reason})
        return True

    # 1A. Verified Panasonic TQ2-24V <-> Toshiba ULN2803APG relay coil/clamp pairs
    accepted_relays, rejected_relays = relay_proposals_with_trace(items, syms)
    for r in rejected_relays:
        trace.append({"idx": r["task"], "target": r["target"], "pins": [r["slot"]], "status": "rejected", "reason": r["reason"]})
    relay_owners = defaultdict(list)
    for pair, reason in accepted_relays:
        for ti, pins in pair.items():
            scope = (items[ti]["board"], items[ti].get("pcb"), items[ti]["target"])
            for p in pins:
                relay_owners[(scope, p)].append((ti, pins, reason))
    conflicted_relay_tasks = set()
    for (_scope, _p), claims in relay_owners.items():
        uniq_tasks = {ti for ti, _, _ in claims}
        if len(uniq_tasks) > 1:
            conflicted_relay_tasks.update(uniq_tasks)
    for pair, reason in accepted_relays:
        if any(ti in conflicted_relay_tasks for ti in pair):
            for ti, pins in pair.items():
                trace.append({"idx": ti, "target": items[ti]["target"], "pins": pins, "status": "rejected_multi_claim", "reason": reason})
            continue
        ok = True
        for ti, pins in pair.items():
            t = items[ti]
            scope = (t["board"], t.get("pcb"), t["target"])
            avail = {p for p, c in zip(t["numbers"], t["candidates"], strict=True) if not c["veto"]}
            if not set(pins) <= avail or (reserved_pins[scope] & set(pins)):
                ok = False
        if not ok:
            continue
        for ti, pins in pair.items():
            try_reserve(ti, pins, reason)

    # 1B. Fixed LM1117S-3.3 (C126027) & AL8862SP-13 (C526360) datasheet contracts
    lm_locked = defaultdict(list)
    al_locked = defaultdict(list)
    for i, t in enumerate(items):
        if i in reserved_scopes_handled:
            continue
        scope = (t["board"], t.get("pcb"), t["target"])
        sy = syms.get(scope, [])
        if len(sy) != 1:
            continue
        c = sy[0]
        peers = {norm(p["name"]) for p in t["peers"]}
        exact = pbase.contract(c, peers)
        if exact is not None:
            lm_locked[scope].append((i, exact))
            reserved_scopes_handled.add(i)
        elif c.get("lcscPart") == "C526360" and match_kb(c):
            spec = KB["C526360"]
            choices = [ids for name, ids in [("GND", spec[3][0]), ("CTRL", ["8"]), ("VIN", ["4"])] if name in peers]
            al_locked[scope].append((i, list(choices[0]) if len(choices) == 1 else []))
            reserved_scopes_handled.add(i)

    for locked_map, label in [(lm_locked, "lm1117s_3v3_contract"), (al_locked, "al8862sp13_contract")]:
        for scope, entries in locked_map.items():
            for i, pins in entries:
                if not pins:
                    continue
                unique = not any(set(pins) & set(v) for j, v in entries if i != j and v)
                if unique:
                    try_reserve(i, pins, label)
                else:
                    trace.append({"idx": i, "target": items[i]["target"], "pins": pins, "status": "rejected_conflict", "reason": label})

    # 1C. USB-C 2-hop pass-through role-verified contract (DP/DN/CC1/CC2)
    usb_claims = defaultdict(list)
    for i, t in enumerate(items):
        if i in reserved_scopes_handled:
            continue
        scope = (t["board"], t.get("pcb"), t["target"])
        sy = syms.get(scope, [])
        if len(sy) != 1 or not is_usb_connector(sy[0]):
            continue
        c = sy[0]
        tr = trace_upstream_roles(t, syms, net_idx, max_hops=2)
        u_roles = tr["usb_roles"]
        sig_roles = u_roles & {"usb_dp", "usb_dn", "usb_cc1", "usb_cc2"}
        if len(sig_roles) != 1 or (u_roles & {"usb_vbus", "usb_gnd", "usb_sbu"}):
            continue
        want_role = next(iter(sig_roles))
        matching_pins = sorted(
            str(p["number"])
            for p in c.get("pins") or []
            if want_role in usb_role_of_name(p.get("name", ""))
        )
        if not matching_pins:
            continue
        gdict = gm.get(scope, {})
        if len(matching_pins) == 1:
            usb_claims[scope].append((i, matching_pins, f"usb_2hop_{want_role}"))
        elif any(set(matching_pins) == set(grp) for grp in gdict.values()):
            usb_claims[scope].append((i, matching_pins, f"usb_2hop_pair_{want_role}"))

    for scope, claims in usb_claims.items():
        pin_cnt = Counter(p for _, pins, _ in claims for p in pins)
        for i, pins, reason in claims:
            if all(pin_cnt[p] == 1 for p in pins):
                try_reserve(i, pins, reason)

    return reserved, reserved_pins, reserved_scopes_handled, trace


def enforce_post(items, syms, choices):
    """Stage 2 post-allocation verification: datasheet guards, USB-C SBU exclusion, strict uniqueness."""
    owners = defaultdict(list)
    cur = [list(p) if p else [] for p in choices]
    for j, t in enumerate(items):
        scope = (t["board"], t.get("pcb"), t["target"])
        sy = syms.get(scope, [])
        answer = cur[j]

        # Numeric-only FPC connector guard (no independent harness pinout)
        if (
            len(sy) == 1
            and str(sy[0].get("footprint", "")).startswith("FPC-")
            and all(str(p["name"]).isdigit() for p in sy[0]["pins"])
        ):
            buses = {"DIN", "DOUT", "MOSI", "MISO", "SCL", "SDA", "SCK", "TX", "RX", "CLK", "CS"}
            if not buses.intersection(norm(p["name"]) for p in t["peers"]):
                answer = []

        # Hard USB-C SBU1/SBU2 exclusion: never emit SBU without explicit sideband peer evidence
        if answer and len(sy) == 1 and is_usb_connector(sy[0]):
            pin_map = {str(p["number"]): str(p.get("name", "")).upper().strip() for p in (sy[0].get("pins") or [])}
            if any(pin_map.get(str(pn), "").startswith("SBU") for pn in answer):
                if not has_explicit_sbu_evidence(t.get("peers") or []):
                    answer = []

        if len(sy) == 1 and sy[0].get("lcscPart") in KB:
            c = sy[0]
            code = c["lcscPart"]
            model, pkg, pins, _groups, _url = KB[code]
            fp_ok = c.get("footprint") == pkg if code in ("C526360", "C353162", "C9900148259", "C2866570") else str(c.get("footprint", "")).startswith(pkg)
            if code in ("C353162", "C9900148259", "C2866570"):
                if model != c.get("name") or not fp_ok or len(c["pins"]) != len(pins) or pins != {str(p["number"]): norm(p["name"]) for p in c["pins"]}:
                    answer = []
                elif code == "C353162":
                    peers = {norm(p["name"]) for p in t["peers"]}
                    if "SCL" in peers and not set(answer) <= {"3", "6"}:
                        answer = []
                    if "SDA" in peers and not set(answer) <= {"4", "5"}:
                        answer = []
                    if set(answer) & {"7", "8"}:
                        answer = []
                elif code == "C9900148259":
                    roles = {norm(p["name"]) for p in t["peers"]}
                    if not roles.intersection({"OUTA", "OUTB", "AVDD", "DVDD", "AVSS", "DVSS", "+INA", "+INB", "\u2013INA", "\u2013INB", "-INA", "-INB"}) or set(answer) & {"5", "16"}:
                        answer = []
                elif code == "C2866570":
                    if set(answer) & {"1", "4", "5", "8"}:
                        answer = []
            elif code == "C49851":
                if model == c.get("name") and fp_ok and len(c["pins"]) == len(pins) and pins == {str(p["number"]): norm(p["name"]) for p in c["pins"]}:
                    peers = {norm(p["name"]) for p in t["peers"]}
                    if "SCL" in peers and not set(answer) <= {"5"}:
                        answer = []
                    if "SDA" in peers and not set(answer) <= {"4"}:
                        answer = []
                else:
                    answer = []

        cur[j] = answer

    result = []
    for j, t in enumerate(items):
        scope = (t["board"], t.get("pcb"), t["target"])
        answer = cur[j]
        for pin in answer:
            owners[(scope, pin)].append(j)
        result.append(answer)
    for indices in owners.values():
        if len(indices) > 1:
            for j in indices:
                result[j] = []
    return [a if a else None for a in result]
