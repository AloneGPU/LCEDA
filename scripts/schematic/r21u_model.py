"""R21 T2u feature model with exact peer-token match, MOSFET half-bridge polarity,
2-hop directed topology features & deterministic tie-breaking (r21u_model.py).

Strictly zero leakage: target truth, target cardinality, designator, project ID,
coordinates, and target-side nets never enter features.
"""
from collections import Counter
import re
import numpy as np

import r21n_model as n
from r21m_data import r
from r21u_topology import (
    bus_roles_of_name,
    exact_pin_peer_tokens,
    has_explicit_sbu_evidence,
    trace_upstream_roles,
)

FEATURE_VERSION = "r21u-feat-v1"


def features(t, c, syms=None, net_idx=None):
    out = set(n.features_n(t, c))
    kind = n.detailed_role(c["name"])
    neighbors = Counter(t.get("neighbours") or [])
    roles = Counter(n.detailed_role(p["name"]) for p in t["peers"])
    for part in ("inductor", "resistor", "capacitor", "diode", "connector"):
        for role_k in roles:
            if neighbors[part]:
                out.add(f"o:{part}:{min(2, neighbors[part])}:{role_k}>{kind}")

    x = str(c["name"]).upper()
    x_base = re.sub(r"\d+$", "", x.strip())

    def family(name):
        return re.sub(r"\d+", "#", name.upper()) if not name.isdecimal() else "passive"

    neighborhood = sorted(family(q["name"]) for q in t["peers"])
    channel = re.fullmatch(r"([A-Z]+)([0-9]+)", x)
    out.add(f"fan={min(len(neighborhood), 5)}>{kind}")
    out.add("pair=" + ",".join(sorted(set(neighborhood))[:3]) + ">" + family(x))
    peer_names = [str(q["name"]).upper().strip() for q in t["peers"]]
    for peer in peer_names:
        same = re.fullmatch(r"([A-Z]+)([0-9]+)", peer)
        if same and channel and same[2] == channel[2]:
            out.add(f"channel={same[1]}>{channel[1]}")

    # 1. Exact non-numeric GPIO/signal identity match (e.g., PC11==PC11, PB15==PB15, PA11==PA11)
    c_toks = exact_pin_peer_tokens(x)
    if c_toks:
        p_toks = set().union(*(exact_pin_peer_tokens(pn) for pn in peer_names)) if peer_names else set()
        if c_toks & p_toks:
            out.add("exact_peer_match=ANY")
            if any(re.fullmatch(r"P[A-K]\d{1,2}", tok) for tok in (c_toks & p_toks)):
                out.add("exact_peer_match=MCU_PORT")

    # 2. Power MOSFET half-bridge / series switch-node coupling feature:
    #    Distinguishes Q_high.S <-> Q_low.D at phase/switch nodes (SH*/VS*/SW/LX/BATP)
    #    instead of blindly rewarding S==S!
    if x_base in ("S", "D"):
        peer_bases = {re.sub(r"\d+$", "", pn) for pn in peer_names}
        has_phase_node = any(re.fullmatch(r"(?:SH[0-9A-C]|VS\d*|SW|LX|PH\d*|PHASE|BATP)", pn) for pn in peer_names)
        has_gnd_peer = any(re.fullmatch(r"(?:[ADP]?GND|VSS|IN-)\d*", pn) for pn in peer_names)
        has_pwr_peer = any(re.fullmatch(r"(?:VIN|VCC|VDD|VBUS|VBAT|IN\+)\d*", pn) for pn in peer_names)
        if has_phase_node and "S" in peer_bases:
            out.add(f"mos_hb_s_node>{x_base}")
        if has_phase_node and "D" in peer_bases:
            out.add(f"mos_hb_d_node>{x_base}")
        if has_gnd_peer:
            out.add(f"mos_gnd_peer>{x_base}")
        if has_pwr_peer:
            out.add(f"mos_pwr_peer>{x_base}")
        if not has_phase_node and not has_gnd_peer and "S" in peer_bases:
            out.add(f"mos_series_peer_s>{x_base}")

    # 3. USB-C SBU negative indicator when no explicit sideband peer exists
    if x.startswith("SBU") and not has_explicit_sbu_evidence(t.get("peers") or []):
        out.add("usbc_sbu_no_sbu_peer")

    # 4. Direct bus-role agreement
    c_roles = bus_roles_of_name(x)
    p_roles = set().union(*(bus_roles_of_name(pn) for pn in peer_names)) if peer_names else set()
    for br in c_roles & p_roles:
        out.add(f"busmatch={br}")

    # 5. Pre-wiring 2-hop upstream directed role agreement
    if syms is not None and net_idx is not None:
        tr = trace_upstream_roles(t, syms, net_idx, max_hops=2)
        for ur in tr["usb_roles"]:
            if ur in c_roles:
                out.add(f"hop2_usb_match={ur}")
            else:
                out.add(f"hop2_usb_seen={ur}>{kind}")
        for br in tr["bus_roles"] & c_roles:
            out.add(f"hop2_bus_match={br}")
    return tuple(sorted(out))


def make_feat_fn(syms=None, net_idx=None):
    return lambda t, c: features(t, c, syms=syms, net_idx=net_idx)


def deterministic_top_k(numbers, scores, k=3):
    """Deterministic Top-K ordering: descending score, tie-break by pin number."""
    order = sorted(range(len(numbers)), key=lambda idx: (-float(scores[idx]), str(numbers[idx])))
    return [str(numbers[i]) for i in order[:k]]


def score(items, groups, models, syms=None, net_idx=None, use_topo=True):
    cc = n.compressed_strict(items, groups, False)
    feat_fn = make_feat_fn(syms, net_idx) if use_topo else n.features_n
    logits = iter(r.logits(models, cc, feat_fn))
    vals = []
    for t in cc:
        v = np.empty(len(t["numbers"]))
        for c in t["candidates"]:
            v[c["members"]] = next(logits)
        vals.extend(v)
    return np.array(vals, dtype=float)
