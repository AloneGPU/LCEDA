#!/usr/bin/env python3
"""
将大模型输出的逻辑原理图 JSON 编译为 lceda-pro (v4.1.118+) 可执行的 Source API JS 脚本。
核心机制：
  1. 按功能块网格自动摆放器件；
  2. 调用 SCH_SourcePin.getGeometry() 读取旋转/镜像后的精确引脚坐标与朝向；
  3. 严格横平竖直引出短线，并在末端挂载 SCH_SourcePrimitiveAttribute.addNetLabel；
  4. 等待官方双屏障 waitForPersistReady + waitForAllDocsConsistent。

用法：python tools/gen_sch_js.py tmp/schematic_spec.json tmp/build_sch.js
执行：lceda-pro invoke --session <id> --code-file tmp/build_sch.js
"""
import json
import sys
from pathlib import Path

JS_TEMPLATE = r"""
const SPEC = __SPEC_JSON__;
const STUB_LEN = 20;

const proj = await eda.dmt_Project.getCurrentProjectInfo();
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
if (!proj || !schematics?.length || !schematics[0].page?.length) {
  throw new Error('NO_OPEN_SCHEMATIC: 请先在嘉立创EDA专业版打开目标工程及原理图页');
}

const identity = {
  projectId: proj.uuid,
  schematicName: schematics[0].name,
  pageName: schematics[0].page[0].name,
};

const placed = [];
const errors = [];

let blockOriginX = 100;
let blockOriginY = 100;

for (const block of SPEC.blocks || []) {
  let col = 0;
  let row = 0;
  for (const comp of block.components || []) {
    const x = blockOriginX + col * 240;
    const y = blockOriginY + row * 180;
    const res = await eda.sch_SourcePrimitiveComponent.add({
      ...identity,
      component: { libraryUuid: comp.libraryUuid, uuid: comp.uuid },
      x,
      y,
      rotation: comp.rotation || 0,
      designator: comp.ref,
    });
    if (!res?.ok) {
      errors.push({ step: 'addComponent', ref: comp.ref, error: res?.error });
      continue;
    }
    placed.push({
      ref: comp.ref,
      primitiveId: res.value?.primitiveId || res.value,
      nets: comp.nets || {},
    });
    col++;
    if (col >= 3) {
      col = 0;
      row++;
    }
  }
  blockOriginY += (row + 2) * 180;
}

const dirVector = (side) => {
  const s = String(side || '').toUpperCase();
  if (s === 'LEFT' || s === 'L' || s === '180') return [-1, 0];
  if (s === 'RIGHT' || s === 'R' || s === '0') return [1, 0];
  if (s === 'TOP' || s === 'UP' || s === '90') return [0, -1];
  if (s === 'BOTTOM' || s === 'DOWN' || s === '270') return [0, 1];
  return [1, 0];
};

for (const item of placed) {
  const geo = await eda.sch_SourcePin.getGeometry({
    ...identity,
    componentPrimitiveId: item.primitiveId,
  });
  if (!geo?.ok || !Array.isArray(geo.value)) {
    errors.push({ step: 'getGeometry', ref: item.ref, error: geo?.error });
    continue;
  }

  for (const pin of geo.value) {
    const pinKey = String(pin.number ?? pin.name);
    const netName = item.nets[pinKey] ?? item.nets[pin.name];

    if (!netName) {
      await eda.sch_SourcePin.setNoConnect({
        ...identity,
        pinPrimitiveId: pin.primitiveId,
        noConnect: true,
      });
      continue;
    }

    const [dx, dy] = dirVector(pin.side ?? pin.direction);
    const x1 = pin.x;
    const y1 = pin.y;
    const x2 = x1 + dx * STUB_LEN;
    const y2 = y1 + dy * STUB_LEN;

    const wRes = await eda.sch_SourcePrimitiveWire.add({
      ...identity,
      line: [[x1, y1], [x2, y2]],
      net: netName,
    });
    if (!wRes?.ok) {
      errors.push({ step: 'addWire', ref: item.ref, pin: pinKey, net: netName, error: wRes?.error });
      continue;
    }

    const lRes = await eda.sch_SourcePrimitiveAttribute.addNetLabel({
      ...identity,
      x: x2,
      y: y2,
      net: netName,
    });
    if (!lRes?.ok) {
      errors.push({ step: 'addNetLabel', ref: item.ref, pin: pinKey, net: netName, error: lRes?.error });
    }
  }
}

const persist = await eda.sch_SourceDocument.waitForPersistReady({
  projectId: identity.projectId,
  timeoutMs: 60000,
});
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });

return {
  ok: errors.length === 0 && Boolean(persist?.ok),
  placedCount: placed.length,
  persist,
  consistent,
  errors,
};
"""


def main():
    if len(sys.argv) < 3:
        print("用法: python tools/gen_sch_js.py <schematic_spec.json> <output.js>")
        sys.exit(1)

    spec_path = Path(sys.argv[1])
    out_path = Path(sys.argv[2])
    spec = json.loads(spec_path.read_text(encoding="utf-8"))

    js_code = JS_TEMPLATE.replace("__SPEC_JSON__", json.dumps(spec, ensure_ascii=False, indent=2))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(js_code, encoding="utf-8")
    print(f"已生成原理图执行脚本: {out_path.as_posix()}")


if __name__ == "__main__":
    main()
