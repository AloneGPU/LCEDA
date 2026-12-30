/**
 * On-demand loader for the distilled hardware layout knowledge base
 * (`.workbuddy/skills/lceda-distilled-layout/knowledge` & `references/repair-playbook.md`).
 *
 * Server-side only (uses Node `fs`/`path`); never import this module from React browser code.
 * Designed for progressive disclosure: loads compact JSON priors and targeted subcircuit/repair
 * snippets on demand instead of bloating LLM system prompts.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface DistilledLayoutPriors {
  source: 'distilled_skill' | 'builtin_defaults';
  scannedBoards: number;
  decouplingMaxMm: number;
  crystalMaxMm: number;
  esdMaxMm: number;
  buckInductorMaxMm: number;
  sameNetClearanceMinMm: number;
  highVoltageClearanceMinMm: number;
}

export interface DistilledSubcircuitRef {
  id: string;
  name: string;
  designRules: string[];
  components: Array<{
    ref: string;
    part: string;
    lcsc?: string;
    package?: string;
    libraryTier?: string;
    nets?: Record<string, string>;
  }>;
  placementConstraints?: Array<Record<string, unknown>>;
}

export interface RepairPlaybookHit {
  ruleCode: string;
  sectionTitle: string;
  summary: string;
}

const DEFAULT_PRIORS: DistilledLayoutPriors = {
  source: 'builtin_defaults',
  scannedBoards: 0,
  decouplingMaxMm: 2.5,
  crystalMaxMm: 5.0,
  esdMaxMm: 4.0,
  buckInductorMaxMm: 5.5,
  sameNetClearanceMinMm: 0.15,
  highVoltageClearanceMinMm: 1.5,
};

let cachedPriors: DistilledLayoutPriors | null = null;
let cachedSubcircuits: DistilledSubcircuitRef[] | null = null;
let cachedPlaybookText: string | null = null;

function skillRootDir(): string {
  return path.resolve(process.cwd(), '.workbuddy', 'skills', 'lceda-distilled-layout');
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function getDistilledLayoutPriors(): DistilledLayoutPriors {
  if (cachedPriors) return cachedPriors;
  const priorsPath = path.join(skillRootDir(), 'knowledge', 'layout-priors.json');
  const raw = readJsonSafe<Record<string, unknown>>(priorsPath);
  if (!raw) {
    cachedPriors = { ...DEFAULT_PRIORS };
    return cachedPriors;
  }

  const meta = (raw.meta ?? {}) as Record<string, unknown>;
  const defaults = (raw.spacingPriorsMm ?? raw.priors ?? raw.defaults ?? raw) as Record<string, unknown>;
  const num = (v: unknown, fb: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fb;
  };

  cachedPriors = {
    source: 'distilled_skill',
    scannedBoards: Number(meta.scanned_boards ?? raw.scanned_boards ?? 0) || 0,
    decouplingMaxMm: num(defaults.decouplingMaxMm ?? defaults.decoupling_cap_max_mm, DEFAULT_PRIORS.decouplingMaxMm),
    crystalMaxMm: num(defaults.crystalMaxMm ?? defaults.crystal_max_mm, DEFAULT_PRIORS.crystalMaxMm),
    esdMaxMm: num(defaults.esdMaxMm ?? defaults.esd_max_mm, DEFAULT_PRIORS.esdMaxMm),
    buckInductorMaxMm: num(defaults.buckInductorMaxMm ?? defaults.buck_inductor_max_mm, DEFAULT_PRIORS.buckInductorMaxMm),
    sameNetClearanceMinMm: num(defaults.sameNetClearanceMinMm, DEFAULT_PRIORS.sameNetClearanceMinMm),
    highVoltageClearanceMinMm: num(defaults.highVoltageClearanceMinMm, DEFAULT_PRIORS.highVoltageClearanceMinMm),
  };
  return cachedPriors;
}

export function loadAllDistilledSubcircuits(): DistilledSubcircuitRef[] {
  if (cachedSubcircuits) return cachedSubcircuits;
  const dir = path.join(skillRootDir(), 'knowledge', 'subcircuits');
  const out: DistilledSubcircuitRef[] = [];
  try {
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
      for (const file of files) {
        const parsed = readJsonSafe<DistilledSubcircuitRef>(path.join(dir, file));
        if (parsed && parsed.id && parsed.name) {
          out.push(parsed);
        }
      }
    }
  } catch {
    // Graceful empty fallback
  }
  cachedSubcircuits = out;
  return cachedSubcircuits;
}

export function searchDistilledSubcircuits(query: string, limit = 3): DistilledSubcircuitRef[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/[\s,;/+_-]+/).filter((t) => t.length >= 2);
  if (!tokens.length) return [];

  const all = loadAllDistilledSubcircuits();
  const scored = all
    .map((sc) => {
      const hay = `${sc.id} ${sc.name} ${sc.designRules.join(' ')} ${sc.components
        .map((c) => `${c.part} ${c.lcsc ?? ''}`)
        .join(' ')}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 1;
      }
      return { sc, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((s) => s.sc);
}

function loadPlaybookText(): string {
  if (cachedPlaybookText !== null) return cachedPlaybookText;
  const pbPath = path.join(skillRootDir(), 'references', 'repair-playbook.md');
  try {
    cachedPlaybookText = fs.existsSync(pbPath) ? fs.readFileSync(pbPath, 'utf8') : '';
  } catch {
    cachedPlaybookText = '';
  }
  return cachedPlaybookText;
}

export function lookupRepairPlaybookForCodes(codes: string[]): RepairPlaybookHit[] {
  const unique = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))];
  if (!unique.length) return [];
  const text = loadPlaybookText();
  if (!text) return [];

  const sections = text.split(/\r?\n(?=##\s+)/);
  const hits: RepairPlaybookHit[] = [];

  for (const code of unique) {
    const matchedSection = sections.find((sec) => sec.toUpperCase().includes(code));
    if (!matchedSection) continue;
    const lines = matchedSection
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const title = (lines[0] || code).replace(/^#+\s*/, '');
    const snippetLines = lines.slice(1, 6).join(' ');
    hits.push({
      ruleCode: code,
      sectionTitle: title,
      summary: snippetLines.slice(0, 260),
    });
  }
  return hits;
}

export function formatDistilledSubcircuitHint(query: string): string {
  const matches = searchDistilledSubcircuits(query, 2);
  if (!matches.length) return '';
  const blocks = matches.map((m) => {
    const parts = m.components
      .slice(0, 6)
      .map((c) => `${c.ref}:${c.part}${c.lcsc ? `(${c.lcsc})` : ''}`)
      .join(', ');
    const rules = m.designRules.slice(0, 2).join('；');
    return `- [${m.id}] ${m.name} | 关键件: ${parts} | 规则: ${rules}`;
  });
  return `\n[蒸馏参考子电路（按需检索命中）]\n${blocks.join('\n')}`;
}
