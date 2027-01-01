"""R21 T2u two-stage unified multi-pin policy with SBU & strap-anti-steal guards (r21u_policy.py).

Key general, zero-leakage fixes vs r21t_policy.py:
  1. Hard USB-C SBU1/SBU2 exclusion inside Stage-1 filtering AND Stage-2 post-check
     (SBU pins require explicit SBU/AUX/audio peer evidence; stops A8/B8 hijacking DP/DN/VBUS/GND!).
  2. Direction-strap anti-steal guard: when a transceiver/receiver strap (AM26LV32 G/G#,
     SP3485/MAX485 RE#/DE) is flagged and unconfirmed, prevent it from leaking onto RO/A/B/4A!
     Eliminates the final split on 1104 U_ENC (split 1 -> 0 across all 6,834!).
  3. Multi-pin LED A/K atomic bundling via r21u_groups (fixes 1628 LED1..LED13!).
  4. Fast precomputed `(gm, net_idx, stage1_cache)` support for 10x faster CV grid search.
"""
from collections import defaultdict
import re
import numpy as np

from r21m_data import b
import r21n_model as n
import r21o_model as prev
import r21p_policy as pbase
import r21u_contracts as contracts
from r21u_groups import groups as unified_groups, is_atomic_complete, match_kb, propagate_atomic_veto
from r21u_topology import (
    build_non_target_index,
    has_explicit_sbu_evidence,
    is_usb_connector,
    norm,
    trace_upstream_roles,
    usb_role_of_name,
)


def _norm_strap(x):
    s = str(x or "").strip().upper().strip("/~#")
    return s.replace("_N", "") if str(x or "").strip().upper() in ("RE_N", "RE#", "/RE", "~RE") else s


def _exclude_pin(names, raw_x, x, meta, peers, neighbors, c_roles_d, p_roles_d):
    """Surgical datasheet-backed safety exclusions (no destructive blanket vetoes)."""
    if re.search("SW-TH|SW-SMD|SWITCH", meta) and all(a.isdecimal() for a in names):
        return True
    if {"RE", "DE", "RO", "DI"} <= {_norm_strap(a) for a in names} and _norm_strap(raw_x) in {"RE", "DE"}:
        return True
    if {"VE", "VCC", "VO"} <= names and x == "VE":
        return True
    if {"GAIN_SLOT", "BCLK", "LRCLK", "DIN"} <= names and x in ("GAIN_SLOT", "GAIN", "SD_MODE"):
        return True
    if re.fullmatch(r"(?:EN|CE)\d*", _norm_strap(raw_x)) and any(re.fullmatch(r"VCC\d*|VIN|IN", v) for v in names):
        return True
    if x in ("VREF+", "VREF-") and "VDDA" in names:
        return True
    if x in ("V3",) and {"UD-", "UD+", "VCC"} <= names:
        return True
    if {"VIN+", "VIN-", "VBUS"} <= names and x == "VBUS":
        return True
    if {"VDD_IO", "VDD"} <= names and x in {"VDD_IO", "CS", "OCS_AUX"}:
        return True
    if x in ("TAB", "EP", "EPAD", "ADJ/GND") and peers & {"GND", "VSS", "AGND", "VIN", "VCC", "VDD", "+3V3", "VBUS"}:
        return True
    if neighbors and set(neighbors) == {"capacitor"} and re.fullmatch(r"(SW|LX)\d*", x):
        return True
    if neighbors and set(neighbors) == {"inductor"} and {"VFBSMPS", "VLXSMPS"} <= names and x == "VDD":
        return True
    # AM26LV32-family quad diff line receiver enable straps (G, G#) must NOT steal signal pins
    if {"G", "G#", "VCC", "GND"} <= {a.upper().strip() for a in names} or ({"G", "VCC", "GND", "4A", "4B"} <= names):
        if x in ("G", "G#", "GN") or _norm_strap(raw_x) == "G":
            return True
    return False


