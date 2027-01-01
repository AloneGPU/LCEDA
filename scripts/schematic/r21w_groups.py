"""R21 T2w W03: Enhanced Atomic Terminal Group Map (r21w_groups.py).

Strictly extends r21v_groups.py (NEVER modifies frozen files!).
Adds opt-in, ablation-tested datasheet-backed atomic groups:
  1. enable_rs485_rede (default True): binds RS-485 half-duplex {RE#, DE} as an
     atomic 2-pin slot (fixes 1123 U12 and 1401 U2 direction-strap splits!).
     NOTE: individual RE# or DE tasks remain prevented only when a peer explicitly
     signals a single direction-control line (handled in r21w_policy.py).
  2. enable_usb_shield_gnd (default False, tested strictly via OOF CV!):
     merges USB-C/USB-A exact identical {GND, SHELL/EH/EP} shield return pins
     when symbol confirms standard metal-shell connector.
"""
import re

import r21v_groups as vgroups_mod
import r21w_circuit_logic as wlogic
import r21u_topology as utopo

norm = vgroups_mod.norm
match_kb = vgroups_mod.match_kb
propagate_atomic_veto = vgroups_mod.propagate_atomic_veto
is_atomic_complete = vgroups_mod.is_atomic_complete
build_atomic_slots = vgroups_mod.build_atomic_slots


def groups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=False):
    result = vgroups_mod.groups(syms)
    for key, parts in syms.items():
        if len(parts) != 1:
            continue
        c = parts[0]
        g = dict(result.get(key, {}))
        occupied = {p for grp in g.values() for p in grp}

        # 1. RS-485 half-duplex {RE#, DE} atomic control pair
        if enable_rs485_rede and wlogic.is_rs485_transceiver(c):
            rede = wlogic.rs485_rede_pins(c)
            if len(rede) == 2 and not occupied.intersection(rede):
                g["RS485_PAIR_REDE"] = rede
                occupied.update(rede)

        # 2. Optional USB shield/EH/EP + GND tie (strictly OOF-ablated!)
        if enable_usb_shield_gnd and utopo.is_usb_connector(c):
            sh_pins = wlogic.usb_shield_pins(c)
            gnd_pins = sorted({
                str(p["number"]) for p in (c.get("pins") or [])
                if norm(p.get("name")) in {"GND", "SGND", "PGND"}
            })
            # Merge only when connector has >=2 shell pins and >=1 GND pin
            if len(sh_pins) >= 2 and len(gnd_pins) >= 1:
                combined = sorted(set(sh_pins) | set(gnd_pins))
                # Remove any prior USBC_EXACT_GND sub-group that would conflict
                g = {k: v for k, v in g.items() if not (set(v) & set(combined))}
                g["USBC_GND_SHIELD"] = combined
                occupied.update(combined)

        result[key] = g
    return result
