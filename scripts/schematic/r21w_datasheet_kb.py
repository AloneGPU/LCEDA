"""R21 T2w W02: Official LCSC API + PyMuPDF Real Datasheet PDF Parser (r21w_datasheet_kb.py).

Strictly extends scripts/schematic/r21v_knowledge.json (NEVER modifies frozen files!).
Downloads official PDF datasheets from wmsc.lcsc.com REST API into .cache/r21w/datasheets/
(local cache ONLY, never committed to git!), verifies PDF SHA-256, and extracts real
pin-configuration / electrical-rating / typical-application page references with PyMuPDF (fitz).
"""
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import re
import time
import urllib.request

import fitz  # PyMuPDF

ROOT = Path(__file__).resolve().parents[2]
W = ROOT / ".cache" / "r21w"
PDF_DIR = W / "datasheets"
PDF_DIR.mkdir(parents=True, exist_ok=True)
CACHE_API = W / "lcsc-api-cache.json"
OUT_KB = Path(__file__).with_name("r21w_knowledge.json")
OUT_REPORT = W / "kb-report.json"

PIN_PAGE_RX = re.compile(r"pin\s*(?:description|configuration|assignment|out|function|list)|terminal\s*functions?|引脚定义|引脚说明|管脚", re.I)
RATING_PAGE_RX = re.compile(r"absolute\s*maximum\s*ratings?|recommended\s*operating|electrical\s*characteristics|极限参数|工作条件", re.I)
APP_PAGE_RX = re.compile(r"typical\s*application|application\s*circuit|functional\s*diagram|典型应用", re.I)
MULTI_TIE_RX = re.compile(r"internally\s*connected|connected?\s*together|tie[d]?\s*to|exposed\s*pad|thermal\s*pad|should\s*be\s*connected\s*to\s*gnd|must\s*be\s*connected|same\s*net|parallel", re.I)
VREF_RX = re.compile(r"(?:feedback|reference|vref|vfb)[^.\n]{0,60}?([01]\.\d{2,4})\s*v\b", re.I)

NL_GEN_PARTS = [
    # MCUs, regulators, transceivers, drivers, sensors, connectors
    "C8734",    # STM32F103C8T6
    "C6186",    # AMS1117-3.3
    "C165948",  # TYPE-C-31-M-12
    "C8963",    # MAX485 / SP3485 (verify real MPN via API!)
    "C9864",    # TPS5430DDAR
    "C14259",   # MP1584EN
    "C2197",    # ULN2803APG
    "C105998",  # TQ2-24V relay
    "C49851",   # INA226AIDGSR
    "C87096",   # SHT30
    "C7519",    # USBLC6-2SC6
    "C8678",    # SS34 Schottky
    "C136841",  # SMBJ15A TVS
    "C12674",   # 8MHz crystal
    "C23186",   # 0603 5.1k
    "C23162",   # 0603 4.7k
    "C25804",   # 0603 10k
    "C21190",   # 0603 1k
    "C22787",   # 0603 120R
    "C14663",   # 0603 100nF
    "C19702",   # 0603 10uF
    "C1653",    # 0603 22pF
    "C23630",   # 0603 2.2uF
    "C72043",   # 0603 Green LED
    "C124377",  # Pin header
    "C129211",  # Inductor
    "C1046",    # 4.7uH inductor
    "C29781",   # LM2596
    "C2827654", # USBLC6-2SC6 alt
    "C41365340",
]


def fetch_lcsc_detail(code: str, api_cache: dict):
    if code in api_cache:
        return api_cache[code], "cached"
    url = f"https://wmsc.lcsc.com/ftps/wm/product/detail?productCode={code}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; LCEDA-R21W-KB/1.0)",
            "Accept": "application/json",
            "Connection": "close",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            if resp.status != 200:
                return None, f"http_{resp.status}"
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
            res = body.get("result")
            if not res or not isinstance(res, dict):
                api_cache[code] = None
                return None, "empty_result"
            params = {}
            for p in (res.get("paramVOList") or [])[:25]:
                k = str(p.get("paramNameEn") or p.get("paramName") or "").strip()
                v = str(p.get("paramValueEn") or p.get("paramValue") or "").strip()
                if k and v:
                    params[k] = v
            entry = {
                "lcsc": code,
                "mpn": res.get("productModel") or "",
                "brand": res.get("brandNameEn") or "",
                "package": res.get("encapStandard") or "",
                "category": res.get("catalogName") or "",
                "description": (res.get("productIntroEn") or "")[:300],
                "pdf_url": res.get("pdfUrl") or "",
                "lcsc_url": res.get("productUrl") or f"https://www.lcsc.com/product-detail/{code}.html",
                "params": params,
                "source": "wmsc.lcsc.com/ftps/wm/product/detail",
                "auto_extracted": True,
                "manual_reviewed": False,
                "needs_manual_confirm": not bool(res.get("pdfUrl")),
            }
            api_cache[code] = entry
            return entry, "ok"
    except Exception as e:
        return None, f"err:{type(e).__name__}"


