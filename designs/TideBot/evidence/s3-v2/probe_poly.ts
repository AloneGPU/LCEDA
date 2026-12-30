import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const r = await invokeScript(`
const outs = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11);
const info = outs.map(p => ({ id: p.getState_PrimitiveId(), poly: p.getState_Polygon()?.polygon }));
const t1 = eda.pcb_MathPolygon.createPolygon([0, 0, 'L', 100, 0, 100, 100, 0, 100, 0, 0]);
const t2 = eda.pcb_MathPolygon.createPolygon(['L', 0, 0, 100, 0, 100, 100, 0, 100, 0, 0]);
const t3 = eda.pcb_MathPolygon.createPolygon(['R', 0, 2205, 1969, 2205, 0, 118]);
const t4 = eda.pcb_MathPolygon.createPolygon(['R', 0, 0, 1969, -2205, 0, 118]);
const keys = Object.keys(eda.pcb_PrimitiveHole || {});
const padProto = Object.keys(eda.pcb_PrimitivePad || {});
const regProto = Object.keys(eda.pcb_PrimitiveRegion || {});
const pourProto = Object.keys(eda.pcb_PrimitivePour || {});
const drcProto = Object.keys(eda.pcb_Drc || {});
return {
  info,
  t1: t1 ? { hasGetSource: typeof t1.getSource, poly: t1.polygon } : String(t1),
  t2: t2 ? { hasGetSource: typeof t2.getSource, poly: t2.polygon } : String(t2),
  t3: t3 ? { hasGetSource: typeof t3.getSource, poly: t3.polygon } : String(t3),
  t4: t4 ? { hasGetSource: typeof t4.getSource, poly: t4.polygon } : String(t4),
  hasHole: !!eda.pcb_PrimitiveHole,
  holeKeys: keys,
  regionKeys: regProto,
  pourKeys: pourProto,
  drcKeys: drcProto,
};
`, { sessionId: 'da39c1b5-347e-4e4e-88ed-58192e2f33eb', mutating: false });

console.log(JSON.stringify(r, null, 2));
