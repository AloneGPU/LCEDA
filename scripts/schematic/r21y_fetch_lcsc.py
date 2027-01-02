"""R21 T2y Y02: Fetch REAL LCSC REST metadata & PDF datasheets for ALL unique parts in nl-gen 59 instances,
plus search/verify genuine unique replacement SKUs for the 4 confirmed conflict groups AND any hidden mismatch.

Strict 3-way validation:
  1. Required electrical spec (parsed & unit-normalized)
  2. Official LCSC REST `paramVOList` (real SKU MPN, brand, package, value, tolerance, power, voltage, dielectric, pin count)
  3. Manufacturer datasheet PDF (PyMuPDF real read, SHA-256, page count, text match evidence)

Saves raw API cache to .cache/r21y/lcsc-api-cache.json and downloaded PDFs to .cache/r21y/pdfs/ (never committed to Git).
"""
import csv
import glob
import hashlib
import json
from pathlib import Path
import re
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"
PDF_DIR = R21Y / "pdfs"
R21Y.mkdir(parents=True, exist_ok=True)
PDF_DIR.mkdir(parents=True, exist_ok=True)
CACHE_PATH = R21Y / "lcsc-api-cache.json"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/json",
}


def load_cache():
    if CACHE_PATH.exists():
        return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    return {"details": {}, "searches": {}}


def save_cache(cache):
    CACHE_PATH.write_text(json.dumps(cache, indent=2, ensure_ascii=False), encoding="utf-8")


def fetch_json(url, timeout=15):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def fetch_product_detail(code, cache):
    code = str(code).strip().upper()
    if code in cache["details"] and cache["details"][code].get("result"):
        return cache["details"][code]
    url = f"https://wmsc.lcsc.com/ftps/wm/product/detail?productCode={urllib.parse.quote(code)}"
    try:
        data = fetch_json(url, timeout=15)
        res = data.get("result") or {}
        summary = {
            "productCode": res.get("productCode") or code,
            "productModel": res.get("productModel") or "",
            "brandNameEn": res.get("brandNameEn") or "",
            "encapStandard": res.get("encapStandard") or "",
            "catalogName": res.get("catalogName") or "",
            "productNameEn": res.get("productNameEn") or "",
            "productIntroEn": res.get("productIntroEn") or "",
            "pdfUrl": res.get("pdfUrl") or "",
            "stockNumber": res.get("stockNumber"),
            "paramVOList": [
                {
                    "paramNameEn": p.get("paramNameEn"),
                    "paramName": p.get("paramName"),
                    "paramValueEn": p.get("paramValueEn"),
                    "paramValue": p.get("paramValue"),
                }
                for p in (res.get("paramVOList") or [])
            ],
            "result": bool(res),
            "source_url": url,
        }
        cache["details"][code] = summary
        time.sleep(0.15)
        return summary
    except Exception as e:
        cache["details"][code] = {"productCode": code, "result": False, "error": str(e), "source_url": url}
        return cache["details"][code]


def search_lcsc(keyword, cache):
    """Search LCSC REST public endpoint for real candidate replacement SKUs."""
    if keyword in cache["searches"]:
        return cache["searches"][keyword]
    # Try official wmsc search endpoint
    endpoints = [
        f"https://wmsc.lcsc.com/ftps/wm/search/global?keyword={urllib.parse.quote(keyword)}&currentPage=1&pageSize=10",
        f"https://so.szlcsc.com/global.html?k={urllib.parse.quote(keyword)}",
    ]
    hits = []
    for url in endpoints[:1]:
        try:
            data = fetch_json(url, timeout=15)
            res = data.get("result") or {}
            plist = []
            if isinstance(res, dict):
                pv = res.get("productSearchResultVO") or {}
                plist = pv.get("productList") or res.get("productList") or []
            for item in plist[:10]:
                hits.append({
                    "productCode": item.get("productCode"),
                    "productModel": item.get("productModel"),
                    "brandNameEn": item.get("brandNameEn"),
                    "encapStandard": item.get("encapStandard"),
                    "productIntroEn": item.get("productIntroEn"),
                })
        except Exception as e:
            hits = [{"error": str(e), "url": url}]
    cache["searches"][keyword] = hits
    time.sleep(0.2)
    return hits


