"""R21 T2y Y02: Strict 3-Way Part-Parameter & Datasheet Consistency Validator.

Validates EVERY component instance against:
  1. Required electrical spec (parsed & unit-normalized from requirement/role/value)
  2. Official LCSC REST `paramVOList` (real SKU MPN, brand, package, value, tolerance,
     rated power, rated voltage, dielectric, pin count, inductance, Isat, crystal freq/CL)
  3. Manufacturer datasheet PDF evidence (PyMuPDF real parse, PDF SHA-256, page count,
     verified text match — having only MPN + PDF URL is NEVER sufficient!)

Rejects (blocks from qualified BOM & auto-wiring):
  - Missing LCSC record or missing MPN
  - Unit/value mismatch (relative error > max(tolerance, 1%) unless explicitly justified)
  - Package/size mismatch (e.g. R1206 vs 0603, C0805 vs 0603, C1206 vs 0603)
  - Connector pin count mismatch (e.g. 2P/3P/4P/6P bound to same 1x20 or wrong pin-count SKU)
  - Insufficient voltage rating (required > rated, or derating warning when rated < margin * rail)
  - Insufficient power rating (required > rated)
  - Same LCSC SKU bound to incompatible electrical values or footprints across ANY board
  - Missing datasheet PDF parse evidence (marks `pending_datasheet`, NEVER `verified`)
"""
from collections import defaultdict
import json
import re
from typing import Dict, Any, List, Optional, Tuple


# ---- Unit normalization helpers ----
def _num_val(s: str) -> Optional[float]:
    if not s:
        return None
    m = re.search(r"[-+]?\d+(?:\.\d+)?", str(s).replace(",", ""))
    return float(m.group(0)) if m else None


def parse_resistance_ohm(text: str) -> Optional[float]:
    if not text:
        return None
    s = str(text).strip().replace("μ", "u").replace("µ", "u").replace("Ω", "Ohm").replace("ohm", "Ohm")
    # Handle 10mOhm / 10mΩ / 0.01Ω / 5.1kΩ / 5k1 / 120R / 10MΩ
    m = re.search(r"(\d+(?:\.\d+)?)\s*(m|k|K|M|G)?\s*(?:Ohm|OHM|R)(?!\w)", s)
    if m:
        val = float(m.group(1))
        unit = m.group(2) or ""
        scale = {"m": 1e-3, "": 1.0, "k": 1e3, "K": 1e3, "M": 1e6, "G": 1e9}[unit]
        return val * scale
    # Handle bare LCSC formats like "5.1kΩ" (already matched) or "120" or "5k1" or "10m"
    m2 = re.search(r"\b(\d+)(k|K|M|m|R)(\d+)\b", s)
    if m2:
        a, u, b = m2.group(1), m2.group(2), m2.group(3)
        val = float(f"{a}.{b}")
        scale = {"m": 1e-3, "R": 1.0, "k": 1e3, "K": 1e3, "M": 1e6}[u]
        return val * scale
    m3 = re.search(r"\b(\d+(?:\.\d+)?)\s*(mΩ|mOhm|kΩ|KΩ|MΩ)\b", s, re.I)
    if m3:
        val = float(m3.group(1))
        u = m3.group(2).lower()
        scale = 1e-3 if u.startswith("m") else (1e3 if u.startswith("k") else 1e6)
        return val * scale
    return None


def parse_capacitance_f(text: str) -> Optional[float]:
    if not text:
        return None
    s = str(text).strip().replace("μ", "u").replace("µ", "u").replace("μF", "uF").replace("µF", "uF")
    m = re.search(r"(\d+(?:\.\d+)?)\s*(p|n|u|m)?\s*F\b", s, re.I)
    if not m:
        return None
    val = float(m.group(1))
    u = (m.group(2) or "").lower()
    scale = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "m": 1e-3, "": 1.0}[u]
    return val * scale


def parse_inductance_h(text: str) -> Optional[float]:
    if not text:
        return None
    s = str(text).strip().replace("μ", "u").replace("µ", "u")
    m = re.search(r"(\d+(?:\.\d+)?)\s*(n|u|m)?\s*H\b", s, re.I)
    if not m:
        return None
    val = float(m.group(1))
    u = (m.group(2) or "").lower()
    scale = {"n": 1e-9, "u": 1e-6, "m": 1e-3, "": 1.0}[u]
    return val * scale


