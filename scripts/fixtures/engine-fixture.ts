/**
 * Offline fixtures for the engineering core.
 *
 * `testBrokenProject` is a deliberately defective board: a narrow VCC track
 * that triggers `PCB-PWR-WIDTH`, and no GND pour. It exists so the repair loop
 * and the full-audit verifier can be exercised without the EDA client.
 *
 * This is a *synthetic* fixture. It proves engine logic, not capture fidelity —
 * capture fidelity is proven by `verify-capture.ts` against a real board.
 */
import type { EdaProject } from '../../src/types/eda';

export function testBrokenProject(): EdaProject {
  return {
    id: 'fixture-broken',
    name: 'V4.0 引擎测试板（合成）',
    description: '仅用于引擎自检：欠宽电源线 + 无 GND 铺铜',
    sourceFormat: 'json',
    board: {
      widthMm: 40,
      heightMm: 30,
      layers: 2,
      minTraceMm: 0.127,
      minSpaceMm: 0.102,
      minDrillMm: 0.3,
    },
    schematic: {
      components: [
        {
          id: 'sc1',
          designator: 'U1',
          name: 'Buck',
          value: 'TPS62A02',
          footprint: 'SOT-23-6',
          category: 'POWER',
          x: 10,
          y: 10,
          width: 4,
          height: 3,
          pins: [
            { number: '1', name: 'VIN', type: 'POWER_IN' },
            { number: '2', name: 'SW', type: 'OUTPUT' },
            { number: '3', name: 'GND', type: 'POWER_IN' },
            { number: '4', name: 'FB', type: 'INPUT' },
            { number: '5', name: 'EN', type: 'INPUT' },
            { number: '6', name: 'VOUT', type: 'POWER_OUT' },
          ],
        },
        {
          id: 'sc2',
          designator: 'C1',
          name: 'Cap',
          value: '10uF',
          footprint: '0603',
          category: 'PASSIVE',
          x: 16,
          y: 10,
          width: 2,
          height: 1,
          pins: [
            { number: '1', name: '1', type: 'IO' },
            { number: '2', name: '2', type: 'IO' },
          ],
        },
      ],
      wires: [],
    },
    pcb: {
      footprints: [
        {
          id: 'f1',
          designator: 'U1',
          name: 'TPS62A02',
          package: 'SOT-23-6',
          x: 12,
          y: 12,
          rotation: 0,
          layer: 'TOP',
          width: 4,
          height: 3,
          pads: [
            { number: '1', net: 'VIN', x: 11, y: 12, width: 0.6, height: 0.9, shape: 'rect' },
            { number: '3', net: 'GND', x: 13, y: 12, width: 0.6, height: 0.9, shape: 'rect' },
          ],
        },
        {
          id: 'f2',
          designator: 'C1',
          name: 'Cap 10uF',
          package: '0603',
          x: 18,
          y: 12,
          rotation: 0,
          layer: 'TOP',
          width: 1.6,
          height: 0.8,
          pads: [
            { number: '1', net: 'VIN', x: 17.5, y: 12, width: 0.8, height: 0.75, shape: 'rect' },
            { number: '2', net: 'GND', x: 18.5, y: 12, width: 0.8, height: 0.75, shape: 'rect' },
          ],
        },
      ],
      tracks: [
        {
          id: 't1',
          net: 'VIN',
          layer: 'TOP',
          widthMm: 0.2,
          points: [
            { x: 11, y: 12 },
            { x: 17.5, y: 12 },
          ],
        },
        {
          id: 't2',
          net: 'SIG1',
          layer: 'TOP',
          widthMm: 0.2,
          points: [
            { x: 13, y: 14 },
            { x: 17, y: 16 },
          ],
        },
        {
          id: 't3',
          net: 'GND',
          layer: 'TOP',
          widthMm: 0.4,
          points: [
            { x: 13, y: 12 },
            { x: 18.5, y: 12 },
          ],
        },
      ],
      vias: [],
      zones: [],
    },
    datasheets: [],
  };
}

/** Silence an unused-export lint without changing behaviour. */
export const alertIfBroken = (ok: boolean) => {
  if (!ok) console.warn('fixture 与预期不符');
};
