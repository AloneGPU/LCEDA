"""R21 T2u directed pre-wiring circuit topology & pass-through tracer (r21u_topology.py).

STRICTLY ZERO LEAKAGE:
  - Uses ONLY pre-wiring symbol metadata and NON-TARGET nets (nets NOT containing target).
  - Never reads target truth, target net name, target pin count, project ID, or designator.
  - Emits directed evidence records: (direction, role, power_domain, confidence, evidence_edges).
  - Passes ONLY through:
      1. 2-pin series resistors / ferrite beads / inductors (NEVER capacitors, isolators, or unknown ICs!)
      2. Verified 8-pin 4-element isolated resistor arrays (1<->8, 2<->7, 3<->6, 4<->5)
  - Adds general USB-C SBU exclusion check and exact peer-pin-name identity helper.
"""
from collections import defaultdict
import json
import re
from pathlib import Path

KB_DOC = json.loads(Path(__file__).with_name("r21u_knowledge.json").read_bytes())
ARRAY_CFG = KB_DOC["resistor_array_4ch_8p"]
ARRAY_PAIRS = ARRAY_CFG["pin_pairs"]
ARRAY_FP_RE = re.compile(ARRAY_CFG["footprint_pattern"], re.I)
SBU_ALLOW_TOKENS = set(KB_DOC["usb_c_rules"]["sbu_require_explicit_peer_tokens"])

SERIES_2PIN_RE = re.compile(r"^(RES|R[-_]|FB[-_]|FERRITE|IND|L[-_]|0R)", re.I)
ISOLATED_IC_LCSC = {"C485810", "C2866570", "C5216545", "C31211215", "C5346016"}


def norm(x):
    return str(x or "").strip().upper().replace("_", "")


def usb_role_of_name(name):
    """Classify a pin or muxed MCU function name into explicit USB-C roles."""
    s = str(name or "").strip().upper()
    tokens = [tok.strip() for tok in re.split(r"[/,;| ]+", s) if tok.strip()]
    roles = set()
    for tok in tokens:
        t = tok.strip("()~#")
        if re.fullmatch(r"(?:USB\d*_?)?(?:D[NP]|DM|DP|UDM|UDP|DN\d|DP\d|D\+|D\-)", t):
            if t.endswith(("M", "N", "N1", "N2", "-")):
                roles.add("usb_dn")
            elif t.endswith(("P", "P1", "P2", "+")):
                roles.add("usb_dp")
        elif t in ("D+", "DP", "DP1", "DP2", "UDP", "USBD+", "USBDP", "USB1DP", "USB2DP"):
            roles.add("usb_dp")
        elif t in ("D-", "DN", "DN1", "DN2", "UDM", "USBD-", "USBDM", "USB1DM", "USB2DM"):
            roles.add("usb_dn")
        elif re.fullmatch(r"(?:USB\d*_?)?CC1", t):
            roles.add("usb_cc1")
        elif re.fullmatch(r"(?:USB\d*_?)?CC2", t):
            roles.add("usb_cc2")
        elif re.fullmatch(r"(?:USB\d*_?)?SBU[12]?", t):
            roles.add("usb_sbu")
        elif t in ("VBUS", "VBUS1", "VBUS2"):
            roles.add("usb_vbus")
        elif re.fullmatch(r"(?:[ADP]?GND|VSS)\d*", t):
            roles.add("usb_gnd")
        elif t in ("SHIELD", "SHLD", "SHELL", "EH", "MH", "MT"):
            roles.add("usb_shield")
    return roles


def bus_roles_of_name(name):
    """Extract general pre-wiring electrical signal roles from a pin/function name."""
    s = str(name or "").strip().upper()
    roles = set(usb_role_of_name(s))
    tokens = [tok.strip("()~#") for tok in re.split(r"[/,;| ]+", s) if tok.strip()]
    for t in tokens:
        if re.fullmatch(r"(?:I2C\d*_?)?SCL\d*", t):
            roles.add("i2c_scl")
        elif re.fullmatch(r"(?:I2C\d*_?)?SDA\d*", t):
            roles.add("i2c_sda")
        elif re.fullmatch(r"(?:SPI\d*_?)?(?:MOSI|COPI)", t):
            roles.add("spi_mosi")
        elif re.fullmatch(r"(?:SPI\d*_?)?(?:MISO|CIPO)", t):
            roles.add("spi_miso")
        elif re.fullmatch(r"(?:SPI\d*_?)?(?:SCK|SCLK)", t):
            roles.add("spi_sck")
        elif re.fullmatch(r"(?:U?ART\d*_?)?TXD?\d*", t):
            roles.add("uart_tx")
        elif re.fullmatch(r"(?:U?ART\d*_?)?RXD?\d*", t):
            roles.add("uart_rx")
        elif re.fullmatch(r"(?:CAN\d*_?)?(?:TX|TXD|H|CANH)", t):
            roles.add("can_h" if t.endswith("H") else "can_tx")
        elif re.fullmatch(r"(?:CAN\d*_?)?(?:RX|RXD|L|CANL)", t):
            roles.add("can_l" if t.endswith("L") else "can_rx")
    return roles


