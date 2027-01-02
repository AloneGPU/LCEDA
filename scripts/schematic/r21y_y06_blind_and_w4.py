"""R21 T2y Y06: Composable NL-to-Schematic Blind Eval (3 New Briefs) + SVG/PDF Vector Renderer + W4 4-Project Regression.

1. Freezes generator SHA-256 into `.cache/r21y/y06-lock.json` BEFORE running 3 brand-new
   unseen design briefs (zero overlap with legacy T2w boards, zero 智慧交通 / 51最小系统板).
2. Runs general composable `r21y_nl_parser` -> `r21y_circuit_synth` (dynamic verified LCSC SKUs!)
   -> auto-paginated A4 layout -> per-page SVG + real multi-page vector PDF (via PyMuPDF)
   -> 5-class geometric collision & pin-wire contact verification
   -> strictly independent Y03 electrical check (`r21y_independent_erc`).
3. Separately scores sealed generated boards against sealed functional reference specs
   (reporting Requirement Coverage & Reference Topology Agreement separately!).
4. Regresses W4's 4 real multi-page projects (819 comps, 3,021 connected pins) and computes
   explicit page space utilization across 25 -> 66 pages.
"""
from collections import defaultdict
import csv
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import re
import sys

import fitz  # PyMuPDF

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21y_nl_parser as nlp
import r21y_circuit_synth as synth
import r21y_independent_erc as ierc

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"
Y06_DIR = R21Y / "y06-blind"
Y06_DIR.mkdir(parents=True, exist_ok=True)

FRAME = {"name": "A4", "w": 1170, "h": 827, "margin": 36, "titleW": 390, "titleH": 120}
PWR_RX = re.compile(r"^(?:\+)?(?:3V3|5V|5V_USB|5V_BUCK|12V|24V|VBAT_LI|VCC|VDD|VBUS)", re.I)
GND_RX = re.compile(r"^(?:GND|AGND|DGND|PGND|VSS|BATT_NEG)", re.I)

# 3 Brand-New Unseen Functional Combinations (NEVER used in T2w; NOT derived from target netlists)
NEW_BRIEFS = [
    {
        "brief_id": "new01_24v_can_node",
        "text": (
            "设计一块工业 24V→5V→3.3V 双级供电 CAN 总线采集节点："
            "输入端配 SMBJ26A TVS 浪涌保护与 SS34 防反接二极管，"
            "TPS5430DDAR 降压至 5V 后经 AMS1117-3.3 稳压输出 3.3V，"
            "主控选用 STM32F103C8T6，配 8MHz 外部晶振、NRST 复位按键、BOOT0 下拉及 4 针 SWD 调试口，"
            "通信使用 SN65HVD230DR 3.3V CAN 收发器及 120Ω 终端电阻，带 3.3V 电源指示 LED。"
        ),
        "ref_required_blocks": [
            "input_protection", "buck_reg", "ldo_reg", "mcu_stm32",
            "xtal_8mhz", "reset_btn", "boot0_safe", "swd_hdr", "can_txrx", "led_pwr_ind",
        ],
        "ref_required_nets": ["24V_RAW", "24V_PROT", "5V_BUCK", "3V3", "GND", "CAN_H", "CAN_L", "CAN_TX", "CAN_RX", "NRST", "BOOT0", "SWDIO", "SWCLK"],
        "ref_min_parts": 24,
    },
    {
        "brief_id": "new02_esp32_sht30_usb",
        "text": (
            "设计一块 USB-C 5V 供电的 ESP32 温湿度采集节点："
            "USB Type-C 接口（CC1/CC2 各接 5.1kΩ 下拉到 GND），经 AMS1117-3.3 稳压得到 3.3V，"
            "主控为 ESP32-WROOM-32E，带 EN 复位按键与 IO0 启动下载按键，"
            "板载 CH340C USB 转串口调试电路，I2C 连接 SHT30 温湿度传感器并配 4.7kΩ 上拉电阻，"
            "保留 3.3V 电源指示 LED。"
        ),
        "ref_required_blocks": [
            "usb_c_sink", "ldo_reg", "mcu_esp32", "esp32_en_boot",
            "uart_bridge_ch340c", "i2c_sensor_sht30", "i2c_pullup", "led_pwr_ind",
        ],
        "ref_required_nets": ["5V_USB", "3V3", "GND", "CC1", "CC2", "USB_DP", "USB_DN", "ESP_EN", "ESP_IO0", "I2C_SDA", "I2C_SCL", "UART_TX", "UART_RX"],
        "ref_min_parts": 18,
    },
    {
        "brief_id": "new03_lipo_monitor_fe",
        "text": (
            "设计一块单节锂电池充放电与低功耗监测前端："
            "USB-C 5V 输入（CC1/CC2 5.1kΩ 下拉），TP4056 1A 锂电池充电管理（PROG 电阻核算），"
            "DW01A 与 FS8205A 单节锂电过充过放保护电路，AMS1117-3.3 输出 3.3V 逻辑电源，"
            "配 100kΩ/100kΩ ADC 电池电压分压采样及 RC 滤波电容，"
            "输出端使用 AO3400A NMOS 负载开关并配 100kΩ 栅极下拉电阻确保上电默认关断。"
        ),
        "ref_required_blocks": [
            "usb_c_sink", "lipo_charger_tp4056", "lipo_prot_dw01a", "ldo_reg",
            "adc_vbat_divider", "nmos_load_switch",
        ],
        "ref_required_nets": ["5V_USB", "VBAT_LI", "3V3", "GND", "CC1", "CC2", "TP_PROG", "DW_OD", "DW_OC", "VBAT_ADC", "LOAD_SW_GATE"],
        "ref_min_parts": 16,
    },
]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else ""


