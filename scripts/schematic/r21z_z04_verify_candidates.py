"""Z04 follow-up: verify live LCSC detail for discovered 0603 green LEDs & SHT30/SHT40/AHT20 candidates."""
import json, os, urllib.request, urllib.parse
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, ".cache", "r21z", "parts")
os.makedirs(OUT, exist_ok=True)
HDR = {"User-Agent": "Mozilla/5.0", "Accept": "application/json", "Referer": "https://www.lcsc.com/"}

CODES = [
    ("C12624", "KT-0603G LED candidate"),
    ("C125094", "LTST-C190KGKT LED candidate"),
    ("C3012622", "AHT20-F candidate"),
    ("C2909890", "SHT40-AD1B-R2 candidate"),
    ("C2848306", "SHT40-AD1B-R3 candidate"),
    ("C77361", "SHT30-DIS-B2.5KS re-check"),
    ("C2687423", "SHT30-DIS-B10KS re-check"),
    ("C72043", "19-217/GHC-YR1S2/3T re-check"),
    ("C23208", "590k vs 5.9k sanity check"),
    ("C2918235", "extra SHT40/AHT check"),
]

res = {"timestamp": datetime.now(timezone.utc).isoformat(), "items": {}}
for code, note in CODES:
    url = f"https://wmsc.lcsc.com/ftps/wm/product/detail?productCode={urllib.parse.quote(code)}"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=HDR), timeout=15) as resp:
            status = resp.status
            body = resp.read().decode("utf-8", errors="replace")
        d = json.loads(body)
        r = d.get("result")
        if r:
            params = {(p.get("paramNameEn") or ""): (p.get("paramValueEn") or "") for p in (r.get("paramVOList") or [])}
            prices = [{"ladder": x.get("ladder"), "usd": x.get("productPrice")} for x in (r.get("productPriceList") or [])[:5]]
            item = {
                "note": note, "http": status, "api_code": d.get("code"), "api_msg": d.get("msg"),
                "found": True, "model": r.get("productModel"), "brand": r.get("brandNameEn"),
                "package": r.get("encapStandard"), "stock": r.get("stockNumber"),
                "isActive": r.get("isActive"), "pdfUrl": r.get("pdfUrl"),
                "params": params, "prices": prices,
            }
        else:
            item = {"note": note, "http": status, "api_code": d.get("code"), "api_msg": d.get("msg"), "found": False, "raw": body[:240]}
    except Exception as e:
        item = {"note": note, "http": None, "found": False, "error": str(e)[:200]}
    res["items"][code] = item
    print(f"{code:10s} found={int(item['found'])} http={item.get('http')} api={item.get('api_code')} model={item.get('model')} pkg={item.get('package')} stk={item.get('stock')} pdf={'Y' if item.get('pdfUrl') else 'N'}")

json.dump(res, open(os.path.join(OUT, "z04-candidates-verified.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
