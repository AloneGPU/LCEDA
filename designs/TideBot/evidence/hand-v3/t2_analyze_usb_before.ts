import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('designs/TideBot');
const pcb = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence/hand-v3/before/livePCB.json'), 'utf8'));
const capRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence/hand-v3/before/capture.json'), 'utf8'));
const capPcb = (capRaw.project || capRaw).pcb;
const byDes = Object.fromEntries(capPcb.footprints.map((f: any) => [f.designator, f]));

const padXY = (des: string, num: string): [number, number] => {
  const f = byDes[des];
  const p = f.pads.find((x: any) => String(x.number) === String(num));
  if (!p) throw new Error(`Missing pad ${des}-${num}`);
  return [+(f.x + p.x).toFixed(4), +(f.y + p.y).toFixed(4)];
};

// Graph builder for a set of nets (nodes = snapped (layer, x, y) + vias bridge L1<->L2)
function analyzePath(net: string, startPt: [number, number], endPt: [number, number]) {
  const segs = pcb.lines.filter((l: any[]) => l[1] === net).map((l: any[]) => ({
    id: l[0], lay: l[2], x1: l[3], y1: l[4], x2: l[5], y2: l[6], w: l[7],
    len: Math.hypot(l[5] - l[3], l[6] - l[4]),
  }));
  const vias = pcb.vias.filter((v: any) => v.net === net);

  const key = (lay: number, x: number, y: number) => `${lay}:${(Math.round(x * 20) / 20).toFixed(2)},${(Math.round(y * 20) / 20).toFixed(2)}`;
  const nodes = new Map<string, { lay: number; x: number; y: number; adj: Array<{ to: string; len: number; via: number; segId?: string }> }>();
  const ensure = (lay: number, x: number, y: number) => {
    const k = key(lay, x, y);
    if (!nodes.has(k)) nodes.set(k, { lay, x, y, adj: [] });
    return k;
  };
  const connectNearest = (pt: [number, number], layHint?: number) => {
    let bestK = '', bestD = 1e9;
    for (const [k, n] of nodes.entries()) {
      if (layHint !== undefined && n.lay !== layHint) continue;
      const d = Math.hypot(n.x - pt[0], n.y - pt[1]);
      if (d < bestD) { bestD = d; bestK = k; }
    }
    return { k: bestK, d: +bestD.toFixed(3) };
  };

  for (const s of segs) {
    const a = ensure(s.lay, s.x1, s.y1);
    const b = ensure(s.lay, s.x2, s.y2);
    nodes.get(a)!.adj.push({ to: b, len: s.len, via: 0, segId: s.id });
    nodes.get(b)!.adj.push({ to: a, len: s.len, via: 0, segId: s.id });
  }
  for (const v of vias) {
    const a = ensure(1, v.x, v.y);
    const b = ensure(2, v.x, v.y);
    nodes.get(a)!.adj.push({ to: b, len: 0, via: 1 });
    nodes.get(b)!.adj.push({ to: a, len: 0, via: 1 });
  }
  // Connect mid-segment T-junctions if any node lies on a segment within 0.08mm
  for (const s of segs) {
    const ptsOnSeg: Array<{ k: string; t: number }> = [];
    for (const [k, n] of nodes.entries()) {
      if (n.lay !== s.lay) continue;
      const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) continue;
      const t = ((n.x - s.x1) * dx + (n.y - s.y1) * dy) / l2;
      if (t >= -0.001 && t <= 1.001) {
        const d = Math.hypot(n.x - (s.x1 + t * dx), n.y - (s.y1 + t * dy));
        if (d <= 0.08) ptsOnSeg.push({ k, t });
      }
    }
    ptsOnSeg.sort((a, b) => a.t - b.t);
    for (let i = 1; i < ptsOnSeg.length; i++) {
      const ka = ptsOnSeg[i - 1].k, kb = ptsOnSeg[i].k;
      if (ka === kb) continue;
      const na = nodes.get(ka)!, nb = nodes.get(kb)!;
      const d = Math.hypot(nb.x - na.x, nb.y - na.y);
      na.adj.push({ to: kb, len: d, via: 0, segId: s.id });
      nb.adj.push({ to: ka, len: d, via: 0, segId: s.id });
    }
  }

  const sN = connectNearest(startPt, 1);
  const eN = connectNearest(endPt, 1);
  const dist = new Map<string, number>();
  const viaCnt = new Map<string, number>();
  const prev = new Map<string, string>();
  dist.set(sN.k, 0); viaCnt.set(sN.k, 0);
  const visited = new Set<string>();
  while (true) {
    let best = '', bestD = 1e9;
    for (const [k, d] of dist.entries()) if (!visited.has(k) && d < bestD) { best = k; bestD = d; }
    if (!best || best === eN.k) break;
    visited.add(best);
    for (const e of nodes.get(best)!.adj) {
      const nd = bestD + e.len;
      if (nd < (dist.get(e.to) ?? 1e9)) {
        dist.set(e.to, nd);
        viaCnt.set(e.to, (viaCnt.get(best) ?? 0) + e.via);
        prev.set(e.to, best);
      }
    }
  }
  const totalSegSum = +segs.reduce((a: number, s: any) => a + s.len, 0).toFixed(3);
  const pathLen = dist.has(eN.k) ? +dist.get(eN.k)!.toFixed(3) : null;
  return {
    net, totalSegSumMm: totalSegSum, endToEndPathMm: pathLen,
    pathVias: viaCnt.get(eN.k) ?? null,
    totalNetVias: vias.length,
    snapErrMm: [sN.d, eN.d],
  };
}

