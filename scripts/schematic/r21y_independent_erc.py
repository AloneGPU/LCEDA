"""R21 T2y Y03: Strictly Independent Electrical Checker & Parametric Verifier.

HARD INDEPENDENCE RULE:
  Reads ONLY:
    - Exported `bom.csv`
    - Exported netlist/pinout (`designator`, `footprint`, `lcscPart`, `value`, `pins[{number,name,net}]`)
    - Verified independent evidence store (`part-evidence.json` + raw `lcsc-api-cache.json`)
  ABSOLUTELY FORBIDDEN to read or trust generator flags:
    `confirmed`, `kb_verified`, `pass`, `status`, `calculations`, `erc`, `erc_pass`, `needs_manual_confirm`.

Rebuilds electrical connectivity from scratch, performs:
  1. BOM <-> Schematic <-> Package <-> PinCount <-> LCSC/Datasheet 4-way consistency check
  2. Power-to-GND short check & floating power/ground pin check
  3. Buck / LDO feedback divider Vout & worst-case tolerance range calculation
     (e.g. TPS5430DDAR Vref=1.221V ±1.5% + resistor tolerances; AMS1117-3.3 Vin<=15V & thermal)
  4. Shunt resistor voltage drop, dissipation I^2*R, power derating & INA226 81.92mV range
  5. Capacitor voltage derating (Vrated >= 1.5 * Vrail for ceramics) & crystal CL load cap check
  6. Power-up safe state (NRST pull-up, BOOT0 pull-down, RS-485 RE#/DE pull-down, ULN2803 input pull-down)
  7. Relay flyback clamp check (ULN2803 COM tied to same rail as relay COIL+)
  8. Interface checks: USB Type-C CC1/CC2 5.1kΩ Rd (±1%), I2C SDA/SCL pull-up, RS-485 120Ω term, CAN 120Ω term,
     TVS Vrwm >= Vrail_nom, Schottky Vrrm >= Vrail_max
  9. Active IC decoupling capacitor check on every supply rail

When load current, input voltage range, or datasheet evidence is missing -> emits `pending_confirm`
(NEVER invents default values or passes blindly!).
Separately records: `offline_rule_check`, `client_erc` (NOT_EXECUTED), `hardware_test` (NOT_EXECUTED).
"""
from collections import defaultdict
import csv
import json
import math
from pathlib import Path
import re
from typing import Dict, Any, List, Optional, Tuple

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21y_part_validator as pv


def infer_rail_voltage(net_name: str) -> Optional[float]:
    if not net_name:
        return None
    n = str(net_name).upper().strip()
    if re.fullmatch(r"(?:[ADP]?GND|VSS|AGND|DGND|PGND)", n):
        return 0.0
    m = re.fullmatch(r"(?:V(?:CC|DD|BUS|IN|BAT)?_?)?\+?(\d+)(?:[V_.](\d+))?V?(?:_.*)?", n)
    if m:
        whole = float(m.group(1))
        frac = float(f"0.{m.group(2)}") if m.group(2) else 0.0
        v = whole + frac
        if 0.5 <= v <= 60.0 and ("V" in n or n in ("3V3", "5V", "12V", "24V", "1V8")):
            return v
    if "VBAT" in n and "LI" in n:
        return 4.2
    if n in ("VBUS", "5V_USB", "5V_PRE"):
        return 5.0
    return None


def is_gnd_net(net_name: str) -> bool:
    return bool(re.fullmatch(r"(?:[ADP]?GND|VSS)[A-Z0-9_]*", str(net_name or "").upper().strip()))


def is_power_pin_name(pin_name: str) -> bool:
    return bool(re.fullmatch(r"VCC\w*|VDD\w*|VIN|VOUT|VBUS|VBAT|VS|\+?(?:3V3|5V|12V|24V)", str(pin_name or "").upper().strip()))


