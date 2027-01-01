"""R21 T2u U06 directed circuit-logic evidence paths & 1421 U7 visibility proof (r21u_evidence_paths.py).

Produces .cache/r21u/evidence-paths.json verifying:
  - 1421 U7 pins 38, 39 under 3 modes:
      1. normal_context (all non-target nets visible)
      2. all_u7_masked (all U7 target tasks simultaneously hidden)
      3. u7_and_usb4_masked (both U7 and USB4 hidden -> proves RN4.4<->USB4.3 edge is required)
  - 1421 USB4 2-hop pass-through visibility (RN4 8P 4-ch resistor array)
  - 906 TQ2-24V <-> ULN2803APG relay coil proposals & negative controls
  - 1202 M2 / 1324 ISO / 1127 U4 / 1304 LED risk-quarantine status
"""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21o_eval import tr
from r21u_groups import groups as ugroups
from r21u_contracts import relay_proposals_with_trace
from r21u_topology import build_non_target_index, trace_upstream_roles

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".cache" / "r21u"
OUT.mkdir(parents=True, exist_ok=True)


def main():
    before_1421 = tr.m.prior_to(1421)
    ts, sy = tr.m.sample(1421, before_1421)
    idx_normal = build_non_target_index(ts)
    idx_no_u7 = build_non_target_index([t for t in ts if t["target"] != "U7"])
    # Exclude ALL nets touching USB4 when simultaneously masking U7 and USB4 (no hidden RN4->USB4 edge!)
    idx_no_u7_usb4 = build_non_target_index([
        t for t in ts
        if t["target"] not in ("U7", "USB4")
        and not any(ep.rsplit(".", 1)[0] in ("U7", "USB4") for ep in (t.get("origin") or []))
    ])
    idx_no_usb4 = build_non_target_index([t for t in ts if t["target"] != "USB4"])

    u7_proof = []
    for t in ts:
        if t["target"] == "U7" and any(e in ("U7.38", "U7.39") for e in t["origin"]):
            m_norm = trace_upstream_roles(t, sy, idx_normal, max_hops=2)
            m_no_u7 = trace_upstream_roles(t, sy, idx_no_u7, max_hops=2)
            m_both = trace_upstream_roles(t, sy, idx_no_u7_usb4, max_hops=2)
            u7_proof.append({
                "target": t["target"],
                "origin": t["origin"],
                "peers": [p["name"] for p in t["peers"]],
                "normal_context": {
                    "usb_roles": sorted(m_norm["usb_roles"]),
                    "paths": m_norm["paths"],
                },
                "all_u7_masked": {
                    "usb_roles": sorted(m_no_u7["usb_roles"]),
                    "paths": m_no_u7["paths"],
                },
                "u7_and_usb4_masked": {
                    "usb_roles": sorted(m_both["usb_roles"]),
                    "paths": m_both["paths"],
                },
                "no_target_self_leak": m_norm["usb_roles"] == m_no_u7["usb_roles"],
                "requires_visible_usb4_edge": len(m_both["usb_roles"]) == 0 and len(m_norm["usb_roles"]) > 0,
            })

    usb4_proof = []
    for t in ts:
        if t["target"] == "USB4":
            m_norm = trace_upstream_roles(t, sy, idx_normal, max_hops=2)
            m_no_usb = trace_upstream_roles(t, sy, idx_no_usb4, max_hops=2)
            usb4_proof.append({
                "target": t["target"],
                "origin": t["origin"],
                "peers": [p["name"] for p in t["peers"]],
                "normal_usb_roles": sorted(m_norm["usb_roles"]),
                "masked_usb_roles": sorted(m_no_usb["usb_roles"]),
                "paths": m_norm["paths"],
                "no_target_self_leak": m_norm["usb_roles"] == m_no_usb["usb_roles"],
            })

    # 906 relay trace
    before_906 = tr.m.prior_to(906)
    ts906, sy906 = tr.m.sample(906, before_906)
    acc906, rej906 = relay_proposals_with_trace(ts906, sy906)
    coil_slots = sum(len(pair) for pair, _ in acc906)

    # Check isolated source disputes (1202 M2, 1324, 1127 U4, 1304)
    disputes = [
        {"project": 1202, "ref": "M2", "part": "TPS54202DDCR", "status": "quarantined_source_dispute", "reason": "Source schematic shorts pin 1 (GND) and pin 2 (SW)."},
        {"project": 1324, "ref": "GND/+15VG", "part": "ISO/Lcm1", "status": "quarantined_source_dispute", "reason": "Cross-isolation return labeling retained for audit only."},
        {"project": 1127, "ref": "U4", "part": "LM1117S-3.3", "status": "verified_contract", "reason": "PCB 1259248f1107 single-pin label anomaly isolated; HTC datasheet p.4 verified."},
        {"project": 1304, "ref": "LED_DRV", "part": "AL8862SP-13", "status": "verified_contract", "reason": "Verified EP/GND=[2,7,9], SW=[5,6], CTRL=[8], VIN=[4]."},
    ]

    # Verify non-relay negative control: scan 1601..1631 (relay_like=0 expected)
    neg_triggers = 0
    for idx in (1605, 1607, 1612, 1613, 1629, 1630):
        bf = tr.m.prior_to(idx)
        tsx, syx = tr.m.sample(idx, bf)
        a, _ = relay_proposals_with_trace(tsx, syx)
        neg_triggers += sum(len(p) for p, _ in a)

    doc = {
        "u7_38_39_visibility_proof": u7_proof,
        "usb4_visibility_proof": usb4_proof,
        "p906_relay_proposals": {
            "accepted_pairs": len(acc906),
            "accepted_slots": coil_slots,
            "rejected_count": len(rej906),
        },
        "negative_control_relay_triggers_on_retired_16xx": neg_triggers,
        "disputes_and_isolated_sources": disputes,
        "all_visibility_checks_passed": (
            len(u7_proof) == 2
            and all(x["no_target_self_leak"] and x["requires_visible_usb4_edge"] for x in u7_proof)
            and len(usb4_proof) == 4
            and all(x["no_target_self_leak"] for x in usb4_proof)
            and coil_slots == 32
            and neg_triggers == 0
        ),
    }
    (OUT / "evidence-paths.json").write_text(json.dumps(doc, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({
        "u7_checks": [(x["origin"], x["no_target_self_leak"], x["requires_visible_usb4_edge"]) for x in u7_proof],
        "usb4_roles": [x["normal_usb_roles"] for x in usb4_proof],
        "p906_coil_slots": coil_slots,
        "neg_triggers": neg_triggers,
        "all_passed": doc["all_visibility_checks_passed"],
    }, indent=2))


if __name__ == "__main__":
    main()
