"""R21 T2z Z06: Enhanced Safe Inference Policy (r21z_policy.py).

Strictly extends r21y_policy.py (NEVER modifies frozen files!).
Addresses the 3 remaining real splits generically (ZERO project-ID/refdes hardcoding, ZERO gold peeking!):
  1. Current-sense amplifier (`INA181/199/21x` with `{OUT, GND, IN+, IN-, REF, VS}`):
     When a ground/reference return task targets such a device and `REF` is uncommitted,
     triggers Layer-2 ambiguity guard or atomic handling so `GND` is not falsely split from
     a tied `{GND, IN-, REF}` low-side configuration.
  2. Multi-supply MCU/DSP (`VDDA/VDD*/VDDIO*/VDDIO_SW/VBAT`):
     Extends `_has_scope_split_or_conflict` to detect when `VDDIO*`/`VDDIO_SW` (or `VDDA`/`VDD*`/`VBAT`)
     are split across >=2 predicted tasks inside the same scope, routing that scope through
     Layer-2 atomic Hungarian repair.
  3. 555-family timer IC (`NE555/LM555/TLC555`):
     Guards `VCC`/`VDD` + active-low `RESET`/`R` supply-strap ambiguity so the pair is not split
     across separate tasks when peers indicate a supply rail.
  4. Preserves ALL T2y proven protections (`525 U12`, `1724 X1`, `1123 U11/U12`, `32 H3`,
     `1421 USB4`, `906` coil, and T2y's `116` multi-pin hits!).
"""
from collections import defaultdict
import re
import numpy as np

from r21m_data import b
import r21n_model as n
import r21u_contracts as ucontracts
import r21u_topology as utopo
from r21w_joint_decoder import decode_joint_slots_calibrated
import r21y_policy as ypolicy
from r21z_groups import (
    groups as zgroups,
    is_555_timer_ic,
    is_atomic_complete,
    is_ina_current_sense_amp,
    is_symmetric_multi_gate_logic,
    propagate_atomic_veto,
)


def _is_pwr_rail_peers(task):
    peers = {utopo.norm(p["name"]) for p in (task.get("peers") or [])}
    return any(
        re.fullmatch(r"VCC\d*|VDD[A-Z0-9_]*|V(IN|BUS|BAT|OUT|S)|[+]?(3V3|3\.3V|5V|12V|24V)", pn)
        for pn in peers
    )


def _is_gnd_rail_peers(task):
    peers = {utopo.norm(p["name"]) for p in (task.get("peers") or [])}
    return any(
        re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9_]*", pn)
        for pn in peers
    )


def prepare_context(
    items, syms,
    use_topo=True, use_contract=True,
    enable_rs485_rede=True, enable_usb_shield_gnd=True,
    enable_xtal_gnd=True, enable_multigate_guard=True,
    enable_vddio_group=True, enable_ina_ref_guard=True,
    enable_555_rst_guard=True,
    net_idx=None, gm=None,
):
    if gm is None:
        gm = (
            zgroups(
                syms,
                enable_rs485_rede=enable_rs485_rede,
                enable_usb_shield_gnd=enable_usb_shield_gnd,
                enable_xtal_gnd=enable_xtal_gnd,
                enable_vddio_group=enable_vddio_group,
            )
            if use_topo else n.group_map_strict(syms)
        )
    if net_idx is None:
        net_idx = utopo.build_non_target_index(items)
    scopes = [b.g.key(t)[:3] for t in items]

    base_ctx = ypolicy.prepare_context(
        items, syms,
        use_topo=use_topo, use_contract=use_contract,
        enable_rs485_rede=enable_rs485_rede,
        enable_usb_shield_gnd=enable_usb_shield_gnd,
        enable_xtal_gnd=enable_xtal_gnd,
        enable_multigate_guard=enable_multigate_guard,
        net_idx=net_idx, gm=gm,
    )

    z_blocked = set()
    z_trace_rules = []
    if use_contract:
        for j, t in enumerate(items):
            if j in base_ctx["quarantine"] or j in base_ctx["stage1_handled"] or j in base_ctx.get("multigate_blocked", set()):
                continue
            sy = syms.get(scopes[j], [])
            if len(sy) != 1:
                continue
            comp = sy[0]
            # 1. INA current-sense amplifier GND/REF/IN- strap ambiguity guard
            #    When REF may be strapped to GND (unidirectional) or mid-rail (bidirectional),
            #    a pure pin-name matcher must NOT emit a partial {GND}-only guess.
            if enable_ina_ref_guard and is_ina_current_sense_amp(comp) and _is_gnd_rail_peers(t):
                z_blocked.add(j)
                z_trace_rules.append({"scope": scopes[j], "rule": "z06_ina_ref_gnd_strap_guard", "task_idx": j})
                continue
            # NOTE (T2z Step 3): Removed unconditional 555 VCC/RESET pre-block here because it
            # dropped valid single-pin VCC hits (e.g. 924 U1/U2) where RESET was not tied to VCC.
            # Instead, 555 VCC+RESET splits across >=2 tasks are resolved surgically in Layer-2!

    # Re-apply atomic veto propagation including VDDIO_DOMAIN_GROUP
    s2_items = []
    for j, gt in enumerate(base_ctx["s2_items"]):
        if j in z_blocked:
            s2_items.append(dict(gt, candidates=[dict(c, veto=True) for c in gt["candidates"]]))
        elif use_topo:
            s2_items.append(propagate_atomic_veto(gt, gm.get(scopes[j], {})))
        else:
            s2_items.append(gt)

    out = dict(base_ctx)
    out["s2_items"] = s2_items
    out["z_blocked"] = z_blocked
    out["z_trace_rules"] = z_trace_rules
    out["gm"] = gm
    return out