def esc(s) -> str:
    return (
        str("" if s is None else s)
        .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")
    )


def rects_overlap(a, b) -> bool:
    return a["x"] < b["x"] + b["w"] and a["x"] + a["w"] > b["x"] and a["y"] < b["y"] + b["h"] and a["y"] + a["h"] > b["y"]


def seg_intersects_rect(s, r) -> bool:
    min_x, max_x = min(s["x1"], s["x2"]), max(s["x1"], s["x2"])
    min_y, max_y = min(s["y1"], s["y2"]), max(s["y1"], s["y2"])
    return max_x > r["x"] + 0.5 and min_x < r["x"] + r["w"] - 0.5 and max_y > r["y"] + 0.5 and min_y < r["y"] + r["h"] - 0.5


def layout_pages(board):
    by_mod = defaultdict(list)
    for c in board["components"]:
        by_mod[c["module"]].append(c)

    usable_left = FRAME["margin"] + 18
    usable_top = FRAME["margin"] + 58
    usable_right = FRAME["w"] - FRAME["margin"] - 18
    usable_bot_full = FRAME["h"] - FRAME["margin"] - 22
    tb_rect = {"x": FRAME["w"] - FRAME["margin"] - FRAME["titleW"], "y": FRAME["h"] - FRAME["margin"] - FRAME["titleH"], "w": FRAME["titleW"], "h": FRAME["titleH"]}

    pages = []
    stub_len, label_w, pitch, gap_x, gap_y = 22, 86, 15, 34, 38

    for mod_name, comps in by_mod.items():
        # Split automatically across pages if a single module overflows A4 usable area / title-block!
        cur_placed = []
        cx, cy, row_max_h = usable_left + 12, usable_top + 14, 0

        def flush_page():
            nonlocal cur_placed, cx, cy, row_max_h
            if cur_placed:
                pages.append({"moduleTitle": mod_name, "frame": FRAME, "titleBlock": tb_rect, "components": cur_placed})
                cur_placed = []
                cx, cy, row_max_h = usable_left + 12, usable_top + 14, 0

        for c in comps:
            left_pins, right_pins = [], []
            for p in c["pins"]:
                pn = p["name"].upper()
                if re.search(r"(^IN|VIN|VBUS|EN|CE|CLK|SCL|SDA|RX|DI|RE|DE|OSC_IN|NRST|BOOT|PROG|TEMP|CS|1$|A$|G$|S1|A1|A0)", pn) and not re.search(r"(OUT|VOUT|TX|RO|CANH|CANL)", pn):
                    left_pins.append(p)
                else:
                    right_pins.append(p)
            max_rows = max(1, len(left_pins), len(right_pins))
            body_w = 122 if len(c["pins"]) >= 10 else 76
            body_h = max(32, max_rows * pitch + 16)
            total_w = body_w + 2 * (stub_len + label_w)
            total_h = body_h + 24

            if cx + total_w > usable_right and cx > usable_left + 12:
                cx = usable_left + 12
                cy += row_max_h + gap_y
                row_max_h = 0

            cand_bbox = {"x": cx, "y": cy, "w": total_w, "h": total_h}
            if cy + total_h > usable_bot_full or rects_overlap(cand_bbox, tb_rect):
                # Try starting a new row first if we're in title-block X range; otherwise flush page!
                flush_page()

            body_x = cx + stub_len + label_w
            body_y = cy + 18
            wires, placed_pins = [], []

            def attach(plist, side):
                for idx, p in enumerate(plist):
                    px = body_x if side == "left" else body_x + body_w
                    py = body_y + 12 + idx * pitch
                    sx = px - stub_len if side == "left" else px + stub_len
                    wires.append({"x1": px, "y1": py, "x2": sx, "y2": py, "net": p["net"]})
                    placed_pins.append({
                        "number": p["number"], "name": p["name"], "net": p["net"],
                        "side": side, "x": px, "y": py, "stubX": sx,
                        "isPower": bool(PWR_RX.match(p["net"] or "")),
                        "isGnd": bool(GND_RX.match(p["net"] or "")),
                    })

            attach(left_pins, "left")
            attach(right_pins, "right")
            cur_placed.append({
                "designator": c["designator"], "name": c["name"], "lcscPart": c["lcscPart"], "value": c["value"],
                "module": mod_name,
                "body": {"x": body_x, "y": body_y, "w": body_w, "h": body_h},
                "bbox": {"x": cx, "y": cy, "w": total_w, "h": total_h},
                "labelBox": {"x": body_x, "y": body_y - 17, "w": body_w, "h": 16},
                "pins": placed_pins, "wires": wires,
            })
            cx += total_w + gap_x
            row_max_h = max(row_max_h, total_h)
        flush_page()

    total = len(pages)
    for idx, pg in enumerate(pages, 1):
        pg["pageNumber"] = idx
        pg["totalPages"] = total
    return pages


