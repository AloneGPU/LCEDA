"""R21 T2x X01: Surgical RS-485 {RE#, DE} Pre-Veto Fix + Strict Numeric Pin-Header Guard.

Zero new neural architecture! Fixes BOTH exact root causes verified on real data:
  1. Replaces frozen `upolicy._exclude_pin` with `_exclude_pin_x`, lifting the blanket
     `{"RE","DE","RO","DI"}` veto on RE#/DE ONLY when pre-wiring 2-hop physics confirms
     an RS-485 half-duplex direction-control net (control/GPIO/header peer + 2-pin resistor,
     NO power/GND/UART TX/RX). Safely reserves `{RE#, DE}` in Stage-1 when unique!
  2. Restores `n.is_uncontracted_numeric_part(c)` protection INSIDE `margin_hungarian`
     via separate `header_margin_min` (blocking speculative guesses on uncontracted pure-numeric
     headers like 17-pin `32 H3` while keeping `36 H3`/`36 H4`/`21 H2` clean).
"""
from collections import defaultdict
import re
import numpy as np

from r21m_data import b
import r21n_model as n
import r21o_model as prev
import r21u_contracts as ucontracts
import r21u_topology as utopo
import r21w_circuit_logic as wlogic
from r21w_groups import groups as wgroups, is_atomic_complete, match_kb, propagate_atomic_veto
from r21w_joint_decoder import decode_joint_slots_calibrated


def _norm_strap(x):
    s = str(x or "").strip().upper().strip("/~#")
    return s.replace("_N", "") if str(x or "").strip().upper() in ("RE_N", "RE#", "/RE", "~RE") else s


def _exclude_pin_x(names, raw_x, x, meta, peers, neighbors, c_roles_d, p_roles_d, rs485_allow_rede=False):
    """Surgical datasheet-backed safety exclusions — identical to r21u_policy._exclude_pin
    EXCEPT lifting the blanket RS-485 RE#/DE veto when `rs485_allow_rede=True`."""
    if re.search("SW-TH|SW-SMD|SWITCH", meta) and all(a.isdecimal() for a in names):
        return True
    if {"RE", "DE", "RO", "DI"} <= {_norm_strap(a) for a in names} and _norm_strap(raw_x) in {"RE", "DE"}:
        if not rs485_allow_rede:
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
    if {"G", "G#", "VCC", "GND"} <= {a.upper().strip() for a in names} or ({"G", "VCC", "GND", "4A", "4B"} <= names):
        if x in ("G", "G#", "GN") or _norm_strap(raw_x) == "G":
            return True
    return False


def is_rs485_rede_pull_peer(task, syms, tsig):
    """True iff visible pre-wiring context matches a pulled RS-485 half-duplex {RE#, DE} net:
      - NO power/GND/UART-TX/RX peer
      - NO TVS/diode/switch/bus-connector peer (rules out A/B differential bus lines!)
      - At least one control/GPIO/header peer AND exactly 1 pull resistor (2-3 visible peers max)
    """
    peers = task.get("peers") or []
    if not peers or len(peers) > 3:
        return False
    if not wlogic.is_control_direction_peer(peers):
        return False
    pns = {utopo.norm(q["name"]) for q in peers}
    if any(re.fullmatch(r"(?:U?ART\d*_?)?(?:TX|RX)D?\d*", x) for x in pns):
        return False
    # Exclude differential A/B bus nets (which carry TVS/ESD diodes, switches, jumpers, or bus headers)
    board, pcb, target = task["board"], task.get("pcb"), task["target"]
    has_res = False
    for ep in task.get("origin") or []:
        ref, _pn = ep.rsplit(".", 1)
        if ref == target:
            continue
        if re.match(r"^(?:D|TVS|ESD|SW|JP|P|J|CN)\d+$", ref, re.I):
            return False
        if re.match(r"^R\d+$", ref, re.I):
            sy = syms.get((board, pcb, ref), [])
            if len(sy) == 1 and len(sy[0].get("pins") or []) == 2:
                has_res = True
    return has_res or ("resistor" in (tsig.get("passive_kinds") or []))


