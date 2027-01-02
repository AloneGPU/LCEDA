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
        page.insert_text((m["margin"] + 10, m["margin"] + 18), str(m["moduleTitle"])[:64], fontsize=11.5, fontname="china-s", color=(0.06, 0.09, 0.16))
        page.insert_text((fw - m["margin"] - 220, m["margin"] + 17), f"Scope:{m['scopeShort']} | Sheet {m['pageNumber']}/{m['totalPages']} ({m['frame']})", fontsize=8.5, fontname="helv", color=(0.28, 0.33, 0.41))
        for mb in m.get("moduleBoxes", []):
            bx = max(m["margin"] + 4, mb["x"])
            by = max(m["margin"] + 26, mb["y"])
            bx2 = min(fw - m["margin"] - 4, mb["x"] + mb["w"])
            by2 = min(fh - m["margin"] - 4, mb["y"] + mb["h"])
            if bx2 > bx + 8 and by2 > by + 8:
                page.draw_rect(fitz.Rect(bx, by, bx2, by2), color=(0.58, 0.64, 0.72), width=0.8, dashes="[4 3] 0")
                badge = f"{mb['name']} ({mb['count']})"
                bw = min(bx2 - bx - 4, fitz.get_text_length(badge, fontname="china-s", fontsize=6.4) + 8)
                page.draw_rect(fitz.Rect(bx + 2, by + 1, bx + 2 + bw, by + 10.5), color=None, fill=(0.89, 0.91, 0.94))
                page.insert_text((bx + 5, by + 8.0), badge[:30], fontsize=6.4, fontname="china-s", color=(0.2, 0.25, 0.33))
        tb = m["titleBlock"]
        page.draw_rect(fitz.Rect(tb["x"], tb["y"], tb["x"] + tb["w"], tb["y"] + tb["h"]), color=(0.2, 0.25, 0.33), fill=(0.95, 0.96, 0.98), width=1.2)
        page.insert_text((tb["x"] + 10, tb["y"] + 24), plan["title"], fontsize=10.5, fontname="china-s", color=(0.06, 0.09, 0.16))
        mods = str(m["moduleTitle"]).split(" + ")
        line1 = " · ".join(mods[:2])
        line2 = " · ".join(mods[2:4])
        line3 = " · ".join(mods[4:])
        page.insert_text((tb["x"] + 10, tb["y"] + 42), "模块: " + line1, fontsize=8.0, fontname="china-s", color=(0.2, 0.25, 0.33))
        if line2:
            page.insert_text((tb["x"] + 32, tb["y"] + 54), line2, fontsize=7.8, fontname="china-s", color=(0.28, 0.33, 0.41))
        if line3:
            page.insert_text((tb["x"] + 32, tb["y"] + 66), line3, fontsize=7.8, fontname="china-s", color=(0.28, 0.33, 0.41))
        page.insert_text((tb["x"] + 10, tb["y"] + 86), f"Frame: {m['frame']} | Page {m['pageNumber']}/{m['totalPages']} | Comps: {len(pg['components'])}", fontsize=8.0, fontname="helv", color=(0.28, 0.33, 0.41))
        page.insert_text((tb["x"] + 10, tb["y"] + 104), "Z07 紧凑分页草案 (未写入客户端)", fontsize=8.0, fontname="china-s", color=(0.39, 0.45, 0.55))
        for c in pg["components"]:
            bd = c["body"]
            page.draw_rect(fitz.Rect(bd["x"], bd["y"], bd["x"] + bd["w"], bd["y"] + bd["h"]), color=(0.49, 0.18, 0.07), fill=(1.0, 0.996, 0.96), width=1.0)
            page.insert_text((bd["x"], bd["y"] - 12), str(c["designator"]), fontsize=7.5, fontname="helv", color=(0.06, 0.09, 0.16))
            page.insert_text((bd["x"], bd["y"] - 4.0), str(c.get("name", ""))[:22], fontsize=5.8, fontname="helv", color=(0.28, 0.33, 0.41))
            for w in c["wires"]:
                page.draw_line((w["x1"], w["y1"]), (w["x2"], w["y2"]), color=(0.08, 0.5, 0.24), width=0.9)
            for p in c["pins"]:
                col = (0.2, 0.25, 0.33) if p["isGnd"] else ((0.86, 0.15, 0.15) if p["isPower"] else (0.08, 0.5, 0.24))
                page.draw_circle((p["x"], p["y"]), 1.3, color=col, fill=col)
                if p.get("noConnect"):
                    tx = p["x"] - 8 if p["side"] == "left" else p["x"] + 4
                    page.insert_text((tx, p["y"] + 2.2), "x", fontsize=6, fontname="helv", color=(0.86, 0.15, 0.15))
                elif p.get("net"):
                    lbl = str(p["net"])[:12] + ("…" if len(str(p["net"])) > 12 else "")
                    # Use TRUE measured PDF font width so left labels clear the stub by >= 5px!
                    tw = fitz.get_text_length(lbl, fontname="helv", fontsize=5.4)
                    tx = (p["stubX"] - 5.0 - tw) if p["side"] == "left" else (p["stubX"] + 5.0)
                    page.insert_text((tx, p["y"] + 2.0), lbl, fontsize=5.4, fontname="helv", color=col)
                if len(c["pins"]) >= 6 and p.get("name") and not str(p["name"]).isdigit():
                    iname = str(p["name"])[:8]
                    itw = fitz.get_text_length(iname, fontname="helv", fontsize=4.6)
                    ix = (p["x"] + 3.0) if p["side"] == "left" else (p["x"] - 3.0 - itw)
                    page.insert_text((ix, p["y"] + 1.8), iname, fontsize=4.6, fontname="helv", color=(0.39, 0.45, 0.55))
    pdf_path = bdir / f"{bdir.name}-compact.pdf"
    doc.save(str(pdf_path))
    pages_n = len(doc)
    doc.close()
    print(f"PDF {pdf_path}: {pages_n} pages, {pdf_path.stat().st_size} bytes")
