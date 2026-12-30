from pathlib import Path
import json
import math
import re

base = Path(__file__).resolve().parent


def load(name):
    j = json.loads((base / f"{name}.json").read_text("utf-8-sig"))
    return j.get("value", j)


sch = load("rearSch")
assert sch["drc"] == [], f"ERC not empty: {sch['drc']}"

dr = load("rearFinalDR")
assert dr["state"] == "passed", f"DR state not passed: {dr['state']}"
assert dr["count"] == 0, f"DRC count != 0: {dr['count']}"
assert dr["air"] == 0, f"ratlines != 0: {dr['air']}"
assert dr["parts"] == 71, f"parts != 71: {dr['parts']}"

cap = load("capture")
p = cap.get("project", cap)["pcb"]
parts = {f["designator"]: f for f in p["footprints"]}
assert len(parts) == len(p["footprints"]) == 71, f"footprint count mismatch: {len(parts)}"

j = parts["J2"]
assert j["layer"] == "BOTTOM", f"J2 layer != BOTTOM: {j['layer']}"
labels = ["GND", "3V3", "SCL", "SDA", "RES", "DC", "CS", "BLK"]
expected_nets = ["GND", "3V3", "SPI_SCK", "SPI_MOSI", "LCD_RST", "LCD_DC", "LCD_CS", "LCD_BLK"]
for i, a in enumerate(sorted(j["pads"], key=lambda a: -a["x"])):
    assert a["number"] == str(i + 1), f"J2 pad number mismatch: {a}"
    assert abs(a["x"] - 8.89 + i * 2.54) < 0.01, f"J2 pad x mismatch: {a}"
    assert a["net"] == expected_nets[i], f"J2 pad net mismatch: {a['net']} != {expected_nets[i]}"
    assert any(
        t["text"] == labels[i] and abs(t["y"] - 48.95) < 0.05 and abs(t["x"] - j["x"] - a["x"]) < 0.6
        for t in p["silkTexts"]
    ), f"Missing bottom silk label {labels[i]} for J2 pad {i+1}"

for f in parts.values():
    if f["layer"] == "BOTTOM" and f != j:
        assert f["y"] + max(f["width"], f["height"]) / 2 < j["y"] - 43.72 + 2, f"SMD projection collision: {f['designator']}"
print("Rear connector pin order, bottom silk labels, provisional SMD projection check PASSED")

b = load("rearFinalPCB")
s = sch["net"].replace("\r", "")
for comp in b["parts"]:
    r, u, k = comp["des"], comp["uid"], comp["lcsc"]
    assert f"DESIGNATOR\n{r}\n" in s, f"Missing designator in netlist: {r}"
    t = s.split("DESIGNATOR\n" + r + "\n")[1].split("\n]")[0]
    assert f"Unique ID\n{u}\n" in t, f"Unique ID mismatch for {r}: {u}"
    assert f"Supplier Part\n{k}\n" in t, f"Supplier Part mismatch for {r}: {k}"
print("71 designators, unique IDs, and supplier codes PASSED")

# Check zero-via critical nets & improved nets
for n in ("USB_DM", "USB_DP", "D-", "D+", "UART_TX", "SW"):
    lines = [l for l in b["lines"] if l[1] == n]
    via_cnt = sum(1 for v in p["vias"] if v["net"] == n)
    tot_len = round(sum(math.hypot(l[5] - l[3], l[6] - l[4]) for l in lines), 3)
    print(f"  {n}: {tot_len} mm, {via_cnt} vias, layers={sorted(set(l[2] for l in lines))}")
    assert all(l[2] == 1 for l in lines), f"{n} not 100% TOP layer!"
    assert via_cnt == 0, f"{n} has {via_cnt} vias (expected 0)!"

for n in ("SPI_MOSI", "LCD_CS"):
    via_cnt = sum(1 for v in p["vias"] if v["net"] == n)
    print(f"  {n}: {via_cnt} vias (limit <= 2)")
    assert via_cnt <= 2, f"{n} exceeded 2 vias: {via_cnt}"

# Check no unexpected workbench errors/warnings beyond PCB-VIA-LIMIT-01
audit = load("audit")
findings = audit.get("findings", [])
findings_we = [f for f in findings if f.get("severity") in ("error", "warning")]
dead_stubs = [f for f in findings if f.get("code") == "DFM-DEAD-01"]
si_diff = [f for f in findings if str(f.get("code", "")).startswith("SI-DIFF-")]
print("Workbench summary:", audit["summary"])
print("Workbench warnings/errors:", [(f.get("code"), f.get("severity"), f.get("title")) for f in findings_we])
print("DFM-DEAD-01 count:", len(dead_stubs), "| SI-DIFF-* count:", len(si_diff))
assert audit["summary"]["errors"] == 0, f"Workbench errors != 0: {audit['summary']}"
assert audit["summary"]["warnings"] <= 1, f"Workbench warnings > 1: {findings_we}"
for f in findings_we:
    assert f.get("code") == "PCB-VIA-LIMIT-01", f"Unexpected warning/error: {f}"
assert len(dead_stubs) == 0, f"DFM-DEAD-01 stubs remain: {dead_stubs}"
assert len(si_diff) == 0, f"SI-DIFF-* findings remain: {si_diff}"
print("ALL hand-v3 verify_v3.py assertions PASSED!")