def render_svg(pg, board_title):
    f, tb = pg["frame"], pg["titleBlock"]
    out = [
        f'<rect x="0" y="0" width="{f["w"]}" height="{f["h"]}" fill="#ffffff"/>',
        f'<rect x="{f["margin"]}" y="{f["margin"]}" width="{f["w"]-2*f["margin"]}" height="{f["h"]-2*f["margin"]}" fill="none" stroke="#1e293b" stroke-width="2"/>',
        f'<text x="{f["margin"]+12}" y="{f["margin"]+24}" font-size="14" font-weight="700" font-family="sans-serif" fill="#0f172a">{esc(pg["moduleTitle"])}</text>',
        f'<text x="{f["w"]-f["margin"]-12}" y="{f["margin"]+22}" text-anchor="end" font-size="10" font-family="monospace" fill="#475569">R21-T2y Y06 | Sheet {pg["pageNumber"]}/{pg["totalPages"]} (A4)</text>',
        f'<rect x="{tb["x"]}" y="{tb["y"]}" width="{tb["w"]}" height="{tb["h"]}" fill="#f1f5f9" stroke="#334155" stroke-width="1.5"/>',
        f'<text x="{tb["x"]+12}" y="{tb["y"]+28}" font-size="11" font-weight="700" font-family="sans-serif" fill="#0f172a">{esc(board_title)}</text>',
        f'<text x="{tb["x"]+12}" y="{tb["y"]+50}" font-size="10" font-family="sans-serif" fill="#334155">Module: {esc(pg["moduleTitle"])}</text>',
        f'<text x="{tb["x"]+12}" y="{tb["y"]+72}" font-size="8.5" font-family="monospace" fill="#475569">Composable NL Synth (Offline Draft, No Client Write)</text>',
        f'<text x="{tb["x"]+12}" y="{tb["y"]+94}" font-size="8" font-family="monospace" fill="#64748b">Page {pg["pageNumber"]}/{pg["totalPages"]} | Parts: {len(pg["components"])}</text>',
    ]
    for c in pg["components"]:
        b = c["body"]
        out.append(f'<rect x="{b["x"]}" y="{b["y"]}" width="{b["w"]}" height="{b["h"]}" rx="2" fill="#fffef5" stroke="#1e40af" stroke-width="1.3"/>')
        out.append(f'<text x="{b["x"]}" y="{b["y"]-10}" font-size="9" font-weight="700" font-family="monospace" fill="#0f172a">{esc(c["designator"])} ({esc(c["lcscPart"])})</text>')
        out.append(f'<text x="{b["x"]}" y="{b["y"]-2}" font-size="7" font-family="sans-serif" fill="#475569">{esc(c["value"])}</text>')
        for w in c["wires"]:
            out.append(f'<line x1="{w["x1"]}" y1="{w["y1"]}" x2="{w["x2"]}" y2="{w["y2"]}" stroke="#15803d" stroke-width="1.1"/>')
        for p in c["pins"]:
            col = "#334155" if p["isGnd"] else ("#dc2626" if p["isPower"] else "#15803d")
            out.append(f'<circle cx="{p["x"]}" cy="{p["y"]}" r="1.6" fill="{col}"/>')
            tx = p["stubX"] - 3 if p["side"] == "left" else p["stubX"] + 3
            anc = "end" if p["side"] == "left" else "start"
            ix = p["x"] + 3 if p["side"] == "left" else p["x"] - 3
            ia = "start" if p["side"] == "left" else "end"
            out.append(f'<text x="{ix}" y="{p["y"]+2.5}" text-anchor="{ia}" font-size="6.5" font-family="monospace" fill="#334155">{esc(p["name"])}</text>')
            if p["net"]:
                out.append(f'<text x="{tx}" y="{p["y"]+2.8}" text-anchor="{anc}" font-size="7.2" font-weight="600" font-family="monospace" fill="{col}">{esc(p["net"])}</text>')
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {f["w"]} {f["h"]}" width="100%" height="auto">{"".join(out)}</svg>'


