#!/usr/bin/env node
/**
 * LCEDA Pro Co-Design & Review MCP Server (stdio JSON-RPC 2.0) — v3.0
 *
 * Combines:
 *  1. Official CLI control  — `lceda-pro` / `easyeda-pro` (doctor, open, session,
 *     mode, functions, doc api/external/format, format validate, invoke, --mcp).
 *  2. Datasheet constraint extraction (datasheet_reader_skill lineage).
 *  3. Schematic-informed topology + verified subcircuit blocks (easyeda-agent lineage).
 *  4. Deterministic ERC/DRC/SI/DFM co-design audit + engineering calculators
 *     (eda-ai-review lineage, 35 documented rule codes).
 *  5. Live project capture → EdaProject so audits run on the *real* design.
 *
 * Zero external npm dependencies. Run: `node mcp/lceda-mcp-server.mjs`
 * Configure in mcp.json with `--mcp stdio`.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import {
  Commands,
  buildCliCommand,
  discoverSession,
  getActiveSession,
  getCapabilities,
  invokeScript,
  listSessions,
  openProject,
  closeSession,
  runAllowlisted,
  runCli,
  runSpec,
  setActiveSession,
  CODE_SAFE_BYTES,
} from './lceda-core.mjs';
import {
  COMPACT_CAPTURE_SCRIPT,
  DRC_SCRIPT,
  NETLIST_SCRIPT,
  SYNC_SCRIPT,
  exportScript,
  placeComponentsScript,
} from './lceda-scripts.mjs';
import { RULE_CATALOG, RULE_CODES, summarizeRules } from './lceda-rules.mjs';

const execFileAsync = promisify(execFile);
const SERVER_URL = (process.env.LCEDA_SERVER_URL || 'http://127.0.0.1:3102').replace(/\/$/, '');

let snapshotVersion = 1;

/* --------------------------- backend helpers ----------------------------- */

