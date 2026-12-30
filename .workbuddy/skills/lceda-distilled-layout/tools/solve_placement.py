#!/usr/bin/env python3
"""
约束驱动的无碰撞 PCB 布局求解器（输出精确坐标 + PCB_Primitive 画布摆放 JS）。
解决大模型空间几何盲区：
  1. 锁定靠边器件（Type-C / 端子 / 按键 / ESP32 天线边）；
  2. 将去耦电容 / 晶振 / 电感围绕目标 IC 外围就近放置；
  3. 迭代推开 Courtyard 碰撞并吸附到 0.25mm 网格，确保不越过板框；
  4. 生成 lceda-pro 稳定的 PCB_PrimitiveComponent 批量更新脚本。

用法：python tools/solve_placement.py tmp/placement_constraints.json tmp/apply_placement.js
"""
import json
import math
import sys
from pathlib import Path

GRID_MM = 0.25
MARGIN_MM = 2.0


def snap(val: float) -> float:
    return round(val / GRID_MM) * GRID_MM


def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def overlaps(a, b, pad=0.6):
    return (
        abs(a["x"] - b["x"]) < (a["w"] + b["w"]) / 2.0 + pad
        and abs(a["y"] - b["y"]) < (a["h"] + b["h"]) / 2.0 + pad
    )