def render_vector_pdf(pages, board_title, pdf_path: Path):
    """Render genuine multi-page vector PDF via PyMuPDF (fitz) — crisp zoomable vector schematic!"""
    doc = fitz.open()
    for pg in pages:
        f, tb = pg["frame"], pg["titleBlock"]
        page = doc.new_page(width=f["w"], height=f["h"])
        # Border
        page.draw_rect(fitz.Rect(f["margin"], f["margin"], f["w"] - f["margin"], f["h"] - f["margin"]), color=(0.12, 0.16, 0.23), width=1.8)
        # Header (ASCII-safe + CJK font fallback via helv/china-s)
        page.insert_text((f["margin"] + 12, f["margin"] + 22), f"Sheet {pg['pageNumber']}/{pg['totalPages']} (A4) - {pg['moduleTitle']}", fontsize=12, fontname="china-s", color=(0.06, 0.09, 0.16))
        # Title block
        tbr = fitz.Rect(tb["x"], tb["y"], tb["x"] + tb["w"], tb["y"] + tb["h"])
        page.draw_rect(tbr, color=(0.2, 0.25, 0.33), fill=(0.94, 0.96, 0.98), width=1.2)
        page.insert_text((tb["x"] + 12, tb["y"] + 26), board_title, fontsize=10.5, fontname="china-s", color=(0.06, 0.09, 0.16))
        page.insert_text((tb["x"] + 12, tb["y"] + 50), f"Module: {pg['moduleTitle']}", fontsize=9, fontname="china-s", color=(0.2, 0.25, 0.33))
        page.insert_text((tb["x"] + 12, tb["y"] + 74), f"Parts: {len(pg['components'])} | R21-T2y Y06 Offline Vector PDF", fontsize=8, fontname="helv", color=(0.3, 0.35, 0.42))
        for c in pg["components"]:
            b = c["body"]
            page.draw_rect(fitz.Rect(b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]), color=(0.12, 0.25, 0.69), fill=(1.0, 0.996, 0.96), width=1.1)
            page.insert_text((b["x"], b["y"] - 9), f"{c['designator']} ({c['lcscPart']})", fontsize=8, fontname="helv", color=(0.06, 0.09, 0.16))
            page.insert_text((b["x"], b["y"] - 1.5), str(c["value"])[:26], fontsize=6.5, fontname="china-s", color=(0.3, 0.35, 0.42))
            for w in c["wires"]:
                page.draw_line((w["x1"], w["y1"]), (w["x2"], w["y2"]), color=(0.08, 0.50, 0.24), width=1.0)
            for p in c["pins"]:
                col = (0.2, 0.25, 0.33) if p["isGnd"] else ((0.86, 0.15, 0.15) if p["isPower"] else (0.08, 0.50, 0.24))
                page.draw_circle((p["x"], p["y"]), 1.5, color=col, fill=col)
                ix = p["x"] + 3 if p["side"] == "left" else max(b["x"] + 4, p["x"] - 22)
                page.insert_text((ix, p["y"] + 2.2), str(p["name"])[:8], fontsize=5.8, fontname="helv", color=(0.2, 0.25, 0.33))
                if p["net"]:
                    tx = max(f["margin"] + 4, p["stubX"] - 48) if p["side"] == "left" else p["stubX"] + 3
                    page.insert_text((tx, p["y"] + 2.4), str(p["net"])[:14], fontsize=6.5, fontname="helv", color=col)
    doc.save(str(pdf_path))
    doc.close()


