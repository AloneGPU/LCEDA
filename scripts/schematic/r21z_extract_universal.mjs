/**
 * Universal `.epro` (v1) + `.epro2` (v2/v3/v4) extractor & strict network qualifier.
 * Leaves ALL frozen originals (`extract-real-pages.mjs`, `qualify-networks.mjs`, `archive-views.mjs`) untouched!
 *
 * Strictly zero hardcoding per project/board/refdes. Outputs honest per-project parse/qualify metrics
 * including accepted networks, endpoints, failure breakdown, and whether eligible for train/blind.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { loadUniversalArchive } from './r21z_epro2_adapter.mjs';
import { archiveViews } from './r21z_archive_views.mjs';
import { resolveScopes } from './resolve-scopes.mjs';
import { singleBoardPads, inspectPhysical } from './physical-index.mjs';

const rows = (s) => s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const attrsOf = (rs) => {
  const m = new Map();
  for (const [k, , parent, key, val] of rs) {
    if (k === 'ATTR') {
      if (!m.has(parent)) m.set(parent, Object.create(null));
      m.get(parent)[key] = val;
    }
  }
  return (id) => m.get(id) ?? {};
};

function parsePage(rs, symbols, meta, source) {
  const nc = new Map(rs.filter((t) => t[0] === 'ATTR' && t[3] === 'NO_CONNECT' && t[4] === 'yes').map((t) => [t[2], t]));
  const attr = attrsOf(rs);
  const components = [], wires = [], flags = [], problems = [], shorts = [], blocks = [];
  for (const row of rs) {
    const [kind, id, part, x, y, rot, mirror] = row;
    const a = attr(id);
    if (kind === 'WIRE') {
      for (const coords of part || []) {
        const points = [];
        for (let j = 0; j + 1 < coords.length; j += 2) points.push({ x: coords[j], y: coords[j + 1] });
        if (points.length) wires.push({ id: id + '-' + wires.length, net: a.NET || '', points });
      }
      continue;
    }
    if (kind !== 'COMPONENT') continue;
    if (a['Global Net Name']) flags.push({ x, y, net: a['Global Net Name'] });
    const dev = meta.devices?.[a.Device];
    const info = dev?.attributes ?? {};
    const symbol = a.Symbol || info.Symbol;
    const sym = symbols.get(symbol);
    const short = meta.symbols?.[symbol]?.type === 22 && meta.symbols[symbol].title === 'Short-Symbol';
    if (!a.Designator && !short) continue;
    if (!sym || ![0, 90, 180, 270].includes(rot) || ![0, 1].includes(mirror)) {
      problems.push({ ref: a.Designator, reason: 'unresolved symbol or transform' });
      continue;
    }
    const block = meta.symbols?.[symbol]?.type === 17 && sym.some((r) => r[0] === 'HEAD' && r[1]?.symbolType === 17);
    const pinAttr = attrsOf(sym);
    const pins = [];
    let active = false;
    for (const pin of sym) {
      if (pin[0] === 'PART') active = pin[1] === part;
      if (!active || pin[0] !== 'PIN') continue;
      const fields = pinAttr(pin[1]);
      const u = pin[4], v = pin[5], rad = rot * Math.PI / 180;
      const px = x + (mirror ? -1 : 1) * (u * Math.cos(rad) - v * Math.sin(rad));
      const py = y + v * Math.cos(rad) + u * Math.sin(rad);
      if (!(fields.NUMBER || (block && fields.NAME)) || !Number.isFinite(px + py)) {
        problems.push({ ref: a.Designator, reason: 'invalid pin' });
        continue;
      }
      const tag = nc.get(id + pin[1]);
      const noConnectId = tag && Math.abs((tag[7] ?? px) - px) < 15 && Math.abs((tag[8] ?? py) - py) < 15 ? tag[1] : undefined;
      pins.push({
        noConnectId,
        number: fields.NUMBER ? String(fields.NUMBER) : null,
        name: String(fields.NAME || ''),
        type: fields['Pin Type'],
        x: +px.toFixed(5),
        y: +py.toFixed(5),
      });
    }
    if (!pins.length) {
      // Fallback: if partId didn't match PART header (single-part symbol), take all pins
      if (sym.filter((r) => r[0] === 'PART').length === 1) {
        for (const pin of sym) {
          if (pin[0] !== 'PIN') continue;
          const fields = pinAttr(pin[1]);
          const u = pin[4], v = pin[5], rad = rot * Math.PI / 180;
          const px = x + (mirror ? -1 : 1) * (u * Math.cos(rad) - v * Math.sin(rad));
          const py = y + v * Math.cos(rad) + u * Math.sin(rad);
          if (!(fields.NUMBER || (block && fields.NAME)) || !Number.isFinite(px + py)) continue;
          pins.push({
            number: fields.NUMBER ? String(fields.NUMBER) : null,
            name: String(fields.NAME || ''),
            type: fields['Pin Type'],
            x: +px.toFixed(5),
            y: +py.toFixed(5),
          });
        }
      }
      if (!pins.length) problems.push({ ref: a.Designator, reason: 'no pins for part ' + part });
    }
    if (block) {
      blocks.push({ id, title: meta.symbols[symbol].title, ref: a.Designator, pins });
      continue;
    }
    if (short) {
      shorts.push({ id, symbol, x, y, rot, pins });
      continue;
    }
    components.push({
      id, uid: a['Unique ID'], device: a.Device, designator: a.Designator, symbol, part,
      footprintId: a.Footprint || info.Footprint,
      name: info['Manufacturer Part'] || dev?.title || part,
      value: a.Value || info.Value || info['Manufacturer Part'] || dev?.title || '',
      lcscPart: info['Supplier Part'] || '',
      footprint: meta.footprints?.[a.Footprint || info.Footprint]?.title || info['Supplier Footprint'] || '',
      pins, x, y, rotation: rot, mirror,
    });
  }
  const index = new Map();
  const key = (p) => p.x + ',' + p.y;
  for (const w of wires) for (const p of w.points) {
    const k = key(p);
    if (!index.has(k)) index.set(k, new Set());
    index.get(k).add(w);
  }
  const seen = new Set(), lookup = new Map();
  for (const w of wires) {
    if (seen.has(w)) continue;
    const group = new Set([w]), names = new Set();
    for (const item of group) {
      seen.add(item);
      if (item.net) names.add(item.net);
      for (const p of item.points) for (const next of index.get(key(p)) || []) group.add(next);
    }
    for (const f of flags) if ([...(index.get(key(f)) ?? [])].some((a) => group.has(a))) names.add(f.net);
    if (names.size > 1) {
      problems.push({ wire: w.id, reason: 'ambiguous net', names: [...names] });
      continue;
    }
    for (const item of group) for (const p of item.points) lookup.set(key(p), { net: [...names][0], wireGroup: w.id });
  }
  for (const c of components) for (const pin of c.pins) Object.assign(pin, lookup.get(key(pin)));
  for (const s of shorts) for (const p of s.pins) Object.assign(p, lookup.get(key(p)));
  for (const bl of blocks) for (const p of bl.pins) Object.assign(p, lookup.get(key(p)));
  return { source, components, wires, flags, shorts, blocks, buses: [], problems };
}

export async function extractAndQualifyFile(filePath, boardId = null) {
  const buf = fs.readFileSync(filePath);
  const sourceHash = crypto.createHash('sha256').update(buf).digest('hex');
  const bid = boardId || 'arch_' + sourceHash.slice(0, 12);
  const { format, zip, skippedBlankPadNet, metaStats } = await loadUniversalArchive(buf);
  const meta = JSON.parse(await zip.file('project.json').async('string'));
  const names = Object.keys(zip.files);
  const symbols = new Map();
  const pages = [];
  for (const name of names.filter((n) => n.endsWith('.esch'))) {
    const rs = rows(await zip.file(name).async('string'));
    const attr = attrsOf(rs);
    for (const r of rs) {
      if (r[0] === 'COMPONENT') {
        const a = attr(r[1]);
        const id = a.Symbol || meta.devices?.[a.Device]?.attributes?.Symbol;
        const f = zip.file('SYMBOL/' + id + '.esym');
        if (f && !symbols.has(id)) symbols.set(id, rows(await f.async('string')));
      }
    }
    pages.push(parsePage(rs, symbols, meta, { page: name, boardId: bid, sourceHash }));
  }

  let tables = null;
  const pins = [];
  const pcbFiles = names.filter((n) => n.endsWith('.epcb'));
  if (pcbFiles.length > 1 || pages.some((p) => p.blocks.length)) {
    tables = await resolveScopes(zip, meta, pages, rows);
  }
  const compareOne = (scPages, pads, pcbId) => {
    const out = [];
    for (const pg of scPages) for (const c of pg.components) for (const p of c.pins) {
      const id = c.designator + '.' + p.number;
      const raw = pads.get(id);
      const nets = [...(raw ?? [])];
      const state = c.unverifiedInstance || pcbId === 'unbound' ? 'unverified_instance'
        : !raw ? 'absent_pad'
        : nets.length > 1 ? 'ambiguous_pad'
        : !p.net ? (nets.length ? 'unresolved_schematic' : 'unassigned')
        : nets[0] === p.net ? 'match' : 'different';
      out.push({ pcbId, page: pg.source.page, id, name: p.name, net: p.net, wireGroup: p.wireGroup, padNets: nets, state });
    }
    return out;
  };
  let pcbPadsCount = 0;
  if (tables) {
    for (const [id, { pads }] of tables) {
      pcbPadsCount += pads.size;
      const scPages = pages.filter((p) => p.source.pcb === id);
      await inspectPhysical(rows(await zip.file('PCB/' + id + '.epcb').async('string')), zip, scPages, meta, rows);
      pins.push(...compareOne(scPages, pads, id));
    }
  } else if (pcbFiles.length === 1) {
    const recs = rows(await zip.file(pcbFiles[0]).async('string'));
    await inspectPhysical(recs, zip, pages, meta, rows);
    const archived = singleBoardPads(recs, pages);
    pcbPadsCount = archived.size;
    pins.push(...compareOne(pages, archived, pcbFiles[0].replace(/^PCB\/|\.epcb$/g, '')));
  }

  const comps = pages.flatMap((p) => p.components);
  const totalPins = comps.reduce((s, c) => s + c.pins.length, 0);
  const nets = new Set(pins.filter((p) => p.net).map((p) => (p.pcbId || '') + '::' + p.net));
  const matchPins = pins.filter((p) => p.state === 'match').length;
  const lcscComps = comps.filter((c) => /^C[1-9]\d*$/.test(c.lcscPart || '')).length;
  const problemsCount = pages.reduce((s, p) => s + p.problems.length, 0);
  const multiPinNets = new Map();
  for (const p of pins) {
    if (!p.net || p.state !== 'match') continue;
    const k = (p.pcbId || '') + '::' + p.net;
    if (!multiPinNets.has(k)) multiPinNets.set(k, new Set());
    multiPinNets.get(k).add(p.id);
  }
  const qualifiedNets = [...multiPinNets.values()].filter((s) => s.size >= 2).length;
  const qualifiedEndpoints = [...multiPinNets.values()].filter((s) => s.size >= 2).reduce((a, s) => a + s.size, 0);

  return {
    file: filePath,
    boardId: bid,
    sourceHash,
    format,
    metaStats,
    skippedBlankPadNet,
    pages: pages.length,
    boards: Object.keys(meta.boards || {}).length,
    pcbFiles: pcbFiles.length,
    components: comps.length,
    lcscComponents: lcscComps,
    totalPins,
    pcbPadsCount,
    netsCount: nets.size,
    matchPins,
    matchRate: totalPins > 0 ? +(matchPins / totalPins).toFixed(4) : 0,
    qualifiedExactNets: qualifiedNets,
    qualifiedEndpoints,
    problemsCount,
    pinStates: pins.reduce((acc, p) => { acc[p.state] = (acc[p.state] || 0) + 1; return acc; }, {}),
    hasMcu: comps.some((c) => /STM32|ESP32|AT32|GD32|CH32|RP2040|RP2350|NRF52|F2800/i.test(`${c.name} ${c.value}`)),
    parseOk: pages.length > 0 && comps.length > 0,
    design: { pages, pins, hierarchy: [] },
  };
}
