import React, { useState } from 'react';
import { Layers, Maximize2, Crosshair, AlertTriangle, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import type { AuditFinding, EdaProject } from '../types/eda';

interface SchematicPcbCanvasProps {
  project: EdaProject;
  findings: AuditFinding[];
  selectedDesignator: string | null;
  selectedNet: string | null;
  onSelectDesignator: (designator: string | null) => void;
  onSelectNet: (net: string | null) => void;
  compactMobile?: boolean;
}

const safeNum = (val: unknown, fallback: number, min?: number): number => {
  const n = typeof val === 'number' ? val : Number(val);
  const v = Number.isFinite(n) ? n : fallback;
  return min !== undefined ? Math.max(min, v) : v;
};

export const SchematicPcbCanvas: React.FC<SchematicPcbCanvasProps> = ({
  project,
  findings,
  selectedDesignator,
  selectedNet,
  onSelectDesignator,
  onSelectNet,
  compactMobile = false,
}) => {
  const [viewMode, setViewMode] = useState<'split' | 'schematic' | 'pcb'>('split');
  const [showTopZone, setShowTopZone] = useState(true);
  const [showKeepouts, setShowKeepouts] = useState(true);
  const [zoom, setZoom] = useState(1);

  const errorDesignators = new Set<string>();
  const warnDesignators = new Set<string>();
  for (const f of findings) {
    for (const d of f.affectedDesignators) {
      if (f.severity === 'error') errorDesignators.add(d);
      else if (f.severity === 'warning') warnDesignators.add(d);
    }
  }

  const errorNets = new Set<string>();
  for (const f of findings) {
    if (f.severity === 'error') {
      for (const n of f.affectedNets) errorNets.add(n);
    }
  }

  const boardW = safeNum(project.board?.widthMm, 60, 10);
  const boardH = safeNum(project.board?.heightMm, 45, 10);
  const minTraceMm = safeNum(project.board?.minTraceMm, 0.127, 0.05);
  const minDrillMm = safeNum(project.board?.minDrillMm, 0.3, 0.1);

  const pcbScale = 7.2; // px per mm inside SVG viewBox
  const pcbPad = 34;
  const pcbVbWidth = boardW * pcbScale + pcbPad * 2;
  const pcbVbHeight = boardH * pcbScale + pcbPad * 2;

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
              {compactMobile ? '双视图' : '原理图 + PCB 双视图'}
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
            <span>{project.schematic.components.length} 器件</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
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

      {/* Synchronized Viewports */}
      <div
        className={`flex-1 min-h-0 grid ${
          viewMode === 'split'
            ? compactMobile
              ? 'grid-cols-1 divide-y divide-slate-200'
              : 'grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200'
            : 'grid-cols-1'
        }`}
      >
        {/* SCHEMATIC VIEWPORT */}
        {viewMode !== 'pcb' && (
          <div className="flex flex-col min-h-[290px]">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-200 bg-white text-xs">
              <span className="font-medium text-slate-800 truncate">原理图互连视图</span>
              <span className="text-slate-500 font-mono tabular-nums shrink-0">
                {selectedDesignator ? `已选: ${selectedDesignator}` : selectedNet ? `网络: ${selectedNet}` : '点击交叉定位'}
              </span>
            </div>
            <div className="relative flex-1 sch-grid-bg overflow-auto touch-pan-x touch-pan-y">
              <svg
                viewBox="0 0 740 430"
                style={{ width: `${Math.round(zoom * 100)}%`, height: `${Math.round(zoom * 100)}%` }}
                className="min-w-full min-h-[280px] select-none"
                onClick={() => {
                  onSelectDesignator(null);
                  onSelectNet(null);
                }}
              >
                {/* Schematic Wires */}
                {project.schematic.wires.map((w, wIdx) => {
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
                        strokeWidth={isSelected ? 3 : 2}
                        strokeDasharray={hasErr ? '5 3' : undefined}
                      />
                      <text
                        x={(safePts[0].x + safePts[1].x) / 2}
                        y={(safePts[0].y + safePts[1].y) / 2 - 5}
                        fontSize="9.5"
                        fontFamily="JetBrains Mono, monospace"
                        fill={hasErr ? '#DC2626' : '#0F172A'}
                        textAnchor="middle"
                      >
                        {w.net}
                      </text>
                    </g>
                  );
                })}

                {/* Schematic Components */}
                {project.schematic.components.map((comp, compIdx) => {
                  const cx = safeNum(comp.x, 80 + (compIdx % 4) * 160);
                  const cy = safeNum(comp.y, 70 + Math.floor(compIdx / 4) * 140);
                  const cw = safeNum(comp.width, 120, 24);
                  const ch = safeNum(comp.height, Math.max(50, 48 + Math.ceil((comp.pins?.length ?? 0) / 2) * 22), 24);
                  const isSel = selectedDesignator === comp.designator;
                  const isErr = errorDesignators.has(comp.designator);
                  const isWarn = warnDesignators.has(comp.designator);
                  const strokeColor = isSel
                    ? '#2563EB'
                    : isErr
                    ? '#DC2626'
                    : isWarn
                    ? '#D97706'
                    : '#334155';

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
                        rx={4}
                        fill={isSel ? '#EFF6FF' : '#FFFFFF'}
                        stroke={strokeColor}
                        strokeWidth={isSel ? 2.2 : 1.5}
                      />
                      {/* Designator & Value */}
                      <text
                        x={6}
                        y={-6}
                        fontSize="11"
                        fontWeight="600"
                        fontFamily="JetBrains Mono, monospace"
                        fill={isErr ? '#DC2626' : '#0F172A'}
                      >
                        {comp.designator} · {comp.value}
                      </text>
                      <text
                        x={cw / 2}
                        y={16}
                        fontSize="10"
                        fontWeight="600"
                        fontFamily="Plus Jakarta Sans, sans-serif"
                        fill="#1E293B"
                        textAnchor="middle"
                      >
                        {comp.name}
                      </text>
                      {comp.lcscPart && (
                        <text
                          x={cw / 2}
                          y={28}
                          fontSize="8.5"
                          fontFamily="JetBrains Mono, monospace"
                          fill="#64748B"
                          textAnchor="middle"
                        >
                          {comp.lcscPart}
                        </text>
                      )}

                      {/* Pins */}
                      {(comp.pins ?? []).map((pin, idx) => {
                        const isRight = idx % 2 === 1 && cw >= 100;
                        const row = cw >= 100 ? Math.floor(idx / 2) : idx;
                        const py = 42 + row * 22;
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
                            <line
                              x1={isRight ? px : px - 12}
                              y1={py}
                              x2={isRight ? px + 12 : px}
                              y2={py}
                              stroke={pinNetSelected ? '#2563EB' : pinNetErr ? '#DC2626' : '#64748B'}
                              strokeWidth={1.6}
                            />
                            <circle
                              cx={isRight ? px + 12 : px - 12}
                              cy={py}
                              r={2.5}
                              fill={pinNetErr ? '#DC2626' : '#059669'}
                            />
                            <text
                              x={isRight ? px - 5 : px + 5}
                              y={py + 3}
                              fontSize="8.5"
                              fontFamily="JetBrains Mono, monospace"
                              fill="#334155"
                              textAnchor={isRight ? 'end' : 'start'}
                            >
                              {pin.number}:{pin.name}
                            </text>
                            {pin.net && (
                              <text
                                x={isRight ? px + 16 : px - 16}
                                y={py + 3}
                                fontSize="8.5"
                                fontFamily="JetBrains Mono, monospace"
                                fill={pinNetErr ? '#DC2626' : '#2563EB'}
                                textAnchor={isRight ? 'start' : 'end'}
                              >
                                {pin.net}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        )}

        {/* PCB LAYOUT VIEWPORT */}
        {viewMode !== 'schematic' && (
          <div className="flex flex-col min-h-[290px]">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-200 bg-white text-xs">
              <span className="font-medium text-slate-800 truncate">PCB 物理布局与 DFM</span>
              <span className="text-slate-500 font-mono tabular-nums shrink-0">
                {minTraceMm}mm · 孔 {minDrillMm}mm
              </span>
            </div>
            <div className="relative flex-1 cad-grid-bg overflow-auto touch-pan-x touch-pan-y">
              <svg
                viewBox={`0 0 ${pcbVbWidth} ${pcbVbHeight}`}
                style={{ width: `${Math.round(zoom * 100)}%`, height: `${Math.round(zoom * 100)}%` }}
                className="min-w-full min-h-[280px] select-none"
                onClick={() => {
                  onSelectDesignator(null);
                  onSelectNet(null);
                }}
              >
                <defs>
                  <pattern id="keepout-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="8" stroke="#F59E0B" strokeWidth="2" strokeOpacity="0.65" />
                  </pattern>
                </defs>

                {/* Board Outline */}
                <rect
                  x={pcbPad}
                  y={pcbPad}
                  width={boardW * pcbScale}
                  height={boardH * pcbScale}
                  fill="#0F172A"
                  stroke="#EAB308"
                  strokeWidth={2}
                  rx={4}
                />

                {/* Copper Zones */}
                {showTopZone &&
                  project.pcb.zones.map((z, zIdx) => {
                    const zx = safeNum(z.x, 1.5);
                    const zy = safeNum(z.y, 1.5);
                    const zw = safeNum(z.width, Math.max(4, boardW - 3), 0.5);
                    const zh = safeNum(z.height, Math.max(4, boardH - 3), 0.5);
                    return (
                      <rect
                        key={`${z.id}-${zIdx}`}
                        x={pcbPad + zx * pcbScale}
                        y={pcbPad + zy * pcbScale}
                        width={zw * pcbScale}
                        height={zh * pcbScale}
                        fill={z.layer === 'TOP' ? 'rgba(220, 38, 38, 0.14)' : 'rgba(37, 99, 235, 0.14)'}
                        stroke={z.layer === 'TOP' ? 'rgba(248, 113, 113, 0.45)' : 'rgba(96, 165, 250, 0.45)'}
                        strokeWidth={1}
                        strokeDasharray="4 3"
                      />
                    );
                  })}

                {/* Copper Tracks */}
                {project.pcb.tracks.map((trk, tIdx) => {
                  const safePts = (trk.points ?? [])
                    .map((p) => ({ x: safeNum(p?.x, NaN), y: safeNum(p?.y, NaN) }))
                    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
                  if (safePts.length < 2) return null;
                  const pts = safePts
                    .map((p) => `${pcbPad + p.x * pcbScale},${pcbPad + p.y * pcbScale}`)
                    .join(' ');
                  const trkW = safeNum(trk.widthMm, 0.25, 0.05);
                  const isSel = selectedNet === trk.net;
                  const isDfmBad = trkW < minTraceMm;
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
                        stroke={isSel ? '#38BDF8' : isDfmBad ? '#F43F5E' : trk.layer === 'TOP' ? '#EF4444' : '#3B82F6'}
                        strokeWidth={Math.max(1.8, trkW * pcbScale)}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeOpacity={0.9}
                      />
                    </g>
                  );
                })}

                {/* Vias */}
                {project.pcb.vias.map((via, vIdx) => {
                  const vx = safeNum(via.x, boardW / 2);
                  const vy = safeNum(via.y, boardH / 2);
                  const drill = safeNum(via.drillMm, 0.3, 0.1);
                  const outer = safeNum(via.outerMm, 0.6, 0.2);
                  const isBad = drill < minDrillMm;
                  return (
                    <g key={`${via.id}-${vIdx}`} transform={`translate(${pcbPad + vx * pcbScale}, ${pcbPad + vy * pcbScale})`}>
                      <circle
                        r={Math.max(3, (outer * pcbScale) / 2)}
                        fill={isBad ? '#FB7185' : '#CBD5E1'}
                      />
                      <circle
                        r={Math.max(1.4, (drill * pcbScale) / 2)}
                        fill="#0B111E"
                      />
                    </g>
                  );
                })}

                {/* Footprints & Keepout Zones */}
                {project.pcb.footprints.map((fp, fpIdx) => {
                  const fx = safeNum(fp.x, 12 + (fpIdx % 5) * 10);
                  const fy = safeNum(fp.y, 12 + Math.floor(fpIdx / 5) * 10);
                  const fw = safeNum(fp.width, 4, 0.5);
                  const fh = safeNum(fp.height, 4, 0.5);
                  const cx = pcbPad + fx * pcbScale;
                  const cy = pcbPad + fy * pcbScale;
                  const wPx = fw * pcbScale;
                  const hPx = fh * pcbScale;
                  const isSel = selectedDesignator === fp.designator;
                  const isErr = errorDesignators.has(fp.designator);
                  const isWarn = warnDesignators.has(fp.designator);

                  return (
                    <g
                      key={`${fp.id}-${fpIdx}`}
                      transform={`translate(${cx}, ${cy})`}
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
                              x={(kx - kw / 2) * pcbScale}
                              y={(ky - kh / 2) * pcbScale}
                              width={kw * pcbScale}
                              height={kh * pcbScale}
                              fill="url(#keepout-hatch)"
                              stroke="#F59E0B"
                              strokeWidth={1.3}
                              strokeDasharray="3 2"
                            />
                          );
                        })}

                      {/* Silkscreen Courtyard */}
                      <rect
                        x={-wPx / 2}
                        y={-hPx / 2}
                        width={wPx}
                        height={hPx}
                        fill={isSel ? 'rgba(56, 189, 248, 0.16)' : 'rgba(15, 23, 42, 0.72)'}
                        stroke={isSel ? '#38BDF8' : isErr ? '#F43F5E' : isWarn ? '#F59E0B' : '#94A3B8'}
                        strokeWidth={isSel ? 2 : 1.2}
                        rx={2}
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
                            x={(px - pw / 2) * pcbScale}
                            y={(py - ph / 2) * pcbScale}
                            width={Math.max(3, pw * pcbScale)}
                            height={Math.max(3, ph * pcbScale)}
                            fill={pad.net && selectedNet === pad.net ? '#38BDF8' : '#FBBF24'}
                            rx={1}
                          />
                        );
                      })}

                      {/* Designator Label */}
                      <text
                        x={0}
                        y={-hPx / 2 - 4}
                        fontSize="10"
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

              {/* Compact PCB Legend */}
              <div className="flex flex-wrap items-center gap-4 px-3.5 py-2 bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-300">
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