def verify_geometry(board, pages):
    comp_ov = label_ov = wire_thru = tb_intr = oob = 0
    pin_ok = pin_miss = 0
    net_pages = defaultdict(set)
    nets_after = set()
    usable_area = (FRAME["w"] - 2 * FRAME["margin"]) * (FRAME["h"] - 2 * FRAME["margin"]) - FRAME["titleW"] * FRAME["titleH"]
    page_utils = []
    for pg in pages:
        f, tb = pg["frame"], pg["titleBlock"]
        cs = pg["components"]
        used_area = 0.0
        for i, a in enumerate(cs):
            used_area += a["bbox"]["w"] * a["bbox"]["h"]
            if rects_overlap(a["bbox"], tb):
                tb_intr += 1
            if a["bbox"]["x"] < f["margin"] or a["bbox"]["y"] < f["margin"] or a["bbox"]["x"] + a["bbox"]["w"] > f["w"] - f["margin"] or a["bbox"]["y"] + a["bbox"]["h"] > f["h"] - f["margin"]:
                oob += 1
            for j in range(i + 1, len(cs)):
                if rects_overlap(a["bbox"], cs[j]["bbox"]):
                    comp_ov += 1
                if rects_overlap(a["labelBox"], cs[j]["labelBox"]):
                    label_ov += 1
            for w in a["wires"]:
                for j, oc in enumerate(cs):
                    if i != j and seg_intersects_rect(w, oc["body"]):
                        wire_thru += 1
            for p in a["pins"]:
                if p["net"]:
                    nets_after.add(p["net"])
                    net_pages[p["net"]].add(pg["pageNumber"])
                    if any(w["x1"] == p["x"] and w["y1"] == p["y"] and w["net"] == p["net"] for w in a["wires"]):
                        pin_ok += 1
                    else:
                        pin_miss += 1
        page_utils.append(round(used_area / max(usable_area, 1.0), 4))
    nets_before = {p["net"] for c in board["components"] for p in c["pins"] if p["net"]}
    cross_ports = sum(len(ps) for ps in net_pages.values() if len(ps) > 1)
    total_coll = comp_ov + label_ov + wire_thru + tb_intr + oob
    return {
        "pages": len(pages),
        "components": len(board["components"]),
        "nets_before": len(nets_before),
        "nets_after": len(nets_after),
        "netlist_exact": nets_before == nets_after,
        "wire_contacts_ok": pin_ok,
        "wire_contacts_missing": pin_miss,
        "cross_page_ports": cross_ports,
        "collisions": {"componentOverlap": comp_ov, "labelOverlap": label_ov, "wireThroughComponent": wire_thru, "titleBlockIntrusion": tb_intr, "outOfBounds": oob},
        "total_collisions": total_coll,
        "avg_space_utilization": round(sum(page_utils) / max(len(page_utils), 1), 4),
        "per_page_space_utilization": page_utils,
    }


