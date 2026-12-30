#!/usr/bin/env python3
"""
离线布局先验蒸馏脚本（零第三方依赖）：
批量扫描 awesome-kicad-projects 中精选的高质量 .kicad_pcb 文件，
统计真实工程师的器件间距分布（P50 / P90），输出到 knowledge/layout-priors.json，
实现「KiCad 高质量工程布局经验 -> 嘉立创EDA Skill」跨平台迁移。

用法：python distill/extract_kicad_priors.py <kicad_projects_dir> knowledge/layout-priors.json
"""
import json
import math
import re
import statistics
import sys
from pathlib import Path

FP_SPLIT_RE = re.compile(r"\((?:footprint|module)\s+")
AT_RE = re.compile(r"\(at\s+(-?[\d.]+)\s+(-?[\d.]+)")
REF_RE = re.compile(r'(?:\(fp_text\s+reference|\(property\s+"Reference")\s+"?([A-Za-z]+\d+)"?')
NET_RE = re.compile(r'\(net\s+\d+\s+"([^"]+)"\)')


def classify_ref(ref: str) -> str:
    m = re.match(r"[A-Za-z]+", ref.upper())
    p = m.group(0) if m else ""
    if p in ("U", "IC"):
        return "IC"
    if p == "C":
        return "CAP"
    if p in ("Y", "X", "XTAL"):
        return "XTAL"
    if p == "L":
        return "IND"
    if p in ("J", "P", "CN", "USB"):
        return "CONN"
    if p in ("D", "ESD", "TVS"):
        return "DIODE"
    return "OTHER"


def parse_pcb(pcb_path: Path):
    text = pcb_path.read_text(encoding="utf-8", errors="ignore")
    parts = FP_SPLIT_RE.split(text)[1:]
    comps = []
    for chunk in parts:
        at_m = AT_RE.search(chunk[:600])
        ref_m = REF_RE.search(chunk[:1200])
        if not at_m or not ref_m:
            continue
        x, y = float(at_m.group(1)), float(at_m.group(2))
        ref = ref_m.group(1)
        nets = {
            n
            for n in NET_RE.findall(chunk)
            if n and not n.upper().startswith(("GND", "AGND", "DGND", "PGND", "NC", "UNCONNECTED"))
        }
        comps.append({"ref": ref, "kind": classify_ref(ref), "x": x, "y": y, "nets": nets})
    return comps


def summarize(values):
    if not values:
        return None
    s = sorted(values)
    p90 = s[min(len(s) - 1, int(len(s) * 0.9))]
    return {
        "samples": len(s),
        "p50_mm": round(statistics.median(s), 2),
        "p90_mm": round(p90, 2),
    }


def main():
    if len(sys.argv) < 3:
        print("用法: python distill/extract_kicad_priors.py <kicad_dir> <output_json>")
        sys.exit(1)

    root = Path(sys.argv[1])
    out_path = Path(sys.argv[2])
    buckets = {
        "CAP_to_IC_power": [],
        "XTAL_to_IC": [],
        "IND_to_IC_power": [],
        "DIODE_to_CONN_esd": [],
    }

    pcb_files = list(root.rglob("*.kicad_pcb"))
    for pcb in pcb_files:
        comps = parse_pcb(pcb)
        ics = [c for c in comps if c["kind"] == "IC"]
        conns = [c for c in comps if c["kind"] == "CONN"]

        for c in comps:
            if not c["nets"]:
                continue
            if c["kind"] in ("CAP", "XTAL", "IND"):
                linked = [
                    math.hypot(c["x"] - ic["x"], c["y"] - ic["y"])
                    for ic in ics
                    if c["nets"] & ic["nets"]
                ]
                if not linked:
                    continue
                d = min(linked)
                if d > 40.0:
                    continue
                if c["kind"] == "CAP":
                    buckets["CAP_to_IC_power"].append(d)
                elif c["kind"] == "XTAL":
                    buckets["XTAL_to_IC"].append(d)
                elif c["kind"] == "IND":
                    buckets["IND_to_IC_power"].append(d)
            elif c["kind"] == "DIODE":
                linked = [
                    math.hypot(c["x"] - cn["x"], c["y"] - cn["y"])
                    for cn in conns
                    if c["nets"] & cn["nets"]
                ]
                if linked and min(linked) <= 25.0:
                    buckets["DIODE_to_CONN_esd"].append(min(linked))

    result = {
        "scanned_boards": len(pcb_files),
        "priors": {k: summarize(v) for k, v in buckets.items()},
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"扫描 {len(pcb_files)} 块 PCB，已输出布局先验至: {out_path.as_posix()}")


if __name__ == "__main__":
    main()
