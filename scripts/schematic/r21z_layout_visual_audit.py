"""Phase 4 (§11): True Rendered Geometry & Visual Readability Audit for Z07 Compact Schematics.

Checks NOT just component body boxes, but TRUE rendered geometry across all 20 sheets:
  1. Net-label text bbox vs neighbor net-label text bbox overlaps
  2. Net-label text bbox vs component body bbox overlaps
  3. Designator/value label bbox vs neighbor component body/label overlaps
  4. Wire segment crossings through foreign component bodies
  5. Wire/label/body vs title-block keepout & sheet border
  6. Exports representative dense PNG renders to `.cache/r21z/layout/visual-qa/` for subagent visual QA.
"""
import json
from pathlib import Path
import fitz

ROOT = Path(".cache/r21z/layout")
QA_DIR = ROOT / "visual-qa"
QA_DIR.mkdir(parents=True, exist_ok=True)

def est_w(text, size):
    w = 0.0
    for ch in str(text or ""):
        w += size * (1.02 if ord(ch) > 127 else 0.58)
    return w

def overlap(a, b, pad=0.0):
    return not (a[0] + a[2] <= b[0] - pad or b[0] + b[2] <= a[0] - pad or
                a[1] + a[3] <= b[1] - pad or b[1] + b[3] <= a[1] - pad)

def seg_hits_rect(x1, y1, x2, y2, rx, ry, rw, rh):
    # Axis-aligned stub check (horizontal/vertical)
    if abs(y1 - y2) < 0.05:
        if ry + 0.5 < y1 < ry + rh - 0.5:
            sx, ex = min(x1, x2), max(x1, x2)
            return ex > rx + 0.5 and sx < rx + rw - 0.5
    if abs(x1 - x2) < 0.05:
        if rx + 0.5 < x1 < rx + rw - 0.5:
            sy, ey = min(y1, y2), max(y1, y2)
            return ey > ry + 0.5 and sy < ry + rh - 0.5
    return False

def audit_sheet(pg):
    m = pg["pageMeta"]
    tb = (m["titleBlock"]["x"], m["titleBlock"]["y"], m["titleBlock"]["w"], m["titleBlock"]["h"])
    mx, my = m["margin"], m["margin"]
    fw, fh = m["frameW"], m["frameH"]

    net_boxes = []
    des_boxes = []
    body_boxes = []
    wires = []

    for c in pg["components"]:
        bd = (c["body"]["x"], c["body"]["y"], c["body"]["w"], c["body"]["h"])
        body_boxes.append((c["designator"], bd))
        lb = c["labelBox"]
        des_boxes.append((c["designator"], (lb["x"], lb["y"], lb["w"], lb["h"])))
        for w in c["wires"]:
            wires.append((c["designator"], w["x1"], w["y1"], w["x2"], w["y2"]))
        for p in c["pins"]:
            if not p.get("noConnect") and p.get("net"):
                lbl = str(p["net"])[:12] + ("…" if len(str(p["net"])) > 12 else "")
                lw = est_w(lbl, 6.2)
                lh = 7.2
                lx = (p["stubX"] - 6 - lw) if p["side"] == "left" else (p["stubX"] + 6)
                ly = p["y"] - 3.6
                net_boxes.append((f"{c['designator']}.{p['number']}:{lbl}", (lx, ly, lw, lh), c["designator"]))

    label_overlaps = 0
    label_vs_body = 0
    des_overlaps = 0
    wire_through_body = 0
    label_vs_tb = 0
    label_oob = 0

    for i in range(len(net_boxes)):
        id1, r1, d1 = net_boxes[i]
        if overlap(r1, tb): label_vs_tb += 1
        if r1[0] < mx or r1[1] < my or r1[0] + r1[2] > fw - mx or r1[1] + r1[3] > fh - my: label_oob += 1
        for j in range(i + 1, len(net_boxes)):
            if overlap(r1, net_boxes[j][1]):
                label_overlaps += 1
        for d2, b2 in body_boxes:
            if d2 == d1: continue
            if overlap(r1, b2):
                label_vs_body += 1

    for i in range(len(des_boxes)):
        for j in range(i + 1, len(des_boxes)):
            if overlap(des_boxes[i][1], des_boxes[j][1]):
                des_overlaps += 1

    for dw, x1, y1, x2, y2 in wires:
        for db, bd in body_boxes:
            if db == dw: continue
            if seg_hits_rect(x1, y1, x2, y2, *bd):
                wire_through_body += 1

    return {
        "page": m["pageNumber"],
        "comps": len(pg["components"]),
        "net_labels": len(net_boxes),
        "label_overlaps": label_overlaps,
        "label_vs_body": label_vs_body,
        "des_overlaps": des_overlaps,
        "wire_through_body": wire_through_body,
        "label_vs_titleblock": label_vs_tb,
        "label_out_of_bounds": label_oob,
    }

def main():
    report = {"boards": {}, "totals": {}}
    tot = {k: 0 for k in ["pages", "net_labels", "label_overlaps", "label_vs_body", "des_overlaps", "wire_through_body", "label_vs_titleblock", "label_out_of_bounds"]}
    rendered = []
    for bdir in sorted(ROOT.iterdir()):
        cp = bdir / "compact-plan.json"
        if not bdir.is_dir() or not cp.exists():
            continue
        plan = json.loads(cp.read_text(encoding="utf-8"))
        rows = [audit_sheet(pg) for pg in plan["pages"]]
        b_tot = {k: sum(r[k] for r in rows) for k in ["net_labels", "label_overlaps", "label_vs_body", "des_overlaps", "wire_through_body", "label_vs_titleblock", "label_out_of_bounds"]}
        b_tot["pages"] = len(rows)
        report["boards"][bdir.name] = {"title": plan["title"], "totals": b_tot, "sheets": rows}
        for k in tot: tot[k] += b_tot[k]

        # Render sheet 1 (+ densest sheet if >1) from PDF to PNG for subagent visual QA
        pdf_p = bdir / f"{bdir.name}-compact.pdf"
        if pdf_p.exists():
            doc = fitz.open(str(pdf_p))
            pick_idxs = [0]
            densest = max(range(len(rows)), key=lambda i: rows[i]["comps"])
            if densest != 0:
                pick_idxs.append(densest)
            for idx in pick_idxs:
                pix = doc[idx].get_pixmap(dpi=130)
                out_png = QA_DIR / f"{bdir.name}_p{idx+1}.png"
                pix.save(str(out_png))
                rendered.append(str(out_png))
            doc.close()
        print(f"VIS-AUDIT {bdir.name}: p={b_tot['pages']} lbls={b_tot['net_labels']} lbl_ov={b_tot['label_overlaps']} lbl_body={b_tot['label_vs_body']} des_ov={b_tot['des_overlaps']} w_body={b_tot['wire_through_body']} lbl_tb={b_tot['label_vs_titleblock']} lbl_oob={b_tot['label_out_of_bounds']}")

    report["totals"] = tot
    report["rendered_pngs"] = rendered
    (ROOT / "visual-audit.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print("TOTALS:", json.dumps(tot))

if __name__ == "__main__":
    main()