// Compute exact Type-C Normal (A6/A7) and Flipped (B6/B7) end-to-end paths!
const before = {
  // Normal insertion: A6 (D+) -> D1-1/6 -> R9-1 -> R9-2 -> U1-14; A7 (D-) -> D1-3/4 -> R8-1 -> R8-2 -> U1-13
  dp_A6_to_D1_1: analyzePath('D+', padXY('J1', 'A6'), padXY('D1', '1')),
  dp_A6_to_D1_6: analyzePath('D+', padXY('J1', 'A6'), padXY('D1', '6')),
  dp_B6_to_D1_1: analyzePath('D+', padXY('J1', 'B6'), padXY('D1', '1')),
  dp_D1_6_to_R9_1: analyzePath('D+', padXY('D1', '6'), padXY('R9', '1')),
  dp_USB_DP: analyzePath('USB_DP', padXY('R9', '2'), padXY('U1', '14')),

  dm_A7_to_D1_3: analyzePath('D-', padXY('J1', 'A7'), padXY('D1', '3')),
  dm_B7_to_D1_3: analyzePath('D-', padXY('J1', 'B7'), padXY('D1', '3')),
  dm_D1_4_to_R8_1: analyzePath('D-', padXY('D1', '4'), padXY('R8', '1')),
  dm_USB_DM: analyzePath('USB_DM', padXY('R8', '2'), padXY('U1', '13')),

  uart_tx: analyzePath('UART_TX', padXY('U1', '37'), padXY('J4', '2')),
  uart_tx_to_r25: analyzePath('UART_TX', padXY('U1', '37'), padXY('R25', '2')),
  uart_rx: analyzePath('UART_RX', padXY('U1', '36'), padXY('J4', '3')),
};

const normDp = +(before.dp_A6_to_D1_1.endToEndPathMm! + before.dp_D1_6_to_R9_1.endToEndPathMm! + before.dp_USB_DP.endToEndPathMm!).toFixed(3);
const flipDp = +(before.dp_B6_to_D1_1.endToEndPathMm! + before.dp_D1_6_to_R9_1.endToEndPathMm! + before.dp_USB_DP.endToEndPathMm!).toFixed(3);
const normDm = +(before.dm_A7_to_D1_3.endToEndPathMm! + before.dm_D1_4_to_R8_1.endToEndPathMm! + before.dm_USB_DM.endToEndPathMm!).toFixed(3);
const flipDm = +(before.dm_B7_to_D1_3.endToEndPathMm! + before.dm_D1_4_to_R8_1.endToEndPathMm! + before.dm_USB_DM.endToEndPathMm!).toFixed(3);

const out = {
  summary: {
    normal_A6_A7: { dpMm: normDp, dmMm: normDm, skewMm: +(normDp - normDm).toFixed(3), dpVias: before.dp_A6_to_D1_1.pathVias! + before.dp_D1_6_to_R9_1.pathVias! + before.dp_USB_DP.pathVias!, dmVias: before.dm_A7_to_D1_3.pathVias! + before.dm_D1_4_to_R8_1.pathVias! + before.dm_USB_DM.pathVias! },
    flipped_B6_B7: { dpMm: flipDp, dmMm: flipDm, skewMm: +(flipDp - flipDm).toFixed(3), dpVias: before.dp_B6_to_D1_1.pathVias! + before.dp_D1_6_to_R9_1.pathVias! + before.dp_USB_DP.pathVias!, dmVias: before.dm_B7_to_D1_3.pathVias! + before.dm_D1_4_to_R8_1.pathVias! + before.dm_USB_DM.pathVias! },
    uart_contention: {
      uart_tx: 'U1-37 (output) -> J4-2 (input) & R25(1k)->U7-7(RXD input). No multi-driver contention.',
      uart_rx: 'U1-36 (input) <- J4-3 & R24(1k)<-U7-6(CH340 TXD output). If external USB-TTL drives J4-3 while CH340N is powered, R24(1k) limits short current to <=3.3mA (safe against IC damage, but simultaneous TX causes framing errors / logic contention — do NOT drive J4-3 and J7 simultaneously).',
    },
  },
  segments: before,
};
fs.writeFileSync(path.join(ROOT, 'evidence/hand-v3/usb-before-report.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));