def infer_power_domain(pin_name):
    """Classify a pin name into coarse pre-wiring electrical domain."""
    x = norm(pin_name)
    if re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9]*", x):
        return "return"
    if re.fullmatch(r"VCC\d*|VDD[A-Z0-9]*|V(IN|BUS|BAT|OUT|HV|SYS|ISO\w*)|[+]?(3V3|3\.3V|5V|12V|24V)", x):
        return "power"
    if re.fullmatch(r"(SW|LX|VLX\w*|SH[0-9A-C]|PHASE|PH\d*)", x):
        return "switch"
    if re.fullmatch(r"(FB|VFB\w*)", x):
        return "feedback"
    if re.fullmatch(r"(EN|CE|SHDN|SHTDN|RE|DE|OE|RST|NRST|RESET)\d*", x.strip("/~#")):
        return "control_strap"
    return "signal"


def infer_direction(pin_name):
    """Best-effort electrical direction label from standard pin naming."""
    x = norm(pin_name).strip("/~#")
    if x in ("TX", "TXD", "MOSI", "COPI", "OUT", "VOUT", "RO", "DO", "SDO", "HO1", "HO2", "HO3", "LO1", "LO2", "LO3"):
        return "output"
    if x in ("RX", "RXD", "MISO", "CIPO", "IN", "VIN", "DI", "SDI", "EN", "CE", "RE", "DE", "OE", "RST", "NRST", "RESET", "CS", "CSN", "HIN1", "HIN2", "HIN3", "LIN1", "LIN2", "LIN3"):
        return "input"
    if x in ("SDA", "SCL", "DP", "DN", "DP1", "DP2", "DN1", "DN2", "CC1", "CC2", "A", "B", "IO1", "IO2", "IO3", "IO4"):
        return "bidir"
    if re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9]*|VCC\d*|VDD[A-Z0-9]*|VBUS|VBAT", x):
        return "rail"
    return "unknown"


def has_explicit_sbu_evidence(peers):
    """True iff any peer pin explicitly carries a sideband/AUX/audio role token."""
    for p in peers or []:
        raw = str(p.get("name", "")).upper()
        tokens = [tok.strip("()~#") for tok in re.split(r"[/,;| ]+", raw) if tok.strip()]
        if any(tok in SBU_ALLOW_TOKENS for tok in tokens):
            return True
    return False


def exact_pin_peer_tokens(name):
    """Return meaningful non-numeric GPIO/signal tokens from a pin name (for exact identity matching)."""
    s = str(name or "").strip().upper()
    out = set()
    for tok in re.split(r"[/,;| ]+", s):
        t = tok.strip("()~#")
        if not t or t.isdigit() or len(t) < 2:
            continue
        # Only exact MCU port/signal identifiers (PA11, PB15, PC11, SCL, SDA, MOSI, MISO, etc.)
        if re.fullmatch(r"P[A-K]\d{1,2}|GPIO\d{1,2}|[A-Z]{2,5}\d{0,2}", t):
            if t not in ("IN", "OUT", "EN", "NC", "NO", "COM", "GND", "VCC", "VDD", "VSS", "EP", "EH", "MH", "MT", "ON", "CS", "DI", "DO"):
                out.add(t)
    return out


def is_usb_c_dual(sym):
    """True ONLY when symbol explicitly confirms dual-orientation DP1/DP2 & DN1/DN2."""
    if not sym:
        return False
    names = {norm(p.get("name")) for p in (sym.get("pins") or [])}
    return {"DP1", "DP2", "DN1", "DN2"} <= names


def is_usb_connector(sym):
    """True when symbol represents a USB connector with at least DP/DN or CC pins."""
    if not sym:
        return False
    names = {norm(p.get("name")) for p in (sym.get("pins") or [])}
    return bool(names & {"DP1", "DP2", "DN1", "DN2", "D+", "D-", "DP", "DN", "DM", "CC1", "CC2"})


def is_power_mosfet_sym(sym):
    """True when symbol represents a discrete power MOSFET with parallel S and D pins."""
    if not sym:
        return False
    pins = sym.get("pins") or []
    if not (4 <= len(pins) <= 12):
        return False
    names = [re.sub(r"\d+$", "", norm(p.get("name"))) for p in pins]
    return names.count("S") >= 2 and names.count("D") >= 2 and "G" in names


def _is_2pin_series(sym):
    """2-pin series resistor or ferrite bead / inductor (NOT capacitor or isolator!)."""
    if not sym or len(sym.get("pins") or []) != 2:
        return False
    if sym.get("lcscPart") in ISOLATED_IC_LCSC:
        return False
    meta = f"{sym.get('name','')} {sym.get('footprint','')}"
    if re.search(r"CAP|C[-_]|\bMLCC\b|ELEC|TANT|OPTO|ISO|TVS|ESD|DIODE|LED", meta, re.I):
        return False
    return bool(
        SERIES_2PIN_RE.search(meta)
        or (re.search(r"RES|OHM|0402|0603|0805|1206", meta, re.I) and str(sym.get("designator", ""))[:1].upper() not in ("C", "D", "U", "Q"))
    )


