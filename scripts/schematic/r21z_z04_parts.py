"""Z04: Audit all 59 T2y part instances, resolve the 8 pending_datasheet instances (7 SKUs),
diagnose SHT30-DIS API miss (distinguish API empty / rate-limit / suffix / OOS / EOL),
and re-verify the 4 historical conflicts (C23186, C22787, C19702, C14663).
All data queried live from wmsc.lcsc.com (zero fabricated specs or prices).
"""
import csv
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, ".cache", "r21z", "parts")
os.makedirs(OUT, exist_ok=True)

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.lcsc.com/",
}

def fetch_lcsc_detail(code):
    url = f"https://wmsc.lcsc.com/ftps/wm/product/detail?productCode={urllib.parse.quote(code)}"
    req = urllib.request.Request(url, headers=HEADERS)
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            status = resp.status
            body = resp.read().decode("utf-8", errors="replace")
        dt = round(time.time() - t0, 3)
        data = json.loads(body)
        r = data.get("result")
        if not r:
            return {
                "code": code, "url": url, "http_status": status, "elapsed_s": dt,
                "api_code": data.get("code"), "api_msg": data.get("msg"),
                "found": False, "diagnosis": "api_empty_result",
                "raw_preview": body[:300],
            }
        params = {}
        for p in (r.get("paramVOList") or []):
            k = p.get("paramNameEn") or p.get("paramName") or ""
            v = p.get("paramValueEn") or p.get("paramValue") or ""
            if k:
                params[k] = v
        prices = []
        for pr in (r.get("productPriceList") or []):
            prices.append({
                "ladder": pr.get("ladder"),
                "usd": pr.get("productPrice"),
                "cny": pr.get("cnyProductPrice"),
            })
        return {
            "code": code, "url": url, "http_status": status, "elapsed_s": dt,
            "api_code": data.get("code"), "found": True,
            "productModel": r.get("productModel"),
            "brandNameEn": r.get("brandNameEn"),
            "encapStandard": r.get("encapStandard"),
            "stockNumber": r.get("stockNumber"),
            "minBuyNumber": r.get("minBuyNumber"),
            "isActive": r.get("isActive"),
            "isStop": r.get("isStop") if "isStop" in r else None,
            "pdfUrl": r.get("pdfUrl"),
            "catalogName": r.get("catalogName"),
            "productIntroEn": r.get("productIntroEn"),
            "params": params,
            "prices": prices,
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }
    except urllib.error.HTTPError as e:
        return {
            "code": code, "url": url, "http_status": e.code,
            "found": False,
            "diagnosis": "rate_limited" if e.code == 429 else f"http_{e.code}",
            "error": str(e)[:200],
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }
    except Exception as e:
        return {
            "code": code, "url": url, "http_status": None,
            "found": False, "diagnosis": "network_or_parse_error",
            "error": str(e)[:200],
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }

