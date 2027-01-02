"""Z07: Render zoomable vector multi-page PDFs from .cache/r21z/layout/<boardId>/compact-plan.json using PyMuPDF."""
import json
from pathlib import Path
import fitz

ROOT = Path(".cache/r21z/layout")

for bdir in sorted(ROOT.iterdir()):
    plan_p = bdir / "compact-plan.json"
    if not bdir.is_dir() or not plan_p.exists():
        continue
    plan = json.loads(plan_p.read_text(encoding="utf-8"))
    doc = fitz.open()
    for pg in plan["pages"]:
        m = pg["pageMeta"]
        fw, fh = float(m["frameW"]), float(m["frameH"])
        page = doc.new_page(width=fw, height=fh)
        page.draw_rect(fitz.Rect(m["margin"], m["margin"], fw - m["margin"], fh - m["margin"]), color=(0.12, 0.16, 0.23), width=1.8)
        page.insert_text((m["margin"] + 10, m["margin"] + 18), str(m["moduleTitle"])[:60], fontsize=12, fontname="china-s", color=(0.06, 0.09, 0.16))
        page.insert_text((fw - m["margin"] - 220, m["margin"] + 17), f"Scope:{m['scopeShort']} | Sheet {m['pageNumber']}/{m['totalPages']} ({m['frame']})", fontsize=8.5, fontname="helv", color=(0.28, 0.33, 0.41))
        for mb in m.get("moduleBoxes", []):
            page.draw_rect(fitz.Rect(mb["x"], mb["y"], mb["x"] + mb["w"], mb["y"] + mb["h"]), color=(0.58, 0.64, 0.72), width=0.8, dashes="[4 3] 0")
        tb = m["titleBlock"]
        page.draw_rect(fitz.Rect(tb["x"], tb["y"], tb["x"] + tb["w"], tb["y"] + tb["h"]), color=(0.2, 0.25, 0.33), fill=(0.95, 0.96, 0.98), width=1.2)
        page.insert_text((tb["x"] + 10, tb["y"] + 26), plan["title"], fontsize=11, fontname="china-s", color=(0.06, 0.09, 0.16))
        page.insert_text((tb["x"] + 10, tb["y"] + 48), "模块: " + str(m["moduleTitle"])[:32], fontsize=8.5, fontname="china-s", color=(0.2, 0.25, 0.33))
        page.insert_text((tb["x"] + 10, tb["y"] + 70), f"Frame: {m['frame']} | Page {m['pageNumber']}/{m['totalPages']} | Comps: {len(pg['components'])}", fontsize=8.2, fontname="helv", color=(0.28, 0.33, 0.41))
        page.insert_text((tb["x"] + 10, tb["y"] + 90), "Z07 紧凑分页草案 (未写入客户端)", fontsize=8.2, fontname="china-s", color=(0.39, 0.45, 0.55))
        for c in pg["components"]:
            bd = c["body"]
            page.draw_rect(fitz.Rect(bd["x"], bd["y"], bd["x"] + bd["w"], bd["y"] + bd["h"]), color=(0.49, 0.18, 0.07), fill=(1.0, 0.996, 0.96), width=1.0)
            page.insert_text((bd["x"], bd["y"] - 8), str(c["designator"]), fontsize=7.5, fontname="helv", color=(0.06, 0.09, 0.16))
            page.insert_text((bd["x"], bd["y"] - 1.5), str(c.get("name", ""))[:20], fontsize=5.8, fontname="helv", color=(0.28, 0.33, 0.41))
            for w in c["wires"]:
                page.draw_line((w["x1"], w["y1"]), (w["x2"], w["y2"]), color=(0.08, 0.5, 0.24), width=0.9)
            for p in c["pins"]:
                col = (0.2, 0.25, 0.33) if p["isGnd"] else ((0.86, 0.15, 0.15) if p["isPower"] else (0.08, 0.5, 0.24))
                page.draw_circle((p["x"], p["y"]), 1.3, color=col, fill=col)
                if p.get("noConnect"):
                    tx = p["x"] - 6 if p["side"] == "left" else p["x"] + 3
                    page.insert_text((tx, p["y"] + 2.5), "x", fontsize=6, fontname="helv", color=(0.86, 0.15, 0.15))
                elif p.get("net"):
                    lbl = str(p["net"])[:12]
                    tx = p["stubX"] - len(lbl) * 3.1 if p["side"] == "left" else p["stubX"] + 2
                    page.insert_text((tx, p["y"] + 2.0), lbl, fontsize=5.4, fontname="helv", color=col)
    pdf_path = bdir / f"{bdir.name}-compact.pdf"
    doc.save(str(pdf_path))
    pages_n = len(doc)
    doc.close()
    print(f"PDF {pdf_path}: {pages_n} pages, {pdf_path.stat().st_size} bytes")