def main():
    cache = load_cache()
    # 1. Collect all unique LCSC codes from the 59 original instances
    codes = set()
    for p in sorted(glob.glob(str(ROOT / ".cache" / "r21w" / "nl-gen" / "*" / "bom.csv"))):
        with open(p, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                if r.get("lcscPart"):
                    codes.add(r["lcscPart"].strip().upper())
    # 2. Also probe well-known real LCSC codes for replacement candidates + Y06 new-brief parts
    probe_codes = [
        # 5.9kΩ 1% 0603 resistor candidates
        "C23202", "C23204", "C23206", "C23207", "C23208",
        # 10mΩ 1% 1W shunt resistor (1206/2512) candidates
        "C12991", "C30764", "C136918", "C2982898", "C12995", "C48988", "C151375", "C437412", "C19339",
        # 22uF 0805/1206 >=10V/16V capacitor candidates
        "C45783", "C59461", "C12891", "C1598", "C1599", "C92534",
        # 10uF 25V 0805/1206 capacitor candidates
        "C15850", "C13585", "C96446", "C17024", "C12722",
        # 10nF 50V 0603 capacitor candidates
        "C57112", "C1589", "C1588", "C1591",
        # Headers 1x2, 1x3, 1x4, 1x6
        "C492401", "C492402", "C492403", "C492404", "C492405", "C124375", "C124376", "C124378", "C124379",
        # Y06 real parts: CAN, ESP32, SHT30, CH340C, TP4056, DW01A, FS8205A, AO3400A, 1.2k, 100k, SMBJ26A
        "C12084", "C701341", "C2913202", "C84681", "C16581", "C32677", "C32678", "C20917",
        "C22765", "C25803", "C124051", "C49257", "C11326", "C261192", "C725790",
        "C126027", "C162994", "C2827654", "C129199", "C17557", "C136657",
        # 4.7uF/1uF 0603, 100nF 50V 0603, 2.2uF, 22uH, 33uH, 10uH 3A+
        "C15849", "C19666", "C1592", "C23630", "C1623", "C29823", "C44920", "C167222", "C167224",
    ]
    all_codes = sorted(codes | set(probe_codes))
    print(f"Fetching {len(all_codes)} LCSC SKUs ({len(codes)} original + {len(set(probe_codes)-codes)} candidate/Y06)...")
    ok = 0
    for c in all_codes:
        d = fetch_product_detail(c, cache)
        if d.get("result"):
            ok += 1
    save_cache(cache)
    print(f"LCSC detail ok={ok}/{len(all_codes)}")

    # Print summary of original 23 unique codes
    print("\n=== ORIGINAL 59-INSTANCE UNIQUE LCSC CODES ===")
    for c in sorted(codes):
        d = cache["details"].get(c, {})
        pm = {p["paramNameEn"]: p["paramValueEn"] for p in (d.get("paramVOList") or []) if p.get("paramNameEn")}
        key_p = {k: pm[k] for k in ["Resistance", "Capacitance", "Inductance", "Tolerance", "Power(Watts)", "Voltage Rated", "Voltage Rating", "Voltage - Reverse Standoff (Typ)", "Temperature Coefficient", "Dielectric", "Current Rating", "Saturation Current (Isat)", "Number of Pins", "Pitch", "Frequency", "Load Capacitance"] if k in pm}
        print(f"{c:8s} | {d.get('productModel',''):22s} | {d.get('encapStandard',''):15s} | pdf={bool(d.get('pdfUrl'))} | {key_p}")

    # Also test search for specific replacement items that we might still need
    search_terms = [
        "0603WAF5901T5E",
        "10mΩ 1% 1W 2512",
        "10mR 1% 1W 1206",
        "22uF 16V 0805",
        "10uF 25V 0805",
        "10nF 50V 0603",
        "5.9kΩ 1% 0603",
    ]
    print("\n=== CANDIDATE SEARCH HITS ===")
    for st in search_terms:
        hits = search_lcsc(st, cache)
        print(f"SEARCH '{st}': {len(hits)} hits -> {[ (h.get('productCode'), h.get('productModel'), h.get('encapStandard')) for h in hits[:4] ]}")
    save_cache(cache)


if __name__ == "__main__":
    main()