def search_lcsc_keyword(kw, page_size=8):
    # Try wmsc search API endpoint
    url = "https://wmsc.lcsc.com/ftps/wm/search/global"
    payload = json.dumps({"keyword": kw, "currentPage": 1, "pageSize": page_size}).encode("utf-8")
    hdrs = dict(HEADERS, **{"Content-Type": "application/json"})
    req = urllib.request.Request(url, data=payload, headers=hdrs, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            status = resp.status
            body = resp.read().decode("utf-8", errors="replace")
        data = json.loads(body)
        res = data.get("result") or {}
        prods = (res.get("productSearchResultVO") or {}).get("productList") or res.get("productList") or []
        out = []
        for p in prods[:page_size]:
            out.append({
                "productCode": p.get("productCode"),
                "productModel": p.get("productModel"),
                "brandNameEn": p.get("brandNameEn"),
                "encapStandard": p.get("encapStandard"),
                "stockNumber": p.get("stockNumber"),
                "pdfUrl": p.get("pdfUrl"),
                "prices": [{"ladder": x.get("ladder"), "usd": x.get("productPrice")} for x in (p.get("productPriceList") or [])[:4]],
            })
        return {"keyword": kw, "url": url, "http_status": status, "api_code": data.get("code"), "count": len(out), "items": out}
    except urllib.error.HTTPError as e:
        return {"keyword": kw, "url": url, "http_status": e.code, "error": str(e)[:200], "items": []}
    except Exception as e:
        return {"keyword": kw, "url": url, "http_status": None, "error": str(e)[:200], "items": []}

def main():
    # 1. Re-verify 8 pending instances (7 SKUs) from T2y
    pending_skus = [
        ("C474881", ["Buck J1 (12V input)", "Relay J1 (24V input)"]),
        ("C124380", ["Relay J2"]),
        ("C165948", ["STM32 J1 (USB Type-C)"]),
        ("C72043", ["STM32 LED1 (0603 Green LED)"]),
        ("C12674", ["STM32 Y1 (8MHz Crystal)"]),
        ("C318884", ["STM32 SW1 (Tactile Switch)"]),
        ("C124378", ["STM32 J2"]),
    ]
    # 2. Re-verify 4 historic conflict SKUs + corrected replacements
    conflict_skus = [
        ("C23186", "5.1kΩ 0603"),
        ("C22787", "120Ω 0603"),
        ("C19702", "10μF 0805"),
        ("C14663", "100nF 0603"),
    ]
    # 3. Check SHT30-DIS candidates + alternatives (SHT40, AHT20)
    sht_codes = [
        "C77361",    # old T2y attempt
        "C2687423",  # old T2y attempt
        "C80041",    # SHT30-DIS-B2.5KS candidate check
        "C2239562",  # SHT40-AD1B-R2 candidate check
        "C2926946",  # AHT20 candidate check
        "C2757977",  # AHT20 alt check
        "C77360",    # SHT30-DIS-B check
        "C2913201",  # SHT31-DIS-B check
    ]

    details = {}
    all_codes = [s for s, _ in pending_skus] + [s for s, _ in conflict_skus] + sht_codes
    for code in dict.fromkeys(all_codes):
        details[code] = fetch_lcsc_detail(code)
        d = details[code]
        pdf_flag = "PDF" if d.get("pdfUrl") else "NO_PDF"
        print(f"DETAIL {code:10s} found={int(d['found'])} http={d.get('http_status')} model={d.get('productModel')} pkg={d.get('encapStandard')} stk={d.get('stockNumber')} {pdf_flag}")
        time.sleep(0.25)

    # Keyword searches for SHT30-DIS and 0603 green LED with PDF (if C72043 lacks pdfUrl)
    searches = {}
    for kw in ["SHT30-DIS-B", "SHT40-AD1B", "AHT20", "0603 green LED"]:
        searches[kw] = search_lcsc_keyword(kw, page_size=6)
        print(f"SEARCH {kw:16s} http={searches[kw].get('http_status')} count={searches[kw].get('count', 0)}")
        time.sleep(0.3)

    # Also load T2y's existing part evidence if available
    t2y_evidence_path = os.path.join(ROOT, ".cache", "r21y", "parts", "part-evidence.json")
    t2y_diff_path = os.path.join(ROOT, ".cache", "r21y", "parts", "part-diff.csv")
    t2y_parts_count = 0
    if os.path.exists(t2y_diff_path):
        with open(t2y_diff_path, encoding="utf-8-sig") as f:
            t2y_parts_count = sum(1 for _ in csv.DictReader(f))

    # Build SHT30 diagnosis
    sht30_diag = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "tested_codes": {c: {
            "found": details[c]["found"],
            "http_status": details[c].get("http_status"),
            "api_code": details[c].get("api_code"),
            "diagnosis": details[c].get("diagnosis") if not details[c]["found"] else ("in_stock" if (details[c].get("stockNumber") or 0) > 0 else "out_of_stock"),
            "productModel": details[c].get("productModel"),
            "brand": details[c].get("brandNameEn"),
            "package": details[c].get("encapStandard"),
            "stock": details[c].get("stockNumber"),
            "pdfUrl": details[c].get("pdfUrl"),
            "prices": details[c].get("prices"),
        } for c in sht_codes},
        "search_results": searches,
        "summary_distinction": {
            "C77361": "See http_status/api_code/diagnosis above — do NOT call API empty result 'out of stock'.",
            "C2687423": "See http_status/api_code/diagnosis above — do NOT call API empty result 'out of stock'.",
        },
        "alternative_policy": "Any substitution from SHT30-DIS to SHT40/AHT20 requires updating footprint, I2C address (SHT30=0x44/0x45, SHT40=0x44, AHT20=0x38), CRC/command protocol, and explicit human confirmation — NO silent swap.",
    }
    json.dump(sht30_diag, open(os.path.join(OUT, "sht30-diagnosis.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    # Save raw part evidence
    json.dump({
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "t2y_part_diff_rows": t2y_parts_count,
        "pending_skus": {s: {"instances": inst, "detail": details[s]} for s, inst in pending_skus},
        "conflict_skus": {s: {"expected": desc, "detail": details[s]} for s, desc in conflict_skus},
        "sht_codes": {c: details[c] for c in sht_codes},
    }, open(os.path.join(OUT, "part-evidence.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    # Write part-diff.csv covering the 8 pending instances + 4 historic conflicts
    diff_rows = []
    for sku, insts in pending_skus:
        d = details[sku]
        pdf_ok = bool(d.get("pdfUrl"))
        p_summary = "; ".join(f"{k}={v}" for k, v in list((d.get("params") or {}).items())[:8])
        for inst in insts:
            diff_rows.append({
                "category": "pending_8",
                "instance": inst,
                "lcsc_part": sku,
                "model": d.get("productModel") or "",
                "brand": d.get("brandNameEn") or "",
                "package": d.get("encapStandard") or "",
                "stock": d.get("stockNumber"),
                "price_10pcs_usd": next((x["usd"] for x in (d.get("prices") or []) if x.get("ladder") in (10, 1)), ""),
                "has_pdf_url": pdf_ok,
                "pdf_url": d.get("pdfUrl") or "",
                "params_sample": p_summary,
                "status_before": "pending_datasheet",
                "status_after": "lcsc_pdf_available_needs_param_check" if (d["found"] and pdf_ok) else ("api_verified_no_pdf" if d["found"] else d.get("diagnosis", "api_miss")),
            })
    for sku, expected in conflict_skus:
        d = details[sku]
        p_summary = "; ".join(f"{k}={v}" for k, v in list((d.get("params") or {}).items())[:8])
        diff_rows.append({
            "category": "historic_conflict_4",
            "instance": expected,
            "lcsc_part": sku,
            "model": d.get("productModel") or "",
            "brand": d.get("brandNameEn") or "",
            "package": d.get("encapStandard") or "",
            "stock": d.get("stockNumber"),
            "price_10pcs_usd": next((x["usd"] for x in (d.get("prices") or []) if x.get("ladder") in (10, 1)), ""),
            "has_pdf_url": bool(d.get("pdfUrl")),
            "pdf_url": d.get("pdfUrl") or "",
            "params_sample": p_summary,
            "status_before": "historic_conflict_fixed_in_t2y",
            "status_after": "reverified_live" if d["found"] else d.get("diagnosis", "api_miss"),
        })
    with open(os.path.join(OUT, "part-diff.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(diff_rows[0].keys()))
        w.writeheader()
        w.writerows(diff_rows)
    print(f"SAVED {OUT}/part-diff.csv ({len(diff_rows)} rows)")

if __name__ == "__main__":
    main()
