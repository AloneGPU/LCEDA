"""R21 T2v W5/V05: Explainable, Zero-Leakage Circuit Design Logic Engine (r21v_circuit_logic.py).

Implements W5.1-W5.4 domain reasoning over strictly pre-wiring visible data ONLY:
  - Power management: LDO/Buck/Boost/Buck-Boost VIN/VOUT/SW/LX/BOOT/FB/EN/PG/SENSE/EP,
    resistor-divider feedback detection, inductor-to-SW, decoupling cap, isolation barrier.
  - MCU minimum system: VDD/VSS/VDDA/VSSA/VBAT/PDR_ON/NRST/BOOT0/OSC_IN/OSC_OUT/SWD/GPIO.
  - Communication: USB DP/DN dual-orientation & polarity, Type-C CC1/CC2 5.1kΩ sink detection
    (2-hop to GND!), SBU exclusion, UART TX<->RX crossover awareness, I2C, SPI, CAN, RS485.
  - Drivers & peripherals: relay coil vs contact, flyback diode, MOSFET half-bridge, BJT, LED, op-amp.
  - V05/W5.6: Structured explainable reasoning cards separating:
      * deterministic_violation (must block/veto)
      * insufficient_evidence (must abstain/confirm, NEVER guess!)
      * high_risk_needs_contract
      * verified_ok

STRICT ZERO LEAKAGE: Never reads gold truth, target net name, designator, project ID, or target pin count.
"""
from collections import defaultdict
import json
from pathlib import Path
import re

import r21u_topology as utopo

KB_V2_PATH = Path(__file__).with_name("r21v_knowledge.json")
KB_FALLBACK_PATH = Path(__file__).with_name("r21u_knowledge.json")


def load_kb():
    p = KB_V2_PATH if KB_V2_PATH.exists() else KB_FALLBACK_PATH
    return json.loads(p.read_bytes())


def norm(x):
    return utopo.norm(x)


def _pin_name_of(sym, pin_num):
    for p in (sym or {}).get("pins") or []:
        if str(p.get("number")) == str(pin_num):
            return str(p.get("name") or "")
    return ""


def _is_uart_tx(n):
    t = norm(n).strip("/~#")
    return bool(re.fullmatch(r"(?:U?ART\d*_?)?TXD?\d*", t))


def _is_uart_rx(n):
    t = norm(n).strip("/~#")
    return bool(re.fullmatch(r"(?:U?ART\d*_?)?RXD?\d*", t))


def _is_osc_in(n):
    t = norm(n).strip("/~#")
    return bool(re.fullmatch(r"(?:OSC_?IN|XIN|XTAL_?IN|OSC1|XI)", t))


def _is_osc_out(n):
    t = norm(n).strip("/~#")
    return bool(re.fullmatch(r"(?:OSC_?OUT|XOUT|XTAL_?OUT|OSC2|XO)", t))


def _is_resistor_2pin(sym):
    if not sym or len(sym.get("pins") or []) != 2:
        return False
    meta = f"{sym.get('name','')} {sym.get('footprint','')}".upper()
    if re.search(r"CAP|MLCC|DIODE|LED|TVS|ESD|ISO|OPTO", meta):
        return False
    return bool(re.search(r"\bRES|OHM|0402|0603|0805|1206|5\.1K|10K|4\.7K|22R|33R", meta))


def _is_capacitor_2pin(sym):
    if not sym or len(sym.get("pins") or []) != 2:
        return False
    meta = f"{sym.get('name','')} {sym.get('footprint','')}".upper()
    return bool(re.search(r"\bCAP|MLCC|NF\b|UF\b|PF\b|ELEC|TANT", meta))


def _is_inductor_2pin(sym):
    if not sym or len(sym.get("pins") or []) != 2:
        return False
    meta = f"{sym.get('name','')} {sym.get('footprint','')}".upper()
    return bool(re.search(r"\bIND|CHOKE|FERRITE|UH\b|NH\b", meta))


