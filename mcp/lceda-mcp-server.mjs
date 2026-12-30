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
} from './lceda-scripts.mjs';
import { RULE_CATALOG, RULE_CODES, summarizeRules } from './lceda-rules.mjs';

const execFileAsync = promisify(execFile);
const SERVER_URL = (process.env.LCEDA_SERVER_URL || 'http://127.0.0.1:3102').replace(/\/$/, '');

function resolveMcpProfile() {
  const argv = process.argv.slice(2);
  let raw = process.env.LCEDA_MCP_PROFILE || 'full';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--profile=')) {
      raw = arg.slice('--profile='.length);
    } else if (arg === '--profile' && argv[i + 1]) {
      raw = argv[i + 1];
      i++;
    }
  }
  return String(raw).trim().toLowerCase() === 'core' ? 'core' : 'full';
}

const MCP_PROFILE = resolveMcpProfile();

/**
 * High-level hardware engineering & self-evolution toolset (`LCEDA_MCP_PROFILE=core`, 17 tools).
 * Zero overlap with low-level official JLCEDA CLI/MCP wrappers (`lceda_cli`, `lceda_session`,
 * `lceda_doc_api`, `lceda_invoke`, etc.) so host agents can pair official CLI/MCP + Co-Design MCP
 * cleanly while saving ~50% tool-schema prompt tokens.
 */
