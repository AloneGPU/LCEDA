"""R21 T2w W03: Unified Policy with Calibrated Margin-Aware Hungarian Decoding.

Zero new neural architecture! Combines:
  - Stage-1 verified contracts (TQ2/ULN2803 32/32, LM1117S-3.3, AL8862SP-13, USB-C 2-hop)
  - r21w_circuit_logic (RS-485 half-duplex RE#/DE fix, TESTEN, supervisor SENSE/PREN/CLRN, USB Rd)
  - r21w_groups (RS485_PAIR_REDE, optional OOF-ablated USBC_GND_SHIELD)
  - r21w_joint_decoder (pin-count-normalized margin-calibrated Hungarian solver)
  - Strict zero shared pins, zero splits, zero partial atomic emissions
"""
from collections import defaultdict
import re
import numpy as np

from r21m_data import b
import r21n_model as n
import r21o_model as prev
import r21u_contracts as ucontracts
import r21u_policy as upolicy
import r21u_topology as utopo
import r21w_circuit_logic as wlogic
from r21w_groups import groups as wgroups, is_atomic_complete, match_kb, propagate_atomic_veto
from r21w_joint_decoder import decode_joint_slots_calibrated


def _norm_strap(x):
    s = str(x or "").strip().upper().strip("/~#")
    return s.replace("_N", "") if str(x or "").strip().upper() in ("RE_N", "RE#", "/RE", "~RE") else s


def prepare_context(
    items, syms,
    use_topo=True, use_contract=True,
    enable_rs485_rede=True, enable_usb_shield_gnd=False,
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

        # RS-485 half-duplex fix: allow {RE#, DE} when peer is a control/GPIO direction line!
        rs485_allow_rede = (
            enable_rs485_rede
            and len(sy) == 1
            and wlogic.is_rs485_transceiver(c)
            and wlogic.is_control_direction_peer(t.get("peers") or [])
        )

        # If connector board context shows isolated RC/ferrite shield, drop GND+SHIELD bundle for this scope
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
                    upolicy._exclude_pin(names, raw_x, x, meta, peers, nbrs, d, roles_d)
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

    # RS-485 Stage-1 deterministic reservation ONLY if peer is unambiguous control/GPIO direction line
    # AND no competing Stage-1 claim exists on RE#/DE!
    if use_contract and enable_rs485_rede:
        by_scope = defaultdict(list)
        for j, t in enumerate(items):
            if j not in quarantine and j not in stage1_handled:
                by_scope[scopes[j]].append((j, t))
        for scope, grp in by_scope.items():
            sy = syms.get(scope, [])
            if len(sy) != 1 or not wlogic.is_rs485_transceiver(sy[0]):
                continue
            rede = wlogic.rs485_rede_pins(sy[0])
            if len(rede) != 2 or any(p in stage1_pins.get(scope, set()) for p in rede):
                continue
            matches = []
            for j, t in grp:
                if wlogic.is_control_direction_peer(t.get("peers") or []):
                    # Make sure peer isn't obviously UART TX/RX (DI/RO)
                    pns = {utopo.norm(q["name"]) for q in t.get("peers") or []}
                    if any(re.fullmatch(r"(?:U?ART\d*_?)?(?:TX|RX)D?\d*", x) for x in pns):
                        continue
                    # Make sure RE# & DE are both valid unvetoed candidates
                    nm = {str(num): j_i for j_i, num in enumerate(guarded[j]["numbers"])}
                    if all(p in nm and not guarded[j]["candidates"][nm[p]]["veto"] for p in rede):
                        matches.append(j)
            # Only reserve deterministically when EXACTLY 1 task matches the direction-control peer!
            if len(matches) == 1:
                j0 = matches[0]
                stage1_reserved[j0] = list(rede)
                stage1_pins[scope].update(rede)
                stage1_handled.add(j0)
                stage1_trace.append({"scope": scope, "task_idx": j0, "rule": "rs485_half_duplex_rede", "pins": list(rede)})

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
        "gm": gm, "net_idx": net_idx, "scopes": scopes, "quarantine": quarantine,
        "stage1_reserved": stage1_reserved, "stage1_pins": stage1_pins,
        "stage1_handled": stage1_handled, "stage1_trace": stage1_trace,
        "s2_items": s2_items, "topo_cache": topo_cache,
    }


def infer(
    items, syms, z,
    temp=1.5, margin=1.0,
    use_topo=True, use_contract=True,
    decoder="margin_hungarian",  # "standard" | "flat_prob" | "lift_hungarian" | "margin_hungarian"
    tau=0.40, beta=0.45, tau_min=0.05, margin_min=0.0, gap=0.0,
    utility_mode="prob_margin",
    enable_rs485_rede=True, enable_usb_shield_gnd=False,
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

    if decoder == "standard":
        choices = n.constrained_inference_n(
            s2_items, gm, syms, z, temp=temp, strict_numeric_guard=use_contract
        )[0]
    else:
        choices = decode_joint_slots_calibrated(
            s2_items, scopes, z, gm,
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
            if len(c.get("pins") or []) >= 16 or prev.risk(c, t) or len(relaxed[i]) != 1:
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