def _is_ground_name(n):
    return bool(re.fullmatch(r"(?:[ADPS]?GND|VSS|AVSS|DVSS|PGND)\d*", norm(n)))


def _is_power_name(n):
    return bool(re.fullmatch(r"(?:\+)?(?:VCC\d*|VDD[A-Z0-9]*|V(IN|BUS|BAT|OUT|SYS|HV)|3V3|3\.3V|5V|12V|24V|1V8|1V2)", norm(n)))


def _is_strap_or_test_pin(n):
    t = norm(n).strip("/~#")
    return t in {"TESTEN", "SENSE", "PREN", "CLRN", "BOOT", "BOOT0", "BOOT1", "PDRON", "VBAT", "MODE", "CFG", "CFG1", "CFG2", "CFG3", "SEL", "TRK", "SS"}


def _is_supervisor_pin_set(pin_names_norm):
    """Detect voltage-supervisor / reset-monitor ICs (e.g., TPS3808, MAX809, MIC811, TL7705, TPS3823)."""
    return bool(
        {"RESET", "SENSE", "VDD"} <= pin_names_norm
        or {"RESETN", "SENSE", "VDD"} <= pin_names_norm
        or {"SENSE", "PREN", "VCC"} <= pin_names_norm
        or {"SENSE", "CLRN", "VDD"} <= pin_names_norm
        or ({"SENSE", "VDD"} <= pin_names_norm and bool(pin_names_norm & {"OUT", "RESET", "RESETN", "MR", "MRN", "WDI"}))
    )


def detect_2hop_topology_signals(task, syms, net_idx):
    """Detect rich pre-wiring 2-hop electrical patterns WITHOUT reading target net/truth.

    Returns dict of verified upstream circuit cues:
      - cc_rd_to_gnd: True if visible peer connects through a 2-pin resistor to GND (Type-C Rd!)
      - fb_divider: True if visible peer sits at a resistor node connected to both rail & GND
      - osc_xtal_pair: set of {'in', 'out'} if visible crystal/oscillator path seen
      - has_esd_usb_role: set of usb roles traced through ESD/series R
      - passive_kinds: set of {'resistor','capacitor','inductor'} seen directly on peers
      - power_return_mix: True if peer set mixes power rail & GND (corrupt/ambiguous net!)
    """
    board, pcb, target = task["board"], task.get("pcb"), task["target"]
    base_tr = utopo.trace_upstream_roles(task, syms, net_idx, max_hops=2)
    cc_rd_to_gnd = False
    has_gnd_via_r = False
    has_pwr_via_r = False
    passive_kinds = set()
    peer_names_raw = [str(p.get("name") or "") for p in task.get("peers") or []]
    has_pwr_peer = any(_is_power_name(n) for n in peer_names_raw)
    has_gnd_peer = any(_is_ground_name(n) for n in peer_names_raw)

    for e in task.get("origin") or []:
        ref, pin = e.rsplit(".", 1)
        if ref == target:
            continue
        sy = syms.get((board, pcb, ref), [])
        if len(sy) != 1:
            continue
        c = sy[0]
        if _is_capacitor_2pin(c):
            passive_kinds.add("capacitor")
        elif _is_inductor_2pin(c):
            passive_kinds.add("inductor")
        elif _is_resistor_2pin(c):
            passive_kinds.add("resistor")
            opp = utopo.opposite_pin_of_passthrough(c, pin)
            if not opp:
                continue
            for orig in net_idx.get((board, pcb, ref, opp), ()):
                # STRICT ANTI-LEAKAGE: ignore any net touching target!
                if any(ep.rsplit(".", 1)[0] == target for ep in orig):
                    continue
                for ep in orig:
                    r2, p2 = ep.rsplit(".", 1)
                    if r2 == ref and p2 == opp:
                        continue
                    sy2 = syms.get((board, pcb, r2), [])
                    if len(sy2) != 1:
                        continue
                    nm2 = _pin_name_of(sy2[0], p2)
                    if _is_ground_name(nm2):
                        has_gnd_via_r = True
                        if re.search(r"5\.1K|5100|5K1", str(c.get("name", "")) + " " + str(c.get("value", "")), re.I):
                            cc_rd_to_gnd = True
                    elif _is_power_name(nm2):
                        has_pwr_via_r = True

    return {
        "usb_roles": sorted(base_tr["usb_roles"]),
        "bus_roles": sorted(base_tr["bus_roles"]),
        "paths": base_tr["paths"],
        "cc_rd_to_gnd": cc_rd_to_gnd,
        "has_gnd_via_r": has_gnd_via_r,
        "has_pwr_via_r": has_pwr_via_r,
        "fb_divider_evidence": has_gnd_via_r and has_pwr_via_r,
        "passive_kinds": sorted(passive_kinds),
        "power_return_mix": has_pwr_peer and has_gnd_peer,
        "has_uart_tx_peer": any(_is_uart_tx(n) for n in peer_names_raw),
        "has_uart_rx_peer": any(_is_uart_rx(n) for n in peer_names_raw),
        "has_osc_in_peer": any(_is_osc_in(n) for n in peer_names_raw),
        "has_osc_out_peer": any(_is_osc_out(n) for n in peer_names_raw),
        "has_gnd_peer": has_gnd_peer,
        "has_pwr_peer": has_pwr_peer,
    }


