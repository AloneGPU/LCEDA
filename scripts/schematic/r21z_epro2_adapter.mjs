/**
 * Universal EasyEDA Pro V3/V4 `.epro2` (`.epru` `header||body|` stream) -> virtual `.epro` v1 adapter.
 *
 * Strictly zero hardcoding for any project/board/component.
 * Exposes a minimal JSZip-compatible interface `{ files, file(name) }` so existing
 * `resolveScopes`, `inspectPhysical`, `singleBoardPads`, and `r21z_archive_views.mjs`
 * can consume `.epro2` archives identically to `.epro` v1!
 */
import JSZip from 'jszip';

function parseEpruStream(text) {
  const docs = {
    FOOTPRINT: new Map(),
    SYMBOL: new Map(),
    DEVICE: new Map(),
    BOARD: new Map(),
    SCH: new Map(),
    SCH_PAGE: new Map(),
    PCB: new Map(),
  };
  let curType = null;
  let curUuid = null;
  let curList = null;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const sep = line.indexOf('||');
    if (sep < 0) continue;
    const hStr = line.slice(0, sep);
    let bStr = line.slice(sep + 2);
    if (bStr.endsWith('|')) bStr = bStr.slice(0, -1);
    let h, b;
    try {
      h = JSON.parse(hStr);
      b = bStr ? JSON.parse(bStr) : {};
    } catch {
      continue;
    }
    const t = h.type;
    if (t === 'DOCHEAD') {
      curType = b.docType || null;
      curUuid = b.uuid || null;
      if (curType && curUuid && docs[curType]) {
        curList = { head: b, records: [], meta: null };
        docs[curType].set(curUuid, curList);
      } else {
        curList = null;
      }
      continue;
    }
    if (!curList) continue;
    if (t === 'META') {
      curList.meta = b;
    } else {
      curList.records.push({ h, b });
    }
  }
  return docs;
}

function buildProjectJson(project2, docs) {
  const devices = {};
  for (const [uuid, doc] of docs.DEVICE) {
    const m = doc.meta || {};
    devices[uuid] = { title: m.title || '', attributes: m.attributes || {} };
  }
  const symbols = {};
  for (const [uuid, doc] of docs.SYMBOL) {
    const m = doc.meta || {};
    symbols[uuid] = { title: m.title || '', type: m.docType ?? 2 };
  }
  const footprints = {};
  for (const [uuid, doc] of docs.FOOTPRINT) {
    const m = doc.meta || {};
    footprints[uuid] = { title: m.title || '' };
  }
  // Join SCH and PCB documents via board uuid
  const schByBoard = new Map();
  for (const [uuid, doc] of docs.SCH) {
    const bd = doc.meta?.board;
    if (bd) schByBoard.set(bd, uuid);
  }
  const pcbByBoard = new Map();
  for (const [uuid, doc] of docs.PCB) {
    const bd = doc.meta?.board;
    if (bd) pcbByBoard.set(bd, uuid);
  }
  const boards = {};
  for (const [bdUuid, doc] of docs.BOARD) {
    const title = doc.meta?.title || bdUuid;
    const schematic = schByBoard.get(bdUuid);
    const pcb = pcbByBoard.get(bdUuid);
    if (schematic || pcb) {
      boards[title] = { schematic: schematic || null, pcb: pcb || null };
    }
  }
  // Fallback: if SCH/PCB exist without BOARD META entries
  if (Object.keys(boards).length === 0 && docs.SCH.size === 1 && docs.PCB.size === 1) {
    boards[project2.title || 'Board1'] = {
      schematic: [...docs.SCH.keys()][0],
      pcb: [...docs.PCB.keys()][0],
    };
  }
  return {
    title: project2.title || '',
    uuid: project2.uuid || '',
    editorVersion: project2.editorVersion || '',
    sourceFormat: 'epro2',
    devices,
    symbols,
    footprints,
    boards,
  };
}