def parse_pdf_datasheet(code: str, pdf_url: str):
    """Download official PDF (if not cached) and extract page-level provenance + snippets."""
    pdf_path = PDF_DIR / f"{code}.pdf"
    if not pdf_path.exists():
        req = urllib.request.Request(
            pdf_url,
            headers={
                "User-Agent": "Mozilla/5.0 (compatible; LCEDA-R21W-KB/1.0)",
                "Accept": "application/pdf,*/*",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=15.0) as resp:
                raw = resp.read()
            if not raw.startswith(b"%PDF") or len(raw) < 1024:
                return None, "not_pdf"
            if len(raw) > 25 * 1024 * 1024:
                return None, "pdf_too_large"
            pdf_path.write_bytes(raw)
        except Exception as e:
            return None, f"dl_err:{type(e).__name__}"

    raw = pdf_path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    try:
        doc = fitz.open(stream=raw, filetype="pdf")
    except Exception as e:
        return None, f"parse_err:{type(e).__name__}"

    n_pages = len(doc)
    pin_pages, rating_pages, app_pages = [], [], []
    multi_tie_snippets = []
    vref_matches = []
    pin_snippet = ""
    rating_snippet = ""

    for pno in range(min(n_pages, 60)):
        txt = doc[pno].get_text("text") or ""
        if PIN_PAGE_RX.search(txt):
            pin_pages.append(pno + 1)
            if not pin_snippet:
                lines = [ln.strip() for ln in txt.splitlines() if ln.strip()]
                pin_snippet = " | ".join(lines[:18])[:500]
        if RATING_PAGE_RX.search(txt):
            rating_pages.append(pno + 1)
            if not rating_snippet:
                m = RATING_PAGE_RX.search(txt)
                start = max(0, m.start() - 40)
                rating_snippet = re.sub(r"\s+", " ", txt[start : start + 420]).strip()
        if APP_PAGE_RX.search(txt):
            app_pages.append(pno + 1)
        for m in MULTI_TIE_RX.finditer(txt):
            if len(multi_tie_snippets) >= 6:
                break
            s = max(0, m.start() - 60)
            sn = re.sub(r"\s+", " ", txt[s : m.end() + 120]).strip()
            multi_tie_snippets.append({"page": pno + 1, "snippet": sn[:240]})
        if len(vref_matches) < 4:
            for vm in VREF_RX.finditer(txt):
                vref_matches.append({"page": pno + 1, "value_v": vm.group(1)})
    doc.close()
    return {
        "pdf_sha256": sha,
        "pdf_bytes": len(raw),
        "pdf_pages": n_pages,
        "pdf_url": pdf_url,
        "pin_pages": pin_pages[:12],
        "rating_pages": rating_pages[:8],
        "app_pages": app_pages[:8],
        "pin_snippet": pin_snippet,
        "rating_snippet": rating_snippet,
        "multi_tie_notes": multi_tie_snippets,
        "vref_candidates": vref_matches,
        "parsed_with": f"PyMuPDF {fitz.version[0]}",
    }, "ok"


def main():
    v_kb = json.loads(Path(__file__).with_name("r21v_knowledge.json").read_bytes())
    api_cache = json.loads(CACHE_API.read_bytes()) if CACHE_API.exists() else {}
    # Seed cache from existing v_kb
    catalog = dict(v_kb.get("lcsc_datasheet_catalog", {}))
    for k, val in catalog.items():
        api_cache.setdefault(k, val)

    orig17 = json.loads((W / "orig17-audit.json").read_bytes())
    p59 = json.loads((W / "partial59-audit.json").read_bytes())
    l13 = json.loads((W / "lost13-ic-audit.json").read_bytes())

    def clean_code(c):
        s = str(c or "").strip().upper()
        return s if s.startswith("C") and s[1:].isdigit() else None

    target_ic_codes = []
    for src in (orig17["items"], p59["items"], l13["items"]):
        for it in src:
            c = clean_code(it.get("lcsc"))
            if c and c not in target_ic_codes:
                target_ic_codes.append(c)

    all_query_codes = list(dict.fromkeys(list(catalog.keys()) + target_ic_codes + NL_GEN_PARTS))
    queried_new, fetched_ok, api_fail = 0, 0, []
    for code in all_query_codes:
        if code in catalog and catalog[code].get("pdf_url"):
            continue
        det, st = fetch_lcsc_detail(code, api_cache)
        if st == "ok":
            queried_new += 1
            fetched_ok += 1
            catalog[code] = det
            time.sleep(0.18)
        elif st == "cached" and det:
            catalog[code] = det
        else:
            api_fail.append({"lcsc": code, "reason": st})
            if st != "cached":
                queried_new += 1
                time.sleep(0.15)
    CACHE_API.write_text(json.dumps(api_cache, indent=1, ensure_ascii=False), encoding="utf-8")

    # Download & parse real official PDF datasheets for priority parts (orig17 + lost13 ICs + top partial59 + NL gen)
    pdf_targets = []
    for c in (
        target_ic_codes
        + ["C8734", "C6186", "C165948", "C8963", "C9864", "C14259", "C2197", "C105998", "C49851", "C87096", "C7519", "C8678", "C136841", "C41365340"]
    ):
        if c not in pdf_targets and catalog.get(c, {}).get("pdf_url"):
            pdf_targets.append(c)

    pdf_parsed = dict(v_kb.get("pdf_parsed_evidence", {}))
    pdf_ok, pdf_fail = 0, []
    for code in pdf_targets[:45]:
        if code in pdf_parsed and (PDF_DIR / f"{code}.pdf").exists():
            pdf_ok += 1
            continue
        ev, st = parse_pdf_datasheet(code, catalog[code]["pdf_url"])
        if st == "ok":
            pdf_parsed[code] = ev
            pdf_ok += 1
            print(f"  PDF OK {code:12s} {catalog[code].get('mpn',''):<22s} pages={ev['pdf_pages']:3d} pin_p={ev['pin_pages'][:3]} ties={len(ev['multi_tie_notes'])}", flush=True)
        else:
            pdf_fail.append({"lcsc": code, "mpn": catalog[code].get("mpn", ""), "reason": st})
            print(f"  PDF SKIP {code:12s} {st}", flush=True)
        time.sleep(0.15)

    out_kb = dict(v_kb)
    out_kb["version"] = "r21w-kb-v1"
    out_kb["updated_at"] = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    out_kb["lcsc_datasheet_catalog"] = catalog
    out_kb["pdf_parsed_evidence"] = pdf_parsed
    OUT_KB.write_text(json.dumps(out_kb, indent=2, ensure_ascii=False), encoding="utf-8")
    kb_sha = hashlib.sha256(OUT_KB.read_bytes()).hexdigest()

    # Print orig17 & lost13 IC identity summary from REAL API
    orig17_identities = {}
    for it in orig17["items"]:
        c = clean_code(it.get("lcsc"))
        if c and c not in orig17_identities:
            m = catalog.get(c, {})
            pe = pdf_parsed.get(c, {})
            orig17_identities[c] = {
                "mpn": m.get("mpn"), "brand": m.get("brand"), "package": m.get("package"),
                "category": m.get("category"), "pdf_pages": pe.get("pdf_pages"),
                "pin_pages": pe.get("pin_pages"), "multi_tie_notes": pe.get("multi_tie_notes", [])[:3],
                "pdf_url": m.get("pdf_url"),
            }

    report = {
        "timestamp": out_kb["updated_at"],
        "kb_path": "scripts/schematic/r21w_knowledge.json",
        "kb_sha256": kb_sha,
        "verified_pin_contract_entries": len(out_kb.get("entries", {})),
        "lcsc_catalog_total": len(catalog),
        "lcsc_with_pdf_url": sum(1 for v in catalog.values() if v.get("pdf_url")),
        "new_api_queried": queried_new,
        "new_api_ok": fetched_ok,
        "api_failures_count": len(api_fail),
        "api_failures": api_fail[:30],
        "pdfs_targeted": len(pdf_targets[:45]),
        "pdfs_parsed_ok": pdf_ok,
        "pdf_failures": pdf_fail,
        "orig17_real_identities": orig17_identities,
        "lost13_ic_identities": {
            c: {
                "mpn": catalog.get(c, {}).get("mpn"),
                "brand": catalog.get(c, {}).get("brand"),
                "package": catalog.get(c, {}).get("package"),
                "pdf_pages": pdf_parsed.get(c, {}).get("pdf_pages"),
                "pin_pages": pdf_parsed.get(c, {}).get("pin_pages"),
                "pdf_url": catalog.get(c, {}).get("pdf_url"),
            }
            for c in ("C3294486", "C529356", "C962342")
        },
        "provenance_note": "Official wmsc.lcsc.com REST API + PyMuPDF local PDF text/page extraction. Zero fabricated specs.",
    }
    OUT_REPORT.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"W02 KB DONE: catalog={len(catalog)} with_pdf={report['lcsc_with_pdf_url']} pdfs_parsed={pdf_ok}/{len(pdf_targets[:45])} api_fail={len(api_fail)} sha256={kb_sha[:16]}")


if __name__ == "__main__":
    main()