def _is_4ch_res_array(sym):
    """Verified 8-pin 4-element isolated resistor array (1<->8, 2<->7, 3<->6, 4<->5)."""
    if not sym:
        return False
    pins = sym.get("pins") or []
    if len(pins) != 8:
        return False
    nums = {str(p.get("number")) for p in pins}
    if nums != set("12345678"):
        return False
    meta = f"{sym.get('name','')} {sym.get('footprint','')}"
    return bool(ARRAY_FP_RE.search(meta))


def opposite_pin_of_passthrough(sym, pin):
    """Return opposite pass-through pin number if sym is a transparent passive/array, else None."""
    if _is_4ch_res_array(sym):
        return ARRAY_PAIRS.get(str(pin))
    if _is_2pin_series(sym):
        nums = [str(p["number"]) for p in sym["pins"]]
        return nums[1] if nums[0] == str(pin) else nums[0] if nums[1] == str(pin) else None
    return None


def build_non_target_index(tasks):
    """Build (board, pcb, ref, pin) -> list of task-origin endpoint tuples from ALL tasks.

    SAFE: When tracing for target task `t`, callers ALWAYS skip any origin tuple containing `t["target"]`.
    """
    idx = defaultdict(list)
    seen = set()
    for t in tasks:
        scope = (t["board"], t.get("pcb"))
        orig = tuple(sorted(t.get("origin") or []))
        if not orig:
            continue
        k = (*scope, orig)
        if k in seen:
            continue
        seen.add(k)
        for e in orig:
            ref, pin = e.rsplit(".", 1)
            idx[(*scope, ref, pin)].append(orig)
    return idx


def trace_upstream_roles(task, syms, net_idx, max_hops=2):
    """Return directed upstream evidence dict visible from task['peers'].

    STRICTLY EXCLUDES any net containing task['target'] so zero target-net leakage occurs.
    """
    board, pcb, target = task["board"], task.get("pcb"), task["target"]
    usb_roles = set()
    bus_roles = set()
    paths = []

    # Direct peer roles (hop 0)
    for p in task.get("peers") or []:
        nm = p.get("name", "")
        ur = usb_role_of_name(nm)
        br = bus_roles_of_name(nm)
        if ur:
            usb_roles.update(ur)
        if br:
            bus_roles.update(br)
            paths.append({
                "hop": 0,
                "direction": infer_direction(nm),
                "role": sorted(br),
                "power_domain": infer_power_domain(nm),
                "confidence": "direct_peer",
                "pin_name": nm,
                "evidence_edges": [f"{p.get('ref','')}.{p.get('pin','')}"] if p.get("ref") else [nm],
            })

    # Walk transparent pass-through peers (hop 1..max_hops)
    frontier = []
    visited_endpoints = set()
    for e in task.get("origin") or []:
        ref, pin = e.rsplit(".", 1)
        if ref == target:
            continue
        frontier.append((ref, pin, 0, [e]))
        visited_endpoints.add((ref, pin))

    while frontier:
        ref, pin, depth, path = frontier.pop(0)
        if depth >= max_hops:
            continue
        sy = syms.get((board, pcb, ref), [])
        if len(sy) != 1:
            continue
        # Never traverse across isolation barriers or unknown multi-channel ICs
        if sy[0].get("lcscPart") in ISOLATED_IC_LCSC:
            continue
        opp = opposite_pin_of_passthrough(sy[0], pin)
        if not opp:
            continue
        if (ref, opp) in visited_endpoints:
            continue
        visited_endpoints.add((ref, opp))
        for orig in net_idx.get((board, pcb, ref, opp), ()):
            # CRITICAL ANTI-LEAKAGE: ignore ANY net that touches target!
            if any(ep.rsplit(".", 1)[0] == target for ep in orig):
                continue
            for ep in orig:
                r2, p2 = ep.rsplit(".", 1)
                if r2 == ref and p2 == opp:
                    continue
                if (r2, p2) in visited_endpoints:
                    continue
                sy2 = syms.get((board, pcb, r2), [])
                if len(sy2) != 1:
                    continue
                for pinfo in sy2[0].get("pins") or []:
                    if str(pinfo.get("number")) == str(p2):
                        pname = pinfo.get("name", "")
                        ur = usb_role_of_name(pname)
                        br = bus_roles_of_name(pname)
                        if ur:
                            usb_roles.update(ur)
                        if br:
                            bus_roles.update(br)
                            paths.append({
                                "hop": depth + 1,
                                "direction": infer_direction(pname),
                                "role": sorted(br),
                                "power_domain": infer_power_domain(pname),
                                "confidence": f"passthrough_{depth+1}hop",
                                "pin_name": pname,
                                "usb_roles": sorted(ur),
                                "evidence_edges": path + [f"{ref}.{opp}", ep],
                                "via": path + [f"{ref}.{opp}", ep],
                            })
                        break
                visited_endpoints.add((r2, p2))
                if opposite_pin_of_passthrough(sy2[0], p2):
                    frontier.append((r2, p2, depth + 1, path + [f"{ref}.{opp}", ep]))

    return {"usb_roles": usb_roles, "bus_roles": bus_roles, "paths": paths}