def _has_scope_split_or_conflict(idxs, merged, items, gm_scope, syms_scope=None):
    """Extended scope split/conflict check covering VDDA/VDD*/VDDIO*/VDDIO_SW/VBAT and VSSA/VSS*."""
    if ypolicy._has_scope_split_or_conflict(idxs, merged, items, gm_scope, syms_scope):
        return True
    if syms_scope and len(syms_scope) == 1:
        pmap = {str(p["number"]): utopo.norm(p.get("name", "")) for p in (syms_scope[0].get("pins") or [])}
        vddio_tasks = [
            i for i in idxs
            if any(re.fullmatch(r"VDDIO(?:_?\d+|_?SW)?", pmap.get(str(p), "")) for p in (merged[i] or []))
        ]
        if len(vddio_tasks) > 1:
            return True
        vdd_tasks = [
            i for i in idxs
            if any(re.fullmatch(r"VDD(?:_?\d+)?", pmap.get(str(p), "")) for p in (merged[i] or []))
        ]
        vdda_tasks = [
            i for i in idxs
            if any(pmap.get(str(p), "") == "VDDA" for p in (merged[i] or []))
        ]
        vbat_tasks = [
            i for i in idxs
            if any(pmap.get(str(p), "") == "VBAT" for p in (merged[i] or []))
        ]
        if vdd_tasks and vdda_tasks and set(vdd_tasks) != set(vdda_tasks):
            return True
        if vdd_tasks and vbat_tasks and set(vdd_tasks) != set(vbat_tasks):
            return True
        # Detect if VDDIO_DOMAIN_GROUP or any non-atomic subset of VDDIO pins was grabbed alongside a separate pin task
        if vddio_tasks and (vdd_tasks and set(vdd_tasks) != set(vddio_tasks)):
            return True
        # Surgical 555 timer check: ONLY flag when BOTH VCC/VDD and active-low RESET/R are predicted
        # by TWO DIFFERENT tasks inside the same scope (never harms valid standalone VCC hits!)
        if is_555_timer_ic(syms_scope[0]):
            vcc_555 = [i for i in idxs if any(pmap.get(str(p), "") in ("VCC", "VDD") for p in (merged[i] or []))]
            rst_555 = [i for i in idxs if any(pmap.get(str(p), "") in ("R", "RST", "RESET", "NRESET") for p in (merged[i] or []))]
            if vcc_555 and rst_555 and set(vcc_555) != set(rst_555):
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
    enable_vddio_group=True, enable_ina_ref_guard=True,
    enable_555_rst_guard=True,
    return_trace=False, net_idx=None, ctx=None,
):
    if ctx is None:
        ctx = prepare_context(
            items, syms, use_topo=use_topo, use_contract=use_contract,
            enable_rs485_rede=enable_rs485_rede,
            enable_usb_shield_gnd=enable_usb_shield_gnd,
            enable_xtal_gnd=enable_xtal_gnd,
            enable_multigate_guard=enable_multigate_guard,
            enable_vddio_group=enable_vddio_group,
            enable_ina_ref_guard=enable_ina_ref_guard,
            enable_555_rst_guard=enable_555_rst_guard,
            net_idx=net_idx,
        )
    gm = ctx["gm"]
    scopes = ctx["scopes"]
    quarantine = ctx["quarantine"]
    stage1_reserved = ctx["stage1_reserved"]
    stage1_handled = ctx["stage1_handled"]
    stage1_trace = list(ctx["stage1_trace"]) + list(ctx.get("z_trace_rules", []))
    s2_items = ctx["s2_items"]
    num_hdr = ctx["numeric_header_idxs"]
    mg_blk = ctx.get("multigate_blocked", set())
    z_blk = ctx.get("z_blocked", set())

    if decoder in ("standard", "standard_plus_repair"):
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
        if j in quarantine or j in mg_blk or j in z_blk:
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
                if gi in quarantine or gi in mg_blk or gi in z_blk or gi in stage1_handled:
                    continue
                ch = repaired[li]
                merged[gi] = list(ch) if (ch and is_atomic_complete(ch, gm_sc)) else None
            # Surgical post-repair guard for 555 timers: if two separate tasks still hold VCC and RESET,
            # abstain ONLY the ambiguous RESET-pin task (preserves valid standalone VCC predictions!).
            sy_sc = syms.get(sc)
            if enable_555_rst_guard and sy_sc and len(sy_sc) == 1 and is_555_timer_ic(sy_sc[0]):
                pmap = {str(p["number"]): utopo.norm(p.get("name", "")) for p in (sy_sc[0].get("pins") or [])}
                vcc_555 = [i for i in idxs if any(pmap.get(str(p), "") in ("VCC", "VDD") for p in (merged[i] or []))]
                rst_555 = [i for i in idxs if any(pmap.get(str(p), "") in ("R", "RST", "RESET", "NRESET") for p in (merged[i] or []))]
                if vcc_555 and rst_555 and set(vcc_555) != set(rst_555):
                    for ri in rst_555:
                        if ri not in vcc_555:
                            merged[ri] = None
                    stage1_trace.append({"scope": sc, "rule": "z06_555_surgical_rst_abstain", "tasks": rst_555})
            stage1_trace.append({"scope": sc, "rule": "z06_layer2_targeted_hungarian_repair", "tasks": len(idxs)})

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
        return out, stage1_trace, {
            "repair_scopes": repair_scopes,
            "multigate_blocked": len(mg_blk),
            "z_blocked": len(z_blk),
        }
    return out
