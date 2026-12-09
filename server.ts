import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { FunctionDeclaration, GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  applyDesignDrawing,
  evaluateBoardSelfReview,
  runCoDesignAudit,
  runCoDesignAuditWithReport,
} from './src/lib/edaAnalyzer.ts';
import type {
  AgentToolTrace,
  BoardReviewReport,
  CustomFabConstraints,
  CustomSkillProfile,
  CustomSkillRule,
  DatasheetSpec,
  DesignConstraint,
  DesignDrawingAction,
  DesignIntent,
  DesignPatchAction,
  EdaProject,
  EvidenceRef,
  PcbFootprint,
  PcbTrack,
  PcbVia,
  PcbZone,
  SchematicComponent,
  SchematicWire,
} from './src/types/eda.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const EDA_TOOLS: FunctionDeclaration[] = [
  {
    name: 'inspect_schematic_summary',
    description: 'Inspect all schematic components, designators, values, LCSC part numbers, pin-to-net mappings, and power rails in the active project.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filterDesignator: {
          type: Type.STRING,
          description: 'Optional designator filter such as U1 or U2.',
        },
      },
    },
  },
  {
    name: 'inspect_pcb_layout',
    description: 'Inspect PCB dimensions, layer count, footprint coordinates, antenna keepout zones, track widths, vias, and copper pour zones.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        focusNet: {
          type: Type.STRING,
          description: 'Optional net name filter such as BUCK_SW, 3V3, USB_DP.',
        },
      },
    },
  },
  {
    name: 'query_datasheet_rules',
    description: 'Retrieve parsed component datasheet rules: Absolute Maximum Ratings, Vref, pinout constraints, and PCB layout guidelines.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partQuery: {
          type: Type.STRING,
          description: 'Optional part number substring such as ESP32 or TPS54302.',
        },
      },
    },
  },
  {
    name: 'run_erc_drc_dfm_audit',
    description: 'Execute deterministic Schematic ERC, Datasheet compliance, Schematic-to-PCB cross-check, Signal Integrity, and JLCPCB DFM verification.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'calculate_circuit_params',
    description: 'Compute engineering circuit parameters: Buck/LDO voltage divider output (Vout = Vref*(1+Rtop/Rbot)), RC delay (tau = R*C), or IPC-2221 trace current capacity.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        mode: {
          type: Type.STRING,
          description: 'Calculation mode: "voltage_divider", "rc_delay", or "trace_ampacity".',
        },
        vrefVolts: { type: Type.NUMBER, description: 'Reference voltage in Volts (e.g. 0.596 or 0.8)' },
        rTopOhms: { type: Type.NUMBER, description: 'Top resistor in Ohms' },
        rBotOhms: { type: Type.NUMBER, description: 'Bottom resistor in Ohms' },
        capacitanceFarads: { type: Type.NUMBER, description: 'Capacitance in Farads (e.g. 1e-6 for 1uF)' },
        traceWidthMm: { type: Type.NUMBER, description: 'PCB trace width in mm' },
        copperOz: { type: Type.NUMBER, description: 'Copper thickness in oz (default 1)' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'propose_design_patch',
    description: 'Emit an actionable Schematic/PCB patch and corresponding official easyeda-pro CLI exec command that the user can apply with one click.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        label: { type: Type.STRING, description: 'Short Chinese action label for the UI button' },
        target: { type: Type.STRING, description: '"schematic", "pcb", or "both"' },
        description: { type: Type.STRING, description: 'Detailed explanation of what the patch changes' },
        cliScript: { type: Type.STRING, description: 'Official easyeda-pro exec "..." command using eda.* APIs' },
        updateDesignator: { type: Type.STRING, description: 'Optional component designator to update value' },
        newValue: { type: Type.STRING, description: 'Optional new value for updateDesignator' },
        newLcscPart: { type: Type.STRING, description: 'Optional LCSC C-number' },
        moveDesignator: { type: Type.STRING, description: 'Optional PCB footprint designator to move' },
        newX: { type: Type.NUMBER, description: 'Optional new X coordinate in mm' },
        newY: { type: Type.NUMBER, description: 'Optional new Y coordinate in mm' },
        widenNet: { type: Type.STRING, description: 'Optional PCB net name to widen tracks' },
        newWidthMm: { type: Type.NUMBER, description: 'Optional new track width in mm' },
        evidenceLabel: { type: Type.STRING, description: 'Evidence citation (e.g., TPS54302 Vref=0.596V / ERC-001)' },
        evidenceType: {
          type: Type.STRING,
          description: 'datasheet | audit_rule | schematic_net | user_prompt | custom_skill',
        },
      },
      required: ['label', 'target', 'description', 'cliScript'],
    },
  },
  {
    name: 'draw_schematic_and_pcb',
    description:
      'Design and draw a complete Schematic + PCB layout (either as a brand-new project or appending components/routing to the current board). Automatically verifies ERC/DRC on the drawn result and generates official easyeda-pro exec drawing scripts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        label: { type: Type.STRING, description: 'Short Chinese title for the drawn circuit/board' },
        mode: {
          type: Type.STRING,
          description: '"new_project" to create a fresh schematic+PCB board, or "append" to add circuits onto the active project.',
        },
        projectName: { type: Type.STRING, description: 'Project name when mode is new_project' },
        description: { type: Type.STRING, description: 'Summary of the drawn circuit topology and layout strategy' },
        boardWidthMm: { type: Type.NUMBER, description: 'Board width in mm (e.g. 56)' },
        boardHeightMm: { type: Type.NUMBER, description: 'Board height in mm (e.g. 42)' },
        layers: { type: Type.INTEGER, description: '2 or 4 layers' },
        includeGndPour: { type: Type.BOOLEAN, description: 'Whether to pour a GND copper zone on PCB' },
        intentSummary: { type: Type.STRING, description: 'Explicit design intent summary and functional assumptions' },
        evidenceLabel: { type: Type.STRING, description: 'Evidence citation for this circuit design' },
        components: {
          type: Type.ARRAY,
          description: 'List of components to draw on BOTH Schematic and PCB',
          items: {
            type: Type.OBJECT,
            properties: {
              designator: { type: Type.STRING },
              name: { type: Type.STRING },
              value: { type: Type.STRING },
              lcscPart: { type: Type.STRING },
              footprint: { type: Type.STRING },
              category: {
                type: Type.STRING,
                description: 'MCU | POWER | SENSOR | CONNECTOR | PASSIVE | CRYSTAL | INTERFACE',
              },
              schX: { type: Type.NUMBER, description: 'Schematic X coordinate (60..620)' },
              schY: { type: Type.NUMBER, description: 'Schematic Y coordinate (50..340)' },
              pcbX: { type: Type.NUMBER, description: 'PCB center X in mm' },
              pcbY: { type: Type.NUMBER, description: 'PCB center Y in mm' },
              pcbWidthMm: { type: Type.NUMBER },
              pcbHeightMm: { type: Type.NUMBER },
              pins: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    number: { type: Type.STRING },
                    name: { type: Type.STRING },
                    type: {
                      type: Type.STRING,
                      description: 'POWER_IN | POWER_OUT | GND | IO | INPUT | OUTPUT | ANALOG',
                    },
                    net: { type: Type.STRING },
                  },
                  required: ['number', 'name', 'type', 'net'],
                },
              },
            },
            required: ['designator', 'name', 'value', 'footprint', 'category', 'schX', 'schY', 'pcbX', 'pcbY', 'pins'],
          },
        },
        schematicWires: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              net: { type: Type.STRING },
              points: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
                  required: ['x', 'y'],
                },
              },
            },
            required: ['net', 'points'],
          },
        },
        pcbTracks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              net: { type: Type.STRING },
              layer: { type: Type.STRING, description: 'TOP | BOTTOM' },
              widthMm: { type: Type.NUMBER },
              points: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
                  required: ['x', 'y'],
                },
              },
            },
            required: ['net', 'layer', 'widthMm', 'points'],
          },
        },
        pcbVias: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              net: { type: Type.STRING },
              x: { type: Type.NUMBER },
              y: { type: Type.NUMBER },
              drillMm: { type: Type.NUMBER },
              outerMm: { type: Type.NUMBER },
            },
            required: ['net', 'x', 'y'],
          },
        },
      },
      required: ['label', 'mode', 'description', 'components'],
    },
  },
];

