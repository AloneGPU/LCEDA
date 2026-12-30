#!/usr/bin/env python3
"""
将蒸馏出的 knowledge/subcircuits/*.json 转换为可直接接入 AloneGPU/LCEDA
项目 src/lib/circuitBlocks.ts 的 TypeScript 电路块草稿与布局约束清单，
帮助把内置电路块从 7 个快速扩充到 20+ 个并同步加入 scripts/benchmark-boards.ts。

用法：python distill/export_circuit_block_ts.py knowledge/subcircuits/mcu-stm32f103-min.json tmp/block_stub.ts
"""
import json
import re
import sys
from pathlib import Path


def to_snake_id(raw: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", raw.lower()).strip("_")


def main():
    if len(sys.argv) < 3:
        print("用法: python distill/export_circuit_block_ts.py <subcircuit.json> <output.ts>")
        sys.exit(1)

    src = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    block_id = to_snake_id(src.get("id", "custom_block"))
    name = src.get("name", block_id)
    comps = src.get("components", [])
    constraints = src.get("placementConstraints", [])
    rules = src.get("designRules", [])

    lines = [
        f"// 自动从 {Path(sys.argv[1]).name} 蒸馏生成的 AloneGPU/LCEDA 电路块草稿",
        f"// 接入路径：AloneGPU/LCEDA -> src/lib/circuitBlocks.ts",
        f"export const DISTILLED_BLOCK_{block_id.upper()} = {{",
        f"  id: {json.dumps(block_id, ensure_ascii=False)},",
        f"  name: {json.dumps(name, ensure_ascii=False)},",
        f"  designRules: {json.dumps(rules, ensure_ascii=False, indent=2)},",
        "  components: [",
    ]
    for idx, c in enumerate(comps):
        nets = c.get("nets", {})
        pins = [
            {
                "number": str(pin_no),
                "name": str(pin_no),
                "type": "GND" if str(net).upper() == "GND" else ("POWER_IN" if str(net).upper() in ("3V3", "5V", "VBUS_5V", "VIN_RAW") else "IO"),
                "net": str(net),
            }
            for pin_no, net in nets.items()
        ]
        entry = {
            "ref": c.get("ref", f"U{idx + 1}"),
            "part": c.get("part", ""),
            "lcsc": c.get("lcsc", ""),
            "package": c.get("package", ""),
            "libraryTier": c.get("libraryTier", "basic"),
            "pins": pins,
        }
        lines.append("    " + json.dumps(entry, ensure_ascii=False) + ",")
    lines.append("  ],")
    lines.append(f"  placementConstraints: {json.dumps(constraints, ensure_ascii=False, indent=2)},")
    lines.append("} as const;")
    lines.append("")

    out_path = Path(sys.argv[2])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines), encoding="utf-8")
    print(f"已导出 AloneGPU/LCEDA circuitBlocks 模板草稿: {out_path.as_posix()} ({len(comps)} 个器件)")


if __name__ == "__main__":
    main()
