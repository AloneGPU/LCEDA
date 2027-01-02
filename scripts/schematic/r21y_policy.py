"""R21 T2y Y05/Y07: Two-Layer High-Coverage Safe Inference Policy (r21y_policy.py).

Fixes the ROOT CAUSE of T2v/w/x regression (1,207 -> 973 -> 1,030 -> 926):
  - Global replacement with conservative Hungarian + hmin=999.0 abstained on 250-360 valid hits!
  - Meanwhile T2u's `standard` calibrated decoding (`constrained_inference_n`) already achieved
    1,207/6,834, fl=108, sp=0, cf=0, c1401=100, p906=158, ret526=173!

Architecture (ZERO project-ID/refdes hardcoding, ZERO gold peeking!):
  Layer 1 (Hard Physical Constraints & Atomic Groups):
    - `RS-485 {RE#, DE}` pulled direction-control pre-veto fix (preserves 1123 U11/U12!)
    - `USBC_GND_SHIELD` atomic group (recovers +11/59 USB-C shield partials!)
    - `XTAL_GND_PAIR` atomic group (eliminates 1724 X1 dual-GND crystal split!)
    - `is_symmetric_multi_gate_logic` guard (eliminates 525 U12 interchangeable NAND gate split!)
    - All frozen T2u/T2v/T2w/T2x safety exclusions (TESTEN, supervisor SENSE/PREN/CLRN,
      USB differential/CC, 906 coil, uncontracted pure-numeric headers via strict_numeric_guard).
  Layer 2 (High-Coverage Calibrated Decoding + Targeted Conflict/Split-Only Repair):
    - Mode `standard_plus_repair`: runs `constrained_inference_n` for high coverage, then checks
      every scope for any atomic split or duplicate-pin conflict; ONLY offending scopes are
      re-solved with atomic-slot Hungarian repair.
    - Mode `margin_hungarian`: preserved for strict apples-to-apples ablation with T2w/T2x.
    - Mode `standard`: pure Layer 1 + `constrained_inference_n`.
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
from r21w_joint_decoder import decode_joint_slots_calibrated
import r21x_policy as xpolicy
from r21y_groups import (
    groups as ygroups,
    is_atomic_complete,
    is_symmetric_multi_gate_logic,
    match_kb,
    propagate_atomic_veto,
)


def prepare_context(
    items, syms,
    use_topo=True, use_contract=True,
    enable_rs485_rede=True, enable_usb_shield_gnd=True,
    enable_xtal_gnd=True, enable_multigate_guard=True,
    net_idx=None, gm=None,
):
    if gm is None:
        gm = (
            ygroups(
                syms,
                enable_rs485_rede=enable_rs485_rede,
                enable_usb_shield_gnd=enable_usb_shield_gnd,
                enable_xtal_gnd=enable_xtal_gnd,
            )
            if use_topo else n.group_map_strict(syms)
        )
    if net_idx is None:
        net_idx = utopo.build_non_target_index(items)
    scopes = [b.g.key(t)[:3] for t in items]

    # Reuse xpolicy's verified Layer-1 pre-allocation & exclusion pipeline!
    base_ctx = xpolicy.prepare_context(
        items, syms,
        use_topo=use_topo, use_contract=use_contract,
        enable_rs485_rede=enable_rs485_rede,
        enable_usb_shield_gnd=enable_usb_shield_gnd,
        net_idx=net_idx, gm=gm,
    )

    # Layer 1 addition: general symmetric multi-gate logic IC ambiguity guard
    # (only blocks non-power/non-ground gate-signal tasks when no gate-level contract exists!)
    multigate_blocked = set()
    if use_contract and enable_multigate_guard:
        for j, t in enumerate(items):
            if j in base_ctx["quarantine"] or j in base_ctx["stage1_handled"]:
                continue
            sy = syms.get(scopes[j], [])
            if len(sy) != 1 or not is_symmetric_multi_gate_logic(sy[0]):
                continue
            peers = {utopo.norm(p["name"]) for p in (t.get("peers") or [])}
            is_pwr_or_gnd = any(
                re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9]*|VCC\d*|VDD[A-Z0-9]*|V(IN|BUS|BAT|OUT)|[+]?(3V3|3\.3V|5V|12V)", pn)
                for pn in peers
            )
            if not is_pwr_or_gnd:
                multigate_blocked.add(j)

    # Re-apply XTAL_GND_PAIR atomic veto propagation into s2_items
    s2_items = []
    for j, gt in enumerate(base_ctx["s2_items"]):
        if j in multigate_blocked:
            s2_items.append(dict(gt, candidates=[dict(c, veto=True) for c in gt["candidates"]]))
        elif use_topo:
            s2_items.append(propagate_atomic_veto(gt, gm.get(scopes[j], {})))
        else:
            s2_items.append(gt)

    out = dict(base_ctx)
    out["s2_items"] = s2_items
    out["multigate_blocked"] = multigate_blocked
    out["gm"] = gm
    return out


def _has_scope_split_or_conflict(idxs, merged, items, gm_scope, syms_scope=None):
    """True iff any pin is double-assigned, any atomic pin group is split, OR
    analog/digital return pins (`VSSA` vs `VSS*`) or backup/supply pins (`VBAT` vs `VDD*`)
    are split across multiple predicted tasks inside the same scope."""
    owners = defaultdict(list)
    for i in idxs:
        for p in (merged[i] or []):
            owners[str(p)].append(i)
    if any(len(v) > 1 for v in owners.values()):
        return True
    for gpins in (gm_scope or {}).values():
        gset = set(str(x) for x in gpins)
        if len(gset) <= 1:
            continue
        touched = [i for i in idxs if gset & {str(p) for p in (merged[i] or [])}]
        if len(touched) > 1:
            return True
        if len(touched) == 1:
            ch = {str(p) for p in (merged[touched[0]] or [])}
            if not (gset <= ch):
                return True
    # General physical check: if an IC has VSSA+VSS* (or VDDA+VDD*+VBAT) assigned across >=2 tasks
    if syms_scope and len(syms_scope) == 1:
        pmap = {str(p["number"]): utopo.norm(p.get("name", "")) for p in (syms_scope[0].get("pins") or [])}
        # Any predicted multi-pin task using only VSS without VSSA when another task grabbed VSSA -> trigger repair!
        vss_tasks = [i for i in idxs if any(re.fullmatch(r"VSS_?\d*|GND\d*", pmap.get(str(p), "")) for p in (merged[i] or []))]
        vssa_tasks = [i for i in idxs if any(pmap.get(str(p), "") == "VSSA" for p in (merged[i] or []))]
        if vss_tasks and vssa_tasks and set(vss_tasks) != set(vssa_tasks):
            return True
    return False


def infer(
    items, syms, z,
    temp=2.0,
    use_topo=True, use_contract=True,
    decoder="standard_plus_repair",
    tau=0.25, beta=0.55, tau_min=0.04, margin_min=0.15, gap=0.0,
    header_margin_min=999.0,
    utility_mode="prob_margin",
    enable_rs485_rede=True, enable_usb_shield_gnd=True,
    enable_xtal_gnd=True, enable_multigate_guard=True,
    return_trace=False, net_idx=None, ctx=None,
):
    if ctx is None:
        ctx = prepare_context(
            items, syms, use_topo=use_topo, use_contract=use_contract,
            enable_rs485_rede=enable_rs485_rede,
            enable_usb_shield_gnd=enable_usb_shield_gnd,
            enable_xtal_gnd=enable_xtal_gnd,
            enable_multigate_guard=enable_multigate_guard,
            net_idx=net_idx,
        )
    gm = ctx["gm"]
    scopes = ctx["scopes"]
    quarantine = ctx["quarantine"]
    stage1_reserved = ctx["stage1_reserved"]
    stage1_handled = ctx["stage1_handled"]
    stage1_trace = list(ctx["stage1_trace"])
    s2_items = ctx["s2_items"]
    num_hdr = ctx["numeric_header_idxs"]
    mg_blk = ctx.get("multigate_blocked", set())

    if decoder in ("standard", "standard_plus_repair"):
        # High-coverage calibrated decoding (matches T2u's proven architecture!)
        # Only pass strict_numeric_guard=use_contract (which already guards uncontracted >=16-pin headers)
        choices = n.constrained_inference_n(
            s2_items, gm, syms, z, temp=temp, strict_numeric_guard=use_contract
        )[0]
    else:
        dec_items = s2_items
        if use_contract and num_hdr and header_margin_min >= 50:
            dec_items = [
                dict(gt, candidates=[dict(c, veto=True) for c in gt["candidates"]]) if j in num_hdr else gt
                for j, gt in enumerate(s2_items)
            ]
        choices = decode_joint_slots_calibrated(
            dec_items, scopes, z, gm,
            mode=decoder, tau=tau, beta=beta, tau_min=tau_min,
            margin_min=margin_min, gap=gap, temp=temp, utility_mode=utility_mode,
        )

    merged = [None] * len(items)
    for j in range(len(items)):
        if j in quarantine or j in mg_blk:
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

    # Targeted conflict/split-ONLY atomic Hungarian repair (Layer 2)
    repair_scopes = 0
    if decoder == "standard_plus_repair":
        by_scope = defaultdict(list)
        offs = []
        cur = 0
        for j, t in enumerate(s2_items):
            ln = len(t["numbers"])
            offs.append((cur, cur + ln))
            cur += ln
            by_scope[scopes[j]].append(j)
        for sc, idxs in by_scope.items():
            gm_sc = gm.get(sc, {})
            if not _has_scope_split_or_conflict(idxs, merged, items, gm_sc, syms.get(sc)):
                continue
            repair_scopes += 1
            sub_items = [s2_items[i] for i in idxs]
            sub_scopes = [scopes[i] for i in idxs]
            sub_z = np.concatenate([z[offs[i][0]:offs[i][1]] for i in idxs]) if idxs else np.array([])
            repaired = decode_joint_slots_calibrated(
                sub_items, sub_scopes, sub_z, gm,
                mode="margin_hungarian", tau=tau, beta=beta, tau_min=tau_min,
                margin_min=margin_min, gap=gap, temp=temp, utility_mode=utility_mode,
            )
            for li, gi in enumerate(idxs):
                if gi in quarantine or gi in mg_blk or gi in stage1_handled:
                    continue
                ch = repaired[li]
                merged[gi] = list(ch) if (ch and is_atomic_complete(ch, gm_sc)) else None
            stage1_trace.append({"scope": sc, "rule": "layer2_targeted_hungarian_repair", "tasks": len(idxs)})

    # Enforce post-allocation safety invariants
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
        return out, stage1_trace, {"repair_scopes": repair_scopes, "multigate_blocked": len(mg_blk)}
    return out