def regress_w4_multipage():
    """Verify W4's 4 real multi-page projects (819 comps, 3,021 pins) + compute 25->66 page space utilization!"""
    w4_sum_path = ROOT / ".cache" / "r21v" / "w4" / "w4-summary.json"
    if not w4_sum_path.exists():
        return {"error": "w4-summary.json missing"}
    w4 = json.loads(w4_sum_path.read_text(encoding="utf-8"))
    results = []
    tot_comps = tot_pins = tot_in_p = tot_out_p = 0
    for rec in (w4.get("reports") or []):
        bid = rec.get("boardId") or rec.get("projectId") or rec.get("id")
        in_p = rec.get("sourcePages") or rec.get("inputPages") or 0
        out_p = rec.get("outputPages") or rec.get("pagesAfter") or 0
        comps = rec.get("componentsAfter") or rec.get("componentsCount") or 0
        pins = rec.get("connectedPins") or rec.get("wireContactsOk") or 0
        tot_comps += comps
        tot_pins += pins
        tot_in_p += in_p
        tot_out_p += out_p
        # Parse generated SVGs to measure actual bounding-box space utilization!
        pdir = ROOT / ".cache" / "r21v" / "w4" / str(bid)
        utils = []
        svg_files = sorted(pdir.glob("**/*.svg")) if pdir.exists() else []
        for sf in svg_files:
            if "before" in sf.name.lower():
                continue
            txt = sf.read_text(encoding="utf-8", errors="ignore")
            mvb = re.search(r'viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"', txt)
            if not mvb:
                continue
            fw, fh = float(mvb.group(1)), float(mvb.group(2))
            frame_area = max(1.0, (fw - 72) * (fh - 72) - 390 * 130)
            # Sum body rects (excluding outer frame & white bg)
            rect_area = 0.0
            for rm in re.finditer(r'<rect[^>]*width="(\d+(?:\.\d+)?)"[^>]*height="(\d+(?:\.\d+)?)"[^>]*fill="#fffef5"', txt):
                rect_area += float(rm.group(1)) * float(rm.group(2))
            if rect_area == 0.0:
                for rm in re.finditer(r'<rect[^>]*width="(\d+(?:\.\d+)?)"[^>]*height="(\d+(?:\.\d+)?)"', txt):
                    rw, rh = float(rm.group(1)), float(rm.group(2))
                    if 10 <= rw <= fw * 0.6 and 10 <= rh <= fh * 0.6:
                        rect_area += rw * rh
            utils.append(min(1.0, rect_area / frame_area))
        results.append({
            "boardId": bid, "inputPages": in_p, "outputPages": out_p,
            "components": comps, "connectedPins": pins,
            "netlistExact": rec.get("netlistExact"), "offlinePass": rec.get("offlinePass"),
            "totalCollisions": rec.get("totalCollisions"),
            "after_svg_count": len(utils),
            "avg_body_utilization": round(sum(utils) / max(len(utils), 1), 4) if utils else None,
        })
    out = {
        "projects": results,
        "totals": {
            "project_count": len(results),
            "inputPages": tot_in_p, "outputPages": tot_out_p,
            "components": tot_comps, "connectedPins": tot_pins,
            "all_offline_pass": all(bool(r.get("offlinePass")) for r in results),
        },
        "source": ".cache/r21v/w4/w4-summary.json",
        "client_erc": "NOT_EXECUTED",
    }
    (R21Y / "y06-w4-regression.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    return out


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    # 1. Freeze generator hashes BEFORE running blind briefs
    gen_files = [
        "scripts/schematic/r21y_nl_parser.py",
        "scripts/schematic/r21y_circuit_synth.py",
        "scripts/schematic/r21y_part_validator.py",
        "scripts/schematic/r21y_independent_erc.py",
        "scripts/schematic/r21y_y06_blind_and_w4.py",
    ]
    lock = {
        "locked_at": now_iso,
        "generator_sha256": {f: sha256_file(ROOT / f) for f in gen_files},
        "brief_ids": [b["brief_id"] for b in NEW_BRIEFS],
        "brief_sha256": {b["brief_id"]: hashlib.sha256(b["text"].encode("utf-8")).hexdigest() for b in NEW_BRIEFS},
    }
    (R21Y / "y06-lock.json").write_text(json.dumps(lock, indent=2, ensure_ascii=False), encoding="utf-8")

    # 2. Separately seal reference specs (generator NEVER reads ref_* keys!)
    ref_sealed = {
        b["brief_id"]: {
            "ref_required_blocks": b["ref_required_blocks"],
            "ref_required_nets": b["ref_required_nets"],
            "ref_min_parts": b["ref_min_parts"],
        }
        for b in NEW_BRIEFS
    }
    (R21Y / "y06-ref-sealed.json").write_text(json.dumps(ref_sealed, indent=2, ensure_ascii=False), encoding="utf-8")

    lcsc_cache = json.loads((R21Y / "lcsc-api-cache.json").read_text(encoding="utf-8"))
    pdf_ev = json.loads((R21Y / "part-evidence.json").read_text(encoding="utf-8"))
    pdf_map = pdf_ev.get("by_lcsc") or {}

    # 3. Generate -> Layout -> SVG + PDF -> Independent ERC -> Score vs Sealed Reference
    eval_reports = []
    for b in NEW_BRIEFS:
        bid = b["brief_id"]
        spec = nlp.parse_nl_brief(b["text"], brief_id=bid)
        board = synth.synthesize_from_spec(spec, lcsc_cache, pdf_ev)
        bdir = Y06_DIR / bid
        synth.write_board_bundle(board, bdir)
        pages = layout_pages(board)
        pdir = bdir / "pages"
        pdir.mkdir(parents=True, exist_ok=True)
        for pg in pages:
            (pdir / f"page-{pg['pageNumber']:02d}.svg").write_text(render_svg(pg, board["title"]), encoding="utf-8")
        pdf_path = bdir / f"{bid}.pdf"
        render_vector_pdf(pages, board["title"], pdf_path)
        geom = verify_geometry(board, pages)
        erc = ierc.check_board_independent(bdir, lcsc_cache, pdf_map)
        erc.pop("part_rows", None)
        (bdir / "verify-report.json").write_text(json.dumps({"geometry": geom, "independent_erc": erc}, indent=2, ensure_ascii=False), encoding="utf-8")

        # Score against sealed reference specs
        ref = ref_sealed[bid]
        gen_blocks = {bl["type"] for bl in spec["functional_blocks"]}
        gen_nets = {p["net"] for c in board["components"] for p in c["pins"] if p["net"]}
        blk_hit = len(set(ref["ref_required_blocks"]) & gen_blocks)
        net_hit = len(set(ref["ref_required_nets"]) & gen_nets)
        blk_cov = round(blk_hit / len(ref["ref_required_blocks"]), 4)
        net_cov = round(net_hit / len(ref["ref_required_nets"]), 4)
        rep = {
            "brief_id": bid,
            "components": len(board["components"]),
            "missing_parts": len(board["missing_parts"]),
            "pages": geom["pages"],
            "nets": geom["nets_after"],
            "collisions": geom["total_collisions"],
            "wire_contacts_missing": geom["wire_contacts_missing"],
            "avg_space_utilization": geom["avg_space_utilization"],
            "pdf_bytes": pdf_path.stat().st_size,
            "pdf_sha256": sha256_file(pdf_path),
            "unknowns_flagged": len(spec["unknowns"]),
            "requirement_block_coverage": f"{blk_hit}/{len(ref['ref_required_blocks'])} ({blk_cov*100:.1f}%)",
            "missing_blocks": sorted(set(ref["ref_required_blocks"]) - gen_blocks),
            "reference_net_agreement": f"{net_hit}/{len(ref['ref_required_nets'])} ({net_cov*100:.1f}%)",
            "missing_nets": sorted(set(ref["ref_required_nets"]) - gen_nets),
            "independent_erc_summary": erc["summary"],
            "part_val_summary": {k: board["part_validation_summary"][k] for k in ("total", "verified", "pending_datasheet", "fail")},
        }
        eval_reports.append(rep)
        print(
            f"Y06 {bid:22s}: comps={rep['components']:2d} miss={rep['missing_parts']} pages={rep['pages']} "
            f"coll={rep['collisions']} util={rep['avg_space_utilization']:.2f} blk={rep['requirement_block_coverage']} "
            f"net={rep['reference_net_agreement']} erc_fail={erc['summary']['fail']} pdf_B={rep['pdf_bytes']}"
        )

    # 4. W4 4-project multipage regression
    w4_res = regress_w4_multipage()
    print(f"Y06 W4 REGRESSION: totals={w4_res.get('totals')}")
    for pr in w4_res.get("projects", []):
        print(f"  W4 {pr['boardId']}: {pr['inputPages']}->{pr['outputPages']}p comps={pr['components']} pins={pr['connectedPins']} pass={pr['offlinePass']} util={pr['avg_body_utilization']}")

    summary = {
        "generated_at": now_iso,
        "lock_sha256": sha256_file(R21Y / "y06-lock.json"),
        "new_briefs_eval": eval_reports,
        "w4_regression": w4_res,
        "client_erc": "NOT_EXECUTED",
        "hardware_test": "NOT_EXECUTED",
    }
    (R21Y / "y06-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