function convertSymbol(doc) {
  const out = [];
  const docType = doc.meta?.docType ?? 2;
  out.push(['HEAD', { symbolType: docType, title: doc.meta?.title || '' }]);
  const partMap = new Map(); // partId -> pins[]
  const pinOrder = [];
  const attrs = [];
  for (const { h, b } of doc.records) {
    if (h.type === 'PART') {
      if (!partMap.has(h.id)) partMap.set(h.id, []);
    } else if (h.type === 'PIN') {
      const pid = b.partId || '__default__';
      if (!partMap.has(pid)) partMap.set(pid, []);
      partMap.get(pid).push({ id: h.id, b });
      pinOrder.push(h.id);
    } else if (h.type === 'ATTR') {
      let key = b.key;
      if (key === 'Pin Name') key = 'NAME';
      else if (key === 'Pin Number') key = 'NUMBER';
      attrs.push(['ATTR', h.id, b.parentId || '', key, b.value ?? '']);
    }
  }
  for (const [partId, pins] of partMap) {
    out.push(['PART', partId]);
    for (const p of pins) {
      out.push(['PIN', p.id, 1, null, p.b.x, p.b.y, p.b.length ?? 0, p.b.rotation ?? 0]);
    }
  }
  for (const a of attrs) out.push(a);
  return out.map((r) => JSON.stringify(r)).join('\n');
}

function convertSchPage(doc) {
  const out = [];
  const wireSegs = new Map(); // lineGroup -> [[x1,y1,x2,y2],...]
  const wireIds = [];
  for (const { h, b } of doc.records) {
    if (h.type === 'WIRE') {
      wireIds.push(h.id);
      if (!wireSegs.has(h.id)) wireSegs.set(h.id, []);
    } else if (h.type === 'LINE' && b.lineGroup) {
      if (!wireSegs.has(b.lineGroup)) wireSegs.set(b.lineGroup, []);
      const coords = [b.startX, b.startY, b.endX, b.endY];
      if (coords.every(Number.isFinite)) {
        wireSegs.get(b.lineGroup).push(coords);
      }
    } else if (h.type === 'COMPONENT') {
      out.push(['COMPONENT', h.id, b.partId || '', b.x ?? 0, b.y ?? 0, b.rotation ?? 0, b.isMirror ? 1 : 0]);
    } else if (h.type === 'ATTR') {
      let parentId = b.parentId || '';
      // In .epru, NO_CONNECT uses "<compId>-<pinId>", whereas .epro v1 uses "<compId><pinId>"
      if (b.key === 'NO_CONNECT' && parentId.includes('-')) {
        parentId = parentId.replace('-', '');
      }
      out.push(['ATTR', h.id, parentId, b.key || '', b.value ?? '', null, null, b.x ?? null, b.y ?? null]);
    }
  }
  for (const [wid, segs] of wireSegs) {
    if (segs.length > 0) out.push(['WIRE', wid, segs]);
  }
  return out.map((r) => JSON.stringify(r)).join('\n');
}

function convertFootprint(doc) {
  const out = [];
  for (const { h, b } of doc.records) {
    if (h.type === 'PAD') {
      const drill = b.hole?.width ?? 0;
      const holeArr = drill > 0.1 ? [b.hole.holeType || 'ROUND', drill, b.hole.height ?? drill] : [];
      out.push(['PAD', h.id, null, null, b.layerId ?? 1, String(b.num ?? ''), b.centerX, b.centerY, b.defaultPad, holeArr]);
    }
  }
  return out.map((r) => JSON.stringify(r)).join('\n');
}

function convertPcb(doc) {
  const out = [];
  let skippedBlankPadNet = 0;
  for (const { h, b } of doc.records) {
    if (h.type === 'COMPONENT') {
      out.push(['COMPONENT', h.id, null, b.layerId ?? 1, b.x, b.y, b.angle ?? 0, b.attrs || {}]);
    } else if (h.type === 'ATTR') {
      out.push(['ATTR', h.id, null, b.parentId || '', null, null, null, b.key || '', b.value ?? '']);
    } else if (h.type === 'PAD_NET') {
      let arr;
      try {
        arr = JSON.parse(h.id);
      } catch {
        continue;
      }
      if (!Array.isArray(arr) || arr[0] !== 'PAD_NET') continue;
      const parent = arr[1] || '';
      const num = String(arr[2] ?? '');
      const padId = arr[3] || '';
      const net = b.padNet || '';
      if (num === '' && !net) {
        skippedBlankPadNet++;
        continue;
      }
      out.push(['PAD_NET', parent, num, net, padId, b.padLen ?? 0]);
    } else if (h.type === 'PAD') {
      const drill = b.hole?.width ?? 0;
      const holeArr = drill > 0.1 ? [b.hole.holeType || 'ROUND', drill, b.hole.height ?? drill] : [];
      out.push(['PAD', h.id, null, null, b.layerId ?? 1, String(b.num ?? ''), b.centerX, b.centerY, b.defaultPad, holeArr]);
    }
  }
  return { content: out.map((r) => JSON.stringify(r)).join('\n'), skippedBlankPadNet };
}

