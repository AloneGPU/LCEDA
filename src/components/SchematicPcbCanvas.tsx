import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Maximize2, Crosshair, AlertTriangle, ZoomIn, ZoomOut, RotateCcw, Info, Zap, Loader2 } from 'lucide-react';
import type { AuditFinding, EdaProject } from '../types/eda';
import type { LiveEditOp } from '../lib/lcedaApply';
import { getSchematicPinAnchors, getSchematicSymbolMetrics, isPointInPolygon } from '../lib/autoLayoutEngine';

interface SchematicPcbCanvasProps {
  project: EdaProject;
  findings: AuditFinding[];
  selectedDesignator: string | null;
  selectedNet: string | null;
  onSelectDesignator: (designator: string | null) => void;
  onSelectNet: (net: string | null) => void;
  /** Write a decision back into the live editor (not just local state). */
  onLiveEdit?: (ops: LiveEditOp[]) => void;
  liveEditBusy?: boolean;
  /** Push an AI-generated local preview directly into the live 嘉立创EDA desktop client. */
  onSyncToEda?: (mode: 'new_board' | 'current_sch' | 'current_pcb') => void;
  syncBusy?: boolean;
  bridgeConnected?: boolean;
  transactions?: { schematic: boolean; pcb: boolean; newBoard: boolean } | null;
  writeStatus?: string;
  onRecheck?: () => void;
  autoSyncEnabled?: boolean;
  schematicOnly?: boolean;
  onToggleAutoSync?: () => void;
  isSyncedToEda?: boolean;
}

const safeNum = (val: unknown, fallback: number, min?: number): number => {
  const n = typeof val === 'number' ? val : Number(val);
  const v = Number.isFinite(n) ? n : fallback;
  return min !== undefined ? Math.max(min, v) : v;
};

/** 0.10199878 → "0.102": rule values arrive with float noise from the editor. */
const roundMm = (v: unknown): string => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return String(Math.round(n * 10000) / 10000);
};

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const emptyBounds = (): Bounds => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

const grow = (b: Bounds, x: number, y: number) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (x < b.minX) b.minX = x;
  if (y < b.minY) b.minY = y;
  if (x > b.maxX) b.maxX = x;
  if (y > b.maxY) b.maxY = y;
};

const isValidBounds = (b: Bounds) => b.maxX > b.minX && b.maxY > b.minY;

/**
 * Symbol box derived from the real 10-mil pin pitch. Fixed 120x100 boxes made
 * passives ~10x too large, so a dense sheet rendered as one solid blob.
 */
const symbolSize = (pinCount: number): { w: number; h: number } => {
  const rows = Math.max(1, Math.ceil(pinCount / 2));
  return {
    w: pinCount <= 2 ? 22 : pinCount <= 8 ? 40 : pinCount <= 24 ? 52 : 62,
    h: pinCount <= 2 ? 12 : Math.max(18, rows * 10 + 8),
  };
};

/**
 * Builds a padded viewBox that always contains the geometry, so the SVG never
 * silently clips content. `padRatio` is a fraction of the longer side, which
 * keeps margins proportional at any zoom level.
 */
const viewBoxOf = (b: Bounds, padRatio: number, zoom: number): string => {
  const w = Math.max(b.maxX - b.minX, 1e-3);
  const h = Math.max(b.maxY - b.minY, 1e-3);
  const pad = (Math.max(w, h) * padRatio) / Math.max(zoom, 0.05);
  const vw = w + pad * 2;
  const vh = h + pad * 2;
  // Zooming in shrinks the viewport around the centre of the geometry.
  const scale = 1 / Math.max(zoom, 0.05);
  const cw = vw * scale;
  const ch = vh * scale;
  const cx = b.minX - pad + (vw - cw) / 2;
  const cy = b.minY - pad + (vh - ch) / 2;
  return `${cx.toFixed(3)} ${cy.toFixed(3)} ${cw.toFixed(3)} ${ch.toFixed(3)}`;
};

/**
 * Narrows an exported viewBox around its centre. Used by the restore view so
 * the same zoom buttons work on real editor output.
 */
const zoomedViewBox = (viewBox: string, zoom: number): string => {
  const nums = viewBox.split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n)) || nums[2] <= 0 || nums[3] <= 0) {
    return viewBox;
  }
  const [x, y, w, h] = nums;
  const nw = w / Math.max(zoom, 0.05);
  const nh = h / Math.max(zoom, 0.05);
  return `${x + (w - nw) / 2} ${y + (h - nh) / 2} ${nw} ${nh}`;
};

/**
 * Real editor output. The schematic export comes from the editor's own SVG
 * serializer, so symbols, fonts and net labels match what the user sees in
 * EDA Pro — no re-drawing, no guessed symbol sizes.
 */
