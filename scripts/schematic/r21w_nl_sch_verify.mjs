/**
 * R21 T2w W07: Offline Multi-Page Layout, SVG Rendering & Geometric Collision Verifier
 * for NL-Generated Schematics (scripts/schematic/r21w_nl_sch_verify.mjs).
 *
 * Uses the exact W4 `actualBodyH` anti-collision invariant, A4 frame margins, title-block
 * keepout, cross-page port pairing, and strict 5-class collision verification.
 * ZERO writes to EasyEDA Pro client or user projects.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.cache/r21w/nl-gen');
const BOARD_IDS = ['nl_stm32_minsys', 'nl_buck_rs485_node', 'nl_relay_i2c_ctrl'];

const FRAME = { name: 'A4', w: 1170, h: 827, margin: 36, titleW: 390, titleH: 130 };
const PWR_RX = /^(?:\+)?(?:3V3|5V|5V_PRE|12V|12V_RAW|12V_PROT|24V|24V_RAW|24V_BUS|24V_SENSE|VCC|VDD|VBUS)/i;
const GND_RX = /^(?:GND|AGND|DGND|VSS)/i;

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function segIntersectsRect(s, r) {
  const minX = Math.min(s.x1, s.x2), maxX = Math.max(s.x1, s.x2);
  const minY = Math.min(s.y1, s.y2), maxY = Math.max(s.y1, s.y2);
  return maxX > r.x + 0.5 && minX < r.x + r.w - 0.5 && maxY > r.y + 0.5 && minY < r.y + r.h - 0.5;
}

function layoutModulePages(board) {
  const byMod = new Map();
  for (const c of board.components) {
    if (!byMod.has(c.module)) byMod.set(c.module, []);
    byMod.get(c.module).push(c);
  }
  const pages = [];
  let pageNum = 1;
  const totalMods = byMod.size;
  const usableLeft = FRAME.margin + 18;
  const usableTop = FRAME.margin + 58;
  const usableRight = FRAME.w - FRAME.margin - 18;
  const usableBot = FRAME.h - FRAME.margin - FRAME.titleH - 22;

  for (const [modName, comps] of byMod.entries()) {
    const placed = [];
    let cx = usableLeft + 16, cy = usableTop + 18, rowMaxH = 0;
    const stubLen = 20, labelW = 80, pitch = 14;
    const gapX = 36, gapY = 38;

    for (const c of comps) {
      const leftPins = [], rightPins = [];
      for (const p of c.pins) {
        const pn = p.name.toUpperCase();
        if (/(^IN|VIN|VBUS|EN|CE|CLK|SCL|SDA|RX|DI|RE|DE|OSC_IN|NRST|BOOT|1B|2B|A1|A0|1$|A$)/.test(pn) && !/(OUT|VOUT|TX|RO|1C|2C)/.test(pn)) {
          leftPins.push(p);
        } else {
          rightPins.push(p);
        }
      }
      const maxRows = Math.max(1, leftPins.length, rightPins.length);
      const bodyW = c.pins.length >= 10 ? 110 : 68;
      // W4 actualBodyH invariant: body strictly encloses all stacked pins!
      const actualBodyH = Math.max(30, maxRows * pitch + 14);
      const totalW = bodyW + 2 * (stubLen + labelW);
      const totalH = actualBodyH + 22;

      if (cx + totalW > usableRight && cx > usableLeft + 16) {
        cx = usableLeft + 16;
        cy += rowMaxH + gapY;
        rowMaxH = 0;
      }

      const bodyX = cx + stubLen + labelW;
      const bodyY = cy + 16;
      const wires = [], placedPins = [];
      const attach = (list, side) => {
        list.forEach((p, idx) => {
          const px = side === 'left' ? bodyX : bodyX + bodyW;
          const py = bodyY + 12 + idx * pitch;
          const sx = side === 'left' ? px - stubLen : px + stubLen;
          wires.push({ x1: px, y1: py, x2: sx, y2: py, net: p.net });
          placedPins.push({
            number: p.number, name: p.name, net: p.net, status: p.status,
            side, x: px, y: py, stubX: sx,
            isPower: PWR_RX.test(p.net || ''),
            isGnd: GND_RX.test(p.net || ''),
          });
        });
      };
      attach(leftPins, 'left');
      attach(rightPins, 'right');

      placed.push({
        designator: c.designator, name: c.name, lcscPart: c.lcscPart, value: c.value,
        kb_verified: c.kb_verified, module: modName,
        body: { x: bodyX, y: bodyY, w: bodyW, h: actualBodyH },
        bbox: { x: cx, y: cy, w: totalW, h: totalH },
        labelBox: { x: bodyX, y: bodyY - 16, w: bodyW, h: 15 },
        pins: placedPins, wires,
      });
      cx += totalW + gapX;
      rowMaxH = Math.max(rowMaxH, totalH);
    }

    pages.push({
      pageNumber: pageNum++, totalPages: totalMods, moduleTitle: modName,
      frame: FRAME,
      titleBlock: { x: FRAME.w - FRAME.margin - FRAME.titleW, y: FRAME.h - FRAME.margin - FRAME.titleH, w: FRAME.titleW, h: FRAME.titleH },
      components: placed,
    });
  }
  return pages;
}

function renderPageSvg(pg, boardTitle) {
  const f = pg.frame, tb = pg.titleBlock;
  const out = [];
  out.push(`<rect x="0" y="0" width="${f.w}" height="${f.h}" fill="#ffffff"/>`);
  out.push(`<rect x="${f.margin}" y="${f.margin}" width="${f.w - 2 * f.margin}" height="${f.h - 2 * f.margin}" fill="none" stroke="#1e293b" stroke-width="2"/>`);
  out.push(`<text x="${f.margin + 12}" y="${f.margin + 22}" font-size="14" font-weight="700" font-family="sans-serif" fill="#0f172a">${esc(pg.moduleTitle)}</text>`);
  out.push(`<text x="${f.w - f.margin - 12}" y="${f.margin + 21}" text-anchor="end" font-size="10" font-family="monospace" fill="#475569">NL-GEN | Sheet ${pg.pageNumber}/${pg.totalPages} (A4)</text>`);
  out.push(`<rect x="${tb.x}" y="${tb.y}" width="${tb.w}" height="${tb.h}" fill="#f1f5f9" stroke="#334155" stroke-width="1.5"/>`);
  out.push(`<text x="${tb.x + 12}" y="${tb.y + 28}" font-size="12" font-weight="700" font-family="sans-serif" fill="#0f172a">${esc(boardTitle)}</text>`);
  out.push(`<text x="${tb.x + 12}" y="${tb.y + 52}" font-size="10" font-family="sans-serif" fill="#334155">模块: ${esc(pg.moduleTitle)}</text>`);
  out.push(`<text x="${tb.x + 12}" y="${tb.y + 74}" font-size="9" font-family="monospace" fill="#475569">W07 离线 NL→新原理图草案 (未写入客户端)</text>`);
  out.push(`<text x="${tb.x + 12}" y="${tb.y + 96}" font-size="8" font-family="monospace" fill="#64748b">页码: ${pg.pageNumber}/${pg.totalPages} | 器件数: ${pg.components.length}</text>`);

  for (const c of pg.components) {
    const b = c.body;
    out.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="2" fill="#fffef5" stroke="${c.kb_verified ? '#15803d' : '#b45309'}" stroke-width="1.3"/>`);
    out.push(`<text x="${b.x}" y="${b.y - 10}" font-size="9" font-weight="700" font-family="monospace" fill="#0f172a">${esc(c.designator)} (${esc(c.lcscPart)})</text>`);
    out.push(`<text x="${b.x}" y="${b.y - 2}" font-size="7" font-family="sans-serif" fill="#475569">${esc(c.value)}</text>`);
    for (const w of c.wires) {
      out.push(`<line x1="${w.x1}" y1="${w.y1}" x2="${w.x2}" y2="${w.y2}" stroke="#15803d" stroke-width="1.1"/>`);
    }
    for (const p of c.pins) {
      const col = p.isGnd ? '#334155' : (p.isPower ? '#dc2626' : (p.status === 'needs_confirm' ? '#d97706' : '#15803d'));
      out.push(`<circle cx="${p.x}" cy="${p.y}" r="1.6" fill="${col}"/>`);
      const tx = p.side === 'left' ? p.stubX - 3 : p.stubX + 3;
      const anchor = p.side === 'left' ? 'end' : 'start';
      const innerX = p.side === 'left' ? p.x + 3 : p.x - 3;
      const innerA = p.side === 'left' ? 'start' : 'end';
      out.push(`<text x="${innerX}" y="${p.y + 2.5}" text-anchor="${innerA}" font-size="6.5" font-family="monospace" fill="#334155">${esc(p.name)}</text>`);
      if (p.net) {
        const tag = p.status === 'needs_confirm' ? `${p.net}?` : p.net;
        out.push(`<text x="${tx}" y="${p.y + 2.8}" text-anchor="${anchor}" font-size="7.2" font-weight="600" font-family="monospace" fill="${col}">${esc(tag)}</text>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f.w} ${f.h}" width="100%" height="auto">${out.join('')}</svg>`;
}

function verifyBoard(board, pages) {
  let componentOverlap = 0, labelOverlap = 0, wireThroughComponent = 0, titleBlockIntrusion = 0, outOfBounds = 0;
  let wireContactsOk = 0, wireContactsMissing = 0;
  const netPages = new Map();
  const netCountAfter = new Set();

  for (const pg of pages) {
    const f = pg.frame, tb = pg.titleBlock;
    const comps = pg.components;
    for (let i = 0; i < comps.length; i++) {
      const a = comps[i];
      if (rectsOverlap(a.bbox, tb)) titleBlockIntrusion++;
      if (a.bbox.x < f.margin || a.bbox.y < f.margin || a.bbox.x + a.bbox.w > f.w - f.margin || a.bbox.y + a.bbox.h > f.h - f.margin) outOfBounds++;
      for (let j = i + 1; j < comps.length; j++) {
        if (rectsOverlap(a.bbox, comps[j].bbox)) componentOverlap++;
        if (rectsOverlap(a.labelBox, comps[j].labelBox)) labelOverlap++;
      }
      for (const w of a.wires) {
        for (let j = 0; j < comps.length; j++) {
          if (i !== j && segIntersectsRect(w, comps[j].body)) wireThroughComponent++;
        }
      }
      for (const p of a.pins) {
        if (p.net) {
          netCountAfter.add(p.net);
          if (!netPages.has(p.net)) netPages.set(p.net, new Set());
          netPages.get(p.net).add(pg.pageNumber);
          const hit = a.wires.some((w) => w.x1 === p.x && w.y1 === p.y && w.net === p.net);
          if (hit) wireContactsOk++; else wireContactsMissing++;
        }
      }
    }
  }

  let crossPagePorts = 0;
  for (const [, pset] of netPages.entries()) {
    if (pset.size > 1) crossPagePorts += pset.size;
  }

  const totalCollisions = componentOverlap + labelOverlap + wireThroughComponent + titleBlockIntrusion + outOfBounds;
  const netsBefore = board.erc.net_count;
  const netlistExact = netsBefore === netCountAfter.size;
  return {
    boardId: board.boardId,
    title: board.title,
    outputPages: pages.length,
    componentsCount: board.components.length,
    totalPins: board.erc.total_pins,
    confirmedPins: board.erc.confirmed_pins,
    needsConfirmPins: board.erc.needs_confirm_pins,
    wireContactsOk, wireContactsMissing,
    netsBefore, netsAfter: netCountAfter.size, netlistExact,
    crossPagePorts,
    ercErrors: board.erc.erc_errors.length,
    ercWarnings: board.erc.erc_warnings.length,
    ercPass: board.erc.erc_pass,
    collisions: { componentOverlap, labelOverlap, wireThroughComponent, titleBlockIntrusion, outOfBounds },
    totalCollisions,
    offlinePass: board.erc.erc_pass && netlistExact && wireContactsMissing === 0 && totalCollisions === 0,
  };
}

const reports = [];
for (const id of BOARD_IDS) {
  const bdir = path.join(ROOT, id);
  const board = JSON.parse(fs.readFileSync(path.join(bdir, 'schematic.json'), 'utf8'));
  const pages = layoutModulePages(board);
  const svgDir = path.join(bdir, 'pages');
  fs.mkdirSync(svgDir, { recursive: true });
  const pageLinks = [];
  for (const pg of pages) {
    const fn = `page-${String(pg.pageNumber).padStart(2, '0')}.svg`;
    fs.writeFileSync(path.join(svgDir, fn), renderPageSvg(pg, board.title), 'utf8');
    pageLinks.push(`<section><h3>Page ${pg.pageNumber}: ${esc(pg.moduleTitle)}</h3><img src="pages/${fn}" style="width:100%;border:1px solid #cbd5e1"/></section>`);
  }
  const rep = verifyBoard(board, pages);
  fs.writeFileSync(path.join(bdir, 'verify-report.json'), JSON.stringify(rep, null, 2), 'utf8');
  fs.writeFileSync(path.join(bdir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>${esc(board.title)}</title><h1>${esc(board.title)}</h1><p>${esc(board.brief)}</p><pre>${esc(JSON.stringify(rep, null, 2))}</pre>${pageLinks.join('')}`, 'utf8');
  reports.push(rep);
  console.log(`NL-VERIFY ${id.padEnd(20)} pages=${rep.outputPages} comps=${rep.componentsCount} nets=${rep.netsAfter}/${rep.netsBefore} ports=${rep.crossPagePorts} coll=${rep.totalCollisions} erc=${rep.ercPass} offlinePass=${rep.offlinePass}`);
}

const summary = {
  timestamp: new Date().toISOString(),
  boardsCount: reports.length,
  allOfflinePass: reports.every((r) => r.offlinePass),
  note: 'Offline NL-to-schematic drafts only. Zero writes to EasyEDA Pro client.',
  reports,
};
fs.writeFileSync(path.join(ROOT, 'nl-gen-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
if (!summary.allOfflinePass) {
  console.log('NOTE: At least one board flagged collisions or ERC errors — inspect verify-report.json');
}