def prepare_context(
    items, syms,
    use_topo=True, use_contract=True,
    enable_rs485_rede=True, enable_usb_shield_gnd=True,
    net_idx=None, gm=None,
):
    if gm is None:
        gm = wgroups(syms, enable_rs485_rede=enable_rs485_rede, enable_usb_shield_gnd=enable_usb_shield_gnd) if use_topo else n.group_map_strict(syms)
    if net_idx is None:
        net_idx = utopo.build_non_target_index(items)
    scopes = [b.g.key(t)[:3] for t in items]

    guarded = []
    quarantine = set()
    topo_cache = []
    rs485_rede_match = [False] * len(items)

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

        tsig = wlogic.detect_2hop_topology_signals(t, syms, net_idx) if (use_topo and len(sy) == 1) else {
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
            if ({"G", "VCC", "GND", "4A", "4B"} <= names or {"G", "G#", "VCC", "GND"} <= raw_names):
                if "VCC" in peers and len(peers) >= 2:
                    quarantine.add(j)
            if wlogic._is_supervisor_pin_set(names) and ("power" in pwr_types and len(peers) >= 2):
                quarantine.add(j)

        usb_gate_role = None
        is_usb = len(sy) == 1 and utopo.is_usb_connector(c)
        explicit_sbu = utopo.has_explicit_sbu_evidence(t.get("peers") or []) if is_usb else False
        if use_contract and is_usb:
            sig = set(tsig["usb_roles"]) & {"usb_dp", "usb_dn", "usb_cc1", "usb_cc2"}
            if len(sig) == 1 and not (set(tsig["usb_roles"]) & {"usb_vbus", "usb_gnd", "usb_sbu"}):
                usb_gate_role = next(iter(sig))

        # Check RS-485 pulled direction-control net BEFORE calling _exclude_pin_x!
        rs485_allow_rede = (
            enable_rs485_rede
            and len(sy) == 1
            and wlogic.is_rs485_transceiver(c)
            and is_rs485_rede_pull_peer(t, syms, tsig)
        )
        rs485_rede_match[j] = rs485_allow_rede

        if enable_usb_shield_gnd and is_usb and "USBC_GND_SHIELD" in gm.get(scope, {}):
            if wlogic.is_usb_shield_isolated_by_context(t, c, syms, net_idx):
                gm = dict(gm)
                gm[scope] = {k: v for k, v in gm[scope].items() if k != "USBC_GND_SHIELD"}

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
                dir_strap_stop = (
                    tag == "direction_strap"
                    and _norm_strap(raw_x) in ("RE", "DE")
                    and not rs485_allow_rede
                )
                stop = (
                    _exclude_pin_x(names, raw_x, x, meta, peers, nbrs, d, roles_d, rs485_allow_rede=rs485_allow_rede)
                    or tag == "unbound_mechanical"
                    or dir_strap_stop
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
                    or (x == "TESTEN" and not ("return" in pwr_types))
                    or (wlogic._is_supervisor_pin_set(names) and x in ("SENSE", "PREN", "CLRN") and not ("power" in pwr_types))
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

    # STAGE 1: Verified contracts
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

    # RS-485 Stage-1 deterministic reservation ONLY when EXACTLY 1 task matches pulled direction-control net!
    if use_contract and enable_rs485_rede:
        by_scope = defaultdict(list)
        for j, _t in enumerate(items):
            if j not in quarantine and j not in stage1_handled:
                by_scope[scopes[j]].append(j)
        for scope, j_list in by_scope.items():
            sy = syms.get(scope, [])
            if len(sy) != 1 or not wlogic.is_rs485_transceiver(sy[0]):
                continue
            rede = wlogic.rs485_rede_pins(sy[0])
            if len(rede) != 2 or any(p in stage1_pins.get(scope, set()) for p in rede):
                continue
            matches = []
            for j in j_list:
                if not rs485_rede_match[j]:
                    continue
                nm = {str(num): j_i for j_i, num in enumerate(guarded[j]["numbers"])}
                if all(p in nm and not guarded[j]["candidates"][nm[p]]["veto"] for p in rede):
                    matches.append(j)
            if len(matches) == 1:
                j0 = matches[0]
                stage1_reserved[j0] = list(rede)
                stage1_pins[scope].update(rede)
                stage1_handled.add(j0)
                stage1_trace.append({"scope": scope, "task_idx": j0, "rule": "rs485_half_duplex_rede_pulled", "pins": list(rede)})

    # Block Stage-1 reserved pins AND identify uncontracted pure-numeric headers for strict guard
    s2_items = []
    numeric_header_idxs = set()
    for j, gt in enumerate(guarded):
        sy = syms.get(scopes[j], [])
        if len(sy) == 1 and use_contract and n.is_uncontracted_numeric_part(sy[0]):
            numeric_header_idxs.add(j)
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
        "gm": gm, "net_idx": net_idx, "scopes": scopes, "quarantine": quarantine,
        "stage1_reserved": stage1_reserved, "stage1_pins": stage1_pins,
        "stage1_handled": stage1_handled, "stage1_trace": stage1_trace,
        "s2_items": s2_items, "topo_cache": topo_cache,
        "numeric_header_idxs": numeric_header_idxs,
    }


def infer(
    items, syms, z,
    temp=1.5,
    use_topo=True, use_contract=True,
    decoder="margin_hungarian",
    tau=0.25, beta=0.55, tau_min=0.04, margin_min=0.15, gap=0.0,
    header_margin_min=999.0,  # 999.0 = strict block on uncontracted pure-numeric headers (32 H3 fix!)
    utility_mode="prob_margin",
    enable_rs485_rede=True, enable_usb_shield_gnd=True,
    return_trace=False, net_idx=None, ctx=None,
):
    if ctx is None:
        ctx = prepare_context(
            items, syms, use_topo=use_topo, use_contract=use_contract,
            enable_rs485_rede=enable_rs485_rede, enable_usb_shield_gnd=enable_usb_shield_gnd,
            net_idx=net_idx,
        )
    gm = ctx["gm"]
    scopes = ctx["scopes"]
    quarantine = ctx["quarantine"]
    stage1_reserved = ctx["stage1_reserved"]
    stage1_handled = ctx["stage1_handled"]
    stage1_trace = ctx["stage1_trace"]
    s2_items = ctx["s2_items"]
    num_hdr = ctx["numeric_header_idxs"]

    # Mask uncontracted pure-numeric parts inside Stage-2 decoder (prevents 32 H3 wrong guesses!)
    dec_items = s2_items
    if use_contract and num_hdr:
        dec_items = [
            dict(gt, candidates=[dict(c, veto=True) for c in gt["candidates"]]) if j in num_hdr else gt
            for j, gt in enumerate(s2_items)
        ]

    if decoder == "standard":
        choices = n.constrained_inference_n(
            s2_items, gm, syms, z, temp=temp, strict_numeric_guard=use_contract
        )[0]
    else:
        choices = decode_joint_slots_calibrated(
            dec_items, scopes, z, gm,
            mode=decoder, tau=tau, beta=beta, tau_min=tau_min,
            margin_min=margin_min, gap=gap, temp=temp, utility_mode=utility_mode,
        )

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

    # Optional strict single-pin recovery on <16-pin uncontracted headers ONLY when header_margin_min < 50
    if use_contract and header_margin_min < 50 and num_hdr:
        owners = {(scopes[i], p) for i, ch in enumerate(merged) for p in (ch or [])}
        off = 0
        for i, t in enumerate(s2_items):
            scores = z[off : off + len(t["numbers"])]
            off += len(scores)
            if i not in num_hdr or i in quarantine or i in stage1_handled or merged[i]:
                continue
            c = syms[scopes[i]][0]
            if n.is_uncontracted_numeric_part(c) != "uncontracted_pin_header":
                continue
            if len(c.get("pins") or []) >= 16 or prev.risk(c, t):
                continue
            labels = {utopo.norm(q["name"]) for q in t["peers"]}
            if not any(re.fullmatch(r"P[A-K]\d+|GPIO\d+|SDA|SCL|SCLK|RXD?|TXD?|MOSI|MISO", x) for x in labels):
                continue
            if any(re.fullmatch(r"(?:[ADP]?GND|VSS|VCC\d*|VDD[A-Z0-9]*|VIN|VBUS|VOUT)", x) for x in labels):
                continue
            valid = [k for k, cand in enumerate(t["candidates"]) if not cand["veto"]]
            if not valid:
                continue
            best_k = max(valid, key=lambda k: scores[k])
            others = [scores[k] for k in valid if k != best_k]
            l_gap = float(scores[best_k] - (max(others) if others else -1e9))
            pin = t["numbers"][best_k]
            if (scopes[i], pin) not in owners and l_gap >= float(header_margin_min):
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