def check_candidate_electrical_compatibility(sym, cand_pin_name, topo_sig):
    """Return (verdict, reason) for assigning a candidate pin under visible circuit topology.

    verdict in {'ok', 'veto_violation', 'needs_contract', 'bonus_match'}.
    STRICTLY zero-leakage — never reads target truth.
    """
    cn = norm(cand_pin_name)
    cn_raw = str(cand_pin_name or "").upper().strip()
    all_pin_names = {norm(p.get("name")) for p in (sym or {}).get("pins") or []}
    is_usb = utopo.is_usb_connector(sym)

    # 1. Deterministic violations
    if cn in ("NC", "DNC", "DONOTCONNECT"):
        return "veto_violation", "NC/DNC pin cannot be wired"
    if _is_ground_name(cn) and topo_sig["has_pwr_peer"] and not topo_sig["has_gnd_peer"]:
        return "veto_violation", "ground/return pin cannot connect to pure power rail"
    if _is_power_name(cn) and topo_sig["has_gnd_peer"] and not topo_sig["has_pwr_peer"]:
        return "veto_violation", "power rail pin cannot connect to pure ground return"
    if is_usb and cn_raw.startswith("SBU"):
        return "needs_contract", "USB-C SBU1/SBU2 reserved for sideband/AUX; requires explicit peer evidence"
    if is_usb and cn in ("CC1", "CC2") and set(topo_sig["usb_roles"]) & {"usb_dp", "usb_dn", "usb_vbus", "usb_gnd"}:
        if not (set(topo_sig["usb_roles"]) & {"usb_cc1", "usb_cc2"}):
            return "veto_violation", "USB-C CC pin cannot connect to DP/DN/VBUS/GND data/power net"
    if is_usb and re.fullmatch(r"D[PN][12]?|D[+-]", cn_raw):
        if topo_sig["cc_rd_to_gnd"]:
            return "veto_violation", "USB data pin cannot connect to 5.1kΩ CC sink pull-down resistor"

    # 2. High-risk strap / monitor / test pins (NEVER auto-merge or steal onto pure GND/VDD without contract!)
    if cn == "TESTEN" and ("GND" in all_pin_names or "VSS" in all_pin_names):
        return "needs_contract", "TESTEN factory-test pin; board-level tie to GND requires IC datasheet contract"
    if _is_supervisor_pin_set(all_pin_names) and _is_strap_or_test_pin(cn):
        return "needs_contract", "voltage-supervisor SENSE/PREN/CLRN strap requires schematic/datasheet contract"

    # 3. Positive electrical compatibility cues
    if topo_sig["cc_rd_to_gnd"] and cn in ("CC1", "CC2"):
        return "bonus_match", "Type-C 5.1kΩ Rd pull-down to GND matches CC1/CC2 sink contract"
    if topo_sig["fb_divider_evidence"] and re.fullmatch(r"(?:V?FB|SENSE)\d*", cn):
        return "bonus_match", "resistor divider (rail-R-node-R-GND) matches regulator FB/SENSE input"
    if "inductor" in topo_sig["passive_kinds"] and re.fullmatch(r"(?:SW|LX|VLX\w*|PH\d*)", cn):
        return "bonus_match", "power inductor matches switching node SW/LX"
    # UART TX <-> RX crossover compatibility (opposite directions talk!)
    if topo_sig["has_uart_tx_peer"] and _is_uart_rx(cn_raw):
        return "bonus_match", "UART TX->RX crossover compatibility"
    if topo_sig["has_uart_rx_peer"] and _is_uart_tx(cn_raw):
        return "bonus_match", "UART RX<-TX crossover compatibility"
    # Crystal OSC_IN <-> XOUT / OSC_OUT <-> XIN awareness (avoid identical-name trap!)
    if topo_sig["has_osc_in_peer"] and _is_osc_out(cn_raw):
        return "bonus_match", "crystal oscillator complementary pair (peer IN -> pin OUT)"
    if topo_sig["has_osc_out_peer"] and _is_osc_in(cn_raw):
        return "bonus_match", "crystal oscillator complementary pair (peer OUT -> pin IN)"
    return "ok", "compatible"