async function callBackendJson(routePath, method = 'GET', bodyObj, timeoutMs = 20_000) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const resp = await fetch(`${SERVER_URL}${routePath}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = await resp.json();
    return { ok: resp.ok, status: resp.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

async function backendAlive() {
  const res = await callBackendJson('/api/health', 'GET', undefined, 4000);
  return res.ok;
}

/* --------------------------- project loading ----------------------------- */

/**
 * Protel2 netlist parser (mirrors src/lib/lcedaLiveCapture.ts).
 *
 * JLCEDA exports component blocks as flat key/value pairs:
 *   [ DESIGNATOR / U1 / FOOTPRINT / LQFP-48 / PARTTYPE / STM32F103C8T6 ... ]
 * Blank optional fields shift the pairing, so fields are resolved by key name.
 * Net blocks look like "( netName / designator-pin footprint-pin pinType )".
 */
function parseProtelNetlistLite(text) {
  const components = [];
  const nets = [];
  const pinNet = new Map();
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());
  let mode = null;
  let raw = [];

  // Keys are tried in priority order: "Supplier Part" wins over "LCSC Part Name".
  const fieldOf = (block, keys) => {
    const wanted = keys.map((k) => k.toLowerCase());
    for (const key of wanted) {
      for (let i = 0; i < block.length; i++) {
        const cur = block[i] && block[i].toLowerCase();
        if (!cur || cur !== key) continue;
        for (let j = i + 1; j < block.length; j++) {
          if (!block[j]) continue;
          if (wanted.includes(block[j].toLowerCase())) return undefined;
          return block[j];
        }
      }
    }
    return undefined;
  };

  const flushComponent = () => {
    const block = raw;
    raw = [];
    const designator = fieldOf(block, ['designator', 'refdes', 'reference']);
    if (!designator) return;
    components.push({
      designator,
      footprint: fieldOf(block, ['footprint', 'package']),
      value: fieldOf(block, ['parttype', 'part type', 'value', 'comment', 'device']),
      lcscPart: fieldOf(block, ['supplier part', 'lcsc part', 'lcsc part name']),
    });
  };

  const flushNet = () => {
    const entries = raw.filter(Boolean);
    raw = [];
    if (!entries.length) return;
    const name = entries[0];
    const pins = [];
    for (const line of entries.slice(1)) {
      const token = line.split(/\s+/)[0];
      if (!token) continue;
      const cut = token.lastIndexOf('-');
      if (cut <= 0 || cut >= token.length - 1) continue;
      const designator = token.slice(0, cut).trim();
      const pin = token.slice(cut + 1).trim();
      if (!designator || !pin) continue;
      pins.push({ designator, pin });
      pinNet.set(`${designator}-${pin}`, name);
    }
    if (pins.length) nets.push({ name, pins });
  };

  for (const line of lines) {
    if (!line) {
      if (mode === 'component' || mode === 'net') raw.push('');
      continue;
    }
    if (line === '[') {
      if (mode === 'component') flushComponent();
      if (mode === 'net') flushNet();
      mode = 'component';
      raw = [];
    } else if (line === ']') {
      if (mode === 'component') flushComponent();
      mode = null;
      raw = [];
    } else if (line === '(') {
      if (mode === 'component') flushComponent();
      if (mode === 'net') flushNet();
      mode = 'net';
      raw = [];
    } else if (line === ')') {
      if (mode === 'net') flushNet();
      mode = null;
      raw = [];
    } else if (mode) {
      raw.push(line);
    }
  }
  if (mode === 'component') flushComponent();
  if (mode === 'net') flushNet();

  return { components, nets, pinNet };
}

function inferCategory(name) {
  const s = String(name || '').toUpperCase();
  if (/(ESP32|STM32|RP2040|ATMEGA|GD32|CH32|NRF52)/.test(s)) return 'MCU';
  if (/(TPS|AMS1117|LDO|BUCK|BOOST|TP4056|CH224|MT3608)/.test(s)) return 'POWER';
  if (/(SHT|BME|BMP|AHT|MPU6050|SENSOR)/.test(s)) return 'SENSOR';
  if (/(USB|TYPE-?C|HDR|CONN|HEADER|JST)/.test(s)) return 'CONNECTOR';
  if (/(CH340|CP210|FT232|CAN|RS485|MAX323)/.test(s)) return 'INTERFACE';
  if (/(XTAL|CRYSTAL|HC-49)/.test(s)) return 'CRYSTAL';
  return 'PASSIVE';
}

function pinTypeOf(name) {
  const n = String(name || '').toUpperCase();
  if (/^(GND|VSS|AGND|DGND|PGND)/.test(n)) return 'GND';
  if (/^(VDD|VCC|VBUS|VIN|VBAT|VSYS|3V3|5V|AVDD|DVDD)/.test(n)) return 'POWER_IN';
  if (/^(OUT|TX|MISO|SW|LX|BST|DOUT)/.test(n)) return 'OUTPUT';
  if (/^(IN|RX|EN|NRST|RESET|BOOT|CS|FB|ADJ)/.test(n)) return 'INPUT';
  return 'IO';
}

function projectFromNetlist(text, name) {
  const parsed = parseProtelNetlistLite(text);
  const byDesignator = new Map();
  const ensure = (des, meta) => {
    if (byDesignator.has(des)) return byDesignator.get(des);
    const value = meta?.value || des;
    const footprint = meta?.footprint || 'UNKNOWN';
    const comp = {
      id: `nl-${des}`,
      designator: des,
      name: value,
      value,
      footprint,
      category: inferCategory(`${value} ${footprint}`),
      x: 60 + (byDesignator.size % 4) * 165,
      y: 60 + Math.floor(byDesignator.size / 4) * 130,
      width: 120,
      height: 100,
      pins: [],
    };
    byDesignator.set(des, comp);
    return comp;
  };

  for (const c of parsed.components) ensure(c.designator, c);
  for (const net of parsed.nets) {
    for (const p of net.pins) {
      const comp = ensure(p.designator);
      comp.pins.push({ number: p.pin, name: `P${p.pin}`, type: pinTypeOf(`P${p.pin}`), net: net.name });
    }
  }

  return {
    id: `netlist-${Date.now()}`,
    name: name || 'Netlist Project',
    description: `Parsed from Protel2 netlist: ${parsed.components.length} components / ${parsed.nets.length} nets`,
    sourceFormat: 'json',
    board: { widthMm: 80, heightMm: 60, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
    schematic: { components: Array.from(byDesignator.values()), wires: [] },
    pcb: { footprints: [], tracks: [], vias: [], zones: [] },
    datasheets: [],
  };
}

function loadProjectFromFile(filePath) {
  const abs = path.resolve(String(filePath));
  const rawText = fs.readFileSync(abs, 'utf8');
  const lower = abs.toLowerCase();
  if (lower.endsWith('.net') || lower.endsWith('.txt')) {
    return projectFromNetlist(rawText, path.basename(abs));
  }
  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(rawText);
    if (parsed.schematic && parsed.pcb && parsed.board) return parsed;
    if (Array.isArray(parsed.nets)) {
      const compMap = new Map();
      for (const n of parsed.nets) {
        for (const pinRef of n.pins || []) {
          const [des, pinNum = '1'] = String(pinRef).split('.');
          if (!compMap.has(des)) {
            compMap.set(des, {
              id: `net-${des}`,
              designator: des,
              name: des,
              value: des,
              footprint: 'SMD',
              category: inferCategory(des),
              x: 80 + compMap.size * 120,
              y: 80,
              width: 110,
              height: 80,
              pins: [],
            });
          }
          compMap.get(des).pins.push({ number: pinNum, name: `P${pinNum}`, type: 'IO', net: n.name });
        }
      }
      return {
        id: `file-${Date.now()}`,
        name: path.basename(abs),
        description: `Loaded from ${abs}`,
        sourceFormat: 'json',
        board: { widthMm: 80, heightMm: 60, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
        schematic: { components: Array.from(compMap.values()), wires: [] },
        pcb: { footprints: [], tracks: [], vias: [], zones: [] },
        datasheets: [],
      };
    }
  }
  throw new Error('Supported inputs: EdaProject JSON, { nets: [...] } JSON, Protel2 .net text.');
}

/** Deterministic local topology summary used when the HTTP backend is not running. */
function localTopologySummary(project) {
  const comps = project?.schematic?.components || [];
  const netPins = new Map();
  for (const c of comps) {
    for (const p of c.pins || []) {
      if (!p.net) continue;
      const arr = netPins.get(p.net) || [];
      arr.push({ des: c.designator, pin: p.name, num: p.number, type: p.type });
      netPins.set(p.net, arr);
    }
  }
  const rails = [];
  for (const [net, peers] of netPins.entries()) {
    if (/^(3V3|5V|1V8|1V2|12V|24V|VCC|VDD|VBUS|VIN|VSYS)/i.test(net)) {
      rails.push({ net, connectedPins: peers.length, devices: [...new Set(peers.map((p) => p.des))] });
    }
  }
  const mcus = comps
    .filter((c) => c.category === 'MCU' || (c.pins || []).length >= 6)
    .map((m) => ({
      designator: m.designator,
      value: m.value,
      usedPins: (m.pins || []).filter((p) => p.net && !p.net.startsWith('NC')).map((p) => `${p.number}:${p.name}->${p.net}`),
      sparePins: (m.pins || []).filter((p) => !p.net || p.net.startsWith('NC')).map((p) => `${p.number}:${p.name}`),
    }));
  return {
    projectName: project.name,
    componentCount: comps.length,
    footprintCount: project?.pcb?.footprints?.length || 0,
    powerRails: rails,
    mcuPinMap: mcus,
    allNetsCount: netPins.size,
  };
}

function calcCircuit(args) {
  const mode = String(args.mode || 'voltage_divider');
  if (mode === 'voltage_divider') {
    const vref = Number(args.vrefVolts ?? 0.596);
    const rTop = Number(args.rTopOhms ?? 100000);
    const rBot = Number(args.rBotOhms ?? 22100);
    return { mode, vrefVolts: vref, rTopOhms: rTop, rBotOhms: rBot, calculatedVout: Number((vref * (1 + rTop / rBot)).toFixed(4)) };
  }
  if (mode === 'solve_divider_rbot') {
    const vref = Number(args.vrefVolts ?? 0.596);
    const vout = Number(args.targetVout ?? 3.3);
    const rTop = Number(args.rTopOhms ?? 100000);
    return { mode, vrefVolts: vref, targetVout: vout, rTopOhms: rTop, recommendedRbotOhms: Number((rTop / (vout / vref - 1)).toFixed(1)) };
  }
  if (mode === 'rc_delay') {
    const r = Number(args.rTopOhms ?? 10000);
    const c = Number(args.capacitanceFarads ?? 1e-6);
    return { mode, rOhms: r, cFarads: c, timeConstantMs: Number((r * c * 1000).toFixed(3)), riseTime90PctMs: Number((2.3026 * r * c * 1000).toFixed(3)) };
  }
  if (mode === 'trace_ampacity') {
    const wMm = Number(args.traceWidthMm ?? 0.3);
    const oz = Number(args.copperOz ?? 1);
    const areaSqMils = wMm * 39.3701 * (oz * 1.378);
    return { mode, traceWidthMm: wMm, copperOz: oz, maxCurrent10CRiseA: Number((0.048 * Math.pow(10, 0.44) * Math.pow(areaSqMils, 0.725)).toFixed(2)) };
  }
  if (mode === 'crystal_load_caps') {
    const clPf = Number(args.clPf ?? 18);
    const strayPf = Number(args.strayPf ?? 4);
    return { mode, crystalClPf: clPf, pcbStrayPf: strayPf, recommendedC1C2Pf: Number((2 * (clPf - strayPf)).toFixed(1)) };
  }
  return { error: `Unsupported mode: ${mode}` };
}

/* -------------------------------- tools ---------------------------------- */

const TOOLS = [
  {
    name: 'lceda_capabilities',
    description:
      'Probe readiness: CLI binary/doctor result, run mode, editor sessions (origin/path), active session, backend server health, code-file threshold.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_session',
    description:
      'Manage editor sessions: list, open a project window, select the active session, close a session (destroy window), or query/switch run mode (offline/half_offline).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list | open | select | close | mode_query | mode_switch' },
        sessionId: { type: 'string', description: 'Session id for select/close' },
        projectPath: { type: 'string', description: 'Absolute .eprj/.eprj3 path for action=open' },
        headless: { type: 'boolean', description: 'Open without a visible window' },
        destroy: { type: 'boolean', description: 'For close: also close the window (default true)' },
        mode: { type: 'string', description: 'For mode_switch: offline | half_offline' },
      },
      required: ['action'],
    },
  },
  {
    name: 'lceda_cli',
    description:
      'Run an allowlisted official CLI command (`doctor|open|session|mode|functions|doc|format`). Use for exact control when a typed tool lacks an option. `session abort` is blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        args: { type: 'array', items: { type: 'string' }, description: 'argv after the binary, e.g. ["doc","api","--search","pcb_Drc"]' },
        timeoutMs: { type: 'number', description: 'Command budget in ms (default 120000)' },
      },
      required: ['args'],
    },
  },
  {
    name: 'lceda_doc_api',
    description:
      'Progressive-disclosure API lookup: list classes → list methods → read one signature. Also `format` (design file format) and `external` (extension-injected API). Never guess eda.* signatures.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: 'list | class | method | search | format | external (default search)' },
        keyword: { type: 'string', description: 'Search keyword, class name, or format type (e.g. SCH_SourcePrimitiveComponent, TSchAttr)' },
        methodName: { type: 'string', description: 'Method name when mode=method' },
        sessionId: { type: 'string', description: 'Session id for mode=external' },
      },
    },
  },
  {
    name: 'lceda_format_validate',
    description:
      'Validate a generated .esch2/.epcb2/.epan2 source file offline before opening the editor. Returns problems with record/field hints.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Absolute path to the design source file' },
        lenient: { type: 'boolean', description: 'Downgrade missing required fields to warnings' },
        maxProblems: { type: 'number', description: 'Cap returned problems (default 200)' },
      },
      required: ['file'],
    },
  },
  {
    name: 'lceda_invoke',
    description:
      'Preview an editor script and its payload size without running it. Use typed tools for execution. Native auto-routing is prohibited.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'Async function body using eda.* APIs; must `return` JSON-serializable data' },
        dry_run: { type: 'boolean', description: 'Preview only. Execution is disabled.' },
        sessionId: { type: 'string' },
        timeoutMs: { type: 'number' },
      },
      required: ['script'],
    },
  },
  {
    name: 'lceda_capture_project',
    description:
      'Capture the live editor design (schematic primitives + Protel2 netlist + PCB tracks/vias/pours/silk) and map it to the EdaProject model. Uses the HTTP backend for full fidelity; falls back to a compact capture.',
    inputSchema: {
      type: 'object',
      properties: {
        projectName: { type: 'string', description: 'Override project name' },
        minTraceMm: { type: 'number', description: 'Override fab min trace' },
        minSpaceMm: { type: 'number', description: 'Override fab min clearance' },
        minDrillMm: { type: 'number', description: 'Override fab min drill' },
        layers: { type: 'number', description: '2 or 4' },
      },
    },
  },
  {
    name: 'lceda_read_project',
    description:
      'Read a project from a local file (EdaProject JSON / {nets:[]} JSON / Protel2 .net) or capture the live editor design when no file is given.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Optional local project/netlist file' },
        live: { type: 'boolean', description: 'Force live capture even if filePath is set' },
      },
    },
  },
  {
    name: 'lceda_analyze_topology',
    description:
      'Schematic-informed topology: power rails, voltage domains, buses (I2C/SPI/UART/USB/CAN/SWD), MCU used/spare pins, next safe designators, free PCB placement slot.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'object', description: 'Inline EdaProject' },
        filePath: { type: 'string', description: 'Or a local project/netlist file' },
        live: { type: 'boolean', description: 'Or capture the live design' },
      },
    },
  },
  {
    name: 'lceda_audit_codesign',
    description:
      'Run the deterministic co-design audit (ERC/DATASHEET/CO_DESIGN/PCB_SI/DFM) with coverage summary and geometry metrics. Accepts inline project, file, or live capture.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'object', description: 'Inline EdaProject' },
        filePath: { type: 'string', description: 'Local project/netlist file' },
        live: { type: 'boolean', description: 'Capture the live design first' },
        customSkill: { type: 'object', description: 'Compiled custom skill profile to tighten thresholds' },
      },
    },
  },
  {
    name: 'lceda_list_rules',
    description: 'List every audit rule code with domain, severity, evidence basis, required data, and whether an auto-fix patch exists.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_list_circuit_blocks',
    description: 'List pre-verified circuit blocks (Type-C 5.1k CC + ESD, AMS1117-3.3, TPS54302 Buck, CH340C, SHT30, ESP32-S3, WS2812B) with rails and key parts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_instantiate_circuit_block',
    description: 'Instantiate a verified subcircuit into an existing project without designator/coordinate collisions, then run a read-back audit.',
    inputSchema: {
      type: 'object',
      properties: {
        blockId: { type: 'string', description: 'usb_typec_5v | ldo_ams1117_3v3 | buck_tps54302_5v | uart_ch340c | i2c_sensor_sht30 | mcu_esp32_s3_core | ws2812b_led' },
        targetRail: { type: 'string', description: 'Existing rail to attach (3V3, 5V, VBUS_5V…)' },
        signalNetA: { type: 'string', description: 'Primary signal net' },
        signalNetB: { type: 'string', description: 'Secondary signal net' },
        project: { type: 'object', description: 'Existing EdaProject to append into' },
        anchorX: { type: 'number' },
        anchorY: { type: 'number' },
      },
      required: ['blockId'],
    },
  },
  {
    name: 'lceda_calc_circuit',
    description: 'Engineering calculator: voltage_divider, solve_divider_rbot, rc_delay, trace_ampacity (IPC-2221), crystal_load_caps.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string' },
        vrefVolts: { type: 'number' },
        rTopOhms: { type: 'number' },
        rBotOhms: { type: 'number' },
        targetVout: { type: 'number' },
        capacitanceFarads: { type: 'number' },
        traceWidthMm: { type: 'number' },
        copperOz: { type: 'number' },
        clPf: { type: 'number' },
        strayPf: { type: 'number' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'lceda_read_datasheet',
    description: 'Extract structured electrical limits / pin rules from a datasheet file or text (server multimodal parse when available, otherwise excerpt scan).',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.txt/.md/.pdf path' },
        rawText: { type: 'string', description: 'Datasheet text excerpt' },
        query: { type: 'string', description: 'Keyword filter (Vref, AbsMax, EN, SW…)' },
      },
    },
  },
  {
    name: 'lceda_live_capture',
    description: 'Alias of guarded live editor capture (/api/live/capture with active-doc drift guard and compact fallback). Prefer lceda_capture_project for rule-override params.',
    inputSchema: {
      type: 'object',
      properties: {
        projectName: { type: 'string', description: 'Optional project name label' },
        sessionId: { type: 'string', description: 'Optional editor session ID' },
      },
    },
  },
  {
    name: 'lceda_locate',
    description: 'Select, highlight, and navigateTo a real net, component, or primitive on the live EasyEDA Pro canvas (/api/official/locate).',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'pcb-net | pcb-designator | pcb-primitive | pcb-point | sch-designator | sch-net' },
        nets: { type: 'array', items: { type: 'string' }, description: 'Net names (e.g. ["3V3", "GND"])' },
        designators: { type: 'array', items: { type: 'string' }, description: 'Component designators (e.g. ["U1", "R3"])' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Exact globalIndex primitive IDs' },
        point: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, description: 'Board coordinate in mil' },
        docUuid: { type: 'string', description: 'Optional target document UUID' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'lceda_catalog_search',
    description: 'Zero-latency offline search across 714 types / 118 classes / 893 official EasyEDA Pro API methods (supports Chinese synonyms) via /api/official/catalog.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keyword or class name (e.g. 铺铜, 线宽, pcb_PrimitiveLine)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'lceda_engine_status',
    description: 'Inspect the 5-state write capability matrix (gateWrite), active locks, and recent snapshots/executions (/api/engine/status).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_engine_execute',
    description: 'Execute safe PCB write operations through engine/execution.ts (validate → gateWrite → lock → snapshot → beginCommandGroup/apply/commit → recapture → verify). Defaults to dryRun=true.',
    inputSchema: {
      type: 'object',
      properties: {
        operations: { type: 'array', description: 'ChangeOperation[] (e.g. track_width, pour_create)' },
        project: { type: 'object', description: 'Optional captured EdaProject snapshot' },
        approved: { type: 'boolean', description: 'Must be true together with dryRun=false to mutate real canvas' },
        dryRun: { type: 'boolean', description: 'Default true (preview only)' },
      },
      required: ['operations'],
    },
  },
  {
    name: 'lceda_run_drc_erc',
    description: 'Run native schematic ERC + PCB DRC in the editor (verbose violations), after saving and waiting for canvas consistency.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_sync_schematic_to_pcb',
    description: 'Design → Import Changes (schematic→PCB), save, then re-run ERC + DRC to confirm the sync actually took effect.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_export_artifacts',
    description: 'Export BOM / Gerber / Pick-and-Place / PNG into a project-local directory (saveFileToFileSystem never overwrites; check each boolean).',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Absolute output directory ending with /' },
        bomName: { type: 'string' },
        gerberName: { type: 'string' },
        pnpName: { type: 'string' },
        pngName: { type: 'string' },
        width: { type: 'number', description: 'PNG width in px (default 1400)' },
      },
      required: ['dir'],
    },
  },
  {
    name: 'lceda_export_netlist',
    description: 'Return the live schematic netlist as Protel2 text (authoritative pin↔net source).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_place_components',
    description: 'Place schematic components in batch via verified `lib_Device.getByLcscIds`/`search` + `sch_PrimitiveComponent.create` + `toAsync().setState_Designator`. Dry-run by default.',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'Components to place',
          items: {
            type: 'object',
            properties: {
              designator: { type: 'string' },
              value: { type: 'string' },
              lcscPart: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              rotation: { type: 'number' },
              libraryUuid: { type: 'string' },
            },
            required: ['designator', 'value', 'x', 'y'],
          },
        },
        dry_run: { type: 'boolean', description: 'Default true' },
      },
      required: ['items'],
    },
  },
  {
    name: 'lceda_search_lcsc',
    description: 'Search real LCSC / EasyEDA Pro library devices (by keyword or C-part codes) with verified footprints and pin definitions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keyword or LCSC part code, e.g. "0805 LED" or "ST25DV04K"' },
        lcscIds: { type: 'array', items: { type: 'string' }, description: 'Optional explicit LCSC part codes (e.g. ["C84256"])' },
        limit: { type: 'number', description: 'Max hits (default 8)' },
      },
    },
  },
  {
    name: 'lceda_draw_and_sync',
    description: 'Run AI Co-Design Sub-Agent to auto-generate Schematic + PCB + zones + read-back audit for a prompt, and optionally sync in-place to the open EasyEDA Pro window (pass dry_run=false).',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Hardware design task / prompt' },
        project: { type: 'object', description: 'Optional existing EdaProject context' },
        customSkill: { type: 'object', description: 'Optional compiled custom skill profile' },
        target: { type: 'object', description: 'Optional existing { schUuid, pcbUuid, boardName } for in-place redraw' },
        autoConverge: { type: 'boolean', description: 'When true together with dry_run=false, run transactional post-sync DRC auto-convergence loop' },
        dry_run: { type: 'boolean', description: 'When true (default), generate & return design/CLI scripts without mutating EasyEDA Pro; pass false to sync in-place.' },
      },
      required: ['task'],
    },
  },
  {
    name: 'lceda_staged_design',
    description: 'Run the deterministic 4-stage pipeline (schematic -> placement -> routing -> full) with LCSC part verification, preserved footprint coordinates, and read-back ERC/DRC audit.',
    inputSchema: {
      type: 'object',
      properties: {
        stage: { type: 'string', description: 'schematic | placement | routing | full (default full)' },
        label: { type: 'string' },
        project: { type: 'object', description: 'Optional existing EdaProject context' },
        components: { type: 'array', description: 'SchematicComponent[] seed list when starting fresh' },
        preserveFootprints: { type: 'array', description: 'Approved PcbFootprint[] to preserve when advancing placement -> routing' },
        boardWidthMm: { type: 'number' },
        boardHeightMm: { type: 'number' },
        boardShape: { type: 'string', description: 'rectangle | rounded | circle | heart' },
        includeGndPour: { type: 'boolean' },
      },
      required: ['stage'],
    },
  },
  {
    name: 'lceda_wiki_guidance',
    description: 'Search the official JLCEDA Wiki engineering knowledge base (6-step layout, 14 module specs, 10 routing errors, MLCC bias, DFM/tombstone/via-in-pad, ERR-01~08).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Topic or error keyword, e.g. "Buck 热环路", "盘中孔", "立碑", "晶振包地"' },
        maxItems: { type: 'number', description: 'Max guidance cards (default 5)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'lceda_job_submit',
    description: 'Enqueue a long-running async job (sync_project or export_manufacture with verified BOM/Gerber layer check). Returns immediately with a pollable job id.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'sync_project | export_manufacture' },
        project: { type: 'object', description: 'EdaProject payload when kind=sync_project' },
        mode: { type: 'string', description: 'new_board | current_sch | current_pcb (for sync_project)' },
        autoConverge: { type: 'boolean', description: 'Run post-sync transactional DRC auto-convergence' },
        types: { type: 'array', items: { type: 'string' }, description: '["bom","gerber","pnp"] for export_manufacture' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'lceda_job_status',
    description: 'Query the durable async job queue: inspect one job by jobId or list recent jobs.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Optional specific job id; omits to list recent jobs' },
        limit: { type: 'number', description: 'Max jobs when listing (default 20)' },
      },
    },
  },
];

/* ------------------------------- dispatch -------------------------------- */

const textResult = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });

async function resolveProject(args) {
  if (args.project) return { project: args.project, source: 'inline' };
  if (args.filePath && !args.live) {
    return { project: loadProjectFromFile(String(args.filePath)), source: 'file' };
  }
  const backend = await callBackendJson(
    '/api/live/capture',
    'POST',
    {
      projectName: args.projectName,
      rules: { minTraceMm: args.minTraceMm, minSpaceMm: args.minSpaceMm, minDrillMm: args.minDrillMm, layers: args.layers },
      sessionId: getActiveSession() || undefined,
    },
    180_000
  );
  if (backend.ok && backend.data?.project) {
    return { project: backend.data.project, source: 'live_backend', diagnostics: backend.data.diagnostics };
  }
  const capture = await invokeScript(COMPACT_CAPTURE_SCRIPT, { timeoutMs: 120_000 });
  if (!capture.ok) {
    throw new Error(`Live capture failed: ${capture.error?.message || 'unknown'}${capture.hint ? ` (${capture.hint})` : ''}`);
  }
  const value = capture.value || {};
  if (!value.netlist) {
    throw new Error('Live capture returned no netlist; open a schematic page first, or start the HTTP server for full mapping.');
  }
  return {
    project: projectFromNetlist(value.netlist, value.projectName),
    source: 'live_compact',
    diagnostics: { note: 'Compact capture path — geometry/DRC limited. Start the backend for full capture.' },
  };
}

async function handleTool(name, args) {
  switch (name) {
    case 'lceda_capabilities': {
      const caps = await getCapabilities();
      const backendOk = await backendAlive();
      return { ...caps, backend: { url: SERVER_URL, alive: backendOk }, snapshotVersion, hints: caps.hint ? [caps.hint] : [] };
    }

    case 'lceda_session': {
      const action = String(args.action || 'list');
      if (action === 'select') {
        if (!args.sessionId) return { ok: false, error: { code: 'INVALID_ARGS', message: 'sessionId is required' } };
        setActiveSession(String(args.sessionId));
        return { ok: true, activeSessionId: getActiveSession() };
      }
      if (action === 'open') {
        const res = await openProject({ projectPath: args.projectPath, headless: args.headless });
        return { ...res, activeSessionId: getActiveSession() };
      }
      if (action === 'close') {
        if (!args.sessionId) return { ok: false, error: { code: 'INVALID_ARGS', message: 'sessionId is required' } };
        return closeSession(String(args.sessionId), args.destroy !== false);
      }
      if (action === 'mode_query') return runSpec(Commands.modeQuery(), 15_000);
      if (action === 'mode_switch') {
        const target = String(args.mode || 'half_offline');
        if (!['offline', 'half_offline'].includes(target)) {
          return { ok: false, error: { code: 'INVALID_ARGS', message: 'mode must be offline or half_offline' } };
        }
        return runSpec(Commands.modeSwitch(target), 20_000);
      }
      const res = await listSessions();
      return { ...res, activeSessionId: getActiveSession() || null };
    }

    case 'lceda_cli': {
      if (!Array.isArray(args.args) || !['doctor','open','session','mode','functions','doc','format'].includes(args.args[0])) {
        return { ok: false, error: { code: 'FORBIDDEN_COMMAND', message: 'Use a dedicated MCP tool for editor operations.' } };
      }
      const res = await runAllowlisted(args.args, args.timeoutMs);
      if (res.ok) snapshotVersion += 1;
      return res;
    }

    case 'lceda_doc_api': {
      const mode = String(args.mode || 'search');
      // Tolerate common alias spellings from LLM callers (className / class_name / name).
      const kwRaw = args.keyword ?? args.className ?? args.class_name ?? args.name;
      const kw = kwRaw ? String(kwRaw) : undefined;
      const methodRaw = args.methodName ?? args.method_name ?? args.method;
      const methodName = methodRaw ? String(methodRaw) : undefined;
      if (mode === 'list') return runSpec(Commands.docApi({}), 25_000);
      if (mode === 'format') return runSpec(Commands.docFormat({ className: kw }), 25_000);
      if (mode === 'external') {
        const sid = args.sessionId || (await discoverSession());
        if (!sid) return { ok: false, error: { code: 'NOT_CONNECTED', message: 'No editor session for doc external' } };
        return runCli(['doc', 'external', '--session', sid, ...(kw ? ['--class-name', kw] : [])], { timeoutMs: 25_000 });
      }
      if (mode === 'class') return runSpec(Commands.docApi({ className: kw }), 25_000);
      if (mode === 'method') return runSpec(Commands.docApi({ className: kw, methodName }), 25_000);
      // A bare class name with no explicit mode is almost always a class/method lookup.
      if (!args.mode && kw && /^[A-Z]{2,4}_[A-Za-z]/.test(kw) && methodName) {
        return runSpec(Commands.docApi({ className: kw, methodName }), 25_000);
      }
      if (!args.mode && kw && /^[A-Z]{2,4}_[A-Za-z]/.test(kw)) {
        return runSpec(Commands.docApi({ className: kw }), 25_000);
      }
      return runSpec(Commands.docApi({ search: kw }), 25_000);
    }

    case 'lceda_format_validate': {
      if (!args.file) return { ok: false, error: { code: 'INVALID_ARGS', message: 'file is required' } };
      return runSpec(Commands.formatValidate({ file: String(args.file), lenient: args.lenient, maxProblems: args.maxProblems || 200 }), 90_000);
    }

    case 'lceda_invoke': {
      const script = String(args.script || '');
      if (!script.trim()) return { ok: false, error: { code: 'INVALID_ARGS', message: 'script is required' } };
      const bytes = Buffer.byteLength(script, 'utf8');
      const built = buildCliCommand(Commands.invoke({ sessionId: args.sessionId || '$S', code: script, extUuid: 'eda', timeoutMs: args.timeoutMs }));
      if (args.dry_run !== false) {
        return {
          ok: true,
          dryRun: true,
          snapshotVersion,
          activeSessionId: getActiveSession() || null,
          payloadBytes: bytes,
          transport: bytes > CODE_SAFE_BYTES ? 'code-file' : 'code',
          command: built.display,
          preview: script.length > 2000 ? `${script.slice(0, 2000)}\n... (${script.length} chars)` : script,
          message: 'Preview only. Use a dedicated tool to perform a change.',
        };
      }
      return { ok: false, error: { code: 'PREVIEW_ONLY', message: '通用脚本仅供预览，请使用专用工具。' } };
    }

    case 'lceda_capture_project': {
      const resolved = await resolveProject({ ...args, live: true });
      return { ok: true, source: resolved.source, project: resolved.project, diagnostics: resolved.diagnostics };
    }

    case 'lceda_read_project': {
      const resolved = await resolveProject(args);
      return { ok: true, source: resolved.source, project: resolved.project, diagnostics: resolved.diagnostics };
    }

    case 'lceda_analyze_topology': {
      const resolved = await resolveProject(args);
      const backend = await callBackendJson('/api/v1/tools/topology', 'POST', { project: resolved.project });
      return backend.ok
        ? { ok: true, source: resolved.source, ...backend.data }
        : { ok: true, source: `${resolved.source}+standalone`, topology: localTopologySummary(resolved.project) };
    }

    case 'lceda_audit_codesign': {
      const resolved = await resolveProject(args);
      const backend = await callBackendJson(
        '/api/v1/tools/audit',
        'POST',
        { project: resolved.project, customSkill: args.customSkill || null },
        90_000
      );
      if (backend.ok) return { ok: true, source: resolved.source, diagnostics: resolved.diagnostics, ...backend.data };
      return {
        ok: false,
        error: {
          code: 'SERVER_UNAVAILABLE',
          message: `Start the LCEDA server on ${SERVER_URL} (npm run dev) for the full geometric audit.`,
        },
        fallback: { topology: localTopologySummary(resolved.project) },
      };
    }

    case 'lceda_list_rules': {
      const backend = await callBackendJson('/api/v1/rules', 'GET', undefined, 8000);
      if (backend.ok) return backend.data;
      // Offline fallback: the catalog is mirrored locally so an agent can still
      // discover rule codes before the workbench is started.
      return {
        ok: true,
        rules: RULE_CATALOG,
        ruleCodes: RULE_CODES,
        summary: summarizeRules(),
        source: 'embedded',
        note: `Workbench not reachable at ${SERVER_URL}; using the mirrored catalog (identical to src/lib/edaAnalyzer.ts).`,
      };
    }

    case 'lceda_list_circuit_blocks': {
      const backend = await callBackendJson('/api/v1/circuit-blocks', 'GET', undefined, 8000);
      if (backend.ok) return backend.data;
      return {
        ok: true,
        blocks: ['usb_typec_5v', 'ldo_ams1117_3v3', 'buck_tps54302_5v', 'uart_ch340c', 'i2c_sensor_sht30', 'mcu_esp32_s3_core', 'ws2812b_led'],
        note: `Start the LCEDA server on ${SERVER_URL} for full BOM/pin schemas.`,
      };
    }

    case 'lceda_instantiate_circuit_block': {
      const backend = await callBackendJson('/api/v1/tools/apply-block', 'POST', args, 90_000);
      return backend.ok
        ? backend.data
        : { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to instantiate blocks.` } };
    }

    case 'lceda_calc_circuit':
      return { ok: true, ...calcCircuit(args) };

    case 'lceda_read_datasheet': {
      let textContent = String(args.rawText || '');
      if (args.filePath && !textContent) {
        const abs = path.resolve(String(args.filePath));
        if (abs.toLowerCase().endsWith('.pdf')) {
          try {
            const { stdout } = await execFileAsync('pdftotext', [abs, '-'], { timeout: 20_000 });
            textContent = stdout.slice(0, 60_000);
          } catch {
            textContent = '';
          }
        } else if (fs.existsSync(abs)) {
          textContent = fs.readFileSync(abs, 'utf8').slice(0, 60_000);
        }
      }
      if (!textContent) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: 'Provide rawText or a readable filePath (.txt/.md/.pdf with pdftotext).' } };
      }
      const backend = await callBackendJson(
        '/api/datasheet/parse',
        'POST',
        { fileName: args.filePath ? path.basename(String(args.filePath)) : 'MCP Datasheet Snippet', rawText: textContent },
        120_000
      );
      if (backend.ok) return backend.data;
      const q = String(args.query || '').toLowerCase();
      const lines = textContent.split(/\r?\n/).filter((l) => l.trim());
      const matched = (q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines.filter((l) => /vref|abs|max|pin|pull|cap|layout|volt|current/i.test(l))).slice(0, 80);
      return { ok: true, mode: 'local_excerpt_scan', totalLines: lines.length, matchedLines: matched };
    }

    case 'lceda_live_capture': {
      const resolved = await resolveProject({ ...args, live: true });
      return { ok: true, source: resolved.source, project: resolved.project, diagnostics: resolved.diagnostics };
    }

    case 'lceda_locate': {
      const payload = { ...args };
      if (payload.kind === 'net') payload.kind = 'pcb-net';
      if (payload.kind === 'component') payload.kind = 'pcb-designator';
      if (payload.net && !payload.nets) payload.nets = [String(payload.net)];
      if (payload.designator && !payload.designators) payload.designators = [String(payload.designator)];
      const backend = await callBackendJson('/api/official/locate', 'POST', payload, 120_000);
      return backend.ok
        ? backend.data
        : { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to locate objects on the live canvas.` } };
    }

    case 'lceda_catalog_search': {
      const q = encodeURIComponent(String(args.query || ''));
      const backend = await callBackendJson(`/api/official/catalog?q=${q}`, 'GET', undefined, 10_000);
      return backend.ok
        ? backend.data
        : { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to query the 893-method official API catalog.` } };
    }

    case 'lceda_engine_status': {
      const backend = await callBackendJson('/api/engine/status', 'GET', undefined, 10_000);
      return backend.ok
        ? backend.data
        : { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to inspect capability matrix.` } };
    }

    case 'lceda_engine_execute': {
      const backend = await callBackendJson(
        '/api/engine/execute',
        'POST',
        {
          operations: args.operations,
          project: args.project,
          approved: args.approved === true,
          dryRun: args.dryRun !== false,
        },
        180_000
      );
      return backend.ok
        ? backend.data
        : { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to execute transactional write operations.` } };
    }

    case 'lceda_run_drc_erc': {
      const res = await invokeScript(DRC_SCRIPT, { timeoutMs: 180_000 });
      return res.ok ? { ok: true, ...(res.value || {}) } : res;
    }

    case 'lceda_sync_schematic_to_pcb': {
      const res = await invokeScript(SYNC_SCRIPT, { timeoutMs: 240_000 });
      return res.ok ? { ok: true, ...(res.value || {}) } : res;
    }

    case 'lceda_export_artifacts': {
      if (!args.dir) return { ok: false, error: { code: 'INVALID_ARGS', message: 'dir is required' } };
      const res = await invokeScript(
        exportScript({
          dir: String(args.dir),
          bomName: args.bomName,
          gerberName: args.gerberName,
          pnpName: args.pnpName,
          pngName: args.pngName,
          width: args.width,
        }),
        { timeoutMs: 240_000 }
      );
      return res.ok ? { ok: true, ...(res.value || {}) } : res;
    }

    case 'lceda_export_netlist': {
      const res = await invokeScript(NETLIST_SCRIPT, { timeoutMs: 120_000 });
      return res.ok ? { ok: true, ...(res.value || {}) } : res;
    }

    case 'lceda_place_components': {
      const items = Array.isArray(args.items) ? args.items : [];
      if (!items.length) return { ok: false, error: { code: 'INVALID_ARGS', message: 'items[] is required' } };
      const script = placeComponentsScript(items);
      const bytes = Buffer.byteLength(script, 'utf8');
      if (args.dry_run !== false) {
        const built = buildCliCommand(Commands.invoke({ sessionId: '$S', code: script, extUuid: 'eda' }));
        return {
          ok: true,
          dryRun: true,
          count: items.length,
          payloadBytes: bytes,
          transport: bytes > CODE_SAFE_BYTES ? 'code-file' : 'code',
          command: built.display,
          items,
        };
      }
      const res = await invokeScript(script, { timeoutMs: 240_000 });
      return res.ok ? { ok: true, ...(res.value || {}) } : res;
    }

    case 'lceda_search_lcsc': {
      const backend = await callBackendJson('/api/v1/tools/search-lcsc', 'POST', args, 30_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to search LCSC parts.` } };
    }

    case 'lceda_draw_and_sync': {
      if (!args.task) return { ok: false, error: { code: 'INVALID_ARGS', message: 'task is required' } };
      const subRes = await callBackendJson(
        '/api/v1/subagent/invoke',
        'POST',
        {
          task: String(args.task),
          project: args.project || null,
          customSkill: args.customSkill || null,
          dry_run: args.dry_run !== false,
        },
        180_000
      );
      if (!subRes.ok) {
        return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_draw_and_sync.` } };
      }
      const data = subRes.data;
      if (args.dry_run === false && data?.updatedProject) {
        const syncRes = await callBackendJson(
          '/api/cli/sync-project',
          'POST',
          {
            project: data.updatedProject,
            target: args.target || undefined,
            mode: args.target ? 'append' : 'new_board',
            autoConverge: args.autoConverge === true,
            sessionId: getActiveSession() || undefined,
          },
          240_000
        );
        return { ...data, liveSync: syncRes.ok ? syncRes.data : { ok: false, error: syncRes.error || 'Live sync failed' } };
      }
      return data;
    }

    case 'lceda_wiki_guidance': {
      const q = String(args.query || '').trim();
      if (!q) return { ok: false, error: { code: 'INVALID_ARGS', message: 'query is required' } };
      const backend = await callBackendJson(
        '/api/v1/wiki-guidance',
        'POST',
        { query: q, maxItems: Number(args.maxItems) || 5 },
        15_000
      );
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to query JLCEDA Wiki guidance.` } };
    }

    case 'lceda_staged_design': {
      const backend = await callBackendJson('/api/v1/tools/staged-design', 'POST', args, 90_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_staged_design.` } };
    }

    case 'lceda_job_submit': {
      const kind = String(args.kind || 'export_manufacture');
      const endpoint = kind === 'sync_project' ? '/api/jobs/sync-project' : '/api/jobs/export-manufacture';
      const backend = await callBackendJson(endpoint, 'POST', args, 15_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to enqueue async jobs.` } };
    }

    case 'lceda_job_status': {
      const endpoint = args.jobId
        ? `/api/jobs/${encodeURIComponent(String(args.jobId))}`
        : `/api/jobs?limit=${Number(args.limit) || 20}`;
      const backend = await callBackendJson(endpoint, 'GET', undefined, 10_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to inspect async jobs.` } };
    }

    default:
      return null;
  }
}

/* ------------------------------- JSON-RPC -------------------------------- */

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }

  const reply = (result, error) => {
    const payload = error ? { jsonrpc: '2.0', id: req.id, error } : { jsonrpc: '2.0', id: req.id, result };
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  try {
    if (req.method === 'initialize') {
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'lceda-codesign-agent', version: '3.0.0' },
      });
    }
    if (req.method === 'ping') return reply({});
    if (req.method === 'tools/list') return reply({ tools: TOOLS });
    if (req.method === 'tools/call') {
      const { name, arguments: args = {} } = req.params || {};
      const out = await handleTool(name, args);
      if (out === null) return reply(null, { code: -32601, message: `Unknown tool: ${name}` });
      return reply(textResult(out));
    }
    return reply(null, { code: -32601, message: `Unknown method: ${req.method}` });
  } catch (err) {
    return reply(null, { code: -32603, message: err instanceof Error ? err.message : String(err) });
  }
});