def solve(spec):
    bw = float(spec.get("board", {}).get("widthMm", 60.0))
    bh = float(spec.get("board", {}).get("heightMm", 50.0))

    items = {}
    for c in spec.get("components", []):
        items[c["ref"]] = {
            "ref": c["ref"],
            "w": float(c.get("widthMm", 4.0)),
            "h": float(c.get("heightMm", 4.0)),
            "x": bw / 2.0,
            "y": bh / 2.0,
            "rotation": float(c.get("rotation", 0)),
            "locked": False,
        }

    # 1. 锁定靠边器件（NORTH/SOUTH/WEST/EAST）
    edge_cursors = {"NORTH": 10.0, "SOUTH": 10.0, "WEST": 10.0, "EAST": 10.0}
    for e in spec.get("edges", []):
        ref = e["ref"]
        if ref not in items:
            continue
        it = items[ref]
        side = str(e.get("edge", "WEST")).upper()
        if side == "WEST":
            it["x"] = MARGIN_MM + it["w"] / 2.0
            it["y"] = clamp(edge_cursors["WEST"], MARGIN_MM + it["h"] / 2.0, bh - MARGIN_MM - it["h"] / 2.0)
            edge_cursors["WEST"] += it["h"] + 4.0
        elif side == "EAST":
            it["x"] = bw - MARGIN_MM - it["w"] / 2.0
            it["y"] = clamp(edge_cursors["EAST"], MARGIN_MM + it["h"] / 2.0, bh - MARGIN_MM - it["h"] / 2.0)
            edge_cursors["EAST"] += it["h"] + 4.0
        elif side == "NORTH":
            it["y"] = MARGIN_MM + it["h"] / 2.0
            it["x"] = clamp(edge_cursors["NORTH"], MARGIN_MM + it["w"] / 2.0, bw - MARGIN_MM - it["w"] / 2.0)
            edge_cursors["NORTH"] += it["w"] + 4.0
        elif side == "SOUTH":
            it["y"] = bh - MARGIN_MM - it["h"] / 2.0
            it["x"] = clamp(edge_cursors["SOUTH"], MARGIN_MM + it["w"] / 2.0, bw - MARGIN_MM - it["w"] / 2.0)
            edge_cursors["SOUTH"] += it["w"] + 4.0
        it["locked"] = True

    # 2. 按功能分组分配初始中心区域
    groups = spec.get("groups", [])
    n_groups = max(1, len(groups))
    cols = max(1, math.ceil(math.sqrt(n_groups)))
    rows = max(1, math.ceil(n_groups / cols))
    cell_w = (bw - 2 * MARGIN_MM) / cols
    cell_h = (bh - 2 * MARGIN_MM) / rows

    for idx, grp in enumerate(groups):
        gx = MARGIN_MM + (idx % cols + 0.5) * cell_w
        gy = MARGIN_MM + (idx // cols + 0.5) * cell_h
        for j, ref in enumerate(grp.get("refs", [])):
            if ref in items and not items[ref]["locked"]:
                angle = (j * 2.39996)
                r = 3.5 * math.sqrt(j)
                items[ref]["x"] = gx + r * math.cos(angle)
                items[ref]["y"] = gy + r * math.sin(angle)

    # 3. 强邻近约束吸附（电容/晶振/电感贴近核心芯片）
    ring_count = {}
    for p in spec.get("proximity", []):
        ref, target = p.get("ref"), p.get("near")
        if ref not in items or target not in items or items[ref]["locked"]:
            continue
        k = ring_count.get(target, 0)
        ring_count[target] = k + 1
        t = items[target]
        it = items[ref]
        dist = min(float(p.get("maxDistMm", 3.0)), max(t["w"], t["h"]) / 2.0 + max(it["w"], it["h"]) / 2.0 + 1.0)
        angle = k * (math.pi / 3.0)
        it["x"] = t["x"] + dist * math.cos(angle)
        it["y"] = t["y"] + dist * math.sin(angle)

    # 4. AABB 碰撞消除与板框收敛
    ordered = list(items.values())
    for _ in range(120):
        moved = False
        for i in range(len(ordered)):
            for j in range(i + 1, len(ordered)):
                a, b = ordered[i], ordered[j]
                if not overlaps(a, b):
                    continue
                dx = b["x"] - a["x"]
                dy = b["y"] - a["y"]
                if abs(dx) < 1e-4 and abs(dy) < 1e-4:
                    dx = 0.5
                overlap_x = (a["w"] + b["w"]) / 2.0 + 0.6 - abs(dx)
                overlap_y = (a["h"] + b["h"]) / 2.0 + 0.6 - abs(dy)
                push_x, push_y = (overlap_x, 0.0) if overlap_x < overlap_y else (0.0, overlap_y)
                if dx < 0:
                    push_x = -push_x
                if dy < 0:
                    push_y = -push_y
                if not a["locked"] and not b["locked"]:
                    a["x"] -= push_x * 0.5
                    a["y"] -= push_y * 0.5
                    b["x"] += push_x * 0.5
                    b["y"] += push_y * 0.5
                elif a["locked"] and not b["locked"]:
                    b["x"] += push_x
                    b["y"] += push_y
                elif b["locked"] and not a["locked"]:
                    a["x"] -= push_x
                    a["y"] -= push_y
                moved = True
        for it in ordered:
            if not it["locked"]:
                it["x"] = clamp(it["x"], MARGIN_MM + it["w"] / 2.0, bw - MARGIN_MM - it["w"] / 2.0)
                it["y"] = clamp(it["y"], MARGIN_MM + it["h"] / 2.0, bh - MARGIN_MM - it["h"] / 2.0)
        if not moved:
            break

    for it in ordered:
        it["x"] = snap(it["x"])
        it["y"] = snap(it["y"])

    # 检测残留碰撞数
    remaining = sum(
        1 for i in range(len(ordered)) for j in range(i + 1, len(ordered)) if overlaps(ordered[i], ordered[j], pad=0.2)
    )
    return ordered, remaining


JS_EMITTER = r"""
// 通过 PCB_PrimitiveComponent 画布 API 批量应用无碰撞布局（单位：mm -> 按当前文档单位换算）
// 首次使用请用 lceda-pro doc api --class-name PCB_PrimitiveComponent 核对 modify 字段名
const PLACEMENTS = __PLACEMENTS_JSON__;
const allComps = await eda.pcb_PrimitiveComponent.getAll();
const byDesignator = new Map();
for (const c of allComps || []) {
  const ref = c.getState_Designator ? c.getState_Designator() : c.designator;
  if (ref) byDesignator.set(String(ref), c);
}

const applied = [];
const missing = [];

for (const p of PLACEMENTS) {
  const comp = byDesignator.get(p.ref);
  if (!comp) {
    missing.push(p.ref);
    continue;
  }
  const id = comp.getState_PrimitiveId ? comp.getState_PrimitiveId() : comp.primitiveId;
  // 嘉立创 PCB 画布内部默认单位通常为 mil (1mm = 39.3701mil)，请根据文档设置核对
  const xMil = Number((p.x * 39.3701).toFixed(2));
  const yMil = Number((p.y * 39.3701).toFixed(2));
  await eda.pcb_PrimitiveComponent.modify(id, { x: xMil, y: yMil, rotation: p.rotation });
  applied.push({ ref: p.ref, xMm: p.x, yMm: p.y, rotation: p.rotation });
}

return { ok: missing.length === 0, appliedCount: applied.length, missing };
"""


def main():
    if len(sys.argv) < 3:
        print("用法: python tools/solve_placement.py <placement_constraints.json> <output.js>")
        sys.exit(1)

    spec = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    placements, collisions = solve(spec)

    out_js = Path(sys.argv[2])
    out_js.parent.mkdir(parents=True, exist_ok=True)
    js_code = JS_EMITTER.replace("__PLACEMENTS_JSON__", json.dumps(placements, ensure_ascii=False, indent=2))
    out_js.write_text(js_code, encoding="utf-8")

    summary_path = out_js.with_suffix(".summary.json")
    summary_path.write_text(
        json.dumps({"count": len(placements), "remainingCollisions": collisions, "placements": placements}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"布局计算完成: {len(placements)} 个器件，残留碰撞 {collisions} 处 -> {out_js.as_posix()}")


if __name__ == "__main__":
    main()
