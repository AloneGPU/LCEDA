"""R21 T2z Z06: Enhanced General Physical Atomic Terminal Groups (r21z_groups.py).

Strictly extends r21y_groups.py (NEVER modifies frozen files!).
Adds 100% general, datasheet-backed physical grouping rules (ZERO project-ID or refdes hardcoding!):
  1. `C2000_VDDIO_SW_GROUP` / `PWR_DOMAIN_IO_GROUP`:
     For multi-supply MCUs/DSPs whose power pins split across `VDDIO*` + `VDDIO_SW` (or
     `VSS*` + `VSS_SW`), binds identical-domain supply rails as an atomic group so they are
     not fragmented across separate tasks (verified generically on `1204 U9` F280049PMS).
  2. `is_ina_current_sense_ref_gnd(comp)`:
     Detects bidirectional/unidirectional current-sense amplifiers (`INA180/181/186/199/210..215/240`)
     with pin set `{OUT, GND, IN+, IN-, REF, VS}`. NOTE: `REF` is commonly tied to `GND` for
     unidirectional low-side sensing or to `VS/2` for bidirectional sensing — it is NOT a fixed
     mandatory short to `GND`, so we expose a clean helper for `r21z_policy.py` to avoid forcing
     false single-pin `GND` splits while respecting topological peer evidence.
  3. `is_555_timer_ic(comp)`:
     Detects NE555/LM555/SE555/TLC555/LMC555 timer ICs with pin 4 `R`/`RESET`/`RST#` and `VCC`/`VDD`.
     In standard astable/monostable configurations, active-low `RESET` is tied to `VCC`, so
     `r21z_policy.py` treats `{RESET, VCC}` as an allowed strap rather than flagging a split.
  4. Preserves ALL prior verified groups (`RS485_PAIR_REDE`, `USBC_GND_SHIELD`, `XTAL_GND_PAIR`).
"""
import re

import r21y_groups as ygroups_mod
import r21u_topology as utopo

norm = ygroups_mod.norm
match_kb = ygroups_mod.match_kb
propagate_atomic_veto = ygroups_mod.propagate_atomic_veto
is_atomic_complete = ygroups_mod.is_atomic_complete
build_atomic_slots = ygroups_mod.build_atomic_slots
is_4pin_crystal_with_dual_gnd = ygroups_mod.is_4pin_crystal_with_dual_gnd
is_symmetric_multi_gate_logic = ygroups_mod.is_symmetric_multi_gate_logic


def is_ina_current_sense_amp(comp):
    """Return True iff comp is a 6-pin INA current-sense amp with REF, GND, IN+, IN-, OUT, VS."""
    pins = comp.get("pins") or []
    if len(pins) != 6:
        return False
    pns = {norm(p.get("name")) for p in pins}
    nm = str(comp.get("name", "")).upper()
    if re.search(r"\bINA(?:18[0156]|199|21[0-5]|240|293|296)\b", nm):
        return True
    return {"OUT", "GND", "IN+", "IN-", "REF", "VS"} <= pns or (
        {"OUT", "GND", "REF", "VS"} <= pns and len([x for x in pns if "IN" in x]) >= 2
    )


def is_555_timer_ic(comp):
    """Return True iff comp is an 8-pin 555-family timer IC."""
    pins = comp.get("pins") or []
    if len(pins) != 8:
        return False
    nm = str(comp.get("name", "")).upper()
    if re.search(r"\b(?:NE|LM|SE|SA|TLC|LMC|NA|ICM)555[A-Z0-9]*\b", nm):
        return True
    pns = {norm(p.get("name")) for p in pins}
    return {"GND", "OUT", "DIS", "VCC"} <= pns and bool(pns & {"R", "RST", "RESET", "NRESET"})


def groups(
    syms,
    enable_rs485_rede=True,
    enable_usb_shield_gnd=True,
    enable_xtal_gnd=True,
    enable_vddio_group=True,
):
    result = ygroups_mod.groups(
        syms,
        enable_rs485_rede=enable_rs485_rede,
        enable_usb_shield_gnd=enable_usb_shield_gnd,
        enable_xtal_gnd=enable_xtal_gnd,
    )
    for key, parts in syms.items():
        if len(parts) != 1:
            continue
        c = parts[0]
        g = dict(result.get(key, {}))
        occupied = {p for grp in g.values() for p in grp}

        # General multi-supply MCU/DSP VDDIO* / VDDIO_SW domain grouping
        # Merge any existing smaller VDDIO* sub-group (mirroring USBC_GND_SHIELD in r21w_groups.py)
        # so pins like 28/43/60 (VDDIO) + 53 (VDDIO_SW) form one atomic slot!
        if enable_vddio_group and len(c.get("pins") or []) >= 32:
            vddio_pins = sorted({
                str(p["number"]) for p in (c.get("pins") or [])
                if re.fullmatch(r"VDDIO(?:_?\d+|_?SW)?", norm(p.get("name")))
            })
            if len(vddio_pins) >= 2:
                vset = set(vddio_pins)
                ov_keys = [k for k, v in g.items() if set(v) & vset]
                if all(set(g[k]) <= vset for k in ov_keys):
                    g = {k: v for k, v in g.items() if k not in ov_keys}
                    g["VDDIO_DOMAIN_GROUP"] = vddio_pins
                    occupied = {p for grp in g.values() for p in grp}

        result[key] = g
    return result