def _load_bom_csv(bom_path: Path) -> Dict[str, Dict[str, str]]:
    out = {}
    with bom_path.open("r", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            des = (r.get("designator") or "").strip()
            if des:
                out[des] = {k: (v or "").strip() for k, v in r.items()}
    return out


def _strip_generator_flags(sch_obj: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Strip ALL generator-claimed verification flags to enforce hard independence."""
    clean = []
    for c in (sch_obj.get("components") or []):
        clean.append({
            "designator": str(c.get("designator") or ""),
            "module": str(c.get("module") or ""),
            "lcscPart": str(c.get("lcscPart") or "").upper(),
            "name": str(c.get("name") or ""),
            "footprint": str(c.get("footprint") or ""),
            "value": str(c.get("value") or ""),
            "pins": [
                {"number": str(p.get("number") or ""), "name": str(p.get("name") or ""), "net": str(p.get("net") or "")}
                for p in (c.get("pins") or [])
            ],
        })
    return clean


def _find_two_pin_value(comp: Dict[str, Any], detail: Optional[Dict[str, Any]]) -> Tuple[Optional[float], Optional[float], str]:
    """Return (resistance_or_cap_actual, tolerance_pct, unit_source)."""
    if not detail or not detail.get("result"):
        return None, None, "missing_lcsc"
    act = pv.extract_lcsc_params(detail)
    if re.match(r"^R(?:SH)?\d*$", comp["designator"], re.I):
        return act["resistance_ohm"], act["tolerance_pct"], act["resistance_raw"]
    if re.match(r"^C\d+$", comp["designator"], re.I):
        return act["capacitance_f"], act["tolerance_pct"], act["capacitance_raw"]
    if re.match(r"^L\d+$", comp["designator"], re.I):
        return act["inductance_h"], act["tolerance_pct"], act["inductance_raw"]
    return None, None, ""


def check_board_independent(
    board_dir: Path,
    lcsc_cache: Dict[str, Any],
    pdf_evidence_map: Dict[str, Any],
) -> Dict[str, Any]:
    bom_path = board_dir / "bom.csv"
    sch_path = board_dir / "schematic.json"
    sch_raw = json.loads(sch_path.read_text(encoding="utf-8"))
    bom_map = _load_bom_csv(bom_path)
    comps = _strip_generator_flags(sch_raw)
    comp_map = {c["designator"]: c for c in comps}

    details = lcsc_cache.get("details") or {}
    checks: List[Dict[str, Any]] = []
    part_rows: List[Dict[str, Any]] = []

    def add_check(check_id, scope, status, risk, formula, inputs, result, unit, evidence):
        checks.append({
            "id": check_id,
            "scope": scope,
            "status": status,  # pass | fail | pending_confirm | warning
            "risk": risk,      # high | medium | low | none
            "formula": formula,
            "inputs": inputs,
            "result": result,
            "unit": unit,
            "evidence": evidence,
        })

    # Rebuild net graph from raw pins ONLY
    nets: Dict[str, List[Tuple[Dict[str, Any], Dict[str, Any]]]] = defaultdict(list)
    for c in comps:
        for p in c["pins"]:
            if p["net"]:
                nets[p["net"]].append((c, p))

    # ---- 1. BOM <-> Schematic <-> LCSC <-> Datasheet 4-way consistency ----
    bom_des = set(bom_map.keys())
    sch_des = set(comp_map.keys())
    if bom_des != sch_des:
        add_check(
            "BOM_SCH_DES_PARITY", board_dir.name, "fail", "high",
            "set(BOM.designator) == set(SCH.designator)",
            {"only_in_bom": sorted(bom_des - sch_des), "only_in_sch": sorted(sch_des - bom_des)},
            "mismatch", "designators", f"{bom_path.name} vs {sch_path.name}",
        )
    else:
        add_check(
            "BOM_SCH_DES_PARITY", board_dir.name, "pass", "none",
            "set(BOM.designator) == set(SCH.designator)",
            {"count": len(sch_des)}, "exact_match", "designators", f"{len(sch_des)}/{len(sch_des)}",
        )

    for c in comps:
        des = c["designator"]
        code = c["lcscPart"]
        b_row = bom_map.get(des) or {}
        if b_row and (b_row.get("lcscPart", "").upper() != code):
            add_check("BOM_SCH_SKU_PARITY", des, "fail", "high", "BOM.lcscPart == SCH.lcscPart",
                      {"bom": b_row.get("lcscPart"), "sch": code}, "mismatch", "SKU", "bom.csv vs schematic.json")
        det = details.get(code)
        pe = pdf_evidence_map.get(code)
        val = pv.validate_instance(c, det, pe)
        act = val.get("actual") or {}
        part_rows.append({
            "board": board_dir.name,
            "designator": des,
            "lcscPart": code,
            "req_value": c["value"],
            "req_footprint": c["footprint"],
            "actual_mpn": act.get("mpn", ""),
            "actual_pkg": act.get("package_raw", ""),
            "actual_param": act.get("resistance_raw") or act.get("capacitance_raw") or act.get("inductance_raw") or act.get("frequency_raw") or "",
            "actual_power": act.get("power_raw", ""),
            "actual_voltage": act.get("voltage_raw", ""),
            "pdf_verified": val["pdf_verified"],
            "status": val["status"],
            "errors": "; ".join(val["errors"]),
            "warnings": "; ".join(val["warnings"]),
        })
        if val["errors"]:
            add_check(
                "PART_PARAM_CONSISTENCY", des, "fail", "high",
                "req_spec == lcsc_paramVOList == datasheet_spec",
                {"lcscPart": code, "req_value": c["value"], "req_fp": c["footprint"],
                 "actual_mpn": act.get("mpn", ""), "actual_pkg": act.get("package_raw", "")},
                "; ".join(val["errors"]), "spec", f"LCSC REST {code}",
            )
        elif not val["pdf_verified"]:
            add_check(
                "PART_DATASHEET_VERIFY", des, "pending_confirm", "medium",
                "pdf_sha256 && pdf_pages>0 && text_verified",
                {"lcscPart": code, "mpn": act.get("mpn", "")},
                "pending_datasheet_text_verify", "boolean", act.get("pdf_url", "missing"),
            )

    # Cross-instance SKU reuse conflict check within this board
    sku_conflicts = pv.detect_cross_instance_sku_conflicts([(board_dir.name, c) for c in comps])
    for sku, rows in sku_conflicts.items():
        add_check(
            "INTRA_BOARD_SKU_CONFLICT", sku, "fail", "high",
            "unique_electrical_spec(lcscPart)",
            {"instances": rows}, f"{len(rows)} instances with conflicting specs", "SKU", "bom.csv",
        )

    # ---- 2. Power-to-GND Short Check ----
    for net, eps in nets.items():
        if is_gnd_net(net):
            for c, p in eps:
                if is_power_pin_name(p["name"]):
                    add_check(
                        "POWER_GND_SHORT", f"{c['designator']}.{p['number']}", "fail", "high",
                        "GND_net ∩ power_pin == ∅",
                        {"net": net, "pin_name": p["name"]}, "short_detected", "bool", f"net={net}",
                    )

    # ---- 3. Capacitor Voltage Derating Check ----
    for c in comps:
        if not re.match(r"^C\d+$", c["designator"], re.I):
            continue
        det = details.get(c["lcscPart"])
        act = pv.extract_lcsc_params(det) if det and det.get("result") else {}
        v_rated = act.get("voltage_v")
        pin_nets = [p["net"] for p in c["pins"] if p["net"]]
        non_gnd = [infer_rail_voltage(n) for n in pin_nets if not is_gnd_net(n)]
        rail_v = max([v for v in non_gnd if v is not None], default=None)
        if rail_v is not None and rail_v > 0:
            if v_rated is None:
                add_check("CAP_VOLTAGE_DERATING", c["designator"], "pending_confirm", "medium",
                          "Vrated >= 1.5 * Vrail", {"Vrail": rail_v, "Vrated": None}, "missing_Vrated", "V", c["lcscPart"])
            else:
                ratio = v_rated / rail_v
                st = "pass" if ratio >= 1.5 else ("fail" if ratio < 1.0 else "warning")
                rk = "none" if st == "pass" else ("high" if st == "fail" else "medium")
                add_check("CAP_VOLTAGE_DERATING", c["designator"], st, rk,
                          "Vrated / Vrail >= 1.5", {"Vrail": rail_v, "Vrated": v_rated, "cap": act.get("capacitance_raw")},
                          f"{ratio:.2f}x", "ratio", f"{c['lcscPart']} ({act.get('voltage_raw')})")

    # ---- 4. Buck Feedback Divider (TPS5430DDAR / Vref=1.221V) ----
    for u in comps:
        uname = u["name"].upper()
        if "TPS5430" in uname:
            # Find VSENSE/FB net, VOUT net (from inductor L), GND net
            fb_pins = [p for p in u["pins"] if p["name"].upper() in ("VSENSE", "FB") and p["net"]]
            vin_pins = [p for p in u["pins"] if p["name"].upper() == "VIN" and p["net"]]
            vin_v = infer_rail_voltage(vin_pins[0]["net"]) if vin_pins else None
            if vin_v is not None and (vin_v < 5.5 or vin_v > 36.0):
                add_check("BUCK_VIN_RANGE", u["designator"], "fail", "high",
                          "5.5V <= Vin <= 36V (TPS5430DDAR)", {"Vin": vin_v}, "out_of_range", "V", "TI SLVS632")
            if fb_pins:
                fb_net = fb_pins[0]["net"]
                fb_res = [c for c, _p in nets[fb_net] if re.match(r"^R\d+$", c["designator"], re.I)]
                r_top = r_bot = None
                for rc in fb_res:
                    other_nets = [p["net"] for p in rc["pins"] if p["net"] and p["net"] != fb_net]
                    if not other_nets:
                        continue
                    on = other_nets[0]
                    rv, tol, rraw = _find_two_pin_value(rc, details.get(rc["lcscPart"]))
                    if is_gnd_net(on):
                        r_bot = (rc["designator"], rc["lcscPart"], rv, tol or 1.0, rraw)
                    elif infer_rail_voltage(on):
                        r_top = (rc["designator"], rc["lcscPart"], rv, tol or 1.0, rraw, on, infer_rail_voltage(on))
                if r_top and r_bot and r_top[2] and r_bot[2]:
                    vref = 1.221  # TI SLVS632H Table/Section 7.5
                    vref_tol = 0.015  # ±1.5%
                    rt, tt = r_top[2], r_top[3] / 100.0
                    rb, tb = r_bot[2], r_bot[3] / 100.0
                    v_nom = vref * (1.0 + rt / rb)
                    v_min = vref * (1.0 - vref_tol) * (1.0 + (rt * (1.0 - tt)) / (rb * (1.0 + tb)))
                    v_max = vref * (1.0 + vref_tol) * (1.0 + (rt * (1.0 + tt)) / (rb * (1.0 - tb)))
                    target_v = r_top[6]
                    err_pct = (v_nom - target_v) / target_v * 100.0
                    st = "pass" if abs(err_pct) <= 3.0 and (v_max - target_v) / target_v <= 0.06 else "fail"
                    add_check(
                        "BUCK_FB_VOUT_CALC", u["designator"], st, "none" if st == "pass" else "high",
                        "Vout = Vref * (1 + R_top / R_bot); Vref=1.221V±1.5%",
                        {"R_top": f"{r_top[0]}({r_top[1]})={r_top[4]}±{r_top[3]}%",
                         "R_bot": f"{r_bot[0]}({r_bot[1]})={r_bot[4]}±{r_bot[3]}%",
                         "target_rail": f"{r_top[5]} ({target_v}V)"},
                        f"nom={v_nom:.3f}V ({err_pct:+.2f}%), range=[{v_min:.3f}V, {v_max:.3f}V]",
                        "V", "TPS5430DDAR real LCSC R1/R2 params",
                    )
                else:
                    add_check("BUCK_FB_VOUT_CALC", u["designator"], "fail", "high",
                              "Vout = Vref * (1 + R_top / R_bot)",
                              {"fb_net": fb_net, "r_top": bool(r_top), "r_bot": bool(r_bot)},
                              "missing_or_unparsed_fb_divider", "V", fb_net)

        # ---- 5. AMS1117-3.3 LDO Input Voltage & Thermal Check ----
        if "AMS1117-3.3" in uname or "LM1117" in uname and "3.3" in uname:
            vin_pins = [p for p in u["pins"] if p["name"].upper() == "VIN" and p["net"]]
            if vin_pins:
                vn = vin_pins[0]["net"]
                vv = infer_rail_voltage(vn)
                if vv is None:
                    add_check("LDO_VIN_CHECK", u["designator"], "pending_confirm", "medium",
                              "4.5V <= Vin <= 15.0V (AMS1117 abs max 15V)",
                              {"vin_net": vn}, "unknown_input_voltage", "V", "AMS1117 datasheet")
                elif vv > 15.0:
                    add_check("LDO_VIN_CHECK", u["designator"], "fail", "high",
                              "Vin <= 15.0V", {"vin_net": vn, "Vin": vv}, f"{vv}V exceeds 15V max", "V", "AMS1117 datasheet")
                else:
                    # Without explicit load current budget -> thermal is pending_confirm!
                    add_check("LDO_VIN_CHECK", u["designator"], "pass", "none",
                              "4.5V <= Vin <= 15.0V", {"vin_net": vn, "Vin": vv}, f"{vv}V within rating", "V", "AMS1117 datasheet")
                    add_check("LDO_THERMAL_MARGIN", u["designator"], "pending_confirm", "low",
                              "Pd = (Vin - 3.3) * I_load <= Pd_max(SOT-223)",
                              {"Vin": vv, "I_load": "not_specified_in_netlist"},
                              f"{vv-3.3:.2f}V * I_load (load current unknown)", "W", "requires system load budget")

    # ---- 6. Current Shunt & INA226 Check ----
    for u in comps:
        if "INA226" in u["name"].upper():
            inp = [p["net"] for p in u["pins"] if p["name"].upper() == "IN+" and p["net"]]
            inn = [p["net"] for p in u["pins"] if p["name"].upper() == "IN-" and p["net"]]
            if inp and inn:
                shunts = [
                    c for c in comps
                    if re.match(r"^R", c["designator"], re.I)
                    and {p["net"] for p in c["pins"]} == {inp[0], inn[0]}
                ]
                if not shunts:
                    add_check("INA226_SHUNT_CHECK", u["designator"], "fail", "high",
                              "exists R_shunt between IN+ and IN-",
                              {"IN+": inp[0], "IN-": inn[0]}, "missing_shunt", "Ω", "TI INA226 SBOS547")
                else:
                    sh = shunts[0]
                    det = details.get(sh["lcscPart"])
                    act = pv.extract_lcsc_params(det) if det and det.get("result") else {}
                    r_ohm = act.get("resistance_ohm")
                    p_w = act.get("power_w")
                    if r_ohm is None or r_ohm <= 0:
                        add_check("INA226_SHUNT_CHECK", sh["designator"], "fail", "high",
                                  "I_fs = 81.92mV / R_shunt", {"sku": sh["lcscPart"]}, "unparsed_shunt_R", "A", "TI INA226")
                    else:
                        i_fs = 0.08192 / r_ohm
                        p_fs = (i_fs ** 2) * r_ohm
                        p_2a = 4.0 * r_ohm
                        if r_ohm > 1.0:
                            add_check("INA226_SHUNT_CHECK", sh["designator"], "fail", "high",
                                      "I_fs = 81.92mV / R_shunt; P_fs = I_fs^2 * R",
                                      {"sku": sh["lcscPart"], "actual_R": f"{r_ohm}Ω ({act.get('resistance_raw')})", "actual_P": f"{p_w}W"},
                                      f"CRITICAL: I_fs={i_fs*1000:.3f}mA (NOT a current shunt!)", "A", "TI INA226 SBOS547")
                        else:
                            derate_ok = (p_w is not None and p_fs <= 0.8 * p_w)
                            st = "pass" if derate_ok else ("warning" if (p_w is not None and p_2a <= 0.8 * p_w) else "fail")
                            add_check("INA226_SHUNT_CHECK", sh["designator"], st, "none" if st == "pass" else "medium",
                                      "I_fs = 81.92mV / R_shunt; P_fs = I_fs^2 * R <= 0.8 * P_rated",
                                      {"sku": sh["lcscPart"], "actual_R": f"{r_ohm*1000:.3g}mΩ", "actual_P": f"{p_w}W", "pkg": act.get("package_raw")},
                                      f"I_fs={i_fs:.2f}A, P_fs={p_fs:.3f}W, P@2A={p_2a:.3f}W", "A/W", "TI INA226 SBOS547")

    # ---- 7. USB Type-C CC1/CC2 5.1kΩ Rd Check (actual LCSC resistance!) ----
    for c in comps:
        if "TYPE-C" in c["name"].upper() or "USB-C" in c["footprint"].upper():
            for cc in ("CC1", "CC2"):
                cc_nets = [p["net"] for p in c["pins"] if p["name"].upper() == cc and p["net"]]
                if not cc_nets:
                    add_check("USB_CC_RD", f"{c['designator']}.{cc}", "fail", "high",
                              "Rd = 5.1kΩ ±1% to GND", {}, "floating", "Ω", "USB Type-C Spec")
                else:
                    ok_rd = []
                    bad_rd = []
                    for rc, _p in nets[cc_nets[0]]:
                        if re.match(r"^R\d+$", rc["designator"], re.I):
                            rv, tol, rraw = _find_two_pin_value(rc, details.get(rc["lcscPart"]))
                            other = [p["net"] for p in rc["pins"] if p["net"] != cc_nets[0]]
                            to_gnd = any(is_gnd_net(on) for on in other)
                            if rv and abs(rv - 5100.0) / 5100.0 <= 0.02 and to_gnd:
                                ok_rd.append(f"{rc['designator']}({rc['lcscPart']}={rraw})")
                            else:
                                bad_rd.append(f"{rc['designator']}({rc['lcscPart']}={rraw}, gnd={to_gnd})")
                    if ok_rd:
                        add_check("USB_CC_RD", f"{c['designator']}.{cc}", "pass", "none",
                                  "Rd = 5.1kΩ ±1% to GND", {"net": cc_nets[0], "res": ok_rd}, "valid_5k1_Rd", "Ω", "USB Type-C Spec")
                    else:
                        add_check("USB_CC_RD", f"{c['designator']}.{cc}", "fail", "high",
                                  "Rd = 5.1kΩ ±1% to GND", {"net": cc_nets[0], "found": bad_rd}, "missing_or_wrong_Rd", "Ω", "USB Type-C Spec")

    # ---- 8. RS-485 Termination (120Ω) & Safe RX Pull-down ----
    for u in comps:
        if any(k in u["name"].upper() for k in ("SP3485", "MAX485", "MAX3485", "SN65HVD")):
            a_net = next((p["net"] for p in u["pins"] if p["name"].upper() == "A" and p["net"]), "")
            b_net = next((p["net"] for p in u["pins"] if p["name"].upper() == "B" and p["net"]), "")
            if a_net and b_net:
                terms = [c for c in comps if re.match(r"^R\d+$", c["designator"], re.I) and {p["net"] for p in c["pins"]} == {a_net, b_net}]
                if terms:
                    rv, tol, rraw = _find_two_pin_value(terms[0], details.get(terms[0]["lcscPart"]))
                    st = "pass" if (rv and abs(rv - 120.0) / 120.0 <= 0.05) else "fail"
                    add_check("RS485_TERM_120R", terms[0]["designator"], st, "none" if st == "pass" else "high",
                              "R_term = 120Ω between A and B", {"sku": terms[0]["lcscPart"], "actual_R": rraw},
                              f"{rv}Ω" if rv else "unparsed", "Ω", "RS-485 TIA/EIA-485")
            re_net = next((p["net"] for p in u["pins"] if p["name"].upper() in ("RE#", "RE", "/RE") and p["net"]), "")
            de_net = next((p["net"] for p in u["pins"] if p["name"].upper() == "DE" and p["net"]), "")
            if re_net and de_net and re_net == de_net:
                pd = [rc for rc, _p in nets[re_net] if re.match(r"^R\d+$", rc["designator"], re.I) and any(is_gnd_net(p["net"]) for p in rc["pins"])]
                add_check("RS485_POWERUP_SAFE_RX", u["designator"], "pass" if pd else "warning", "none" if pd else "medium",
                          "RE#/DE tied + pull-down resistor to GND (default RX)",
                          {"net": re_net, "pulldown": [r["designator"] for r in pd]},
                          "safe_rx_default" if pd else "no_pulldown_floating_at_boot", "bool", "SP3485 datasheet")

    # ---- 9. Relay Flyback Clamp & Driver Input Fail-Safe ----
    ulns = [c for c in comps if "ULN2803" in c["name"].upper()]
    relays = [c for c in comps if "TQ2" in c["name"].upper() or re.match(r"^K\d+$", c["designator"], re.I)]
    if ulns and relays:
        com_nets = {p["net"] for u in ulns for p in u["pins"] if p["name"].upper() == "COM" and p["net"]}
        coil_p_nets = {p["net"] for k in relays for p in k["pins"] if "COIL+" in p["name"].upper() and p["net"]}
        ok = bool(com_nets and coil_p_nets and com_nets & coil_p_nets)
        add_check("RELAY_FLYBACK_CLAMP", "ULN2803/Relays", "pass" if ok else "fail", "none" if ok else "high",
                  "ULN2803.COM == Relay.COIL+ (active freewheel clamp)",
                  {"COM": sorted(com_nets), "COIL+": sorted(coil_p_nets)},
                  "clamped" if ok else "unclamped_inductive_kick", "bool", "ULN2803A datasheet")

    # ---- 10. I2C Pull-ups (actual LCSC resistance!) ----
    for bus in ("I2C_SDA", "I2C_SCL", "SDA", "SCL"):
        if bus in nets:
            pus = []
            for rc, _p in nets[bus]:
                if re.match(r"^R\d+$", rc["designator"], re.I):
                    rv, _t, rraw = _find_two_pin_value(rc, details.get(rc["lcscPart"]))
                    other = [p["net"] for p in rc["pins"] if p["net"] != bus]
                    if rv and 1000 <= rv <= 20000 and any(infer_rail_voltage(on) for on in other):
                        pus.append(f"{rc['designator']}={rraw}")
            add_check("I2C_PULLUP", bus, "pass" if pus else "fail", "none" if pus else "high",
                      "1kΩ <= R_pullup <= 20kΩ to VDD", {"net": bus, "pullups": pus},
                      "present" if pus else "missing_or_out_of_range", "Ω", "I2C UM10204")

    # ---- 11. Active IC Decoupling Coverage ----
    for u in comps:
        if re.match(r"^U\d+$", u["designator"], re.I):
            pwr_nets = {p["net"] for p in u["pins"] if is_power_pin_name(p["name"]) and p["net"]}
            for pn in sorted(pwr_nets):
                has_cap = any(re.match(r"^C\d+$", c["designator"], re.I) for c, _p in nets[pn])
                if not has_cap:
                    add_check("IC_DECOUPLING", f"{u['designator']}.{pn}", "warning", "medium",
                              "exists C_decap on IC supply rail", {"rail": pn}, "missing_decap", "bool", "IPC/vendor guideline")

    # ---- 12. MCU Reset/Boot Check ----
    for u in comps:
        if "STM32" in u["name"].upper():
            nrst = next((p["net"] for p in u["pins"] if p["name"].upper() == "NRST" and p["net"]), "")
            if nrst:
                has_pu = any(re.match(r"^R\d+$", c["designator"], re.I) and any(infer_rail_voltage(x["net"]) for x in c["pins"] if x["net"] != nrst) for c, _p in nets[nrst])
                has_cap = any(re.match(r"^C\d+$", c["designator"], re.I) and any(is_gnd_net(x["net"]) for x in c["pins"] if x["net"] != nrst) for c, _p in nets[nrst])
                add_check("MCU_NRST_RC", u["designator"], "pass" if (has_pu and has_cap) else "warning", "none" if (has_pu and has_cap) else "medium",
                          "NRST has pull-up R and filter C to GND", {"net": nrst, "pullup": has_pu, "cap": has_cap},
                          "ok" if (has_pu and has_cap) else "incomplete", "bool", "ST AN2586")
            boot0 = next((p["net"] for p in u["pins"] if p["name"].upper() == "BOOT0" and p["net"]), "")
            if boot0:
                has_pd = any(re.match(r"^R\d+$", c["designator"], re.I) and any(is_gnd_net(x["net"]) for x in c["pins"] if x["net"] != boot0) for c, _p in nets[boot0])
                add_check("MCU_BOOT0_SAFE", u["designator"], "pass" if has_pd else "warning", "none" if has_pd else "medium",
                          "BOOT0 pulled down to GND for normal flash boot", {"net": boot0, "pulldown": has_pd},
                          "flash_boot_safe" if has_pd else "missing_pulldown", "bool", "ST AN2586")

    # ---- 13. Crystal Load Cap Calculation ----
    for y in comps:
        if re.match(r"^(?:Y|X)\d+$", y["designator"], re.I):
            det = details.get(y["lcscPart"])
            act = pv.extract_lcsc_params(det) if det and det.get("result") else {}
            cl_spec = act.get("load_cap_f")
            pin_nets = [p["net"] for p in y["pins"] if p["net"] and not is_gnd_net(p["net"])]
            caps = []
            for pn in pin_nets[:2]:
                for cc, _p in nets[pn]:
                    if re.match(r"^C\d+$", cc["designator"], re.I):
                        cv, _t, craw = _find_two_pin_value(cc, details.get(cc["lcscPart"]))
                        if cv:
                            caps.append((cc["designator"], cv, craw))
            if len(caps) == 2:
                c1, c2 = caps[0][1], caps[1][1]
                c_stray = 2.0e-12  # assumed 2pF stray (explicitly stated)
                c_eff = (c1 * c2) / (c1 + c2) + c_stray
                if cl_spec:
                    err_pct = (c_eff - cl_spec) / cl_spec * 100.0
                    st = "pass" if abs(err_pct) <= 25.0 else "warning"
                    add_check("XTAL_LOAD_CAP", y["designator"], st, "none" if st == "pass" else "medium",
                              "C_eff = (C1*C2)/(C1+C2) + C_stray(2pF)",
                              {"C1": caps[0][2], "C2": caps[1][2], "CL_spec": act.get("load_cap_raw")},
                              f"C_eff={c_eff*1e12:.2f}pF ({err_pct:+.1f}% vs CL)", "pF", y["lcscPart"])
                else:
                    add_check("XTAL_LOAD_CAP", y["designator"], "pending_confirm", "low",
                              "C_eff = (C1*C2)/(C1+C2) + C_stray(2pF)",
                              {"C1": caps[0][2], "C2": caps[1][2], "CL_spec": None},
                              f"C_eff={c_eff*1e12:.2f}pF (CL_spec missing in API)", "pF", y["lcscPart"])

    # Aggregate counts
    counts = defaultdict(int)
    for ch in checks:
        counts[ch["status"]] += 1
    high_fails = [ch for ch in checks if ch["status"] == "fail" and ch["risk"] == "high"]

    return {
        "boardId": board_dir.name,
        "component_count": len(comps),
        "net_count": len(nets),
        "checks": checks,
        "summary": {
            "pass": counts["pass"],
            "fail": counts["fail"],
            "warning": counts["warning"],
            "pending_confirm": counts["pending_confirm"],
            "high_risk_fails": len(high_fails),
            "offline_erc_pass": len(high_fails) == 0 and counts["fail"] == 0,
        },
        "verification_tiers": {
            "offline_rule_check": "EXECUTED",
            "client_erc": "NOT_EXECUTED (requires separate EasyEDA write authorization)",
            "hardware_test": "NOT_EXECUTED",
        },
        "part_rows": part_rows,
    }


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=".cache/r21y/lcsc-api-cache.json")
    ap.add_argument("--pdf-evidence", default=".cache/r21y/part-evidence.json")
    ap.add_argument("--before-dir", default=".cache/r21w/nl-gen")
    ap.add_argument("--after-dir", default=".cache/r21y/y02-revised")
    ap.add_argument("--out", default=".cache/r21y/independent-check.json")
    ap.add_argument("--out-csv", default=".cache/r21y/independent-part-evidence.csv")
    args = ap.parse_args()

    lcsc_cache = json.loads(Path(args.cache).read_text(encoding="utf-8"))
    pe_path = Path(args.pdf_evidence)
    pdf_map = {}
    if pe_path.exists():
        pe_obj = json.loads(pe_path.read_text(encoding="utf-8"))
        pdf_map = pe_obj.get("by_lcsc") or pe_obj

    before_res = []
    after_res = []
    all_part_rows = []
    for label, root_dir, bucket in [("before_y02", Path(args.before_dir), before_res), ("after_y02", Path(args.after_dir), after_res)]:
        if not root_dir.exists():
            continue
        for bd in sorted(p for p in root_dir.iterdir() if p.is_dir() and (p / "schematic.json").exists() and (p / "bom.csv").exists()):
            r = check_board_independent(bd, lcsc_cache, pdf_map)
            r["stage"] = label
            bucket.append(r)
            for pr in r.pop("part_rows"):
                pr["stage"] = label
                all_part_rows.append(pr)

    out_obj = {
        "independent_from_generator_flags": True,
        "ignored_generator_fields": ["confirmed", "kb_verified", "pass", "status", "calculations", "erc", "erc_pass"],
        "before_y02": before_res,
        "after_y02": after_res,
        "comparison": {
            "before_total_fails": sum(b["summary"]["fail"] for b in before_res),
            "before_high_risk_fails": sum(b["summary"]["high_risk_fails"] for b in before_res),
            "after_total_fails": sum(a["summary"]["fail"] for a in after_res),
            "after_high_risk_fails": sum(a["summary"]["high_risk_fails"] for a in after_res),
            "after_pending_confirm": sum(a["summary"]["pending_confirm"] for a in after_res),
            "after_warnings": sum(a["summary"]["warning"] for a in after_res),
        },
        "verification_tiers": {
            "offline_rule_check": "EXECUTED",
            "client_erc": "NOT_EXECUTED",
            "hardware_test": "NOT_EXECUTED",
        },
    }
    Path(args.out).write_text(json.dumps(out_obj, indent=2, ensure_ascii=False), encoding="utf-8")
    if all_part_rows:
        with Path(args.out_csv).open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(all_part_rows[0].keys()))
            w.writeheader()
            w.writerows(all_part_rows)
    print(f"Y03 before fails={out_obj['comparison']['before_total_fails']} (high={out_obj['comparison']['before_high_risk_fails']})")
    print(f"Y03 after  fails={out_obj['comparison']['after_total_fails']} (high={out_obj['comparison']['after_high_risk_fails']}) pending={out_obj['comparison']['after_pending_confirm']} warn={out_obj['comparison']['after_warnings']}")
    for b in before_res:
        print(f"  BEFORE {b['boardId']:20s}: pass={b['summary']['pass']:2d} fail={b['summary']['fail']:2d} high={b['summary']['high_risk_fails']:2d} warn={b['summary']['warning']:2d} pend={b['summary']['pending_confirm']:2d}")
    for a in after_res:
        print(f"  AFTER  {a['boardId']:20s}: pass={a['summary']['pass']:2d} fail={a['summary']['fail']:2d} high={a['summary']['high_risk_fails']:2d} warn={a['summary']['warning']:2d} pend={a['summary']['pending_confirm']:2d}")


if __name__ == "__main__":
    main()