def build_explanation(task, sym, predicted_pins, topo_sig, kb):
    """Build W5.6 structured explainable recommendation record."""
    lcsc = str((sym or {}).get("lcscPart") or "").upper()
    kb_entry = kb.get("entries", {}).get(lcsc)
    lcsc_meta = kb.get("lcsc_datasheet_catalog", {}).get(lcsc)
    pin_map = {str(p.get("number")): str(p.get("name") or "") for p in (sym or {}).get("pins") or []}
    pred_names = [pin_map.get(str(p), "?") for p in (predicted_pins or [])]

    if not predicted_pins:
        return {
            "recommended_pins": [],
            "recommended_names": [],
            "status": "insufficient_evidence",
            "reason": "Abstained due to insufficient pre-wiring evidence, uncontracted numeric part, or conflict protection.",
            "datasheet_source": kb_entry[4] if kb_entry else (lcsc_meta.get("pdf_url") if lcsc_meta else None),
            "upstream_paths": topo_sig.get("paths", [])[:4],
            "risk_level": "none",
            "confidence": 0.0,
            "needs_manual_confirm": True,
        }

    checks = [check_candidate_electrical_compatibility(sym, nm, topo_sig) for nm in pred_names]
    violations = [r for v, r in checks if v == "veto_violation"]
    contracts = [r for v, r in checks if v == "needs_contract"]
    bonuses = [r for v, r in checks if v == "bonus_match"]
    status = "deterministic_violation" if violations else ("high_risk_needs_contract" if contracts else ("verified_ok" if bonuses or kb_entry else "candidate_recommendation"))
    return {
        "recommended_pins": list(predicted_pins),
        "recommended_names": pred_names,
        "status": status,
        "functional_basis": bonuses or ["symbol/topology alignment"],
        "electrical_warnings": violations + contracts,
        "datasheet_source": kb_entry[4] if kb_entry else (lcsc_meta.get("pdf_url") if lcsc_meta else None),
        "upstream_paths": topo_sig.get("paths", [])[:4],
        "risk_level": "high" if violations else ("medium" if contracts else "low"),
        "needs_manual_confirm": bool(violations or contracts or not kb_entry),
    }