const CORE_TOOL_NAMES = new Set([
  'lceda_capabilities',
  'lceda_capture_project',
  'lceda_analyze_topology',
  'lceda_audit_codesign',
  'lceda_list_rules',
  'lceda_list_circuit_blocks',
  'lceda_instantiate_circuit_block',
  'lceda_calc_circuit',
  'lceda_read_datasheet',
  'lceda_search_lcsc',
  'lceda_staged_design',
  'lceda_draw_and_sync',
  'lceda_export_schematic_preview',
  'lceda_manage_pcb_constraints',
  'lceda_wiki_guidance',
  'lceda_learn_epro',
  'lceda_get_learned_patterns',
  'lceda_design_enclosure',
  'lceda_lcsc_auth_status',
  'lceda_lcsc_compare_bom',
  'lceda_lcsc_replace_preview',
]);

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
  if (mode === 'impedance' || mode === 'solve_width_for_impedance') {
    const type = String(args.impedanceType || 'diff_microstrip');
    const H = Math.max(1, Number(args.heightMil ?? 4.5));
    const T = Math.max(0.3, Number(args.thicknessMil ?? 1.4));
    const Er = Math.max(1, Number(args.er ?? 4.3));
    const S = Math.max(0.5, Number(args.spacingMil ?? 8));
    const zOf = (W) => {
      if (type === 'microstrip') return (87 / Math.sqrt(Er + 1.41)) * Math.log((5.98 * H) / (0.8 * W + T));
      if (type === 'stripline') return (60 / Math.sqrt(Er)) * Math.log((4 * H) / (Math.PI * (W + T)));
      if (type === 'diff_stripline') return (120 / Math.sqrt(Er)) * Math.log((2 * H) / (Math.PI * (W + T + S)));
      const zs = (87 / Math.sqrt(Er + 1.41)) * Math.log((5.98 * H) / (0.8 * W + T));
      return 2 * zs * (1 - 0.48 * Math.exp((-0.96 * S) / H));
    };
    if (mode === 'impedance') {
      const W = Math.max(0.5, Number(args.widthMil ?? 8));
      return { mode, type, widthMil: W, widthMm: Number((W * 0.0254).toFixed(3)), impedanceOhm: Number(zOf(W).toFixed(2)) };
    }
    const target = Number(args.targetOhm ?? 90);
    let lo = 1.0, hi = 180.0;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      const z = zOf(mid);
      if (Math.abs(z - target) < 0.01) { lo = hi = mid; break; }
      if (z > target) lo = mid; else hi = mid;
    }
    const fw = (lo + hi) / 2;
    const fz = zOf(fw);
    return { mode, type, targetOhm: target, widthMil: Number(fw.toFixed(2)), widthMm: Number((fw * 0.0254).toFixed(3)), achievedOhm: Number(fz.toFixed(2)), errorOhm: Number((fz - target).toFixed(2)) };
  }
  if (mode === 'ipc2221_trace_width') {
    const I = Math.max(0.01, Number(args.currentA ?? 1.5));
    const dT = Math.max(1, Number(args.tempRiseC ?? 10));
    const oz = Math.max(0.5, Number(args.copperOz ?? 1));
    const layer = args.layer === 'internal' ? 'internal' : 'external';
    const k = layer === 'external' ? 0.048 : 0.024;
    const areaMil2 = Math.pow(I / (k * Math.pow(dT, 0.44)), 1 / 0.725);
    const widthMil = areaMil2 / (oz * 1.378);
    return { mode, currentA: I, tempRiseC: dT, copperOz: oz, layer, minWidthMil: Number(widthMil.toFixed(2)), minWidthMm: Number((widthMil * 0.0254).toFixed(3)), crossSectionMil2: Number(areaMil2.toFixed(2)) };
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
      'Capture the live editor design (schematic primitives + Protel2 netlist + PCB tracks/arcs/vias/pours/regions/silk) and map it to the EdaProject model. Supports explicit sessionId and expectedDocument locking.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Explicit EasyEDA Pro session UUID to lock capture target' },
        expectedDocument: { type: 'string', description: 'Expected PCB document UUID; rejects capture if active PCB differs' },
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
    description: 'Engineering calculator: voltage_divider, solve_divider_rbot, rc_delay, trace_ampacity, ipc2221_trace_width, crystal_load_caps, impedance (microstrip/stripline/diff), solve_width_for_impedance (bisection solver for 50/90/100 Ohm).',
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
        currentA: { type: 'number' },
        tempRiseC: { type: 'number' },
        layer: { type: 'string', description: 'external | internal' },
        impedanceType: { type: 'string', description: 'microstrip | stripline | diff_microstrip | diff_stripline' },
        widthMil: { type: 'number' },
        heightMil: { type: 'number' },
        spacingMil: { type: 'number' },
        er: { type: 'number' },
        targetOhm: { type: 'number' },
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
        workflowMode: { type: 'string', description: 'Optional workflow mode: full_stack | sch_only | sch_review_fix | sch_and_layout_human_route' },
      },
      required: ['operations'],
    },
  },
  {
    name: 'lceda_run_drc_erc',
    description: 'Run read-only native schematic ERC + PCB DRC in the editor (verbose violations). Does NOT save or mutate the canvas.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_sync_schematic_to_pcb',
    description: 'Design → Import Changes (schematic→PCB), save, then re-run ERC + DRC to confirm the sync actually took effect.',
    inputSchema: {
      type: 'object',
      properties: {
        approved: { type: 'boolean', description: 'Require explicit confirmation before importing changes' },
        workflowMode: { type: 'string', description: 'Optional workflow mode guard (blocked in sch_only / sch_review_fix)' },
      },
    },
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
    description: 'Preview component placement inputs only. This tool cannot write to a schematic.',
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
    description: 'Run AI Co-Design Sub-Agent to auto-generate Schematic + PCB + zones + read-back audit for a prompt, and optionally submit a new board (dry_run=false, approved=true).',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Hardware design task / prompt' },
        project: { type: 'object', description: 'Optional existing EdaProject context' },
        customSkill: { type: 'object', description: 'Optional compiled custom skill profile' },
        approved: { type: 'boolean', description: 'Explicit user approval for creation of a new board only.' },
        autoConverge: { type: 'boolean', description: 'When true together with dry_run=false, run transactional post-sync DRC auto-convergence loop' },
        workflowMode: { type: 'string', description: 'Optional workflow mode: full_stack | sch_only | sch_review_fix | sch_and_layout_human_route' },
        dry_run: { type: 'boolean', description: 'When true (default), generate & return design/CLI scripts without mutating EasyEDA Pro; pass false with approval to create a new board.' },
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
        workflowMode: { type: 'string', description: 'Optional workflow mode: full_stack | sch_only | sch_review_fix | sch_and_layout_human_route' },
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
        approved: { type: 'boolean', description: 'Required for sync_project after user confirmation' },
        workflowMode: { type: 'string', enum: ['full_stack','sch_only','sch_review_fix','sch_and_layout_human_route'] },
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
  {
    name: 'lceda_learn_epro',
    description: 'Preview learning from a native .epro or .eprj3 project. Returns a candidate only. Ask the user to review and approve before POST /api/v1/learn/activate with ticket and approved=true.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute local path to a .epro or .eprj3 archive' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional domain tags (e.g. ["stm32","2layer","compact"])' },
        notes: { type: 'string', description: 'Optional engineering notes on why this board is a good reference' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'lceda_get_learned_patterns',
    description: 'Retrieve the self-evolving learned .epro library: aggregated Schematic/PCB layout priors, evolved design rules, and cross-board verified golden LCSC part catalog.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'lceda_export_schematic_preview',
    description: 'Export a crisp high-resolution PNG of the live EasyEDA Pro schematic page (via sch_ManufactureData.getPngFile) with ERC + primitive counts and a Visual QA checklist. MANDATORY after drawing or modifying a schematic to catch border overflows, pin-column shorts, sideways GND flags, and MPN text overlap before syncing to PCB.',
    inputSchema: {
      type: 'object',
      properties: {
        widthPx: { type: 'number', description: 'Output PNG width in pixels (default 2400, range 800..4000)' },
        sessionId: { type: 'string', description: 'Optional EasyEDA Pro CLI session ID' },
        savePath: { type: 'string', description: 'Optional local path to save the exported PNG (defaults to data/previews/schematic-*.png)' },
        includeBase64: { type: 'boolean', description: 'Include raw base64 PNG in JSON response (default false to save tokens; inspect savedPath instead)' },
      },
    },
  },
  {
    name: 'lceda_manage_pcb_constraints',
    description: 'Manage native EasyEDA Pro PCB constraints & finishing tools: differential pairs (create/list/delete), equal-length net groups (create/list/delete), auto-arrange colliding silkscreen off pads, teardrops, and 4-layer inner planes.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'diff_pair | equal_length | auto_silkscreen | teardrops | four_layer_planes' },
        action: { type: 'string', description: 'list | create | delete (for diff_pair / equal_length)' },
        name: { type: 'string', description: 'Differential pair or equal-length group name' },
        positiveNet: { type: 'string', description: 'Positive net (or inner1Net for four_layer_planes)' },
        negativeNet: { type: 'string', description: 'Negative net (or inner2Net for four_layer_planes)' },
        nets: { type: 'array', items: { type: 'string' }, description: 'Nets for equal_length group' },
        clearanceMil: { type: 'number', description: 'Pad clearance mil for auto_silkscreen (default 18)' },
        dryRun: { type: 'boolean', description: 'Preview generated eda.* script without mutating the editor' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'lceda_design_enclosure',
    description: 'Generate a parametric, 3D-printable PCB enclosure driven by product purpose (outdoor_waterproof, optical_counter, desktop_instrument, handheld_portable, din_industrial, compact_3dprint). Automatically reads PCB size, M3 mounting holes, edge connectors, and outputs preview/base/lid STL + OpenSCAD .scad + Build123d Python script.',
    inputSchema: {
      type: 'object',
      properties: {
        purpose: { type: 'string', description: 'Product purpose / environment description' },
        presetId: { type: 'string', description: 'outdoor_waterproof | optical_counter | desktop_instrument | handheld_portable | din_industrial | compact_3dprint' },
        boardWidthMm: { type: 'number' },
        boardHeightMm: { type: 'number' },
        wallMm: { type: 'number' },
        bottomHeadroomMm: { type: 'number' },
        topHeadroomMm: { type: 'number' },
        mountingEars: { type: 'boolean' },
        ventSlots: { type: 'boolean' },
        channelCount: { type: 'number' },
        project: { type: 'object', description: 'Optional inline EdaProject; defaults to latest captured project on backend' },
      },
    },
  },
  {
    name: 'lceda_lcsc_auth_status',
    description: 'Check LCSC Mall QR-code login session status & EasyEDA Pro client library readiness (returns QR login URL and masked status without exposing raw cookies).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_lcsc_compare_bom',
    description: 'Compare active schematic BOM components against LCSC Mall + EasyEDA Pro library candidates (JLCPCB Basic Library preference, footprint match, recommendations).',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'object', description: 'Optional inline EdaProject; defaults to latest captured project' },
        designators: { type: 'array', items: { type: 'string' }, description: 'Optional list of designators to compare' },
        limit: { type: 'number', description: 'Max components (default 20)' },
      },
    },
  },
  {
    name: 'lceda_lcsc_replace_preview',
    description: 'Preview a safe schematic component replacement with an LCSC Mall candidate (footprint/pin compatibility checks + transactional EasyEDA Pro script). Read-only preview.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'object', description: 'Optional inline EdaProject' },
        designator: { type: 'string', description: 'Target designator (e.g. R1, U2)' },
        candidate: {
          type: 'object',
          properties: {
            lcscPart: { type: 'string' },
            name: { type: 'string' },
            value: { type: 'string' },
            mpn: { type: 'string' },
            manufacturer: { type: 'string' },
            package: { type: 'string' },
          },
          required: ['lcscPart'],
        },
      },
      required: ['designator', 'candidate'],
    },
  },
];

