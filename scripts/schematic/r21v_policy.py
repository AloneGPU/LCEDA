"""R21 T2v V05/V06 Unified Policy (r21v_policy.py).

Fixes BOTH new T2u splits generally (ZERO project/ref/answer hardcoding!):
  - Root cause #1 (TESTEN factory-test pin hijacking): ICs with `TESTEN` + `GND/VSS`
    (e.g., RP2040-class MCUs) must NOT emit a partial GND without `TESTEN` OR let `TESTEN`
    leak onto an unrelated GPIO passive net!
  - Root cause #2 (Voltage-supervisor SENSE/PREN/CLRN tie-off): supervisor ICs with
    `SENSE/PREN/CLRN` + `VDD/VCC` must NOT steal `SENSE` onto `RESET_N` or emit partial rails!
  - Root cause #3: Stage-1 verified contracts (TQ2-24V/ULN2803APG 32/32, LM1117S-3.3,
    AL8862SP-13, USB-C 2-hop verified DP/DN/CC1/CC2) + Type-C 5.1kΩ Rd sink contract!
  - Root cause #4: Supports calibrated slot-level Hungarian joint decoding (`decode_joint_slots`)
    guaranteeing 0 shared pins, 0 splits, 0 partial atomic emissions.
"""
from collections import defaultdict
import re
import numpy as np

from r21m_data import b
import r21n_model as n
import r21o_model as prev
import r21u_contracts as ucontracts
import r21u_policy as upolicy
import r21v_circuit_logic as logic
from r21v_groups import groups as vgroups, is_atomic_complete, match_kb, propagate_atomic_veto
from r21v_joint_decoder import decode_joint_slots
import r21u_topology as utopo


def _norm_strap(x):
    s = str(x or "").strip().upper().strip("/~#")
    return s.replace("_N", "") if str(x or "").strip().upper() in ("RE_N", "RE#", "/RE", "~RE") else s