/**
 * Load either `.epro` (v1) or `.epro2` (v2/v3/v4) buffer and return a uniform
 * JSZip-compatible virtual archive plus format metadata.
 */
export async function loadUniversalArchive(buf) {
  const realZip = await JSZip.loadAsync(buf);
  const names = Object.keys(realZip.files);
  if (realZip.file('project.json')) {
    return { format: 'epro', zip: realZip, skippedBlankPadNet: 0, metaStats: { rawFiles: names.length } };
  }
  const proj2File = realZip.file('project2.json');
  const epruName = names.find((n) => n.toLowerCase().endsWith('.epru'));
  if (!proj2File || !epruName) {
    throw new Error(`Unsupported archive structure: missing project.json or project2.json+.epru (sample: ${names.slice(0, 6).join(',')})`);
  }
  const project2 = JSON.parse(await proj2File.async('string'));
  const epruText = await realZip.file(epruName).async('string');
  const docs = parseEpruStream(epruText);
  const meta = buildProjectJson(project2, docs);

  const vFiles = new Map();
  vFiles.set('project.json', JSON.stringify(meta));
  for (const [uuid, doc] of docs.SYMBOL) {
    vFiles.set(`SYMBOL/${uuid}.esym`, convertSymbol(doc));
  }
  for (const [uuid, doc] of docs.FOOTPRINT) {
    vFiles.set(`FOOTPRINT/${uuid}.efoo`, convertFootprint(doc));
  }
  let skippedBlankPadNet = 0;
  for (const [uuid, doc] of docs.PCB) {
    const res = convertPcb(doc);
    vFiles.set(`PCB/${uuid}.epcb`, res.content);
    skippedBlankPadNet += res.skippedBlankPadNet;
  }
  // Group SCH_PAGE entries by parent schematic UUID with deterministic zIndex ordering
  const pagesBySch = new Map();
  for (const [uuid, doc] of docs.SCH_PAGE) {
    const schUuid = doc.meta?.schematic;
    if (!schUuid) continue;
    if (!pagesBySch.has(schUuid)) pagesBySch.set(schUuid, []);
    pagesBySch.get(schUuid).push({ uuid, zIndex: doc.meta?.zIndex ?? 0, title: doc.meta?.title || uuid, doc });
  }
  for (const [schUuid, plist] of pagesBySch) {
    plist.sort((a, b) => a.zIndex - b.zIndex || a.title.localeCompare(b.title));
    plist.forEach((p, idx) => {
      vFiles.set(`SHEET/${schUuid}/${idx + 1}.esch`, convertSchPage(p.doc));
    });
  }

  const filesObj = {};
  for (const k of vFiles.keys()) filesObj[k] = { name: k };
  const virtualZip = {
    files: filesObj,
    file(name) {
      if (!vFiles.has(name)) return null;
      const val = vFiles.get(name);
      return {
        name,
        async async(type) {
          if (type === 'string') return val;
          return Buffer.from(val, 'utf8');
        },
      };
    },
  };
  return {
    format: 'epro2',
    zip: virtualZip,
    skippedBlankPadNet,
    metaStats: {
      boards: Object.keys(meta.boards).length,
      schDocs: docs.SCH.size,
      schPages: docs.SCH_PAGE.size,
      pcbDocs: docs.PCB.size,
      symbols: docs.SYMBOL.size,
      footprints: docs.FOOTPRINT.size,
      devices: docs.DEVICE.size,
    },
  };
}