const ALL_TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const ACTIVE_TOOLS = MCP_PROFILE === 'core' ? TOOLS.filter((t) => CORE_TOOL_NAMES.has(t.name)) : TOOLS;
const ACTIVE_TOOL_NAMES = new Set(ACTIVE_TOOLS.map((t) => t.name));

/* ------------------------------- dispatch -------------------------------- */

const textResult = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });

async function resolveProject(args) {
  if (args.project) return { project: args.project, source: 'inline' };
  if (args.filePath && !args.live) {
    return { project: loadProjectFromFile(String(args.filePath)), source: 'file' };
  }
  const sid = args.sessionId || getActiveSession() || undefined;
  const expectedDocument = args.expectedDocument || undefined;
  const backend = await callBackendJson(
    '/api/live/capture',
    'POST',
    {
      projectName: args.projectName,
      rules: { minTraceMm: args.minTraceMm, minSpaceMm: args.minSpaceMm, minDrillMm: args.minDrillMm, layers: args.layers },
      sessionId: sid,
      expectedDocument,
    },
    180_000
  );
  if (backend.ok && backend.data?.project) {
    return { project: backend.data.project, source: 'live_backend', diagnostics: backend.data.diagnostics };
  }
  if (backend.status === 409) {
    throw new Error(`Live capture rejected (409): ${backend.data?.error || 'session or document mismatch'}`);
  }
  if (expectedDocument) {
    throw new Error(`Live backend capture failed (${backend.status || 'network'}): ${backend.data?.error || 'refusing compact fallback when expectedDocument is locked'}`);
  }
  const capture = await invokeScript(COMPACT_CAPTURE_SCRIPT, { sessionId: sid, timeoutMs: 120_000 });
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
      return {
        ...caps,
        mcpProfile: MCP_PROFILE,
        exposedTools: ACTIVE_TOOLS.length,
        totalTools: TOOLS.length,
        backend: { url: SERVER_URL, alive: backendOk },
        snapshotVersion,
        hints: caps.hint ? [caps.hint] : [],
      };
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
      const wfMode = String(args.workflowMode || 'full_stack');
      const ops = Array.isArray(args.operations) ? args.operations : [];
      const hasPcbOp = ops.some((o) =>
        ['setTrackWidth', 'createPour', 'deletePours', 'rebuildPours', 'moveComponent', 'setViaSize'].includes(String(o?.kind || ''))
      );
      if ((wfMode === 'sch_only' || wfMode === 'sch_review_fix') && hasPcbOp) {
        return {
          ok: false,
          blockedByWorkflowMode: wfMode,
          error: { code: 'MODE_BLOCKED', message: `[模式拦截: ${wfMode}] 当前模式禁止执行 PCB 写回操作。` },
        };
      }
      if (wfMode === 'sch_and_layout_human_route' && ops.some((o) => String(o?.kind || '') === 'setTrackWidth')) {
        return {
          ok: false,
          blockedByWorkflowMode: wfMode,
          error: { code: 'MODE_BLOCKED', message: '[模式拦截: sch_and_layout_human_route] 人工布线模式禁止执行走线写回操作。' },
        };
      }
      const backend = await callBackendJson(
        '/api/engine/execute',
        'POST',
        {
          operations: args.operations,
          workflowMode: wfMode,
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
      const wfMode = String(args.workflowMode || 'full_stack');
      if (wfMode === 'sch_only' || wfMode === 'sch_review_fix') {
        return {
          ok: false,
          blockedByWorkflowMode: wfMode,
          error: { code: 'MODE_BLOCKED', message: `[模式拦截: ${wfMode}] 当前模式禁止将原理图同步到 PCB。` },
        };
      }
      if (args.approved !== true || !['full_stack','sch_and_layout_human_route'].includes(wfMode) || args.dryRun || args.dry_run)
        return {ok:false,error:{code:'APPROVAL_REQUIRED',message:'请先确认目标 PCB 与导入操作'}};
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
      if (args.dry_run === false) {
        return { ok: false, error: { code: 'PREVIEW_ONLY', message: '仅支持预览。原理图写入需通过工作台审批及事务检查。' } };
      }
      return { ok: true, dryRun: true, count: items.length, items };
    }

    case 'lceda_search_lcsc': {
      const backend = await callBackendJson('/api/v1/tools/search-lcsc', 'POST', args, 30_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to search LCSC parts.` } };
    }

    case 'lceda_draw_and_sync': {
      if (!args.task) return { ok: false, error: { code: 'INVALID_ARGS', message: 'task is required' } };
      const wfMode = String(args.workflowMode || 'full_stack');
      if (wfMode !== 'full_stack' && args.dry_run === false) {
        return {
          ok: false,
          blockedByWorkflowMode: wfMode,
          error: { code: 'MODE_BLOCKED', message: `[模式拦截: ${wfMode}] 非全栈模式禁止直接 draw_and_sync 写回整板 PCB，请改用 lceda_staged_design。` },
        };
      }
      const subRes = await callBackendJson(
        '/api/v1/subagent/invoke',
        'POST',
        {
          task: String(args.task),
          project: args.project || null,
          customSkill: args.customSkill || null,
          dry_run: args.dry_run !== false,
          workflowMode: wfMode,
        },
        180_000
      );
      if (!subRes.ok) {
        return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_draw_and_sync.` } };
      }
      const data = subRes.data;
      if (args.dry_run === false) {
        const reject = (code,message) => ({ ...data, ok:false, syncStatus:'not_submitted', error:{code,message} });
        if (args.approved !== true || args.target) return reject('APPROVAL_REQUIRED','需确认新建板卡，禁止覆盖旧板');
        if (!data?.ok || !data.updatedProject || !data.proposedDrawings?.length)
          return reject('NO_DESIGN','没有可提交的设计');
        const stage = data.proposedDrawings.at(-1)?.stage;
        if (!['routing','full'].includes(stage) || data.milestoneReport?.sixDimAcceptance?.electricalErcDrc === 'blocked')
          return reject('REVIEW_REQUIRED','阶段尚未完成或规则检查存在错误');
        const syncRes = await callBackendJson('/api/cli/sync-project', 'POST', {
          project: data.updatedProject, workflowMode:wfMode, approved:true, mode:'new_board',
          autoConverge:args.autoConverge === true, sessionId:getActiveSession() || undefined,
        }, 240_000);
        const liveSync = syncRes.data ?? {ok:false,error:syncRes.error};
        const committed = syncRes.ok && liveSync?.ok === true && liveSync?.value?.ok === true &&
          !!liveSync.value.pcbUuid && !!liveSync.value.schUuid;
        const verified = committed && liveSync.routing?.state === 'verified';
        return {...data, ok:verified, liveSync, syncStatus:verified ? 'routing_verified' : committed ? 'review' : 'unconfirmed',
          ...(!verified && {error:liveSync.error || liveSync.routing?.reason || '尚未取得完整同步复读结果'})};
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
      if (backend.ok || backend.data?.error) return backend.data;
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

    case 'lceda_learn_epro': {
      const backend = await callBackendJson(
        '/api/v1/learn/epro',
        'POST',
        { filePath: args.filePath, tags: args.tags || [], notes: args.notes || '', source: 'mcp_agent' },
        60_000
      );
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_learn_epro.` } };
    }

    case 'lceda_get_learned_patterns': {
      const backend = await callBackendJson('/api/v1/learn/library', 'GET', undefined, 15_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to read learned .epro patterns.` } };
    }

    case 'lceda_export_schematic_preview': {
      const backend = await callBackendJson('/api/v1/tools/schematic-preview', 'POST', args || {}, 60_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_export_schematic_preview.` } };
    }

    case 'lceda_manage_pcb_constraints': {
      const backend = await callBackendJson('/api/v1/tools/pcb-constraints', 'POST', args, 60_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_manage_pcb_constraints.` } };
    }

    case 'lceda_design_enclosure': {
      const backend = await callBackendJson('/api/v1/tools/enclosure-design', 'POST', args || {}, 45_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_design_enclosure.` } };
    }

    case 'lceda_lcsc_auth_status': {
      const backend = await callBackendJson('/api/v1/lcsc/auth/status', 'GET', undefined, 15_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to check LCSC auth status.` } };
    }

    case 'lceda_lcsc_compare_bom': {
      const backend = await callBackendJson('/api/v1/lcsc/compare-bom', 'POST', args || {}, 90_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_lcsc_compare_bom.` } };
    }

    case 'lceda_lcsc_replace_preview': {
      const backend = await callBackendJson('/api/v1/lcsc/replace-preview', 'POST', args || {}, 30_000);
      if (backend.ok) return backend.data;
      return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message: `Start the LCEDA server on ${SERVER_URL} to run lceda_lcsc_replace_preview.` } };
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
    if (req.method === 'tools/list') return reply({ tools: ACTIVE_TOOLS });
    if (req.method === 'tools/call') {
      const { name, arguments: args = {} } = req.params || {};
      if (!ACTIVE_TOOL_NAMES.has(name)) {
        if (ALL_TOOL_NAMES.has(name)) {
          return reply(null, {
            code: -32602,
            message: `Tool "${name}" is disabled under LCEDA_MCP_PROFILE=core (17 high-level tools). Use LCEDA_MCP_PROFILE=full (or --profile=full) for standalone low-level tools, or call the official JLCEDA CLI/MCP directly.`,
          });
        }
        return reply(null, { code: -32601, message: `Unknown tool: ${name}` });
      }
      const out = await handleTool(name, args);
      if (out === null) return reply(null, { code: -32601, message: `Unknown tool: ${name}` });
      return reply(textResult(out));
    }
    return reply(null, { code: -32601, message: `Unknown method: ${req.method}` });
  } catch (err) {
    return reply(null, { code: -32603, message: err instanceof Error ? err.message : String(err) });
  }
});