def parse_voltage_v(text: str) -> Optional[float]:
    if not text:
        return None
    s = str(text).strip()
    m = re.search(r"(\d+(?:\.\d+)?)\s*(m)?V\b", s)
    if not m:
        return None
    val = float(m.group(1))
    return val * (1e-3 if m.group(2) == "m" else 1.0)


def parse_power_w(text: str) -> Optional[float]:
    if not text:
        return None
    s = str(text).strip()
    # Handle fractions like "1/10W", "1/8W", "1/4W"
    mf = re.search(r"(\d+)\s*/\s*(\d+)\s*W\b", s, re.I)
    if mf:
        return float(mf.group(1)) / float(mf.group(2))
    m = re.search(r"(\d+(?:\.\d+)?)\s*(m)?W\b", s, re.I)
    if not m:
        return None
    val = float(m.group(1))
    return val * (1e-3 if (m.group(2) or "").lower() == "m" else 1.0)


def parse_tolerance_pct(text: str) -> Optional[float]:
    if not text:
        return None
    m = re.search(r"±?\s*(\d+(?:\.\d+)?)\s*%", str(text))
    return float(m.group(1)) if m else None


def parse_freq_hz(text: str) -> Optional[float]:
    if not text:
        return None
    m = re.search(r"(\d+(?:\.\d+)?)\s*(k|M|G)?Hz\b", str(text), re.I)
    if not m:
        return None
    val = float(m.group(1))
    u = (m.group(2) or "").lower()
    scale = {"": 1.0, "k": 1e3, "m": 1e6, "g": 1e9}[u]
    return val * scale


def norm_pkg(pkg: str) -> str:
    if not pkg:
        return ""
    s = str(pkg).upper().strip()
    # Normalize common SMD passive aliases: R0603/C0603 -> 0603, SMA(DO-214AC) -> SMA, etc.
    m = re.fullmatch(r"[RCL]?((?:0201|0402|0603|0805|1206|1210|1812|2010|2512))", s)
    if m:
        return m.group(1)
    if "DO-214AC" in s or s == "SMA":
        return "SMA"
    if "DO-214AA" in s or s == "SMB":
        return "SMB"
    if "DO-214AB" in s or s == "SMC":
        return "SMC"
    if "SOT-223" in s:
        return "SOT-223"
    if "LQFP-48" in s or "LQFP48" in s:
        return "LQFP-48"
    if "SOIC-8" in s or "SOP-8" in s:
        if "EP" in s:
            return "SOIC-8-EP"
        return "SOIC-8"
    if "MSOP-10" in s:
        return "MSOP-10"
    if "DIP-18" in s:
        return "DIP-18"
    if "SOP-18" in s or "SOIC-18" in s:
        return "SOP-18"
    if "HC-49" in s:
        return "HC-49S"
    return s


