/**
 * Browser-side client for the official-API endpoints exposed by `server.ts`.
 *
 * Every call here resolves to a real `eda.*` invocation inside 嘉立创EDA 专业版;
 * nothing in this file guesses API names or parameter shapes — the server
 * validates them against `lceda-pro doc api` before executing.
 */
import type { LocateRequest } from './officialLocator';
import type { RepairIntent, RepairPlan, RepairStep } from './officialRepair';
import type { AuditFinding, EdaProject } from '../types/eda';

const base = (bridgeUrl?: string) => {
  const clean = (bridgeUrl || '').trim().replace(/\/$/, '');
  if (!clean) return '';
  // Default `bridgeUrl` is `${origin}/api/bridge`; `/api/official/*` is mounted at `${origin}/api/official/*`.
  if (/\/api\/bridge$/i.test(clean)) return clean.replace(/\/api\/bridge$/i, '');
  // Standalone local-bridge.mjs (port 49731) does not serve `/api/official/*`; fall back to same-origin Express server.
  if (/:49731$/i.test(clean)) return '';
  return clean;
};

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(body?.error || `HTTP ${res.status}`);
    (err as Error & { body?: unknown }).body = body;
    throw err;
  }
  return body;
}

export interface LocateOutcomeResponse {
  ok: boolean;
  kind: string;
  officialCalls: string[];
  result: {
    ok?: boolean;
    resolvedIds?: string[];
    highlightedNets?: string[];
    navigatedTo?: { x: number; y: number } | null;
    selected?: boolean;
    notes?: string[];
    drc?: unknown;
  } | null;
  script: string;
  error?: string;
}

export async function locateInEditor(
  req: LocateRequest & { sessionId?: string; docUuid?: string; bridgeUrl?: string }
): Promise<LocateOutcomeResponse> {
  const { bridgeUrl, ...payload } = req;
  return json<LocateOutcomeResponse>(`${base(bridgeUrl)}/api/official/locate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export interface RepairProposal {
  code: string;
  title: string;
  howTo: string;
  autoApplicable: boolean;
  needsHumanDecision: string[];
  intents: RepairIntent[];
}

export interface ProposedPlan {
  title: string;
  risk: RepairPlan['risk'];
  undoable: boolean;
  steps: RepairStep[];
  guidance: string;
  intent: RepairIntent;
}

export async function proposeRepair(
  finding: AuditFinding,
  project?: EdaProject,
  bridgeUrl?: string
): Promise<{ ok: boolean; proposal: RepairProposal; plans: ProposedPlan[]; locate: LocateRequest }> {
  return json(`${base(bridgeUrl)}/api/official/repair/propose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ finding, project }),
  });
}

export interface RepairApplyResponse {
  ok: boolean;
  plan: { title: string; risk: RepairPlan['risk']; undoable: boolean; steps: RepairStep[]; guidance: string };
  report: {
    changed?: number;
    matched?: number;
    skipped?: number;
    before?: Array<Record<string, unknown>>;
    after?: Array<Record<string, unknown>>;
    notes?: string[];
    error?: string | null;
  } | null;
  project?: EdaProject;
  error?: string;
}

export async function applyRepair(
  intent: RepairIntent,
  opts: { sessionId?: string; recap?: boolean; bridgeUrl?: string; approved?: boolean } = {}
): Promise<RepairApplyResponse> {
  return json<RepairApplyResponse>(`${base(opts.bridgeUrl)}/api/official/repair/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ intent, approved:opts.approved === true, sessionId: opts.sessionId, recap: opts.recap !== false }),
  });
}
