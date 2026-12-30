/**
 * Lightweight, isomorphism-safe runtime bridge for self-evolved .epro design priors.
 *
 * - In Node (server / CLI / MCP): reads `data/learned-patterns.json` synchronously on demand
 *   with mtime-based hot cache so newly learned `.epro` boards IMMEDIATELY evolve routing,
 *   track widths, via specs, and GND stitching density without restarting!
 * - In Browser (Vite client bundle): falls back cleanly to safe golden .epro defaults
 *   (can also be hydrated via `setRuntimeLearnedPriors()`).
 */
export interface EffectiveDesignPriors {
  revision: number;
  sampleCount: number;
  signalWidthMm: number;
  powerWidthMm: number;
  gndWidthMm: number;
  viaDrillMm: number;
  viaOuterMm: number;
  viaDrillMil: number;
  viaOuterMil: number;
  targetGndStitchingRatio: number;
  stitchingPitchMm: number;
  keepoutUsageRate: number;
  dualSidedSilkRate: number;
}

const DEFAULT_PRIORS: EffectiveDesignPriors = {
  revision: 0,
  sampleCount: 0,
  signalWidthMm: 0.2,    // ~8 mil
  powerWidthMm: 0.5,     // ~20 mil
  gndWidthMm: 0.38,      // ~15 mil
  viaDrillMm: 0.3,       // 12 mil (JLCPCB free tier)
  viaOuterMm: 0.51,      // 20 mil
  viaDrillMil: 12,
  viaOuterMil: 20,
  targetGndStitchingRatio: 0.6,
  stitchingPitchMm: 4.5,
  keepoutUsageRate: 0.8,
  dualSidedSilkRate: 0.5,
};

export interface PriorsProvenance {
  mode: 'isolated_defaults' | 'explicit_override' | 'formal_library' | 'browser_defaults';
  revision: number;
  sampleCount: number;
  sourceFile: string | null;
}

let overridePriors: EffectiveDesignPriors | null = null;
let isolatedPriorsMode = false;
let cachedMtimeMs = -1;
let cachedPriors: EffectiveDesignPriors | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function mapPcbPriors(raw: {
  revision?: number;
  sampleCount?: number;
  pcb?: {
    recommendedSignalWidthMil?: number;
    recommendedPowerWidthMil?: number;
    recommendedGndWidthMil?: number;
    recommendedViaDrillMil?: number;
    recommendedViaOuterMil?: number;
    targetGndStitchingRatio?: number;
    keepoutUsageRate?: number;
    dualSidedSilkRate?: number;
  };
}): EffectiveDesignPriors {
  const pcb = raw.pcb ?? {};
  const sigMil = clamp(Number(pcb.recommendedSignalWidthMil ?? 8), 6, 12);
  const pwrMil = clamp(Number(pcb.recommendedPowerWidthMil ?? 20), 14, 35);
  const gndMil = clamp(Number(pcb.recommendedGndWidthMil ?? 15), 12, 30);
  const drillMil = clamp(Number(pcb.recommendedViaDrillMil ?? 12), 10, 16);
  const outerMil = clamp(Number(pcb.recommendedViaOuterMil ?? 20), drillMil + 6, 32);
  const stitchRatio = clamp(Number(pcb.targetGndStitchingRatio ?? 0.6), 0.2, 0.9);
  // Higher learned stitching density -> tighter open-area stitching grid (3.8mm..5.5mm)
  const stitchPitchMm = Number(clamp(6.0 - stitchRatio * 2.5, 3.8, 5.5).toFixed(2));

  return {
    revision: Number(raw.revision ?? 0),
    sampleCount: Number(raw.sampleCount ?? 0),
    signalWidthMm: Number((sigMil * 0.0254).toFixed(3)),
    powerWidthMm: Number((pwrMil * 0.0254).toFixed(3)),
    gndWidthMm: Number((gndMil * 0.0254).toFixed(3)),
    viaDrillMm: Number((drillMil * 0.0254).toFixed(3)),
    viaOuterMm: Number((outerMil * 0.0254).toFixed(3)),
    viaDrillMil: Number(drillMil.toFixed(1)),
    viaOuterMil: Number(outerMil.toFixed(1)),
    targetGndStitchingRatio: Number(stitchRatio.toFixed(2)),
    stitchingPitchMm: stitchPitchMm,
    keepoutUsageRate: Number(clamp(Number(pcb.keepoutUsageRate ?? 0.8), 0, 1).toFixed(2)),
    dualSidedSilkRate: Number(clamp(Number(pcb.dualSidedSilkRate ?? 0.5), 0, 1).toFixed(2)),
  };
}