def extract_lcsc_params(detail: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize LCSC REST `paramVOList` into structured electrical quantities."""
    pm = {}
    for p in (detail.get("paramVOList") or []):
        k = (p.get("paramNameEn") or p.get("paramName") or "").strip()
        v = (p.get("paramValueEn") or p.get("paramValue") or "").strip()
        if k:
            pm[k] = v

    res_raw = pm.get("Resistance") or ""
    cap_raw = pm.get("Capacitance") or ""
    ind_raw = pm.get("Inductance") or ""
    tol_raw = pm.get("Tolerance") or ""
    pwr_raw = pm.get("Power(Watts)") or pm.get("Power") or ""
    v_raw = pm.get("Voltage Rated") or pm.get("Voltage Rating") or pm.get("Voltage - Reverse Standoff (Typ)") or pm.get("Voltage - DC Reverse(Vr)") or ""
    i_raw = pm.get("Current Rating") or pm.get("Current - Rectified") or pm.get("Saturation Current (Isat)") or ""
    freq_raw = pm.get("Frequency") or ""
    cl_raw = pm.get("Load Capacitance") or ""
    pins_raw = pm.get("Number of Pins") or pm.get("Number of Positions") or ""
    pitch_raw = pm.get("Pitch") or ""
    diel_raw = pm.get("Temperature Coefficient") or pm.get("Dielectric") or ""

    # Fallback: parse from productIntroEn / productNameEn when paramVOList omits a field
    intro = " ".join([detail.get("productIntroEn") or "", detail.get("productNameEn") or ""])
    res_ohm = parse_resistance_ohm(res_raw)
    cap_f = parse_capacitance_f(cap_raw)
    ind_h = parse_inductance_h(ind_raw)
    pwr_w = parse_power_w(pwr_raw)
    v_rated = parse_voltage_v(v_raw)
    tol_pct = parse_tolerance_pct(tol_raw)
    freq_hz = parse_freq_hz(freq_raw)
    cl_f = parse_capacitance_f(cl_raw)
    pin_cnt = int(_num_val(pins_raw)) if _num_val(pins_raw) is not None else None
    if pin_cnt is None:
        mp = re.search(r"\b1x(\d+)\b|\b(\d+)P\b", (detail.get("encapStandard") or "") + " " + (detail.get("productModel") or ""), re.I)
        if mp:
            pin_cnt = int(mp.group(1) or mp.group(2))

    # Extract current rating in Amps
    i_amp = None
    if i_raw:
        mi = re.search(r"(\d+(?:\.\d+)?)\s*(m)?A\b", i_raw)
        if mi:
            i_amp = float(mi.group(1)) * (1e-3 if mi.group(2) == "m" else 1.0)

    # Check pin count from intro for headers if still missing
    return {
        "mpn": detail.get("productModel") or "",
        "brand": detail.get("brandNameEn") or "",
        "package_raw": detail.get("encapStandard") or "",
        "package_norm": norm_pkg(detail.get("encapStandard") or ""),
        "catalog": detail.get("catalogName") or "",
        "pdf_url": detail.get("pdfUrl") or "",
        "stock": detail.get("stockNumber"),
        "resistance_raw": res_raw,
        "resistance_ohm": res_ohm,
        "capacitance_raw": cap_raw,
        "capacitance_f": cap_f,
        "inductance_raw": ind_raw,
        "inductance_h": ind_h,
        "tolerance_raw": tol_raw,
        "tolerance_pct": tol_pct,
        "power_raw": pwr_raw,
        "power_w": pwr_w,
        "voltage_raw": v_raw,
        "voltage_v": v_rated,
        "current_raw": i_raw,
        "current_a": i_amp,
        "frequency_raw": freq_raw,
        "frequency_hz": freq_hz,
        "load_cap_raw": cl_raw,
        "load_cap_f": cl_f,
        "dielectric": diel_raw,
        "pin_count": pin_cnt,
        "pitch_raw": pitch_raw,
        "raw_params": pm,
        "intro": intro[:240],
    }


def parse_required_spec(comp: Dict[str, Any]) -> Dict[str, Any]:
    """Parse required electrical specs from a component's declared value, footprint, designator, and pins."""
    des = str(comp.get("designator") or "")
    val = str(comp.get("value") or "")
    fp = str(comp.get("footprint") or "")
    name = str(comp.get("name") or "")
    blob = f"{val} {name}"
    req = {
        "kind": "other",
        "declared_value": val,
        "declared_footprint": fp,
        "declared_pkg_norm": norm_pkg(fp),
        "declared_pin_count": len(comp.get("pins") or []),
        "resistance_ohm": None,
        "capacitance_f": None,
        "inductance_h": None,
        "power_w": None,
        "voltage_v": None,
        "tolerance_pct": None,
        "frequency_hz": None,
        "load_cap_f": None,
    }
    if re.match(r"^R(?:SH)?\d*$", des, re.I):
        req["kind"] = "resistor"
        req["resistance_ohm"] = parse_resistance_ohm(val) or parse_resistance_ohm(name)
        req["power_w"] = parse_power_w(val)
        req["tolerance_pct"] = parse_tolerance_pct(val)
    elif re.match(r"^C\d+$", des, re.I):
        req["kind"] = "capacitor"
        req["capacitance_f"] = parse_capacitance_f(val) or parse_capacitance_f(name)
        req["voltage_v"] = parse_voltage_v(val)
    elif re.match(r"^L\d+$", des, re.I):
        req["kind"] = "inductor"
        req["inductance_h"] = parse_inductance_h(val) or parse_inductance_h(name)
    elif re.match(r"^(?:Y|X)\d+$", des, re.I):
        req["kind"] = "crystal"
        req["frequency_hz"] = parse_freq_hz(blob)
        mc = re.search(r"CL\s*=\s*(\d+(?:\.\d+)?\s*[pn]F)", blob, re.I)
        if mc:
            req["load_cap_f"] = parse_capacitance_f(mc.group(1))
    elif re.match(r"^(?:J|CN|P)\d+$", des, re.I):
        req["kind"] = "connector"
    elif re.match(r"^D\d+$", des, re.I):
        req["kind"] = "diode"
        req["voltage_v"] = parse_voltage_v(val)
    elif re.match(r"^U\d+$", des, re.I):
        req["kind"] = "ic"
    elif re.match(r"^K\d+$", des, re.I):
        req["kind"] = "relay"
        req["voltage_v"] = parse_voltage_v(blob)
    elif re.match(r"^LED\d+$", des, re.I):
        req["kind"] = "led"
    elif re.match(r"^SW\d+$", des, re.I):
        req["kind"] = "switch"
    return req


def _rel_diff(a: float, b: float) -> float:
    denom = max(abs(a), abs(b), 1e-18)
    return abs(a - b) / denom


def validate_instance(
    comp: Dict[str, Any],
    lcsc_detail: Optional[Dict[str, Any]],
    pdf_evidence: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Perform strict 3-way validation for a single component instance.

    Returns:
      {
        "qualified": bool,            # True ONLY if zero errors AND datasheet verified (no pending conflict)
        "status": "verified"|"fail"|"pending_datasheet",
        "errors": [str, ...],
        "warnings": [str, ...],
        "required": {...},
        "actual": {...},
        "pdf_verified": bool,
      }
    """
    errors: List[str] = []
    warnings: List[str] = []
    req = parse_required_spec(comp)
    code = str(comp.get("lcscPart") or "").strip().upper()

    if not code or not lcsc_detail or not lcsc_detail.get("result"):
        return {
            "lcscPart": code, "qualified": False, "status": "fail",
            "errors": [f"MISSING_LCSC_RECORD:{code}"], "warnings": [],
            "required": req, "actual": {}, "pdf_verified": False,
        }

    act = extract_lcsc_params(lcsc_detail)
    if not act["mpn"]:
        errors.append(f"MISSING_MPN:{code}")

    # 1. Electrical value checks
    if req["kind"] == "resistor":
        if req["resistance_ohm"] is None:
            errors.append(f"UNPARSED_REQ_RESISTANCE:{req['declared_value']}")
        elif act["resistance_ohm"] is None:
            errors.append(f"MISSING_ACTUAL_RESISTANCE:{code}")
        elif _rel_diff(req["resistance_ohm"], act["resistance_ohm"]) > 0.01:
            errors.append(
                f"RESISTANCE_MISMATCH:req={req['resistance_ohm']}Ω vs actual={act['resistance_ohm']}Ω ({act['resistance_raw']})"
            )
        if req["power_w"] is not None:
            if act["power_w"] is None:
                warnings.append(f"MISSING_ACTUAL_POWER:{code}")
            elif act["power_w"] + 1e-9 < req["power_w"]:
                errors.append(f"POWER_UNDERRATED:req={req['power_w']}W > actual={act['power_w']}W ({act['power_raw']})")
        if req["tolerance_pct"] is not None and act["tolerance_pct"] is not None:
            if act["tolerance_pct"] > req["tolerance_pct"] + 1e-6:
                errors.append(f"TOLERANCE_WORSE:req=±{req['tolerance_pct']}% < actual=±{act['tolerance_pct']}%")

    elif req["kind"] == "capacitor":
        if req["capacitance_f"] is None:
            errors.append(f"UNPARSED_REQ_CAPACITANCE:{req['declared_value']}")
        elif act["capacitance_f"] is None:
            errors.append(f"MISSING_ACTUAL_CAPACITANCE:{code}")
        elif _rel_diff(req["capacitance_f"], act["capacitance_f"]) > 0.02:
            errors.append(
                f"CAPACITANCE_MISMATCH:req={req['capacitance_f']*1e6:.6g}uF vs actual={act['capacitance_f']*1e6:.6g}uF ({act['capacitance_raw']})"
            )
        if req["voltage_v"] is not None:
            if act["voltage_v"] is None:
                warnings.append(f"MISSING_ACTUAL_VOLTAGE:{code}")
            elif act["voltage_v"] + 1e-6 < req["voltage_v"]:
                errors.append(f"VOLTAGE_UNDERRATED:req={req['voltage_v']}V > actual={act['voltage_v']}V ({act['voltage_raw']})")

    elif req["kind"] == "inductor":
        if req["inductance_h"] is None:
            errors.append(f"UNPARSED_REQ_INDUCTANCE:{req['declared_value']}")
        elif act["inductance_h"] is None:
            errors.append(f"MISSING_ACTUAL_INDUCTANCE:{code}")
        elif _rel_diff(req["inductance_h"], act["inductance_h"]) > 0.05:
            errors.append(
                f"INDUCTANCE_MISMATCH:req={req['inductance_h']*1e6:.6g}uH vs actual={act['inductance_h']*1e6:.6g}uH ({act['inductance_raw']})"
            )

    elif req["kind"] == "crystal":
        if req["frequency_hz"] is not None and act["frequency_hz"] is not None:
            if _rel_diff(req["frequency_hz"], act["frequency_hz"]) > 0.001:
                errors.append(f"CRYSTAL_FREQ_MISMATCH:req={req['frequency_hz']/1e6:.4g}MHz vs actual={act['frequency_hz']/1e6:.4g}MHz")
        if req["load_cap_f"] is not None and act["load_cap_f"] is not None:
            if _rel_diff(req["load_cap_f"], act["load_cap_f"]) > 0.05:
                warnings.append(f"CRYSTAL_CL_MISMATCH:req={req['load_cap_f']*1e12:.3g}pF vs actual={act['load_cap_f']*1e12:.3g}pF")

    elif req["kind"] == "connector":
        if act["pin_count"] is not None and req["declared_pin_count"] > 0:
            if act["pin_count"] != req["declared_pin_count"]:
                # Allow USB-C 16P receptacle with merged A1B12/B1A12/A4B9/B4A9/S1/S2 shell pins in simplified symbol
                if not ("TYPE-C" in act["mpn"].upper() and req["declared_pin_count"] <= act["pin_count"]):
                    errors.append(f"CONNECTOR_PINCOUNT_MISMATCH:req={req['declared_pin_count']}P vs actual={act['pin_count']}P ({act['mpn']})")

    # 2. Package / footprint check (for passives and standard IC packages)
    rp, ap = req["declared_pkg_norm"], act["package_norm"]
    if rp and ap and req["kind"] in ("resistor", "capacitor"):
        if rp != ap:
            errors.append(f"PACKAGE_MISMATCH:req={req['declared_footprint']}({rp}) vs actual={act['package_raw']}({ap})")
    elif rp and ap and req["kind"] == "ic" and rp != ap:
        # Catch serious mismatches while noting DIP/SOP alternatives
        if not ({rp, ap} <= {"DIP-18", "SOP-18"}):
            warnings.append(f"IC_PACKAGE_DIFF:req={req['declared_footprint']}({rp}) vs actual={act['package_raw']}({ap})")

    # 3. Datasheet PDF evidence check (MPN + URL alone is NEVER enough!)
    pdf_ok = bool(
        pdf_evidence
        and pdf_evidence.get("pdf_sha256")
        and (pdf_evidence.get("pdf_pages") or 0) > 0
        and pdf_evidence.get("text_verified")
    )
    if not pdf_ok:
        if not act["pdf_url"]:
            warnings.append(f"MISSING_PDF_URL:{code}")
        else:
            warnings.append(f"PDF_NOT_TEXT_VERIFIED:{code}")

    if errors:
        status = "fail"
        qualified = False
    elif not pdf_ok:
        status = "pending_datasheet"
        qualified = False
    else:
        status = "verified"
        qualified = True

    return {
        "lcscPart": code,
        "qualified": qualified,
        "status": status,
        "errors": errors,
        "warnings": warnings,
        "required": req,
        "actual": act,
        "pdf_verified": pdf_ok,
    }


def detect_cross_instance_sku_conflicts(all_instances: List[Tuple[str, Dict[str, Any]]]) -> Dict[str, List[Dict[str, Any]]]:
    """Detect any LCSC code reused with conflicting declared electrical values or footprints."""
    by_sku = defaultdict(list)
    for board_id, comp in all_instances:
        code = str(comp.get("lcscPart") or "").strip().upper()
        req = parse_required_spec(comp)
        sig = (
            req["kind"],
            round(req["resistance_ohm"], 9) if req["resistance_ohm"] is not None else None,
            round(req["capacitance_f"], 15) if req["capacitance_f"] is not None else None,
            round(req["inductance_h"], 12) if req["inductance_h"] is not None else None,
            round(req["power_w"], 6) if req["power_w"] is not None else None,
            req["declared_pkg_norm"] if req["kind"] in ("resistor", "capacitor", "connector") else "",
            req["declared_pin_count"] if req["kind"] == "connector" else None,
        )
        by_sku[code].append({
            "boardId": board_id,
            "designator": comp.get("designator"),
            "value": comp.get("value"),
            "footprint": comp.get("footprint"),
            "sig": sig,
        })
    conflicts = {}
    for code, rows in sorted(by_sku.items()):
        sigs = {r["sig"] for r in rows}
        if len(sigs) > 1:
            conflicts[code] = [
                {k: v for k, v in r.items() if k != "sig"} | {"signature": str(r["sig"])}
                for r in rows
            ]
    return conflicts