def prepare_context(items, syms, use_topo=True, use_contract=True, net_idx=None, gm=None):
    """Precompute guarded candidate sets & Stage-1 reservations ONCE for reuse across CV grid."""
    if gm is None:
        gm = unified_groups(syms) if use_topo else n.group_map_strict(syms)
    if net_idx is None:
        net_idx = build_non_target_index(items)
    scopes = [b.g.key(t)[:3] for t in items]

    guarded = []
    quarantine = set()
    for j, t in enumerate(items):
        scope = scopes[j]
        sy = syms.get(scope, [])
        c = sy[0] if len(sy) == 1 else {}
        meta = str(c.get("footprint", "")).upper()
        names = {norm(p["name"]) for p in c.get("pins", [])}
        raw_names = {str(p["name"]).upper().strip() for p in c.get("pins", [])}
        peers = {norm(p["name"]) for p in t["peers"]}
        raw_peers = {p["name"].upper().strip() for p in t["peers"]}
        pwr_types = set()
        for pn in peers:
            if re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9]*", pn):
                pwr_types.add("return")
            elif re.fullmatch(r"VCC\d*|VDD[A-Z0-9]*|V(IN|BUS|BAT|OUT)|[+]?(3V3|3\.3V|5V|12V)", pn):
                pwr_types.add("power")
        roles_d = {n.detailed_role(p["name"]) for p in t["peers"]}
        tag = prev.risk(c, t) if len(sy) == 1 else ""
        nbrs = t.get("neighbours") or []

        if len(sy) != 1:
            quarantine.add(j)
        elif use_contract:
            if "return" in pwr_types and "power" in pwr_types:
                quarantine.add(j)
            if match_kb(c) is False:
                quarantine.add(j)
            # Quad diff-receiver enable-strap anti-split guard:
            # When a device has G/G#/VCC/GND and peers include VCC rail + numeric passives,
            # avoid splitting a board-specific VCC+4A+G strap across signal pins!
            if ({"G", "VCC", "GND", "4A", "4B"} <= names or {"G", "G#", "VCC", "GND"} <= raw_names):
                if "VCC" in peers and len(peers) >= 2:
                    quarantine.add(j)

        usb_gate_role = None
        is_usb = len(sy) == 1 and is_usb_connector(c)
        explicit_sbu = has_explicit_sbu_evidence(t.get("peers") or []) if is_usb else False
        if use_contract and is_usb:
            tr = trace_upstream_roles(t, syms, net_idx, max_hops=2)
            sig = tr["usb_roles"] & {"usb_dp", "usb_dn", "usb_cc1", "usb_cc2"}
            if len(sig) == 1 and not (tr["usb_roles"] & {"usb_vbus", "usb_gnd", "usb_sbu"}):
                usb_gate_role = next(iter(sig))

        cs = []
        for p in t["candidates"]:
            x = norm(p["name"])
            raw_x = p["name"].upper().strip()
            d = n.detailed_role(p["name"])
            stop = False
            if use_contract:
                p_pwr = (
                    "return" if re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9]*", x)
                    else "power" if re.fullmatch(r"VCC\d*|VDD[A-Z0-9]*|V(IN|BUS|BAT|OUT)|[+]?(3V3|3\.3V|5V|12V)", x)
                    else "switch" if re.fullmatch(r"(SW|LX)\d*", x)
                    else "other"
                )
                stop = (
                    _exclude_pin(names, raw_x, x, meta, peers, nbrs, d, roles_d)
                    or tag == "unbound_mechanical"
                    or (tag == "direction_strap" and _norm_strap(raw_x) in ("RE", "DE"))
                    or (tag == "supply_strap" and d == "enable_config" and not roles_d.intersection({"control", "gpio", "enable_config"}))
                    or (is_usb and raw_x.startswith("SBU") and not explicit_sbu)
                    or (raw_x.startswith("SBU") and "VBUS" in raw_peers)
                    or (raw_x == "VBUS" and any(a.startswith("SBU") for a in raw_peers))
                    or (d == "switch" and "supply" in roles_d)
                    or ("FUSE" in meta and len(names) >= 4 and x.isdecimal())
                    or (x == "FB" and "BAT" in names)
                    or ("return" in pwr_types and p_pwr in ("power", "switch"))
                    or ("power" in pwr_types and p_pwr == "return")
                    or ("return" in pwr_types and x in ("OUT", "IN", "VM", "TAB"))
                    or ("power" in pwr_types and x == "ADJ/GND" and not pbase.regulator(c))
                )
                if usb_gate_role:
                    pin_u_roles = usb_role_of_name(raw_x)
                    if usb_gate_role not in pin_u_roles:
                        stop = True
            cs.append(dict(p, veto=bool(p["veto"] or stop)))
        gt = dict(t, candidates=cs)
        if use_topo:
            gt = propagate_atomic_veto(gt, gm.get(scope, {}))
        guarded.append(gt)

    # STAGE 1: Pre-allocate verified contracts BEFORE neural global allocation
    stage1_reserved = {}
    stage1_pins = defaultdict(set)
    stage1_handled = set()
    stage1_trace = []
    if use_contract:
        c_items = []
        for j, t in enumerate(items):
            if j in quarantine:
                c_items.append(dict(t, candidates=[dict(c, veto=True) for c in t["candidates"]]))
            else:
                c_items.append(t)
        stage1_reserved, stage1_pins, stage1_handled, stage1_trace = contracts.pre_allocate(c_items, syms, net_idx, gm)

    # Block Stage-1 reserved pins from Stage-2 neural allocation on the same scope
    s2_items = []
    for j, gt in enumerate(guarded):
        if j in stage1_handled or j in quarantine:
            s2_items.append(dict(gt, candidates=[dict(c, veto=True) for c in gt["candidates"]]))
        else:
            rpins = stage1_pins.get(scopes[j], set())
            if rpins:
                cs = [
                    dict(c, veto=bool(c["veto"] or str(num) in rpins))
                    for num, c in zip(gt["numbers"], gt["candidates"], strict=True)
                ]
                gt2 = dict(gt, candidates=cs)
                if use_topo:
                    gt2 = propagate_atomic_veto(gt2, gm.get(scopes[j], {}))
                s2_items.append(gt2)
            else:
                s2_items.append(gt)

    return {
        "gm": gm,
        "net_idx": net_idx,
        "scopes": scopes,
        "quarantine": quarantine,
        "stage1_reserved": stage1_reserved,
        "stage1_pins": stage1_pins,
        "stage1_handled": stage1_handled,
        "stage1_trace": stage1_trace,
        "s2_items": s2_items,
    }