def prepare_context(items, syms, use_topo=True, use_contract=True, net_idx=None, gm=None):
    if gm is None:
        gm = vgroups(syms) if use_topo else n.group_map_strict(syms)
    if net_idx is None:
        net_idx = utopo.build_non_target_index(items)
    scopes = [b.g.key(t)[:3] for t in items]

    guarded = []
    quarantine = set()
    topo_cache = []
    for j, t in enumerate(items):
        scope = scopes[j]
        sy = syms.get(scope, [])
        c = sy[0] if len(sy) == 1 else {}
        meta = str(c.get("footprint", "")).upper()
        names = {utopo.norm(p["name"]) for p in c.get("pins", [])}
        raw_names = {str(p["name"]).upper().strip() for p in c.get("pins", [])}
        peers = {utopo.norm(p["name"]) for p in t["peers"]}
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

        tsig = logic.detect_2hop_topology_signals(t, syms, net_idx) if (use_topo and len(sy) == 1) else {
            "usb_roles": [], "bus_roles": [], "paths": [], "cc_rd_to_gnd": False,
            "has_gnd_via_r": False, "has_pwr_via_r": False, "fb_divider_evidence": False,
            "passive_kinds": [], "power_return_mix": False,
            "has_uart_tx_peer": False, "has_uart_rx_peer": False,
            "has_osc_in_peer": False, "has_osc_out_peer": False,
            "has_gnd_peer": False, "has_pwr_peer": False,
        }
        topo_cache.append(tsig)

        if len(sy) != 1:
            quarantine.add(j)
        elif use_contract:
            if "return" in pwr_types and "power" in pwr_types:
                quarantine.add(j)
            if match_kb(c) is False:
                quarantine.add(j)
            # Quad diff-receiver enable-strap anti-split guard (AM26LV32 class)
            if ({"G", "VCC", "GND", "4A", "4B"} <= names or {"G", "G#", "VCC", "GND"} <= raw_names):
                if "VCC" in peers and len(peers) >= 2:
                    quarantine.add(j)
            # Supervisor IC SENSE/PREN/CLRN board-tie anti-split guard:
            # Prevents emitting partial VDD without SENSE or stealing SENSE onto RESET_N!
            if logic._is_supervisor_pin_set(names) and ("power" in pwr_types and len(peers) >= 2):
                quarantine.add(j)

        usb_gate_role = None
        is_usb = len(sy) == 1 and utopo.is_usb_connector(c)
        explicit_sbu = utopo.has_explicit_sbu_evidence(t.get("peers") or []) if is_usb else False
        if use_contract and is_usb:
            sig = set(tsig["usb_roles"]) & {"usb_dp", "usb_dn", "usb_cc1", "usb_cc2"}
            if len(sig) == 1 and not (set(tsig["usb_roles"]) & {"usb_vbus", "usb_gnd", "usb_sbu"}):
                usb_gate_role = next(iter(sig))

        cs = []
        for p in t["candidates"]:
            x = utopo.norm(p["name"])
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
                    upolicy._exclude_pin(names, raw_x, x, meta, peers, nbrs, d, roles_d)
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
                    or ("power" in pwr_types and x == "ADJ/GND" and not ucontracts.pbase.regulator(c))
                    # V06 anti-split guards (general datasheet-backed pin rules):
                    # 1. TESTEN factory-test pin cannot be stolen onto non-ground signal/passive nets
                    or (x == "TESTEN" and not ("return" in pwr_types))
                    # 2. Supervisor IC SENSE/PREN/CLRN cannot be stolen onto reset/clear outputs
                    or (logic._is_supervisor_pin_set(names) and x in ("SENSE", "PREN", "CLRN") and not ("power" in pwr_types))
                    # 3. USB data pin cannot be assigned to a 5.1kΩ CC sink pull-down resistor
                    or (is_usb and tsig["cc_rd_to_gnd"] and bool(re.fullmatch(r"D[PN][12]?|D[+-]", raw_x)))
                )
                if usb_gate_role:
                    pin_u_roles = utopo.usb_role_of_name(raw_x)
                    if usb_gate_role not in pin_u_roles:
                        stop = True
            cs.append(dict(p, veto=bool(p["veto"] or stop)))
        gt = dict(t, candidates=cs)
        if use_topo:
            gt = propagate_atomic_veto(gt, gm.get(scope, {}))
        guarded.append(gt)

    # STAGE 1: Verified contracts (TQ2/ULN2803, LM1117S-3.3, AL8862SP-13, USB-C 2-hop)
    stage1_reserved = {}
    stage1_pins = defaultdict(set)
    stage1_handled = set()
    stage1_trace = []
    if use_contract:
        c_items = [
            dict(t, candidates=[dict(c, veto=True) for c in t["candidates"]]) if j in quarantine else t
            for j, t in enumerate(items)
        ]
        stage1_reserved, stage1_pins, stage1_handled, stage1_trace = ucontracts.pre_allocate(c_items, syms, net_idx, gm)

    # Block Stage-1 reserved pins from Stage-2 allocation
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
        "topo_cache": topo_cache,
    }


def infer(
    items, syms, z,
    temp=1.5, margin=1.0,
    use_topo=True, use_contract=True,
    decoder="standard",  # "standard" | "joint_hungarian"
    tau=0.25, gap=0.0,
    return_trace=False, net_idx=None, ctx=None,
):
    if ctx is None:
        ctx = prepare_context(items, syms, use_topo=use_topo, use_contract=use_contract, net_idx=net_idx)
    gm = ctx["gm"]
    scopes = ctx["scopes"]
    quarantine = ctx["quarantine"]
    stage1_reserved = ctx["stage1_reserved"]
    stage1_handled = ctx["stage1_handled"]
    stage1_trace = ctx["stage1_trace"]
    s2_items = ctx["s2_items"]

    if decoder == "joint_hungarian":
        choices = decode_joint_slots(s2_items, scopes, z, gm, tau=tau, gap=gap, temp=temp)
    else:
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

    if use_contract and decoder == "standard" and margin < 50:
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
            labels = {utopo.norm(q["name"]) for q in t["peers"]}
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
        out = ucontracts.enforce_post(items, syms, merged)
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