function executeLocalEdaTool(
  name: string,
  args: Record<string, unknown>,
  project: EdaProject | null,
  collectedPatches: DesignPatchAction[],
  collectedDrawings: DesignDrawingAction[],
  collectedCli: Array<{ label: string; command: string }>,
  baseSnapshotId?: string
): Record<string, unknown> {
  if (!project && ['inspect_schematic_summary', 'inspect_pcb_layout', 'query_datasheet_rules', 'run_erc_drc_dfm_audit'].includes(name)) {
    return {
      emptyWorkspace: true,
      message: '当前尚未导入或连接任何工程文件。你可以调用 draw_schematic_and_pcb 为用户从零创建新原理图与 PCB，或提示用户导入 .epro / 网表 / 连接本地客户端。',
    };
  }

  switch (name) {
    case 'inspect_schematic_summary': {
      const p = project!;
      const filter = typeof args.filterDesignator === 'string' ? args.filterDesignator.toUpperCase() : '';
      const comps = p.schematic.components
        .filter((c) => !filter || c.designator.toUpperCase().includes(filter))
        .map((c) => ({
          designator: c.designator,
          name: c.name,
          value: c.value,
          lcscPart: c.lcscPart,
          footprint: c.footprint,
          pins: c.pins.map((pin) => `${pin.number}:${pin.name}->${pin.net ?? 'UNCONNECTED'}`),
        }));
      return {
        projectName: p.name,
        componentCount: comps.length,
        components: comps,
      };
    }

    case 'inspect_pcb_layout': {
      const p = project!;
      const focusNet = typeof args.focusNet === 'string' ? args.focusNet : '';
      const footprints = p.pcb.footprints.map((f) => ({
        designator: f.designator,
        package: f.package,
        xMm: f.x,
        yMm: f.y,
        layer: f.layer,
        keepouts: f.keepoutZones ?? [],
      }));
      const tracks = p.pcb.tracks
        .filter((t) => !focusNet || t.net.toLowerCase().includes(focusNet.toLowerCase()))
        .map((t) => ({ id: t.id, net: t.net, layer: t.layer, widthMm: t.widthMm, points: t.points }));
      return {
        board: p.board,
        footprints,
        tracks,
        vias: p.pcb.vias,
        zones: p.pcb.zones,
      };
    }

    case 'query_datasheet_rules': {
      const p = project!;
      const q = typeof args.partQuery === 'string' ? args.partQuery.toLowerCase() : '';
      const specs = p.datasheets.filter(
        (d) => !q || d.partNumber.toLowerCase().includes(q) || d.summary.toLowerCase().includes(q)
      );
      return { count: specs.length, datasheets: specs };
    }

    case 'run_erc_drc_dfm_audit': {
      const findings = runCoDesignAudit(project!);
      return {
        totalFindings: findings.length,
        errors: findings.filter((f) => f.severity === 'error').length,
        warnings: findings.filter((f) => f.severity === 'warning').length,
        findings: findings.map((f) => ({
          code: f.code,
          domain: f.domain,
          severity: f.severity,
          title: f.title,
          description: f.description,
          affectedDesignators: f.affectedDesignators,
          affectedNets: f.affectedNets,
          fixSuggestion: f.fixSuggestion,
          hasQuickPatch: Boolean(f.patchAction),
        })),
      };
    }

    case 'calculate_circuit_params': {
      const mode = String(args.mode || 'voltage_divider');
      if (mode === 'voltage_divider') {
        const vref = Number(args.vrefVolts ?? 0.596);
        const rTop = Number(args.rTopOhms ?? 100000);
        const rBot = Number(args.rBotOhms ?? 22100);
        const vout = vref * (1 + rTop / rBot);
        return { mode, vrefVolts: vref, rTopOhms: rTop, rBotOhms: rBot, calculatedVout: Number(vout.toFixed(4)) };
      }
      if (mode === 'rc_delay') {
        const r = Number(args.rTopOhms ?? 10000);
        const c = Number(args.capacitanceFarads ?? 1e-6);
        const tauMs = r * c * 1000;
        return { mode, rOhms: r, cFarads: c, timeConstantMs: Number(tauMs.toFixed(3)) };
      }
      if (mode === 'trace_ampacity') {
        const wMm = Number(args.traceWidthMm ?? 0.3);
        const oz = Number(args.copperOz ?? 1);
        const widthMils = wMm * 39.3701;
        const thicknessMils = oz * 1.378;
        const areaSqMils = widthMils * thicknessMils;
        // IPC-2221 external layer for 10C temp rise: I = 0.048 * (10^0.44) * (A^0.725)
        const maxCurrentA = 0.048 * Math.pow(10, 0.44) * Math.pow(areaSqMils, 0.725);
        return { mode, traceWidthMm: wMm, copperOz: oz, maxCurrent10CRiseA: Number(maxCurrentA.toFixed(2)) };
      }
      return { error: `Unsupported mode: ${mode}` };
    }

    case 'propose_design_patch': {
      const targetVal = args.target === 'schematic' || args.target === 'pcb' ? args.target : 'both';
      const evType = (['datasheet', 'audit_rule', 'schematic_net', 'user_prompt', 'custom_skill'].includes(
        String(args.evidenceType)
      )
        ? String(args.evidenceType)
        : 'audit_rule') as EvidenceRef['sourceType'];
      const evidenceRefs: EvidenceRef[] = [
        {
          sourceType: evType,
          sourceId: String(args.updateDesignator || args.moveDesignator || args.widenNet || 'patch'),
          label: String(args.evidenceLabel || args.label || '协同推理依据'),
        },
      ];
      const patch: DesignPatchAction = {
        id: `agent-patch-${Date.now()}-${collectedPatches.length + 1}`,
        label: String(args.label || '应用协同修复'),
        target: targetVal,
        description: String(args.description || ''),
        baseSnapshotId,
        evidenceRefs,
        cliScript: String(args.cliScript || 'easyeda-pro status'),
        changes: {
          ...(args.updateDesignator && args.newValue
            ? {
                updateComponentValue: {
                  designator: String(args.updateDesignator),
                  newValue: String(args.newValue),
                  newLcscPart: args.newLcscPart ? String(args.newLcscPart) : undefined,
                },
              }
            : {}),
          ...(args.moveDesignator && args.newX !== undefined && args.newY !== undefined
            ? {
                moveFootprint: {
                  designator: String(args.moveDesignator),
                  newX: Number(args.newX),
                  newY: Number(args.newY),
                },
              }
            : {}),
          ...(args.widenNet && args.newWidthMm !== undefined
            ? {
                updateTrackWidth: {
                  net: String(args.widenNet),
                  newWidthMm: Number(args.newWidthMm),
                },
              }
            : {}),
        },
      };
      collectedPatches.push(patch);
      collectedCli.push({ label: patch.label, command: patch.cliScript });
      return { ok: true, registeredPatchId: patch.id, label: patch.label, evidenceRefs };
    }

    case 'draw_schematic_and_pcb': {
      const finiteNum = (val: unknown, fallback: number, min?: number): number => {
        if (val === null || val === undefined || val === '') return fallback;
        const n = typeof val === 'number' ? val : Number(val);
        const v = Number.isFinite(n) ? n : fallback;
        return min !== undefined ? Math.max(min, v) : v;
      };
      const mode = args.mode === 'append' && project ? 'append' : 'new_project';
      const boardW = finiteNum(args.boardWidthMm, project?.board.widthMm ?? 58, 10);
      const boardH = finiteNum(args.boardHeightMm, project?.board.heightMm ?? 44, 10);
      const layers: 2 | 4 = args.layers === 4 ? 4 : 2;
      const rawComps = Array.isArray(args.components) ? (args.components as Array<Record<string, unknown>>) : [];

      const schematicComponents: SchematicComponent[] = rawComps.map((c, idx) => {
        const pinsRaw = Array.isArray(c.pins) ? (c.pins as Array<Record<string, unknown>>) : [];
        const isSmall = pinsRaw.length <= 3;
        const w = isSmall ? 64 : 155;
        const h = Math.max(40, 48 + Math.ceil(pinsRaw.length / 2) * 24);
        return {
          id: `drawn-sch-${idx}-${Date.now()}`,
          designator: String(c.designator || `U${idx + 1}`),
          name: String(c.name || 'Device'),
          value: String(c.value || c.name || 'Part'),
          lcscPart: c.lcscPart ? String(c.lcscPart) : undefined,
          footprint: String(c.footprint || 'SMD'),
          category: (['MCU', 'POWER', 'SENSOR', 'CONNECTOR', 'PASSIVE', 'CRYSTAL', 'INTERFACE'].includes(
            String(c.category)
          )
            ? String(c.category)
            : 'MCU') as SchematicComponent['category'],
          x: finiteNum(c.schX, 80 + (idx % 4) * 165),
          y: finiteNum(c.schY, 70 + Math.floor(idx / 4) * 140),
          width: w,
          height: h,
          pins: pinsRaw.map((p) => ({
            number: String(p.number || '1'),
            name: String(p.name || 'P1'),
            type: String(p.type || 'IO') as SchematicComponent['pins'][number]['type'],
            net: p.net ? String(p.net) : undefined,
          })),
        };
      });

      const pcbFootprints: PcbFootprint[] = rawComps.map((c, idx) => {
        const pinsRaw = Array.isArray(c.pins) ? (c.pins as Array<Record<string, unknown>>) : [];
        const fpW = finiteNum(c.pcbWidthMm, pinsRaw.length > 4 ? 9 : 2.6, 0.8);
        const fpH = finiteNum(c.pcbHeightMm, pinsRaw.length > 4 ? 9 : 1.8, 0.8);
        const pads = pinsRaw.map((p, pIdx) => {
          const isLeft = pIdx < Math.ceil(pinsRaw.length / 2);
          const sideIdx = isLeft ? pIdx : pIdx - Math.ceil(pinsRaw.length / 2);
          const countSide = Math.max(1, Math.ceil(pinsRaw.length / 2));
          const step = countSide > 1 ? (fpH * 0.72) / (countSide - 1) : 0;
          return {
            number: String(p.number || pIdx + 1),
            net: p.net ? String(p.net) : undefined,
            x: isLeft ? -fpW * 0.42 : fpW * 0.42,
            y: countSide === 1 ? 0 : -fpH * 0.36 + sideIdx * step,
            width: Math.min(1.2, fpW * 0.28),
            height: Math.min(1.0, Math.max(0.45, fpH * 0.2)),
            shape: 'rect' as const,
          };
        });
        return {
          id: `drawn-pcb-${idx}-${Date.now()}`,
          designator: String(c.designator || `U${idx + 1}`),
          name: String(c.value || c.name || 'Part'),
          package: String(c.footprint || 'SMD'),
          x: finiteNum(c.pcbX, 10 + (idx % 4) * 12),
          y: finiteNum(c.pcbY, 12 + Math.floor(idx / 4) * 12),
          rotation: 0,
          layer: 'TOP',
          width: fpW,
          height: fpH,
          pads,
        };
      });

      const schematicWires: SchematicWire[] = (
        Array.isArray(args.schematicWires) ? (args.schematicWires as Array<Record<string, unknown>>) : []
      ).map((w, idx) => ({
        id: `drawn-w-${idx}-${Date.now()}`,
        net: String(w.net || 'NET'),
        points: Array.isArray(w.points)
          ? (w.points as Array<{ x: unknown; y: unknown }>)
              .map((pt) => ({ x: finiteNum(pt?.x, NaN), y: finiteNum(pt?.y, NaN) }))
              .filter((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))
          : [],
      }));

      const pcbTracks: PcbTrack[] = (
        Array.isArray(args.pcbTracks) ? (args.pcbTracks as Array<Record<string, unknown>>) : []
      ).map((t, idx) => ({
        id: `drawn-trk-${idx}-${Date.now()}`,
        net: String(t.net || 'NET'),
        layer: t.layer === 'BOTTOM' ? 'BOTTOM' : 'TOP',
        widthMm: finiteNum(t.widthMm, 0.25, 0.15),
        points: Array.isArray(t.points)
          ? (t.points as Array<{ x: unknown; y: unknown }>)
              .map((pt) => ({ x: finiteNum(pt?.x, NaN), y: finiteNum(pt?.y, NaN) }))
              .filter((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))
          : [],
      }));

      const pcbVias: PcbVia[] = (
        Array.isArray(args.pcbVias) ? (args.pcbVias as Array<Record<string, unknown>>) : []
      ).map((v, idx) => ({
        id: `drawn-via-${idx}-${Date.now()}`,
        net: String(v.net || 'GND'),
        x: finiteNum(v.x, boardW / 2),
        y: finiteNum(v.y, boardH / 2),
        drillMm: finiteNum(v.drillMm, 0.3, 0.3),
        outerMm: finiteNum(v.outerMm, 0.6, 0.55),
      }));

      const pcbZones: PcbZone[] = args.includeGndPour
        ? [
            {
              id: `drawn-zone-gnd-${Date.now()}`,
              net: 'GND',
              layer: 'BOTTOM',
              x: 1.5,
              y: 1.5,
              width: Math.max(10, boardW - 3),
              height: Math.max(10, boardH - 3),
            },
          ]
        : [];

      const schStatements = schematicComponents
        .map(
          (c) =>
            `await eda.sch_PrimitiveComponent.create({ lcscPart: '${c.lcscPart || 'C14663'}', designator: '${c.designator}', value: '${c.value}', x: ${c.x}, y: ${c.y} });`
        )
        .join(' ');
      const pcbStatements = pcbFootprints
        .map((f) => `await eda.pcb_PrimitiveComponent.moveTo('${f.designator}', { x: ${f.x}, y: ${f.y} });`)
        .join(' ');
      const trkStatements = pcbTracks
        .map(
          (t) =>
            `await eda.pcb_PrimitiveTrack.create({ net: '${t.net}', layer: '${t.layer}', widthMm: ${t.widthMm}, points: ${JSON.stringify(t.points)} });`
        )
        .join(' ');

      const cliScript = `easyeda-pro exec "${schStatements} await eda.pcb_Document.importChangesFromSchematic(); ${pcbStatements} ${trkStatements}${
        args.includeGndPour ? " await eda.pcb_PrimitivePour.create({ net: 'GND', layer: 'BOTTOM' });" : ''
      }"`;

      const drawing: DesignDrawingAction = {
        id: `draw-${Date.now()}-${collectedDrawings.length + 1}`,
        label: String(args.label || 'AI 生成原理图与 PCB'),
        mode,
        projectName: args.projectName ? String(args.projectName) : undefined,
        description: String(args.description || ''),
        baseSnapshotId,
        evidenceRefs: [
          {
            sourceType: 'user_prompt',
            sourceId: `draw-${Date.now()}`,
            label: String(args.evidenceLabel || args.intentSummary || args.label || 'AI 协同设计依据'),
          },
        ],
        board: { widthMm: boardW, heightMm: boardH, layers },
        schematicComponents,
        schematicWires,
        pcbFootprints,
        pcbTracks,
        pcbVias,
        pcbZones,
        cliScript,
      };

      collectedDrawings.push(drawing);
      collectedCli.push({ label: drawing.label, command: cliScript });

      // Read-back self-verification using our deterministic ERC/DRC engine!
      const { project: previewProj } = applyDesignDrawing(project, drawing);
      const verificationFindings = runCoDesignAudit(previewProj);

      return {
        ok: true,
        drawingId: drawing.id,
        mode,
        componentCount: schematicComponents.length,
        trackCount: pcbTracks.length,
        readBackAudit: {
          errors: verificationFindings.filter((f) => f.severity === 'error').length,
          warnings: verificationFindings.filter((f) => f.severity === 'warning').length,
          findings: verificationFindings.map((f) => f.title),
        },
      };
    }

    default:
      return { error: `Unknown tool ${name}` };
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'lceda-codesign-agent' });
  });

  // 1. Multimodal Datasheet Reader Endpoint (PDF / Image / Text)
  app.post('/api/datasheet/parse', async (req, res) => {
    try {
      const { fileName, mimeType, base64Data, rawText } = req.body as {
        fileName?: string;
        mimeType?: string;
        base64Data?: string;
        rawText?: string;
      };

      if (!base64Data && !rawText?.trim()) {
        return res.status(400).json({ error: '请上传芯片 Datasheet PDF/图片，或粘贴技术手册关键文本。' });
      }

      const ai = getGeminiClient();
      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];

      if (base64Data && mimeType) {
        parts.push({
          inlineData: {
            mimeType,
            data: base64Data,
          },
        });
      }

      parts.push({
        text: `你是资深硬件器件 Datasheet 解析专家 (datasheet_reader_skill)。请仔细提取该器件手册 (${fileName || '用户输入'}) 的关键电气参数、引脚约束、参考电路要点和 PCB Layout 规则，并以中文返回严谨的结构化 JSON。若文档中含参考反馈电压 Vref（如 Buck/LDO 的 FB 基准），请准确填入 vrefVolts。\n${rawText ? `\n补充手册文本:\n${rawText}` : ''}`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              partNumber: { type: Type.STRING },
              manufacturer: { type: Type.STRING },
              lcscPart: { type: Type.STRING },
              package: { type: Type.STRING },
              summary: { type: Type.STRING },
              vrefVolts: { type: Type.NUMBER },
              absMaxRatings: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    parameter: { type: Type.STRING },
                    min: { type: Type.STRING },
                    max: { type: Type.STRING },
                    unit: { type: Type.STRING },
                  },
                  required: ['parameter', 'max', 'unit'],
                },
              },
              recommendedOp: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    parameter: { type: Type.STRING },
                    min: { type: Type.STRING },
                    typ: { type: Type.STRING },
                    max: { type: Type.STRING },
                    unit: { type: Type.STRING },
                  },
                  required: ['parameter', 'unit'],
                },
              },
              pinRules: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    pinNumber: { type: Type.STRING },
                    pinName: { type: Type.STRING },
                    direction: { type: Type.STRING },
                    voltageRange: { type: Type.STRING },
                    requirement: { type: Type.STRING },
                    critical: { type: Type.BOOLEAN },
                  },
                  required: ['pinNumber', 'pinName', 'direction', 'voltageRange', 'requirement', 'critical'],
                },
              },
              referenceCircuitNotes: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              pcbLayoutGuidelines: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              constraints: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    type: { type: Type.STRING, description: 'pin | electrical | layout | topology | dfm' },
                    targetPinOrNet: { type: Type.STRING },
                    assertion: { type: Type.STRING },
                    severity: { type: Type.STRING, description: 'error | warning | info' },
                    consumer: { type: Type.STRING, description: 'ERC | DRC | LAYOUT | AGENT' },
                    executable: { type: Type.BOOLEAN },
                    absMaxVolts: { type: Type.NUMBER },
                  },
                  required: ['type', 'targetPinOrNet', 'assertion', 'severity', 'consumer', 'executable'],
                },
              },
            },
            required: [
              'partNumber',
              'manufacturer',
              'package',
              'summary',
              'absMaxRatings',
              'recommendedOp',
              'pinRules',
              'referenceCircuitNotes',
              'pcbLayoutGuidelines',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Omit<DatasheetSpec, 'id'> & {
        constraints?: Array<Partial<DesignConstraint>>;
      };
      const normalizedConstraints: DesignConstraint[] = (parsed.constraints ?? []).map((c, i) => ({
        id: `dsc-${Date.now()}-${i}`,
        type: (['pin', 'electrical', 'layout', 'topology', 'dfm'].includes(String(c.type))
          ? c.type
          : 'electrical') as DesignConstraint['type'],
        targetPart: parsed.partNumber,
        targetPinOrNet: String(c.targetPinOrNet || 'VDD'),
        assertion: String(c.assertion || ''),
        severity: (['error', 'warning', 'info'].includes(String(c.severity))
          ? c.severity
          : 'warning') as DesignConstraint['severity'],
        consumer: (['ERC', 'DRC', 'LAYOUT', 'AGENT'].includes(String(c.consumer))
          ? c.consumer
          : 'AGENT') as DesignConstraint['consumer'],
        executable: Boolean(c.executable),
        source: `${parsed.partNumber} Datasheet`,
        absMaxVolts: typeof c.absMaxVolts === 'number' ? c.absMaxVolts : undefined,
      }));
      const spec: DatasheetSpec = {
        ...parsed,
        constraints: normalizedConstraints,
        id: `ds-${Date.now()}`,
      };
      res.json({ datasheet: spec });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Datasheet 解析失败';
      res.status(500).json({ error: msg });
    }
  });

  // 1.5 Custom Hardware Skill Compiler Endpoint
  app.post('/api/skills/compile', async (req, res) => {
    try {
      const {
        name,
        targetDomain = '嵌入式硬件与电源协同设计',
        hardwareBrief,
        fabConstraints,
        datasheets = [],
        project = null,
        extraNotes = '',
      } = req.body as {
        name?: string;
        targetDomain?: string;
        hardwareBrief?: string;
        fabConstraints?: CustomFabConstraints;
        datasheets?: DatasheetSpec[];
        project?: EdaProject | null;
        extraNotes?: string;
      };

      if (!hardwareBrief?.trim() && datasheets.length === 0 && !project) {
        return res.status(400).json({
          error: '请至少填写目标硬件需求描述、上传芯片 Datasheet，或导入当前参考工程网表。',
        });
      }

      const safeFab: CustomFabConstraints = fabConstraints ?? {
        boardLayers: 2,
        copperOz: 1,
        minTraceMm: 0.127,
        minSpaceMm: 0.127,
        minDrillMm: 0.3,
        preferredPackage: '0603',
        impedanceRules: '常规单端 50Ω / USB 90Ω 差分',
      };

      const dsContext = datasheets.map((d) => ({
        partNumber: d.partNumber,
        manufacturer: d.manufacturer,
        lcscPart: d.lcscPart,
        package: d.package,
        vrefVolts: d.vrefVolts,
        absMaxRatings: d.absMaxRatings,
        criticalPins: d.pinRules.filter((p) => p.critical),
        pcbLayoutGuidelines: d.pcbLayoutGuidelines,
      }));

      const projContext = project
        ? {
            name: project.name,
            board: project.board,
            components: project.schematic.components.map((c) => ({
              designator: c.designator,
              value: c.value,
              lcscPart: c.lcscPart,
              footprint: c.footprint,
              pins: c.pins.map((p) => `${p.number}:${p.name}->${p.net ?? 'NC'}`),
            })),
          }
        : null;

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `你是资深 EDA 领域 Skill 架构师。请根据用户提供的真实硬件目标、嘉立创生产工艺参数、芯片 Datasheet 关键规则与参考原理图/网表，编译一份高精度、高命中率的专属「嘉立创EDA专业版 (EasyEDA Pro) 协同设计 Skill」。

要求：
1. 生成精准的专属审查/设计规则清单 (customRules，建议 6~12 条)，每条必须紧密结合用户输入的具体芯片型号（如引脚序号、绝对最大额定值、Vref 计算公式、封装、天线净空或热环路要求）、具体板卡工艺（如 ${safeFab.boardLayers}层板/${safeFab.copperOz}oz/线宽${safeFab.minTraceMm}mm）和参考网表拓扑，杜绝空泛套话。
2. 生成可直接作为 Agent System Prompt / SKILL.md 使用的 Markdown 文档 (compiledSkillMd)，包含 YAML frontmatter、目标硬件架构摘要、关键电源/信号预算、LCSC 选型偏好（${safeFab.preferredPackage}）以及针对本硬件的 \`easyeda-pro exec\` 自动化校验步骤。
3. 所有内容使用严谨工程中文输出。

【用户输入上下文】
- Skill 名称偏好: ${name || '未指定（请自动命名）'}
- 应用领域: ${targetDomain}
- 硬件功能与目标描述: ${hardwareBrief || '（未单独填写，请结合以下手册与网表推导）'}
- 补充设计备注/BOM要求: ${extraNotes || '无'}
- 制板工艺与规范: ${JSON.stringify(safeFab)}
- 已绑定芯片 Datasheet (${dsContext.length}份): ${JSON.stringify(dsContext)}
- 参考工程原理图与网表: ${projContext ? JSON.stringify(projContext) : '暂未挂载工程'}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              compiledName: { type: Type.STRING },
              referenceTopologySummary: { type: Type.STRING },
              compiledSkillMd: { type: Type.STRING },
              customRules: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    category: { type: Type.STRING, description: 'ERC | DRC | DATASHEET | LAYOUT | BOM' },
                    severity: { type: Type.STRING, description: 'error | warning | info' },
                    title: { type: Type.STRING },
                    ruleText: { type: Type.STRING },
                  },
                  required: ['category', 'severity', 'title', 'ruleText'],
                },
              },
            },
            required: ['compiledName', 'referenceTopologySummary', 'compiledSkillMd', 'customRules'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        compiledName: string;
        referenceTopologySummary: string;
        compiledSkillMd: string;
        customRules: Array<{
          category: string;
          severity: string;
          title: string;
          ruleText: string;
        }>;
      };

      const rules: CustomSkillRule[] = (parsed.customRules ?? []).map((r, idx) => ({
        id: `rule-${Date.now()}-${idx}`,
        category: (['ERC', 'DRC', 'DATASHEET', 'LAYOUT', 'BOM'].includes(r.category)
          ? r.category
          : 'ERC') as CustomSkillRule['category'],
        severity: (['error', 'warning', 'info'].includes(r.severity)
          ? r.severity
          : 'warning') as CustomSkillRule['severity'],
        title: r.title,
        ruleText: r.ruleText,
        enabled: true,
      }));

      const skill: CustomSkillProfile = {
        id: `skill-${Date.now()}`,
        name: name?.trim() || parsed.compiledName || '定制硬件协同 Skill',
        targetDomain,
        hardwareBrief: hardwareBrief?.trim() || parsed.referenceTopologySummary,
        fabConstraints: safeFab,
        boundPartNumbers: datasheets.map((d) => d.partNumber),
        referenceTopologySummary: parsed.referenceTopologySummary,
        customRules: rules,
        compiledSkillMd: parsed.compiledSkillMd,
        createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      };

      res.json({ skill });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '专属 Skill 编译失败';
      res.status(500).json({ error: msg });
    }
  });

  async function runAgentOrchestration(
    prompt: string,
    project: EdaProject | null,
    history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
    customSkill: CustomSkillProfile | null = null,
    baseSnapshotId?: string
  ) {
    const ai = getGeminiClient();
    const toolTraces: AgentToolTrace[] = [];
    const collectedPatches: DesignPatchAction[] = [];
    const collectedDrawings: DesignDrawingAction[] = [];
    const collectedCli: Array<{ label: string; command: string }> = [];

    const activeSkillBlock = customSkill
      ? `\n\n【用户已激活专属定制硬件 Skill：${customSkill.name}】
- 应用领域：${customSkill.targetDomain}
- 硬件目标摘要：${customSkill.hardwareBrief}
- 参考拓扑理解：${customSkill.referenceTopologySummary}
- 绑定核心芯片：${customSkill.boundPartNumbers.join('、') || '无'}
- 强制板厂工艺规范：${customSkill.fabConstraints.boardLayers}层板 / ${customSkill.fabConstraints.copperOz}oz铜厚 / 最小线宽 ${customSkill.fabConstraints.minTraceMm}mm / 最小间距 ${customSkill.fabConstraints.minSpaceMm}mm / 最小孔径 ${customSkill.fabConstraints.minDrillMm}mm / 首选封装 ${customSkill.fabConstraints.preferredPackage} / 阻抗要求 ${customSkill.fabConstraints.impedanceRules}
- 必须逐条执行的专属核验规则（请作为最高优先级注入每次审查、计算与 draw_schematic_and_pcb 绘制决策中）：
${customSkill.customRules
  .filter((r) => r.enabled)
  .map((r, i) => `  ${i + 1}. [${r.severity.toUpperCase()}][${r.category}] ${r.title}: ${r.ruleText}`)
  .join('\n')}`
      : '';

    const systemInstruction = `你是「嘉立创EDA专业版 (EasyEDA Pro) AI 协同设计与审查智能体」，融合了以下四大技能体系：
1. datasheet_reader_skill：结合器件手册绝对最大额定值、Vref、引脚上下拉/RC复位约束与推荐电路进行分析；
2. eda-ai-review：执行原理图 ERC、原理图与 PCB 一致性、高速信号/电源热环路/天线净空区、以及嘉立创 JLCPCB DFM 检查；
3. easyeda-api-skill & 官方 CLI (https://prodocs.lceda.cn/cn/api/guide/cli.html)：生成可直接通过 \`easyeda-pro exec "..."\` 在本地客户端执行的 \`eda.*\` 脚本；
4. easyeda-agent：既可以作为独立硬件协同智能体分析/审查现有设计，也可以通过 \`draw_schematic_and_pcb\` 工具直接绘制完整的原理图与 PCB 布局布线（并自动回读 ERC/DRC 验证结果），同时也可被其他主 Agent 作为子 Agent 调用。${activeSkillBlock}

重要准则：
- 分析/审查现有工程时，必须先调用工具（inspect_schematic_summary、inspect_pcb_layout、query_datasheet_rules、run_erc_drc_dfm_audit、calculate_circuit_params）获取真实数据后再下结论，并明确标注验证边界（如规则审查不替代 SPICE 瞬态/热/EMC 仿真）。
- 当用户要求“绘制 / 设计 / 生成 / 添加电路、原理图或 PCB”时，必须调用 \`draw_schematic_and_pcb\` 工具，并在 \`intentSummary\` 与 \`evidenceLabel\` 中显式说明设计假设与手册依据。
- 修改局部参数/布局时，主动调用 \`propose_design_patch\` 并填写真实的 \`evidenceLabel\` / \`evidenceType\` 证据引用。`;

    const contents: Array<{ role: string; parts: unknown[] }> = [
      ...history.slice(-6).map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      })),
      { role: 'user', parts: [{ text: prompt }] },
    ];

    let finalText = '';
    for (let round = 0; round < 5; round++) {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: contents as never,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          tools: [{ functionDeclarations: EDA_TOOLS }],
        },
      });

      const candidateContent = response.candidates?.[0]?.content;
      const calls = response.functionCalls;

      if (!calls || calls.length === 0) {
        finalText = response.text ?? '已完成分析。';
        break;
      }

      if (candidateContent) {
        contents.push(candidateContent as never);
      }

      const responseParts: unknown[] = [];
      for (const call of calls) {
        const t0 = Date.now();
        const toolArgs = (call.args ?? {}) as Record<string, unknown>;
        const result = executeLocalEdaTool(
          call.name ?? '',
          toolArgs,
          project,
          collectedPatches,
          collectedDrawings,
          collectedCli,
          baseSnapshotId
        );
        const durationMs = Date.now() - t0;

        toolTraces.push({
          id: `trace-${round}-${call.name}-${Math.random().toString(36).slice(2, 6)}`,
          toolName: call.name ?? 'unknown',
          args: toolArgs,
          resultSummary: JSON.stringify(result).slice(0, 180) + (JSON.stringify(result).length > 180 ? '...' : ''),
          durationMs,
        });

        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: { result },
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });

      if (round === 4) {
        const summaryResp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: contents as never,
          config: { systemInstruction },
        });
        finalText = summaryResp.text ?? '已完成协同分析。';
      }
    }

    const designIntent: DesignIntent = {
      summary: prompt.slice(0, 140),
      targetFunction: customSkill?.targetDomain || (collectedDrawings[0]?.label ?? '原理图与 PCB 协同审查/设计'),
      powerRails: Array.from(
        new Set(
          (project?.schematic.components ?? [])
            .flatMap((c) => c.pins.map((p) => p.net || ''))
            .filter((n) => /^(3V3|5V|12V|24V|1V8|VCC|VDD|VBUS)/i.test(n))
        )
      ),
      keyComponents: (project?.schematic.components ?? []).slice(0, 6).map((c) => `${c.designator}(${c.value})`),
      assumptions: [
        customSkill ? `遵循定制 Skill「${customSkill.name}」` : '遵循标准嘉立创 JLCPCB DFM 工艺阈值',
        project ? `基于工程「${project.name}」网表事实拓扑` : '当前从空白工作区进行前向设计',
      ],
      openQuestions: ['当前结论不包含 SPICE 瞬态/环路仿真与热实测验证，关键功率/模拟节点建议在外部仿真确认'],
      confidence: project && (project.datasheets.length > 0 || customSkill) ? 'high' : 'medium',
    };

    return {
      reply: finalText,
      toolTraces,
      designIntent,
      proposedPatches: collectedPatches,
      proposedDrawings: collectedDrawings,
      cliCommands: collectedCli,
      verificationScope: 'rule_based_only' as const,
      degradedMode: false,
    };
  }

  // 2. Autonomous Schematic + PCB + Datasheet Function-Calling Agent Endpoint (UI)
  app.post('/api/agent/run', async (req, res) => {
    const { prompt, project = null, history = [], customSkill = null, baseSnapshotId } = req.body as {
      prompt?: string;
      project?: EdaProject | null;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      customSkill?: CustomSkillProfile | null;
      baseSnapshotId?: string;
    };

    if (!prompt?.trim()) {
      return res.status(400).json({ error: '缺少用户指令。' });
    }

    try {
      const out = await runAgentOrchestration(prompt, project, history, customSkill, baseSnapshotId);
      res.json(out);
    } catch (err) {
      // Deterministic Graceful Degradation when LLM provider is unavailable (P2-12)
      if (project) {
        const bundle = runCoDesignAuditWithReport(project, baseSnapshotId);
        const errMsg = err instanceof Error ? err.message : '大模型服务暂不可用';
        return res.json({
          reply: `大模型编排服务异常（${errMsg}），已自动降级为确定性协同规则引擎结果：\n- 布局质量评分：${bundle.geometryMetrics.layoutScore}/100\n- 检出 ${bundle.findings.filter((f) => f.severity === 'error').length} 项错误、${bundle.findings.filter((f) => f.severity === 'warning').length} 项警告\n- 验证范围：${bundle.disclaimer}`,
          toolTraces: [],
          proposedPatches: bundle.findings.map((f) => f.patchAction).filter(Boolean),
          proposedDrawings: [],
          cliCommands: [],
          verificationScope: bundle.verificationScope,
          degradedMode: true,
        });
      }
      const msg = err instanceof Error ? err.message : 'Agent 执行异常';
      res.status(500).json({ error: msg });
    }
  });

  // 3. Sub-Agent Discovery & External Orchestrator Invocation Endpoints
  app.get('/api/v1/agent-card', (_req, res) => {
    res.json({
      name: 'lceda-codesign-subagent',
      version: '1.2.0',
      description:
        'Industrial EDA Co-Design & Review Sub-Agent for EasyEDA Pro (Datasheet Constraints + Custom Skill Compiler + ERC/DRC/DFM + GeometryEvaluator + Schematic/PCB Authoring).',
      invocationModes: ['standalone_external_llm', 'http_subagent_api', 'stdio_mcp_server'],
      modelAdapter: {
        activeProvider: 'google-genai',
        activeModel: 'gemini-4-hydrogen',
        configured: Boolean(process.env.GEMINI_API_KEY),
        deterministicFallbackEnabled: true,
      },
      supportedVerificationScopes: ['rule_based_only'],
      writeSafetyPolicy: 'dry_run_preview_and_snapshot_rollback',
      endpoints: {
        invokeSubAgent: 'POST /api/v1/subagent/invoke (supports dry_run, baseSnapshotId, customSkill)',
        compileCustomSkill: 'POST /api/skills/compile',
        deterministicAudit: 'POST /api/v1/tools/audit (returns coverageSummary + geometryMetrics + findings)',
        datasheetParse: 'POST /api/datasheet/parse (returns structured specs + executable DesignConstraint[])',
      },
      tools: EDA_TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
    });
  });

  app.post('/api/v1/tools/audit', (req, res) => {
    const { project, baseSnapshotId } = req.body as { project?: EdaProject; baseSnapshotId?: string };
    if (!project || !project.schematic || !project.pcb) {
      return res.status(400).json({ error: 'Missing valid EdaProject payload (schematic + pcb + board).' });
    }
    const bundle = runCoDesignAuditWithReport(project, baseSnapshotId);
    res.json({
      ok: true,
      snapshotId: bundle.snapshotId,
      verificationScope: bundle.verificationScope,
      disclaimer: bundle.disclaimer,
      coverageSummary: bundle.coverageSummary,
      geometryMetrics: bundle.geometryMetrics,
      summary: {
        total: bundle.findings.length,
        errors: bundle.findings.filter((f) => f.severity === 'error').length,
        warnings: bundle.findings.filter((f) => f.severity === 'warning').length,
      },
      findings: bundle.findings,
    });
  });

  app.post('/api/v1/subagent/invoke', async (req, res) => {
    try {
      const {
        task,
        project = null,
        history = [],
        customSkill = null,
        dry_run = false,
        baseSnapshotId,
      } = req.body as {
        task?: string;
        project?: EdaProject | null;
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        customSkill?: CustomSkillProfile | null;
        dry_run?: boolean;
        baseSnapshotId?: string;
      };
      if (!task?.trim()) {
        return res.status(400).json({ error: 'Missing required "task" field for sub-agent invocation.' });
      }
      const result = await runAgentOrchestration(task, project, history, customSkill, baseSnapshotId);
      const affectedDesignators = Array.from(
        new Set([
          ...result.proposedPatches.flatMap((p) =>
            [
              p.changes.updateComponentValue?.designator,
              p.changes.moveFootprint?.designator,
              p.changes.swapPins?.designator,
              p.changes.addPullupResistors?.designator,
            ].filter(Boolean) as string[]
          ),
          ...result.proposedDrawings.flatMap((d) => (d.schematicComponents ?? []).map((c) => c.designator)),
        ])
      );
      res.json({
        ok: true,
        subAgent: 'lceda-codesign-subagent',
        activeSkill: customSkill ? customSkill.name : 'default-lceda-skill',
        dryRun: Boolean(dry_run),
        dryRunPreview: {
          patchCount: result.proposedPatches.length,
          drawingCount: result.proposedDrawings.length,
          affectedDesignators,
          requiresUserConfirmationToCommit: true,
        },
        ...result,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sub-Agent execution failed';
      res.status(500).json({ ok: false, error: msg });
    }
  });

  // 4. User-Drawn Board Functional Usability + Layout/Routing/Clearance/Copper-Pour Deep Review Endpoint
  app.post('/api/review/board', async (req, res) => {
    const {
      project = null,
      designGoal = '',
      imageBase64,
      imageMimeType,
      fileName,
      customSkill = null,
    } = req.body as {
      project?: EdaProject | null;
      designGoal?: string;
      imageBase64?: string;
      imageMimeType?: string;
      fileName?: string;
      customSkill?: CustomSkillProfile | null;
    };

    if (!project && !imageBase64) {
      return res.status(400).json({
        error: '请先加载 EDA 工程文件，或上传你绘制的原理图 / PCB 截图或 PDF 图纸后再进行体检。',
      });
    }

    const deterministic = project ? evaluateBoardSelfReview(project) : null;

    try {
      const ai = getGeminiClient();
      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];

      if (imageBase64 && imageMimeType) {
        parts.push({
          inlineData: {
            mimeType: imageMimeType,
            data: imageBase64,
          },
        });
      }

      const projectContext = project
        ? {
            name: project.name,
            description: project.description,
            board: project.board,
            schematicComponents: project.schematic.components.map((c) => ({
              designator: c.designator,
              name: c.name,
              value: c.value,
              category: c.category,
              footprint: c.footprint,
              lcscPart: c.lcscPart,
              pins: c.pins.map((p) => `${p.number}:${p.name}(${p.type})->${p.net || 'NC'}`),
            })),
            pcbFootprints: project.pcb.footprints.map((f) => ({
              designator: f.designator,
              package: f.package,
              layer: f.layer,
              x: f.x,
              y: f.y,
              w: f.width,
              h: f.height,
              hasKeepout: Boolean(f.keepoutZones?.length),
            })),
            pcbTrackSummary: {
              totalTracks: project.pcb.tracks.length,
              byNet: Array.from(
                project.pcb.tracks.reduce((acc, t) => {
                  const prev = acc.get(t.net) ?? { count: 0, minW: t.widthMm, layers: new Set<string>() };
                  prev.count += 1;
                  prev.minW = Math.min(prev.minW, t.widthMm);
                  prev.layers.add(t.layer);
                  acc.set(t.net, prev);
                  return acc;
                }, new Map<string, { count: number; minW: number; layers: Set<string> }>())
              ).map(([net, info]) => ({
                net,
                segments: info.count,
                minWidthMm: info.minW,
                layers: Array.from(info.layers),
              })),
            },
            pcbViasCount: project.pcb.vias.length,
            pcbZones: project.pcb.zones.map((z) => ({
              id: z.id,
              net: z.net,
              layer: z.layer,
              x: z.x,
              y: z.y,
              width: z.width,
              height: z.height,
            })),
            datasheetsBound: project.datasheets.map((d) => ({
              partNumber: d.partNumber,
              vrefVolts: d.vrefVolts,
              absMaxRatings: d.absMaxRatings,
              pcbLayoutGuidelines: d.pcbLayoutGuidelines,
            })),
          }
        : null;

      const skillContext = customSkill
        ? `\n【用户已绑定定制硬件规范 Skill：${customSkill.name}】\n工艺约束: ${JSON.stringify(customSkill.fabConstraints)}\n规则:\n${customSkill.customRules
            .filter((r) => r.enabled)
            .map((r, idx) => `${idx + 1}. [${r.severity}] ${r.title}: ${r.ruleText}`)
            .join('\n')}`
        : '';

      parts.push({
        text: `你是拥有 15 年以上实战量产经验的资深硬件架构师与 PCB Layout 审板专家。现在一位硬件工程师/用户提交了**自己设计、自己绘制**的板子，请你严格围绕以下四个核心工程维度进行深度体检，绝不敷衍：

1. **原理图功能是否合理、是否可用（Schematic Functional Feasibility & Usability）**：
   - 结合用户说明的设计目标（如有）及器件连接关系，判断整板能否真正上电工作？
   - 检查常见自绘板致命坑：电源输入/LDO/Buck 拓扑是否完整、电平域是否匹配（如 5V MCU 直连 3.3V 芯片未做电平转换）、Type-C CC 引脚是否缺 5.1k 下拉电阻导致供电无输出、USB D+/D- 是否反接/缺串联电阻或 ESD、I2C/UART/BOOT/EN/NRST 上下拉或复位 RC 是否合理、晶振起振与负载电容是否匹配、继电器/电机等感性负载是否缺续流二极管、ADC/传感器接口是否缺滤波或限流保护。
2. **PCB Layout 与布线是否合理（Routing & Current Capacity）**：
   - 核查是否存在未布线飞线、电源主干/开关节点/GND 线宽载流能力是否足够、Buck/LDO 功率热环路是否紧凑、高频去耦电容是否靠近芯片电源脚、高速信号/差分对布线与换层过孔回流是否合理。
3. **间距与封装碰撞是否合理（Clearance, Collisions & DFM）**：
   - 检查元件封装间距/物理碰撞干涉、板边安全距离（是否会被 V-Cut/铣刀切到）、线距/爬电距离（尤其高压区与信号区之间）、天线净空区是否遵守规则。
4. **铺铜与参考平面规划是否合理（Copper Pour & Return Plane）**：
   - 检查是否正确铺设完整 GND 地平面、有无孤岛铜/碎铜或天线条状铜皮、顶底层铺铜覆盖率与缝合地过孔、异网络同层铺铜冲突、铺铜内缩板边距离、功率大电流区铺铜散热及连接方式。

【用户设计意图/板子功能说明】
${designGoal?.trim() ? designGoal.trim() : '（用户未填写文字说明，请从原理图/图纸自行推导板卡功能并评估合理性）'}

【图纸附件】
${imageBase64 ? `用户上传了自绘原理图/PCB 图纸：${fileName || 'uploaded_board'}（请仔细辨识图中元件丝印、连线、网络标签、走线粗细、器件间距与铺铜情况）` : '未附加图片/PDF，仅基于结构化 EDA 工程数据进行精确审计'}

【确定性引擎预检指标与事实问题（供参考，务必纳入结论但同时补充更高层次电路/Layout洞察）】
${deterministic ? JSON.stringify({ metrics: deterministic.metrics, findingsCount: deterministic.findings.length, findings: deterministic.findings.map((f) => ({ code: f.code, severity: f.severity, title: f.title, description: f.description })) }) : '无结构化网表数据（纯图纸审查模式）'}

【结构化 EDA 工程数据】
${projectContext ? JSON.stringify(projectContext) : '无（请重点分析上传的图纸图像/PDF）'}
${skillContext}

请输出严格的结构化 JSON 审查报告（全部使用专业、直观、可执行的工程中文），对于图纸中看不清或未提供完整网表的细节，请诚实标明不确定边界，绝不编造不存在的元器件标号。`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              verdict: {
                type: Type.STRING,
                description: 'ready_for_fab | needs_minor_fixes | critical_redesign',
              },
              verdictSummary: { type: Type.STRING },
              inferredFunction: { type: Type.STRING },
              usabilityAssessment: {
                type: Type.OBJECT,
                properties: {
                  usable: { type: Type.BOOLEAN },
                  reason: { type: Type.STRING },
                  missingBlocks: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['usable', 'reason', 'missingBlocks'],
              },
              schematicReview: {
                type: Type.OBJECT,
                properties: {
                  summary: { type: Type.STRING },
                  strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
                  issues: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        severity: { type: Type.STRING },
                        title: { type: Type.STRING },
                        detail: { type: Type.STRING },
                        suggestion: { type: Type.STRING },
                        designators: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ['severity', 'title', 'detail', 'suggestion', 'designators'],
                    },
                  },
                },
                required: ['summary', 'strengths', 'issues'],
              },
              routingReview: {
                type: Type.OBJECT,
                properties: {
                  summary: { type: Type.STRING },
                  powerAndCurrentNotes: { type: Type.STRING },
                  signalRoutingNotes: { type: Type.STRING },
                  issues: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        severity: { type: Type.STRING },
                        title: { type: Type.STRING },
                        detail: { type: Type.STRING },
                        suggestion: { type: Type.STRING },
                        nets: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ['severity', 'title', 'detail', 'suggestion', 'nets'],
                    },
                  },
                },
                required: ['summary', 'powerAndCurrentNotes', 'signalRoutingNotes', 'issues'],
              },
              clearanceReview: {
                type: Type.OBJECT,
                properties: {
                  summary: { type: Type.STRING },
                  issues: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        severity: { type: Type.STRING },
                        title: { type: Type.STRING },
                        detail: { type: Type.STRING },
                        suggestion: { type: Type.STRING },
                        targets: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ['severity', 'title', 'detail', 'suggestion', 'targets'],
                    },
                  },
                },
                required: ['summary', 'issues'],
              },
              pourReview: {
                type: Type.OBJECT,
                properties: {
                  summary: { type: Type.STRING },
                  returnPlaneNotes: { type: Type.STRING },
                  issues: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        severity: { type: Type.STRING },
                        title: { type: Type.STRING },
                        detail: { type: Type.STRING },
                        suggestion: { type: Type.STRING },
                        zones: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ['severity', 'title', 'detail', 'suggestion', 'zones'],
                    },
                  },
                },
                required: ['summary', 'returnPlaneNotes', 'issues'],
              },
              priorityActions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    priority: { type: Type.STRING, description: 'P0 | P1 | P2' },
                    area: { type: Type.STRING },
                    action: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['priority', 'area', 'action', 'reason'],
                },
              },
            },
            required: [
              'verdict',
              'verdictSummary',
              'inferredFunction',
              'usabilityAssessment',
              'schematicReview',
              'routingReview',
              'clearanceReview',
              'pourReview',
              'priorityActions',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Omit<
        BoardReviewReport,
        'metrics' | 'deterministicFindings' | 'sourceMode' | 'generatedAt'
      >;

      const normalizeSev = (s: string): 'error' | 'warning' | 'info' =>
        s === 'error' || s === 'warning' || s === 'info' ? s : 'warning';

      const report: BoardReviewReport = {
        verdict:
          parsed.verdict === 'ready_for_fab' ||
          parsed.verdict === 'needs_minor_fixes' ||
          parsed.verdict === 'critical_redesign'
            ? parsed.verdict
            : 'needs_minor_fixes',
        verdictSummary: parsed.verdictSummary,
        inferredFunction: parsed.inferredFunction,
        usabilityAssessment: parsed.usabilityAssessment,
        schematicReview: {
          ...parsed.schematicReview,
          issues: (parsed.schematicReview?.issues ?? []).map((it) => ({
            ...it,
            severity: normalizeSev(it.severity),
          })),
        },
        routingReview: {
          ...parsed.routingReview,
          issues: (parsed.routingReview?.issues ?? []).map((it) => ({
            ...it,
            severity: normalizeSev(it.severity),
          })),
        },
        clearanceReview: {
          ...parsed.clearanceReview,
          issues: (parsed.clearanceReview?.issues ?? []).map((it) => ({
            ...it,
            severity: normalizeSev(it.severity),
          })),
        },
        pourReview: {
          ...parsed.pourReview,
          issues: (parsed.pourReview?.issues ?? []).map((it) => ({
            ...it,
            severity: normalizeSev(it.severity),
          })),
        },
        priorityActions: (parsed.priorityActions ?? []).map((p) => ({
          ...p,
          priority: p.priority === 'P0' || p.priority === 'P1' || p.priority === 'P2' ? p.priority : 'P1',
        })),
        metrics: deterministic?.metrics,
        deterministicFindings: deterministic?.findings,
        sourceMode: imageBase64 ? 'multimodal_image_plus_ai' : 'eda_project_plus_ai',
        generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      };

      res.json({ report });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '自绘板 AI 审查服务异常';
      res.status(500).json({
        error: msg,
        deterministicFallback: deterministic
          ? {
              metrics: deterministic.metrics,
              deterministicFindings: deterministic.findings,
            }
          : null,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`LCEDA Co-Design Agent running on http://0.0.0.0:${port}`);
  });
}

startServer();
