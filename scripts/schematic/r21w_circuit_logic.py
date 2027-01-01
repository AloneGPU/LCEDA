"""R21 T2w W03: Enhanced Pre-Wiring Circuit Design Logic Engine (r21w_circuit_logic.py).

Strictly extends r21v_circuit_logic.py (NEVER modifies frozen files!) with:
  1. RS-485 half-duplex transceiver detection ({RO, DI, A, B, RE/RE#, DE}):
     allows {RE#, DE} joint direction-strap pairing ONLY when visible peer is
     a control/GPIO direction line (NEVER power/GND!).
  2. USB shield/EH/EP pre-wiring check: inspects visible non-target nets touching
     SHELL/EH/EP pins to distinguish direct GND tie vs RC/ferrite isolated shield.
  3. Regulator EN/CE tie-off vs MCU-controlled enable awareness.
  4. 4-pin SMD crystal case/GND pin awareness & IC datasheet pin-role helpers.
ZERO leakage: never reads gold truth, target net name, designator, project ID, or target pin count.
"""
import re

import r21u_topology as utopo
import r21v_circuit_logic as vlogic

norm = vlogic.norm
load_kb = vlogic.load_kb
_is_ground_name = vlogic._is_ground_name
_is_power_name = vlogic._is_power_name
_is_supervisor_pin_set = vlogic._is_supervisor_pin_set
_is_strap_or_test_pin = vlogic._is_strap_or_test_pin
detect_2hop_topology_signals = vlogic.detect_2hop_topology_signals
build_explanation = vlogic.build_explanation


def _norm_rs485_pin(name: str) -> str:
    s = str(name or "").strip().upper()
    s = s.replace("_N", "").replace("#", "").replace("/", "").replace("~", "")
    return s


def is_rs485_transceiver(sym) -> bool:
    """True if symbol matches a standard RS-485 half-duplex transceiver (MAX485/SP3485/SN65HVD)."""
    if not sym:
        return False
    pins = sym.get("pins") or []
    if not (6 <= len(pins) <= 16):
        return False
    raw_names = {_norm_rs485_pin(p.get("name")) for p in pins}
    has_re = bool(raw_names & {"RE", "REN"})
    has_de = "DE" in raw_names
    has_bus = ({"A", "B"} <= raw_names) or ({"Y", "Z"} <= raw_names)
    has_logic = bool(raw_names & {"RO", "R"}) and bool(raw_names & {"DI", "D"})
    return has_re and has_de and has_bus and has_logic


def rs485_rede_pins(sym) -> list[str]:
    """Return sorted physical pin numbers of [RE#, DE] on an RS-485 transceiver."""
    if not is_rs485_transceiver(sym):
        return []
    re_pins, de_pins = [], []
    for p in sym.get("pins") or []:
        rn = _norm_rs485_pin(p.get("name"))
        if rn in ("RE", "REN"):
            re_pins.append(str(p["number"]))
        elif rn == "DE":
            de_pins.append(str(p["number"]))
    if len(re_pins) == 1 and len(de_pins) == 1:
        return sorted([re_pins[0], de_pins[0]])
    return []


def is_control_direction_peer(peers) -> bool:
    """True if visible peer set contains a GPIO/control/header direction line and NO power/GND."""
    if not peers:
        return False
    names = [str(p.get("name") or "").strip().upper() for p in peers]
    if any(_is_ground_name(n) or _is_power_name(n) for n in names):
        return False
    has_ctrl = any(
        re.fullmatch(r"P[A-K]\d+|GPIO\d+|IO\d+|RTS\d*|DIR\d*|EN\d*|DE|RE#?|TX_EN|RS485_?\w*|CTRL\w*", n)
        or re.search(r"(?:^|[/_\s])(?:P[A-K]\d+|GPIO\d+|DIR|DE|RE|RTS)(?:$|[/_\s])", n)
        for n in names
    )
    has_header_plus_pull = any(n.isdecimal() for n in names) and len(names) >= 2
    return has_ctrl or has_header_plus_pull


def usb_shield_pins(sym) -> list[str]:
    """Return physical pin numbers of SHELL/EH/SHIELD/MPAD/EP on a USB connector."""
    if not utopo.is_usb_connector(sym):
        return []
    out = []
    for p in sym.get("pins") or []:
        nm = str(p.get("name") or "").strip().upper()
        if re.fullmatch(r"(?:EH|SHELL|SHIELD|SHLD|MPAD|TAB|EP|MT\d*|MH\d*)\d*", nm):
            out.append(str(p["number"]))
    return sorted(set(out))


def is_usb_shield_isolated_by_context(task, sym, syms, net_idx) -> bool:
    """Check visible non-target nets on SHELL/EH pins to see if board uses isolated RC/ferrite shield."""
    board, pcb, target = task["board"], task.get("pcb"), task["target"]
    sh_pins = set(usb_shield_pins(sym))
    if not sh_pins:
        return False
    for sp in sh_pins:
        for orig in net_idx.get((board, pcb, target, sp), ()):
            # Strictly skip any net matching the current target task's origin
            if set(orig) == set(task.get("origin") or []):
                continue
            for ep in orig:
                r2, p2 = ep.rsplit(".", 1)
                if r2 == target:
                    continue
                sy2 = syms.get((board, pcb, r2), [])
                if len(sy2) != 1:
                    continue
                meta = f"{sy2[0].get('name','')} {sy2[0].get('footprint','')}".upper()
                if re.search(r"FERRITE|BEAD|1MEG|1M\b|4\.7NF|1NF|10NF", meta):
                    return True
    return False


def is_regulator_en_always_on_context(sym, peers) -> bool:
    """Heuristic check: peer is pure VIN/IN rail (with decoupling caps) -> EN tied high candidate."""
    if not sym or not peers:
        return False
    names = {norm(p.get("name")) for p in sym.get("pins") or []}
    if not ((names & {"EN", "CE", "SHDN", "ENABLE"}) and (names & {"VIN", "IN", "VCC", "VDD"})):
        return False
    peer_names = [norm(p.get("name")) for p in peers]
    has_pwr = any(_is_power_name(n) for n in peer_names)
    has_gnd = any(_is_ground_name(n) for n in peer_names)
    has_mcu = any(re.fullmatch(r"P[A-K]\d+|GPIO\d+|IO\d+", n) for n in peer_names)
    return has_pwr and not has_gnd and not has_mcu


def check_candidate_electrical_compatibility(sym, cand_pin_name, topo_sig):
    if is_rs485_transceiver(sym) and _norm_rs485_pin(cand_pin_name) in ("RE", "REN", "DE"):
        if topo_sig.get("has_gnd_peer") and not topo_sig.get("has_pwr_peer"):
            return "ok", "RS-485 receive-only tie to GND"
        if topo_sig.get("has_pwr_peer") and not topo_sig.get("has_gnd_peer"):
            return "ok", "RS-485 transmit-only tie to VCC"
        return "bonus_match", "RS-485 half-duplex RE#/DE direction control pair"
    return vlogic.check_candidate_electrical_compatibility(sym, cand_pin_name, topo_sig)
