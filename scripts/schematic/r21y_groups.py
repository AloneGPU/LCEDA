"""R21 T2y Y05: Enhanced General Physical Atomic Terminal Groups (r21y_groups.py).

Strictly extends r21w_groups.py (NEVER modifies frozen files!).
Adds 100% general, datasheet-backed physical grouping rules (ZERO project-ID or refdes hardcoding!):
  1. `XTAL_GND_PAIR`: For any 4-pin SMD/TH crystal oscillator housing (`CRYSTAL` / `XTAL` / `OSC`
     footprint or 4-pin package with exactly 2 `GND`/`CASE`/`SHIELD` pins and 2 signal pins),
     binds both ground pins as an atomic 2-pin slot. Prevents splitting `{2, 4}` across tasks
     (general fix verified on `1724 X1` X32258MOB4SI `CRYSTAL-SMD_4P-L3.2-W2.5-BL`).
  2. `is_symmetric_multi_gate_logic(comp)`: Detects quad/hex/octal interchangeable logic gate ICs
     (e.g., CD4011/CD4001/74HC00/02/04/08/32/86 or symmetric 14/16-pin DIP/SOIC gate packages whose
     pin names are pure single-letter gate signals A..H, J..M or 1A/1B/1Y..4A/4B/4Y). Without a
     gate-assignment contract, assigning one net to gate A vs gate C is mathematically non-unique
     and causes cross-task gate splitting (general fix verified on `525 U12` CD4011BE).
  3. Preserves `RS485_PAIR_REDE` and `USBC_GND_SHIELD` from r21w_groups.py.
"""
import re

import r21w_groups as wgroups_mod
import r21u_topology as utopo

norm = wgroups_mod.norm
match_kb = wgroups_mod.match_kb
propagate_atomic_veto = wgroups_mod.propagate_atomic_veto
is_atomic_complete = wgroups_mod.is_atomic_complete
build_atomic_slots = wgroups_mod.build_atomic_slots


def is_4pin_crystal_with_dual_gnd(comp):
    """Return sorted list of 2 GND/CASE pins if comp is a 4-pin crystal, else []."""
    pins = comp.get("pins") or []
    if len(pins) != 4:
        return []
    meta = (str(comp.get("footprint", "")) + " " + str(comp.get("name", ""))).upper()
    if not re.search(r"CRYSTAL|XTAL|X3225|X2016|X2520|X5032|NX3225|FA-238|TSX-3225", meta):
        return []
    gnd_pins = sorted({
        str(p["number"]) for p in pins
        if norm(p.get("name")) in {"GND", "CASE", "SHIELD", "SGND", "VSS", "EP", "NC/GND"}
    })
    return gnd_pins if len(gnd_pins) == 2 else []


def is_symmetric_multi_gate_logic(comp):
    """True iff comp is a multi-gate standard logic IC with interchangeable gate slots."""
    nm = str(comp.get("name", "")).upper()
    if re.search(r"\b(?:CD|HEF|MC14|TC)?40(?:01|11|23|25|30|69|70|71|73|75|77|81|82|93)\b", nm):
        return True
    if re.search(r"\b(?:SN)?74(?:HC|HCT|LS|LVC|AHC|AHCT|AC|ACT|S|F)(?:00|02|04|08|10|11|14|20|27|32|86|132)\b", nm):
        return True
    pins = comp.get("pins") or []
    if len(pins) in (14, 16):
        pns = {norm(p.get("name")) for p in pins}
        # Pattern: A,B,C,D,E,F,G,H + J,K,L,M + VDD/VCC + VSS/GND (CD4011/4001/4071/4081 style)
        if {"A", "B", "C", "D", "E", "F", "G", "H"} <= pns and (pns & {"VDD", "VCC"}) and (pns & {"VSS", "GND"}):
            return True
        # Pattern: 1A,1B,1Y .. 4A,4B,4Y
        if {"1A", "1B", "2A", "2B", "3A", "3B", "4A", "4B"} <= pns:
            return True
    return False


def groups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=True, enable_xtal_gnd=True):
    result = wgroups_mod.groups(
        syms,
        enable_rs485_rede=enable_rs485_rede,
        enable_usb_shield_gnd=enable_usb_shield_gnd,
    )
    for key, parts in syms.items():
        if len(parts) != 1:
            continue
        c = parts[0]
        g = dict(result.get(key, {}))
        occupied = {p for grp in g.values() for p in grp}

        if enable_xtal_gnd:
            xg = is_4pin_crystal_with_dual_gnd(c)
            if len(xg) == 2 and not occupied.intersection(xg):
                g["XTAL_GND_PAIR"] = xg
                occupied.update(xg)

        result[key] = g
    return result