const RestoredSchematic: React.FC<{
  svg?: string | null;
  image?: string | null;
  fallbackViewBox?: string | null;
  zoom: number;
}> = ({ svg, image, fallbackViewBox, zoom }) => {
  const parts = useMemo(() => {
    if (!svg) return null;
    const open = svg.indexOf('<svg');
    const openEnd = svg.indexOf('>', open);
    const close = svg.lastIndexOf('</svg>');
    if (open < 0 || openEnd < 0 || close <= openEnd) return null;
    const head = svg.slice(open, openEnd + 1);
    const vb = /viewBox="([^"]+)"/.exec(head)?.[1] || fallbackViewBox || '';
    // The root `style` carries the paper fill (`fill:#FFFCF8`); without it every
    // unfilled polyline falls back to black and the sheet turns into noise.
    const rootStyle = /style="([^"]*)"/.exec(head)?.[1] || '';
    return { inner: svg.slice(openEnd + 1, close), vb, rootStyle };
  }, [svg, fallbackViewBox]);

  if (parts && parts.vb) {
    return (
      <div className="absolute inset-0 overflow-auto bg-[#FFFCF8]">
        <svg
          viewBox={zoomedViewBox(parts.vb, zoom)}
          preserveAspectRatio="xMidYMid meet"
          className="w-full h-full select-none"
        >
          <g
            style={{ fill: parts.rootStyle.match(/fill\s*:\s*([^;"]+)/)?.[1] ?? '#FFFCF8' }}
            dangerouslySetInnerHTML={{ __html: parts.inner }}
          />
        </svg>
      </div>
    );
  }
  if (image) {
    return (
      <div className="absolute inset-0 overflow-auto bg-[#FFFCF8] flex items-center justify-center">
        <img
          src={image}
          alt="嘉立创EDA 原理图官方导出"
          className="origin-center object-contain"
          style={{ transform: `scale(${zoom})`, maxWidth: '100%', maxHeight: '100%' }}
        />
      </div>
    );
  }
  return null;
};

/** Real PCB canvas snapshot taken by the editor after fitting the whole board. */
// The editor snapshot is captured after zoomToAllPrimitives(), which leaves a
// wide black margin around the board. Cropping to the first non-background row
// and column makes the board fill the panel instead of floating in a black box.
const useCroppedSnapshot = (src?: string | null) => {
  const [out, setOut] = useState<string | null>(src ?? null);

  useEffect(() => {
    if (!src || !src.startsWith('data:image')) {
      setOut(src ?? null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      try {
        const w0 = img.naturalWidth;
        const h0 = img.naturalHeight;
        if (!w0 || !h0) {
          setOut(src);
          return;
        }
        const c = document.createElement('canvas');
        c.width = w0;
        c.height = h0;
        const ctx = c.getContext('2d');
        if (!ctx) {
          setOut(src);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, w0, h0);
        // Editor canvas background is near-black; the board, silkscreen and
        // traces are all markedly brighter.
        const dark = (x: number, y: number) => {
          const i = (y * w0 + x) * 4;
          return data[i] < 32 && data[i + 1] < 32 && data[i + 2] < 32;
        };
        const rowHasContent = (y: number) => {
          for (let x = 0; x < w0; x += 2) if (!dark(x, y)) return true;
          return false;
        };
        const colHasContent = (x: number) => {
          for (let y = 0; y < h0; y += 2) if (!dark(x, y)) return true;
          return false;
        };
        let top = 0;
        let bottom = h0 - 1;
        let left = 0;
        let right = w0 - 1;
        while (top < bottom && !rowHasContent(top)) top += 1;
        while (bottom > top && !rowHasContent(bottom)) bottom -= 1;
        while (left < right && !colHasContent(left)) left += 1;
        while (right > left && !colHasContent(right)) right -= 1;
        const cw = right - left + 1;
        const ch = bottom - top + 1;
        if (cw < 32 || ch < 32 || (cw > w0 * 0.985 && ch > h0 * 0.985)) {
          setOut(src);
          return;
        }
        const pad = Math.round(Math.max(cw, ch) * 0.005);
        const out2 = document.createElement('canvas');
        out2.width = cw + pad * 2;
        out2.height = ch + pad * 2;
        const ctx2 = out2.getContext('2d');
        if (!ctx2) {
          setOut(src);
          return;
        }
        ctx2.fillStyle = '#0B111E';
        ctx2.fillRect(0, 0, out2.width, out2.height);
        ctx2.drawImage(img, left, top, cw, ch, pad, pad, cw, ch);
        setOut(out2.toDataURL('image/png'));
      } catch (e) {
        setOut(src);
      }
    };
    img.onerror = () => setOut(src);
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  return out;
};

const RestoredPcb: React.FC<{ image?: string | null; zoom: number }> = ({ image, zoom }) => {
  const cropped = useCroppedSnapshot(image);
  if (!image) return null;
  return (
    <div className="absolute inset-0 overflow-auto bg-[#0B111E] flex items-center justify-center">
      <img
        src={cropped ?? image}
        alt="嘉立创EDA PCB 画布快照"
        className="origin-center object-contain"
        style={{ transform: `scale(${zoom})`, maxWidth: '100%', maxHeight: '100%' }}
      />
    </div>
  );
};

export const SchematicPcbCanvas: React.FC<SchematicPcbCanvasProps> = ({
  project,
  findings,
  selectedDesignator,
  selectedNet,
  onSelectDesignator,
  onSelectNet,
  onLiveEdit,
  liveEditBusy = false,
  onSyncToEda,
  syncBusy = false,
  bridgeConnected = false,
  transactions, writeStatus, onRecheck,
  autoSyncEnabled = false,
  schematicOnly = false,
  onToggleAutoSync,
  isSyncedToEda = false,
}) => {
  const [viewMode, setViewMode] = useState<'split' | 'schematic' | 'pcb'>('split');
  const [showTopZone, setShowTopZone] = useState(true);
  const [showKeepouts, setShowKeepouts] = useState(true);
  const [zoom, setZoom] = useState(1);

  const capture = project.capture;
  const hasSchReal = Boolean(capture?.schSvg || capture?.schImage);
  const hasPcbReal = Boolean(capture?.pcbImage);
  const hasReal = hasSchReal || hasPcbReal;
  // Default to the real editor output: a review tool that shows a hand-drawn
  // approximation as its main view is useless for "does my board look right".
  const [renderMode, setRenderMode] = useState<'real' | 'analysis'>(hasReal ? 'real' : 'analysis');
  const showRealSch = renderMode === 'real' && hasSchReal;
  const showRealPcb = renderMode === 'real' && hasPcbReal;

  // A new capture brings real artifacts with it; follow them automatically
  // unless the user explicitly chose the analysis view.
  const modePickedByUser = React.useRef(false);
  React.useEffect(() => {
    if (hasReal && !modePickedByUser.current) setRenderMode('real');
  }, [hasReal, capture?.schSvg, capture?.pcbImage]);

  const errorDesignators = new Set<string>();
  const warnDesignators = new Set<string>();
  for (const f of findings) {
    for (const d of f.affectedDesignators) {
      if (f.severity === 'error') errorDesignators.add(d);
      else if (f.severity === 'warning') warnDesignators.add(d);
    }
  }

  // Clearance/DFM findings are PCB geometry; painting the schematic red for
  // them made the whole sheet look broken. Split the highlight by view.
  const errorNetsSch = new Set<string>();
  const errorNetsPcb = new Set<string>();
  for (const f of findings) {
    if (f.severity !== 'error') continue;
    const view = f.location?.view ?? 'both';
    for (const n of f.affectedNets) {
      if (view !== 'pcb') errorNetsSch.add(n);
      if (view !== 'schematic') errorNetsPcb.add(n);
    }
  }
  const errorNets = errorNetsSch; // schematic wiring/pins
  const pcbErrorNets = errorNetsPcb;

  const boardW = safeNum(project.board?.widthMm, 60, 10);
  const boardH = safeNum(project.board?.heightMm, 45, 10);
  const minTraceMm = safeNum(project.board?.minTraceMm, 0.127, 0.05);
  const minDrillMm = safeNum(project.board?.minDrillMm, 0.3, 0.1);
  const minSpaceMm = safeNum(project.board?.minSpaceMm, 0.127, 0.05);
  const ruleProfile = project.capture?.rules;
  const zoneCount = project.pcb?.zones?.length ?? 0;

  const schematic = project.schematic ?? { components: [], wires: [] };
  const pcb = project.pcb ?? { footprints: [], tracks: [], vias: [], zones: [], silkTexts: [] };

  const isAiDrawn = project.sourceFormat === 'ai-generated';
  const boardOutline = project.board?.outline && project.board.outline.length >= 3 ? project.board.outline : null;

  /* ---------------- Schematic geometry ---------------- */
  const schBounds = useMemo(() => {
    const b = emptyBounds();
    for (const c of schematic.components) {
      const x = safeNum(c.x, NaN);
      const y = safeNum(c.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (isAiDrawn) {
        const m = getSchematicSymbolMetrics(c);
        grow(b, x - 26, y - 20);
        grow(b, x + m.width + 26, y + m.height + 24);
      } else {
        const { w, h } = symbolSize((c.pins ?? []).length);
        grow(b, x, y);
        grow(b, x + w, y + h);
      }
    }
    for (const w of schematic.wires) {
      for (const p of w.points ?? []) grow(b, safeNum(p?.x, NaN), safeNum(p?.y, NaN));
    }
    return isValidBounds(b) ? b : null;
  }, [schematic, isAiDrawn]);

  /** 10-mil schematic units: keep text/stroke readable regardless of sheet size. */
  const schTextScale = useMemo(() => {
    if (!schBounds) return 1;
    const span = Math.max(schBounds.maxX - schBounds.minX, schBounds.maxY - schBounds.minY);
    return Math.min(3.2, Math.max(1, span / 760));
  }, [schBounds]);

  /* ---------------- PCB geometry ---------------- */
  const pcbContent = useMemo(() => {
    const b = emptyBounds();
    let outside = 0;
    for (const fp of pcb.footprints) {
      const x = safeNum(fp.x, NaN);
      const y = safeNum(fp.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const w = safeNum(fp.width, 2, 0.2);
      const h = safeNum(fp.height, 2, 0.2);
      grow(b, x - w / 2, y - h / 2);
      grow(b, x + w / 2, y + h / 2);
      if (boardOutline) {
        if (!isPointInPolygon({ x, y }, boardOutline)) outside += 1;
      } else if (x - w / 2 < -0.1 || y - h / 2 < -0.1 || x + w / 2 > boardW + 0.1 || y + h / 2 > boardH + 0.1) {
        outside += 1;
      }
    }
    for (const t of pcb.tracks) {
      for (const p of t.points ?? []) grow(b, safeNum(p?.x, NaN), safeNum(p?.y, NaN));
    }
    for (const v of pcb.vias) grow(b, safeNum(v.x, NaN), safeNum(v.y, NaN));
    for (const z of pcb.zones) {
      const x = safeNum(z.x, NaN);
      const y = safeNum(z.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      grow(b, x, y);
      grow(b, x + safeNum(z.width, 0, 0), y + safeNum(z.height, 0, 0));
    }
    if (boardOutline) {
      for (const p of boardOutline) grow(b, p.x, p.y);
    }
    return { bounds: b, outside };
  }, [pcb, boardW, boardH, boardOutline]);

  const pcbBounds = useMemo(() => {
    const b = { minX: 0, minY: 0, maxX: boardW, maxY: boardH };
    if (!isValidBounds(pcbContent.bounds)) return b;
    const c = pcbContent.bounds;
    return {
      minX: Math.min(b.minX, c.minX),
      minY: Math.min(b.minY, c.minY),
      maxX: Math.max(b.maxX, c.maxX),
      maxY: Math.max(b.maxY, c.maxY),
    };
  }, [pcbContent, boardW, boardH]);

  /** mm-space typography: 1 unit = 1 mm inside the PCB viewBox. */
  const pcbFont = Math.min(2.4, Math.max(1.1, boardW / 62));

  const schEmpty = schematic.components.length === 0 && schematic.wires.length === 0;
  const pcbEmpty = pcb.footprints.length === 0 && pcb.tracks.length === 0 && pcb.vias.length === 0;

  return (
    <div className="flex flex-col h-full bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Canvas Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`min-h-[38px] sm:min-h-[30px] px-2.5 sm:px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'split'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              双视图
            </button>
            <button
              type="button"
              onClick={() => setViewMode('schematic')}
              className={`min-h-[38px] sm:min-h-[30px] px-2.5 sm:px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'schematic'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              原理图
            </button>
            <button
              type="button"
              onClick={() => setViewMode('pcb')}
              className={`min-h-[38px] sm:min-h-[30px] px-2.5 sm:px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'pcb'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              PCB 布局
            </button>
          </div>

          <div className="hidden xl:flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>{boardW} × {boardH} mm</span>
            <span aria-hidden="true">·</span>
            <span>{project.board?.layers ?? 2} 层板</span>
            <span aria-hidden="true">·</span>
            <span>{schematic.components.length} 器件</span>
            <span aria-hidden="true">·</span>
            <span>{pcb.tracks.length} 走线段</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {hasReal && (
            <div className="flex items-center p-0.5 bg-amber-100/70 border border-amber-200 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  modePickedByUser.current = true;
                  setRenderMode('real');
                }}
                className={`min-h-[38px] sm:min-h-[30px] px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  renderMode === 'real' ? 'bg-white text-amber-800 shadow-xs' : 'text-amber-700/70 hover:text-amber-900'
                }`}
                title="直接显示嘉立创EDA导出的原理图 SVG 与 PCB 画布快照"
              >
                还原视图
              </button>
              <button
                type="button"
                onClick={() => {
                  modePickedByUser.current = true;
                  setRenderMode('analysis');
                }}
                className={`min-h-[38px] sm:min-h-[30px] px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  renderMode === 'analysis' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
                title="按采集到的图元重绘，可点选器件/网络，叠加审查高亮"
              >
                分析视图
              </button>
            </div>
          )}
          {onLiveEdit && !isAiDrawn && (
            <div className="flex items-center gap-1 p-0.5 bg-emerald-50 border border-emerald-200 rounded-lg">
              <button
                type="button"
                disabled={liveEditBusy}
                onClick={() => onLiveEdit([{ kind: 'createPour', net: 'GND', layer: 1, insetMm: 0.3, priority: 5 }, { kind: 'createPour', net: 'GND', layer: 2, insetMm: 0.3, priority: 5 }])}
                className="min-h-[38px] sm:min-h-[30px] px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 text-emerald-800 hover:bg-white disabled:opacity-50 transition-colors"
                title="在嘉立创EDA里为顶层与底层各补一块 GND 铺铜（真实写入，会改动你的工程）"
              >
                {liveEditBusy ? '写入中…' : '补 GND 铺铜'}
              </button>
              <button
                type="button"
                disabled={liveEditBusy}
                onClick={() => {
                  if (!window.confirm('将删除嘉立创EDA 工程中所有铺铜边框（含顶层/底层 GND），此操作会直接改动你的设计。继续？')) return;
                  onLiveEdit([{ kind: 'deletePours' }]);
                }}
                className="min-h-[38px] sm:min-h-[30px] px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 text-rose-700 hover:bg-white disabled:opacity-50 transition-colors"
                title="删除嘉立创EDA 工程中所有铺铜（真实写入，会改动你的工程）"
              >
                删除铺铜
              </button>
            </div>
          )}
          <div className="flex items-center border border-slate-200 rounded-md bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
              aria-label="缩小画布"
              className="min-h-[38px] min-w-[38px] sm:min-h-[30px] sm:min-w-[30px] flex items-center justify-center text-slate-600 hover:bg-slate-50"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-[11px] font-mono tabular-nums text-slate-700">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
              aria-label="放大画布"
              className="min-h-[38px] min-w-[38px] sm:min-h-[30px] sm:min-w-[30px] flex items-center justify-center text-slate-600 hover:bg-slate-50"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            {zoom !== 1 && (
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label="重置缩放"
                title="适配窗口"
                className="min-h-[38px] min-w-[34px] sm:min-h-[30px] sm:min-w-[28px] border-l border-slate-200 flex items-center justify-center text-slate-500 hover:bg-slate-50"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowTopZone((v) => !v)}
            className={`min-h-[38px] sm:min-h-[30px] inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showTopZone
                ? 'bg-blue-50 border-blue-200 text-blue-700'
                : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>铺铜</span>
          </button>
          <button
            type="button"
            onClick={() => setShowKeepouts((v) => !v)}
            className={`min-h-[38px] sm:min-h-[30px] inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showKeepouts
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>净空</span>
          </button>
          {(selectedDesignator || selectedNet) && (
            <button
              type="button"
              onClick={() => {
                onSelectDesignator(null);
                onSelectNet(null);
              }}
              className="min-h-[38px] sm:min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>清除</span>
            </button>
          )}
        </div>
      </div>

      {/* AI Real-Time EasyEDA Pro Sync Bar */}
      {isAiDrawn && onSyncToEda && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b text-xs ${
            syncBusy
              ? 'border-blue-200 bg-blue-50/90'
              : isSyncedToEda
              ? 'border-emerald-200 bg-emerald-50/80'
              : 'border-amber-200 bg-amber-50/90'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold text-[11px] shrink-0 ${
                syncBusy
                  ? 'bg-blue-200/80 text-blue-950'
                  : isSyncedToEda
                  ? 'bg-emerald-200/80 text-emerald-950'
                  : 'bg-amber-200/80 text-amber-950'
              }`}
            >
              {syncBusy ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>实时同步中</span>
                </>
              ) : isSyncedToEda ? (
                '已与嘉立创EDA同步'
              ) : (
                'AI 协同设计'
              )}
            </span>
            <span className="text-slate-700 break-words" role="status">
              {syncBusy
                ? '正在提交到客户端…'
                : bridgeConnected && writeStatus ? writeStatus
                : isSyncedToEda
                ? '上次提交已复读。修改后请重新核对。'
                : bridgeConnected
                ? autoSyncEnabled
                  ? '生成整板后提示确认，每次提交均新建板卡。'
                  : '工作台预览，写入前需要确认。'
                : '未连接客户端，仅显示工作台草稿。'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {bridgeConnected && writeStatus && onRecheck && (
              <button type="button" disabled={syncBusy || writeStatus.includes('正在检测')} onClick={onRecheck}
                className="text-xs font-medium text-blue-700 disabled:opacity-50">重新检测</button>
            )}
            {!schematicOnly && transactions?.newBoard && onToggleAutoSync && (
              <button
                type="button"
                onClick={onToggleAutoSync}
                className={`px-2.5 py-1.5 rounded-md border font-medium text-[11px] transition-colors ${
                  autoSyncEnabled
                    ? 'border-emerald-300 bg-emerald-100/80 text-emerald-900 hover:bg-emerald-200/70'
                    : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                }`}
                title="生成后询问是否提交，不会自动写入"
              >
                提交提醒 · {autoSyncEnabled ? '开' : '关'}
              </button>
            )}
            <button
              type="button"
              disabled={schematicOnly || !bridgeConnected || syncBusy || !transactions?.newBoard}
              onClick={() => onSyncToEda('new_board')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs shadow-xs disabled:opacity-50 transition-colors"
              title="立即把当前原理图与 PCB 同步写入嘉立创 EDA"
            >
              {syncBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
              <span>{syncBusy ? '同步中...' : '新建板卡'}</span>
            </button>
            <button
              type="button"
              disabled={!bridgeConnected || syncBusy || !transactions?.schematic}
              onClick={() => onSyncToEda('current_sch')}
              className="px-2 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium text-[11px] disabled:opacity-50"
            >
              仅原理图
            </button>
            <button
              type="button"
              disabled={schematicOnly || !bridgeConnected || syncBusy || !transactions?.pcb}
              onClick={() => onSyncToEda('current_pcb')}
              className="px-2 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium text-[11px] disabled:opacity-50"
            >
              仅 PCB
            </button>
          </div>
        </div>
      )}

      {/* Synchronized Viewports */}
      <div
        className={`flex-1 min-h-0 grid ${
          viewMode === 'split'
            ? 'grid-cols-2 divide-x divide-slate-200'
            : 'grid-cols-1'
        }`}
      >
        {/* SCHEMATIC VIEWPORT */}
        {viewMode !== 'pcb' && (
          <div className="flex flex-col min-h-[290px] min-w-0">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-200 bg-white text-xs">
              <span className="font-medium text-slate-800 truncate">
                原理图{capture?.schPageName ? ` · ${capture.schPageName}` : ''}
                {showRealSch ? <span className="ml-1.5 text-[10px] font-normal text-amber-700">官方导出</span> : null}
              </span>
              <span className="text-slate-500 font-mono tabular-nums shrink-0">
                {showRealSch
                  ? '与 EDA 画布一致'
                  : selectedDesignator
                  ? `已选: ${selectedDesignator}`
                  : selectedNet
                  ? `网络: ${selectedNet}`
                  : '点击交叉定位'}
              </span>
            </div>
            <div className="relative flex-1 min-h-0 sch-grid-bg overflow-hidden">
              {showRealSch ? (
                <RestoredSchematic
                  svg={capture?.schSvg}
                  image={capture?.schImage}
                  fallbackViewBox={capture?.schViewBox}
                  zoom={zoom}
                />
              ) : schBounds ? (
                <svg
                  viewBox={viewBoxOf(schBounds, 0.06, zoom)}
                  preserveAspectRatio="xMidYMid meet"
                  className="w-full h-full select-none"
                  onClick={() => {
                    onSelectDesignator(null);
                    onSelectNet(null);
                  }}
                >
                  {/* Schematic Wires */}
                  {schematic.wires.map((w, wIdx) => {
                    const safePts = (w.points ?? [])
                      .map((p) => ({ x: safeNum(p?.x, NaN), y: safeNum(p?.y, NaN) }))
                      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
                    if (safePts.length < 2) return null;
                    const pts = safePts.map((p) => `${p.x},${p.y}`).join(' ');
                    const isSelected = selectedNet === w.net;
                    const hasErr = errorNets.has(w.net);
                    return (
                      <g
                        key={`${w.id}-${wIdx}`}
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectNet(w.net);
                        }}
                      >
                        <polyline
                          points={pts}
                          fill="none"
                          stroke={isSelected ? '#2563EB' : hasErr ? '#DC2626' : '#059669'}
                          strokeWidth={(isSelected ? 2.2 : 1.2) * Math.max(1, schTextScale * 0.7)}
                          strokeDasharray={hasErr ? `${5 * schTextScale} ${3 * schTextScale}` : undefined}
                        />
                        {/* 371 wire segments would drown the sheet in labels —
                            only name the net when it is selected or in error. */}
                        {(isSelected || hasErr) && (
                          <text
                            x={(safePts[0].x + safePts[1].x) / 2}
                            y={(safePts[0].y + safePts[1].y) / 2 - 3 * schTextScale}
                            fontSize={Math.max(4, 6 * schTextScale)}
                            fontFamily="JetBrains Mono, monospace"
                            fill={hasErr ? '#DC2626' : '#1D4ED8'}
                            textAnchor="middle"
                          >
                            {w.net}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Schematic Components */}
                  {schematic.components.map((comp, compIdx) => {
                    const pins = comp.pins ?? [];
                    const pinCount = pins.length;
                    const isSel = selectedDesignator === comp.designator;
                    const isErr = errorDesignators.has(comp.designator);
                    const isWarn = warnDesignators.has(comp.designator);
                    const strokeColor = isSel
                      ? '#2563EB'
                      : isErr
                      ? '#DC2626'
                      : isWarn
                      ? '#D97706'
                      : '#1E293B';

                    if (isAiDrawn) {
                      const m = getSchematicSymbolMetrics(comp);
                      const anchors = getSchematicPinAnchors(comp);
                      const desUp = comp.designator.toUpperCase();
                      const txt = `${comp.name} ${comp.value}`.toLowerCase();
                      const isLed = /^LED|^LD|^DS/.test(desUp) || (/^D\d/.test(desUp) && /led|发光|红|绿|蓝/.test(txt));
                      const isDiode = !isLed && /^D\d/.test(desUp);
                      const isRes = /^R\d/.test(desUp);
                      const isCap = /^C\d/.test(desUp);
                      const isInd = /^L\d|^ANT|^COIL/.test(desUp);
                      const midY = m.height / 2;

                      return (
                        <g
                          key={`${comp.id}-${compIdx}`}
                          className="cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectDesignator(comp.designator);
                          }}
                        >
                          {/* Pin stubs + Net tags */}
                          {anchors.map((a, aIdx) => {
                            const pinNetSel = a.pin.net && selectedNet === a.pin.net;
                            const pinNetErr = a.pin.net && errorNets.has(a.pin.net);
                            const stubStroke = pinNetSel ? '#2563EB' : pinNetErr ? '#DC2626' : '#059669';
                            return (
                              <g
                                key={`${comp.id}-a-${aIdx}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (a.pin.net) onSelectNet(a.pin.net);
                                  onSelectDesignator(comp.designator);
                                }}
                              >
                                <line
                                  x1={a.tipX}
                                  y1={a.tipY}
                                  x2={a.bodyX}
                                  y2={a.bodyY}
                                  stroke={stubStroke}
                                  strokeWidth={1.6}
                                />
                                <circle cx={a.tipX} cy={a.tipY} r={2.2} fill={stubStroke} />
                                {a.pin.net && (
                                  <text
                                    x={a.side === 'left' ? a.tipX - 3 : a.tipX + 3}
                                    y={a.tipY - 4}
                                    fontSize={8.5}
                                    fontFamily="JetBrains Mono, monospace"
                                    fontWeight="600"
                                    fill={pinNetErr ? '#DC2626' : '#047857'}
                                    textAnchor={a.side === 'left' ? 'end' : 'start'}
                                  >
                                    {a.pin.net}
                                  </text>
                                )}
                                {!m.isTwoPin && (
                                  <text
                                    x={a.side === 'left' ? a.bodyX + 4 : a.bodyX - 4}
                                    y={a.bodyY + 3}
                                    fontSize={8.5}
                                    fontFamily="JetBrains Mono, monospace"
                                    fill="#334155"
                                    textAnchor={a.side === 'left' ? 'start' : 'end'}
                                  >
                                    {a.pin.name || a.pin.number}
                                  </text>
                                )}
                              </g>
                            );
                          })}

                          {/* Real Electronic Symbol Body */}
                          <g transform={`translate(${comp.x}, ${comp.y})`}>
                            {m.isTwoPin && isRes ? (
                              <>
                                <line x1={0} y1={midY} x2={14} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                                <rect
                                  x={14}
                                  y={midY - 8}
                                  width={m.width - 28}
                                  height={16}
                                  rx={2}
                                  fill={isSel ? '#DBEAFE' : '#FFFBEB'}
                                  stroke={strokeColor}
                                  strokeWidth={1.6}
                                />
                                <line x1={m.width - 14} y1={midY} x2={m.width} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                              </>
                            ) : m.isTwoPin && isCap ? (
                              <>
                                <line x1={0} y1={midY} x2={m.width / 2 - 5} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                                <line x1={m.width / 2 - 5} y1={midY - 12} x2={m.width / 2 - 5} y2={midY + 12} stroke={strokeColor} strokeWidth={2.4} />
                                <line x1={m.width / 2 + 5} y1={midY - 12} x2={m.width / 2 + 5} y2={midY + 12} stroke={strokeColor} strokeWidth={2.4} />
                                <line x1={m.width / 2 + 5} y1={midY} x2={m.width} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                              </>
                            ) : m.isTwoPin && (isLed || isDiode) ? (
                              <>
                                <line x1={0} y1={midY} x2={22} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                                <polygon
                                  points={`22,${midY - 10} 22,${midY + 10} 46,${midY}`}
                                  fill={isLed ? '#FEE2E2' : '#F1F5F9'}
                                  stroke={isLed ? '#DC2626' : strokeColor}
                                  strokeWidth={1.6}
                                />
                                <line x1={46} y1={midY - 10} x2={46} y2={midY + 10} stroke={isLed ? '#DC2626' : strokeColor} strokeWidth={2.2} />
                                <line x1={46} y1={midY} x2={m.width} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                                {isLed && (
                                  <>
                                    <line x1={38} y1={midY - 11} x2={47} y2={midY - 20} stroke="#EF4444" strokeWidth={1.3} />
                                    <polygon points={`47,${midY - 20} 42,${midY - 19} 46,${midY - 15}`} fill="#EF4444" />
                                    <line x1={46} y1={midY - 7} x2={55} y2={midY - 16} stroke="#EF4444" strokeWidth={1.3} />
                                    <polygon points={`55,${midY - 16} 50,${midY - 15} 54,${midY - 11}`} fill="#EF4444" />
                                  </>
                                )}
                              </>
                            ) : m.isTwoPin && isInd ? (
                              <>
                                <line x1={0} y1={midY} x2={12} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                                <path
                                  d={`M 12 ${midY} Q 18 ${midY - 14} 24 ${midY} Q 30 ${midY - 14} 36 ${midY} Q 42 ${midY - 14} 48 ${midY} Q 54 ${midY - 14} 60 ${midY}`}
                                  fill="none"
                                  stroke={strokeColor}
                                  strokeWidth={1.7}
                                />
                                <line x1={60} y1={midY} x2={m.width} y2={midY} stroke={strokeColor} strokeWidth={1.6} />
                              </>
                            ) : (
                              <>
                                <rect
                                  x={0}
                                  y={0}
                                  width={m.width}
                                  height={m.height}
                                  rx={4}
                                  fill={isSel ? '#EFF6FF' : '#FFFBEB'}
                                  stroke={strokeColor}
                                  strokeWidth={isSel ? 2.2 : 1.6}
                                />
                                <text
                                  x={m.width / 2}
                                  y={m.height / 2 + 3}
                                  fontSize={9.5}
                                  fontWeight="600"
                                  fontFamily="Plus Jakarta Sans, sans-serif"
                                  fill="#0F172A"
                                  textAnchor="middle"
                                >
                                  {comp.value.length > 14 ? `${comp.value.slice(0, 13)}…` : comp.value}
                                </text>
                              </>
                            )}

                            {/* Designator + Value Header */}
                            <text
                              x={m.width / 2}
                              y={-6}
                              fontSize={10.5}
                              fontWeight="700"
                              fontFamily="JetBrains Mono, monospace"
                              fill={isErr ? '#DC2626' : '#0F172A'}
                              textAnchor="middle"
                            >
                              {comp.designator}
                            </text>
                            <text
                              x={m.width / 2}
                              y={m.height + 12}
                              fontSize={8.5}
                              fontFamily="JetBrains Mono, monospace"
                              fill="#475569"
                              textAnchor="middle"
                            >
                              {comp.value}{comp.footprint ? ` (${comp.footprint})` : ''}
                            </text>
                          </g>
                        </g>
                      );
                    }

                    // Symbol geometry follows the real 10-mil pin pitch for live-captured sheets.
                    const { w: cw, h: ch } = symbolSize(pinCount);
                    const detail = zoom >= 1.35 || viewMode === 'schematic';
                    const cx = safeNum(comp.x, 80 + (compIdx % 4) * 160);
                    const cy = safeNum(comp.y, 70 + Math.floor(compIdx / 4) * 140);
                    const labelSize = Math.min(9, Math.max(4, cw * 0.2));
                    const pinSize = Math.max(2.6, Math.min(5, ch / 5));

                    return (
                      <g
                        key={`${comp.id}-${compIdx}`}
                        transform={`translate(${cx}, ${cy})`}
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectDesignator(comp.designator);
                        }}
                      >
                        <rect
                          x={0}
                          y={0}
                          width={cw}
                          height={ch}
                          rx={1}
                          fill={isSel ? '#EFF6FF' : '#FFFFFF'}
                          stroke={strokeColor}
                          strokeWidth={isSel ? 2 : 1.2}
                        />
                        <text
                          x={0}
                          y={-labelSize * 0.5}
                          fontSize={labelSize}
                          fontWeight="600"
                          fontFamily="JetBrains Mono, monospace"
                          fill={isErr ? '#DC2626' : '#0F172A'}
                        >
                          {detail ? `${comp.designator} · ${comp.value}` : comp.designator}
                        </text>

                        {detail && (
                          <text
                            x={cw / 2}
                            y={ch / 2 + labelSize * 0.35}
                            fontSize={pinSize}
                            fontFamily="Plus Jakarta Sans, sans-serif"
                            fill="#334155"
                            textAnchor="middle"
                          >
                            {comp.name.length > 16 ? `${comp.name.slice(0, 15)}…` : comp.name}
                          </text>
                        )}

                        {/* Pins — hidden when the sheet is scaled down so the
                            layout stays readable instead of turning into noise. */}
                        {detail &&
                          pins.map((pin, idx) => {
                            const isRight = idx % 2 === 1 && pinCount > 2;
                            const row = pinCount > 2 ? Math.floor(idx / 2) : 0;
                            const py = pinCount > 2 ? 6 + row * 10 : ch / 2;
                            const px = isRight ? cw : 0;
                            const pinNetSelected = pin.net && selectedNet === pin.net;
                            const pinNetErr = pin.net && errorNets.has(pin.net);

                            return (
                              <g
                                key={`${comp.id}-${pin.number}-${idx}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (pin.net) onSelectNet(pin.net);
                                  onSelectDesignator(comp.designator);
                                }}
                              >
                                {pinCount > 2 && (
                                  <>
                                    <line
                                      x1={isRight ? px : px - 4}
                                      y1={py}
                                      x2={isRight ? px + 4 : px}
                                      y2={py}
                                      stroke={pinNetSelected ? '#2563EB' : pinNetErr ? '#DC2626' : '#94A3B8'}
                                      strokeWidth={0.7}
                                    />
                                    <text
                                      x={isRight ? px - 1.5 : px + 1.5}
                                      y={py + pinSize * 0.25}
                                      fontSize={pinSize}
                                      fontFamily="JetBrains Mono, monospace"
                                      fill="#475569"
                                      textAnchor={isRight ? 'end' : 'start'}
                                    >
                                      {pin.number}
                                    </text>
                                  </>
                                )}
                              </g>
                            );
                          })}
                      </g>
                    );
                  })}
                </svg>
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
                  <Info className="w-5 h-5 text-slate-400" />
                  <p className="text-xs font-medium text-slate-700">未捕获到原理图图形</p>
                  <p className="text-[11px] text-slate-500 leading-relaxed max-w-sm">
                    采集结果中原理图器件与走线均为 0。请确认已打开工程、原理图图页可读，然后重新点击「同步客户端工程」。
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* PCB LAYOUT VIEWPORT */}
        {viewMode !== 'schematic' && (
          <div className="flex flex-col min-h-[290px] min-w-0">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-200 bg-white text-xs">
              <span className="font-medium text-slate-800 truncate">
                PCB{capture?.pcbDocumentName ? ` · ${capture.pcbDocumentName}` : ''}
                {showRealPcb ? <span className="ml-1.5 text-[10px] font-normal text-amber-700">官方画布快照</span> : null}
                {zoneCount > 0 ? (
                  <span className="ml-1.5 text-[10px] font-normal text-emerald-700">铺铜 {zoneCount}</span>
                ) : null}
              </span>
              <span className="text-slate-500 font-mono tabular-nums shrink-0" title="取自嘉立创EDA 当前 DRC 规则配置">
                {project.capture && ruleProfile?.normalizedUnit !== 'mm' ? '规则单位待核实，请重新采集' : ruleProfile?.configName
                  ? `${ruleProfile.configName.replace(/\s*\(.*\)$/, '')} · 线宽≥${roundMm(ruleProfile.minTrackWidthMm ?? minTraceMm)}mm · 间距≥${roundMm(ruleProfile.minClearanceMm ?? minSpaceMm)}mm`
                  : `${minTraceMm}mm · 孔 ${minDrillMm}mm`}
              </span>
            </div>
            <div className="relative flex-1 min-h-0 cad-grid-bg overflow-hidden flex flex-col">
              <div className="relative flex-1 min-h-0">
                {showRealPcb ? (
                  <RestoredPcb image={capture?.pcbImage} zoom={zoom} />
                ) : pcbEmpty ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
                    <Info className="w-5 h-5 text-slate-400" />
                    <p className="text-xs font-medium text-slate-200">未捕获到 PCB 图形</p>
                    <p className="text-[11px] text-slate-400 leading-relaxed max-w-sm">
                      采集结果中封装、走线与过孔均为 0。请在客户端打开 PCB 文档后重新同步。
                    </p>
                  </div>
                ) : (
                  <svg
                    viewBox={viewBoxOf(pcbBounds, 0.045, zoom)}
                    preserveAspectRatio="xMidYMid meet"
                    className="w-full h-full select-none"
                    onClick={() => {
                      onSelectDesignator(null);
                      onSelectNet(null);
                    }}
                  >
                    <defs>
                      <pattern id="keepout-hatch" width="1.6" height="1.6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                        <line x1="0" y1="0" x2="0" y2="1.6" stroke="#F59E0B" strokeWidth="0.4" strokeOpacity="0.65" />
                      </pattern>
                      <clipPath id="pcb-board-outline-clip">
                        {boardOutline ? (
                          <polygon points={boardOutline.map((p) => `${p.x},${p.y}`).join(' ')} />
                        ) : (
                          <rect x={0} y={0} width={boardW} height={boardH} rx={0.6} />
                        )}
                      </clipPath>
                    </defs>

                    {/* Board Outline (supports custom polygon shapes like heart / circle / rounded!) */}
                    {boardOutline ? (
                      <polygon
                        points={boardOutline.map((p) => `${p.x},${p.y}`).join(' ')}
                        fill="#0F172A"
                        stroke="#EAB308"
                        strokeWidth={Math.max(0.18, boardW / 240)}
                        strokeLinejoin="round"
                      />
                    ) : (
                      <rect
                        x={0}
                        y={0}
                        width={boardW}
                        height={boardH}
                        fill="#0F172A"
                        stroke="#EAB308"
                        strokeWidth={Math.max(0.12, boardW / 340)}
                        rx={0.6}
                      />
                    )}

                    {/* Copper Zones (clipped to board outline so rounded/heart edges never protrude) */}
                    {showTopZone && (
                      <g clipPath="url(#pcb-board-outline-clip)">
                        {pcb.zones.map((z, zIdx) => {
                          const zw = safeNum(z.width, Math.max(4, boardW - 3), 0.5);
                          const zh = safeNum(z.height, Math.max(4, boardH - 3), 0.5);
                          return (
                            <rect
                              key={`${z.id}-${zIdx}`}
                              x={safeNum(z.x, 1.5)}
                              y={safeNum(z.y, 1.5)}
                              width={zw}
                              height={zh}
                              fill={z.layer === 'TOP' ? 'rgba(220, 38, 38, 0.14)' : 'rgba(37, 99, 235, 0.14)'}
                              stroke={z.layer === 'TOP' ? 'rgba(248, 113, 113, 0.45)' : 'rgba(96, 165, 250, 0.45)'}
                              strokeWidth={0.08}
                              strokeDasharray="0.8 0.5"
                            />
                          );
                        })}
                      </g>
                    )}

                    {/* Copper Tracks */}
                    {pcb.tracks.map((trk, tIdx) => {
                      const safePts = (trk.points ?? [])
                        .map((p) => ({ x: safeNum(p?.x, NaN), y: safeNum(p?.y, NaN) }))
                        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
                      if (safePts.length < 2) return null;
                      const pts = safePts.map((p) => `${p.x},${p.y}`).join(' ');
                      const trkW = safeNum(trk.widthMm, 0.25, 0.05);
                      const isSel = selectedNet === trk.net;
                      const isDfmBad = trkW < minTraceMm;
                      const isErrNet = pcbErrorNets.has(trk.net);
                      return (
                        <g
                          key={`${trk.id}-${tIdx}`}
                          className="cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectNet(trk.net);
                          }}
                        >
                          <polyline
                            points={pts}
                            fill="none"
                            stroke={isSel ? '#38BDF8' : isDfmBad || isErrNet ? '#F43F5E' : trk.layer === 'TOP' ? '#EF4444' : '#3B82F6'}
                            strokeWidth={Math.max(0.08, trkW)}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeOpacity={isSel ? 1 : 0.9}
                          />
                        </g>
                      );
                    })}

                    {/* Vias */}
                    {pcb.vias.map((via, vIdx) => {
                      const vx = safeNum(via.x, boardW / 2);
                      const vy = safeNum(via.y, boardH / 2);
                      const drill = safeNum(via.drillMm, 0.3, 0.1);
                      const outer = safeNum(via.outerMm, 0.6, 0.2);
                      const isBad = drill < minDrillMm;
                      return (
                        <g key={`${via.id}-${vIdx}`} transform={`translate(${vx}, ${vy})`}>
                          <circle r={Math.max(0.2, outer / 2)} fill={isBad ? '#FB7185' : '#CBD5E1'} />
                          <circle r={Math.max(0.09, drill / 2)} fill="#0B111E" />
                        </g>
                      );
                    })}

                    {/* Standalone Bare SMD Custom Pads (e.g., NFC COB 5×2.2mm oval pads) */}
                    {(pcb.customPads ?? []).map((cp, cpIdx) => {
                      const cx = safeNum(cp.x, boardW / 2);
                      const cy = safeNum(cp.y, boardH / 2);
                      const pw = safeNum(cp.widthMm, 2.2, 0.4);
                      const ph = safeNum(cp.heightMm, 5.0, 0.4);
                      const isSel = selectedNet === cp.net;
                      const rx = cp.shape === 'RECT' ? 0.15 : Math.min(pw, ph) / 2;
                      return (
                        <g
                          key={`${cp.id}-${cpIdx}`}
                          transform={`translate(${cx}, ${cy}) rotate(${cp.rotation ?? 0})`}
                          className="cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (cp.net) onSelectNet(cp.net);
                          }}
                        >
                          <rect
                            x={-pw / 2}
                            y={-ph / 2}
                            width={pw}
                            height={ph}
                            rx={rx}
                            ry={rx}
                            fill={isSel ? '#38BDF8' : '#FBBF24'}
                            stroke="#FDE68A"
                            strokeWidth={0.14}
                          />
                          <text
                            x={0}
                            y={pcbFont * 0.35}
                            fontSize={Math.max(0.95, pcbFont * 0.72)}
                            fontWeight="700"
                            fontFamily="JetBrains Mono, monospace"
                            fill="#0F172A"
                            textAnchor="middle"
                          >
                            {cp.padNumber}
                          </text>
                        </g>
                      );
                    })}

                    {/* Official DRC markers — the editor reports a position for
                        every violation, so show exactly where it is. */}
                    {findings
                      .filter(
                        (f) =>
                          f.source === 'official' &&
                          f.location?.view === 'pcb' &&
                          Number.isFinite(f.location?.x) &&
                          Number.isFinite(f.location?.y)
                      )
                      .map((f) => (
                        <g
                          key={`drc-${f.id}`}
                          transform={`translate(${f.location?.x}, ${f.location?.y})`}
                          pointerEvents="none"
                        >
                          <circle
                            r={Math.max(0.9, boardW / 38)}
                            fill="none"
                            stroke="#F43F5E"
                            strokeWidth={Math.max(0.18, boardW / 460)}
                            strokeDasharray={`${Math.max(0.4, boardW / 200)} ${Math.max(0.25, boardW / 320)}`}
                          />
                          <circle r={Math.max(0.16, boardW / 420)} fill="#F43F5E" />
                        </g>
                      ))}

                    {/* Footprints & Keepout Zones */}
                    {pcb.footprints.map((fp, fpIdx) => {
                      const fx = safeNum(fp.x, 12 + (fpIdx % 5) * 10);
                      const fy = safeNum(fp.y, 12 + Math.floor(fpIdx / 5) * 10);
                      const fw = safeNum(fp.width, 4, 0.5);
                      const fh = safeNum(fp.height, 4, 0.5);
                      const isSel = selectedDesignator === fp.designator;
                      const isErr = errorDesignators.has(fp.designator);
                      const isWarn = warnDesignators.has(fp.designator);

                      return (
                        <g
                          key={`${fp.id}-${fpIdx}`}
                          transform={`translate(${fx}, ${fy})`}
                          className="cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectDesignator(fp.designator);
                          }}
                        >
                          {/* Keepout Zones */}
                          {showKeepouts &&
                            fp.keepoutZones?.map((ko, i) => {
                              const kw = safeNum(ko.width, 4, 0.5);
                              const kh = safeNum(ko.height, 4, 0.5);
                              const kx = safeNum(ko.relX, 0);
                              const ky = safeNum(ko.relY, 0);
                              return (
                                <rect
                                  key={i}
                                  x={kx - kw / 2}
                                  y={ky - kh / 2}
                                  width={kw}
                                  height={kh}
                                  fill="url(#keepout-hatch)"
                                  stroke="#F59E0B"
                                  strokeWidth={0.1}
                                  strokeDasharray="0.5 0.35"
                                />
                              );
                            })}

                          {/* Silkscreen Courtyard */}
                          <rect
                            x={-fw / 2}
                            y={-fh / 2}
                            width={fw}
                            height={fh}
                            fill={isSel ? 'rgba(56, 189, 248, 0.16)' : 'rgba(15, 23, 42, 0.72)'}
                            stroke={isSel ? '#38BDF8' : isErr ? '#F43F5E' : isWarn ? '#F59E0B' : '#94A3B8'}
                            strokeWidth={isSel ? 0.16 : 0.1}
                            rx={0.25}
                          />

                          {/* Pads */}
                          {(fp.pads ?? []).map((pad, idx) => {
                            const pw = safeNum(pad.width, 0.8, 0.2);
                            const ph = safeNum(pad.height, 0.8, 0.2);
                            const px = safeNum(pad.x, 0);
                            const py = safeNum(pad.y, 0);
                            return (
                              <rect
                                key={`${fp.id}-pad-${idx}`}
                                x={px - pw / 2}
                                y={py - ph / 2}
                                width={Math.max(0.15, pw)}
                                height={Math.max(0.15, ph)}
                                fill={pad.net && selectedNet === pad.net ? '#38BDF8' : '#FBBF24'}
                                rx={0.08}
                              />
                            );
                          })}

                          {/* Designator Label */}
                          <text
                            x={0}
                            y={-fh / 2 - pcbFont * 0.35}
                            fontSize={pcbFont}
                            fontWeight="600"
                            fontFamily="JetBrains Mono, monospace"
                            fill={isSel ? '#38BDF8' : isErr ? '#FDA4AF' : '#F8FAFC'}
                            textAnchor="middle"
                          >
                            {fp.designator}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                )}

                {!showRealPcb && !pcbEmpty && pcbContent.outside > 0 && (
                  <div className="absolute left-3 top-3 inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-amber-500/15 border border-amber-400/50 text-[11px] text-amber-200">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>
                      {pcbContent.outside > pcb.footprints.length * 0.5
                        ? '板框与封装坐标不一致，已按封装实际范围绘制（请核对板框图层）'
                        : `${pcbContent.outside} 个封装超出板框`}
                    </span>
                  </div>
                )}
              </div>

              {/* Compact PCB Legend */}
              <div className="flex flex-wrap items-center gap-4 px-3.5 py-2 bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-300 shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 bg-red-500 inline-block rounded-xs" /> Top 铜皮/走线
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 bg-amber-400 inline-block rounded-xs" /> SMD 焊盘
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 border border-amber-400 inline-block rounded-xs" /> 天线净空区
                </span>
                {findings.some((f) => f.location?.view === 'pcb' || f.location?.view === 'both') && (
                  <span className="inline-flex items-center gap-1 text-rose-300 ml-auto">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>存在 PCB 协同/DFM 问题</span>
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