/** Hydrate or override runtime priors explicitly (browser or tests). */
export function setRuntimeLearnedPriors(priors: EffectiveDesignPriors | null): void {
  overridePriors = priors;
}

/**
 * Enable or disable strict isolation from `data/learned-patterns.json`.
 * Must be enabled during dataset export, training, and holdout evaluation to prevent data leakage.
 */
export function setPriorsIsolationMode(isolated: boolean): void {
  isolatedPriorsMode = isolated;
}

export function isPriorsIsolated(): boolean {
  if (isolatedPriorsMode) return true;
  if (typeof process !== 'undefined' && process.env?.LCEDA_ISOLATE_PRIORS === '1') return true;
  return false;
}

export function getActivePriorsProvenance(): PriorsProvenance {
  if (overridePriors) {
    return {
      mode: 'explicit_override',
      revision: overridePriors.revision,
      sampleCount: overridePriors.sampleCount,
      sourceFile: null,
    };
  }
  if (isPriorsIsolated()) {
    return {
      mode: 'isolated_defaults',
      revision: 0,
      sampleCount: 0,
      sourceFile: null,
    };
  }
  if (typeof process === 'undefined' || !process.versions?.node) {
    return { mode: 'browser_defaults', revision: 0, sampleCount: 0, sourceFile: null };
  }
  const active = getEffectiveDesignPriors();
  return {
    mode: active.revision > 0 ? 'formal_library' : 'isolated_defaults',
    revision: active.revision,
    sampleCount: active.sampleCount,
    sourceFile: active.revision > 0 ? 'data/learned-patterns.json' : null,
  };
}

/**
 * Returns the latest self-evolved engineering priors.
 * Hot-reloads automatically in Node whenever `data/learned-patterns.json` changes on disk,
 * unless strict isolation mode (`setPriorsIsolationMode(true)` or `LCEDA_ISOLATE_PRIORS=1`) is active!
 */
export function getEffectiveDesignPriors(): EffectiveDesignPriors {
  if (overridePriors) return overridePriors;
  if (isPriorsIsolated()) return DEFAULT_PRIORS;
  if (typeof process === 'undefined' || !process.versions?.node) {
    return DEFAULT_PRIORS;
  }
  try {
    // Dynamic built-in lookup keeps Vite browser builds 100% clean
    const req = (globalThis as unknown as { process?: { getBuiltinModule?: (m: string) => unknown } }).process?.getBuiltinModule;
    if (typeof req !== 'function') return DEFAULT_PRIORS;
    const fs = req('node:fs') as typeof import('node:fs');
    const path = req('node:path') as typeof import('node:path');
    const filePath = path.resolve(process.cwd(), 'data', 'learned-patterns.json');
    if (!fs.existsSync(filePath)) return DEFAULT_PRIORS;
    const stat = fs.statSync(filePath);
    if (cachedPriors && stat.mtimeMs === cachedMtimeMs) return cachedPriors;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      revision?: number;
      records?: unknown[];
      priors?: {
        revision?: number;
        sampleCount?: number;
        pcb?: Record<string, number>;
      };
    };
    if (!parsed?.priors || !Array.isArray(parsed.records) || parsed.records.length === 0) {
      return DEFAULT_PRIORS;
    }
    cachedPriors = mapPcbPriors({
      revision: parsed.revision ?? parsed.priors.revision,
      sampleCount: parsed.records.length,
      pcb: parsed.priors.pcb,
    });
    cachedMtimeMs = stat.mtimeMs;
    return cachedPriors;
  } catch {
    return DEFAULT_PRIORS;
  }
}