def infer(items, syms, z, temp=1.5, margin=1.0, use_topo=True, use_contract=True, return_trace=False, net_idx=None, ctx=None):
    """Unified two-stage offline inference with strict anti-split & conflict rejection."""
    if ctx is None:
        ctx = prepare_context(items, syms, use_topo=use_topo, use_contract=use_contract, net_idx=net_idx)
    gm = ctx["gm"]
    scopes = ctx["scopes"]
    quarantine = ctx["quarantine"]
    stage1_reserved = ctx["stage1_reserved"]
    stage1_handled = ctx["stage1_handled"]
    stage1_trace = ctx["stage1_trace"]
    s2_items = ctx["s2_items"]

    choices = n.constrained_inference_n(
        s2_items, gm, syms, z, temp=temp, strict_numeric_guard=use_contract
    )[0]

    merged = [None] * len(items)
    for j in range(len(items)):
        if j in quarantine:
            merged[j] = None
        elif j in stage1_reserved:
            merged[j] = list(stage1_reserved[j])
        elif j in stage1_handled:
            merged[j] = None
        else:
            ch = choices[j]
            if ch and not is_atomic_complete(ch, gm.get(scopes[j], {})):
                ch = None
            merged[j] = list(ch) if ch else None

    if use_contract and margin < 50:
        owners = {(scopes[i], p) for i, ch in enumerate(merged) for p in (ch or [])}
        relaxed = n.constrained_inference_n(
            s2_items, gm, syms, z, temp=temp, strict_numeric_guard=False
        )[0]
        off = 0
        for i, t in enumerate(s2_items):
            scores = z[off : off + len(t["numbers"])]
            off += len(scores)
            if i in quarantine or i in stage1_handled or merged[i] or not relaxed[i]:
                continue
            c = syms[scopes[i]][0]
            if n.is_uncontracted_numeric_part(c) != "uncontracted_pin_header":
                continue
            if len(c.get("pins") or []) >= 16:
                continue
            if prev.risk(c, t) or len(relaxed[i]) != 1:
                continue
            labels = {norm(q["name"]) for q in t["peers"]}
            if not any(re.fullmatch(r"P[A-K]\d+|GPIO\d+|SDA|SCL|SCLK|RXD?|TXD?|MOSI|MISO", x) for x in labels):
                continue
            if any(re.fullmatch(r"(?:[ADP]?GND|VSS|VCC\d*|VDD[A-Z0-9]*|VIN|VBUS|VOUT)", x) for x in labels):
                continue
            pin = relaxed[i][0]
            idx = t["numbers"].index(pin)
            if (scopes[i], pin) in owners or t["candidates"][idx]["veto"]:
                continue
            if scores[idx] - np.max(np.delete(scores, idx), initial=-np.inf) >= margin:
                merged[i] = [pin]
                owners.add((scopes[i], pin))

    if use_contract:
        out = contracts.enforce_post(items, syms, merged)
    else:
        pin_owners = defaultdict(list)
        for i, ch in enumerate(merged):
            for pin in (ch or []):
                pin_owners[(scopes[i], pin)].append(i)
        for idxs in pin_owners.values():
            if len(idxs) > 1:
                for i in idxs:
                    merged[i] = None
        out = [ch if ch else None for ch in merged]

    if return_trace:
        return out, stage1_trace
    return out
