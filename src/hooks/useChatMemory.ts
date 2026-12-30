import { useEffect, useRef, useState } from 'react';
import type { AgentMessage } from '../types/eda';

const LS_MESSAGES_KEY = 'lceda_chat_messages_v1';

function compactMessagesForStorage(
  map: Record<string, AgentMessage[]>
): Record<string, AgentMessage[]> {
  const keys = Object.keys(map).slice(-12);
  const out: Record<string, AgentMessage[]> = {};
  for (const k of keys) {
    const list = Array.isArray(map[k]) ? map[k].slice(-40) : [];
    if (!list.length) continue;
    out[k] = list.map((m) => ({
      ...m,
      toolTraces: m.toolTraces?.slice(-12).map((t) => ({
        ...t,
        resultSummary: String(t.resultSummary || '').slice(0, 240),
      })),
      proposedDrawings: m.proposedDrawings?.map((d) => ({
        ...d,
        cliScript:
          d.cliScript && d.cliScript.length > 8000
            ? `${d.cliScript.slice(0, 8000)} /* truncated in storage */`
            : d.cliScript,
        pcbCliScript:
          d.pcbCliScript && d.pcbCliScript.length > 8000
            ? `${d.pcbCliScript.slice(0, 8000)} /* truncated in storage */`
            : d.pcbCliScript,
      })),
    }));
  }
  return out;
}

function loadLocal<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocal(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore localStorage quota exceeded
  }
}

/**
 * Manages durable chat history synced between localStorage and `/api/chat/memory`
 * so refresh / cache clear / localhost↔127.0.0.1 switches never drop conversation memory.
 */
export function useChatMemory(opts: {
  activeProjectId: string | null;
  activeSkillId: string | null;
  onRecoverProjectId: (id: string) => void;
  onRecoverSkillId: (id: string) => void;
}) {
  const [messagesByKey, setMessagesByKey] = useState<Record<string, AgentMessage[]>>(() =>
    loadLocal<Record<string, AgentMessage[]>>(LS_MESSAGES_KEY, {})
  );
  const hydratedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/chat/memory')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.ok || !data.messagesByKey || typeof data.messagesByKey !== 'object') return;
        const diskMap = data.messagesByKey as Record<string, AgentMessage[]>;
        setMessagesByKey((localMap) => {
          const merged: Record<string, AgentMessage[]> = { ...localMap };
          for (const [k, diskList] of Object.entries(diskMap)) {
            if (!Array.isArray(diskList) || diskList.length === 0) continue;
            const localList = Array.isArray(merged[k]) ? merged[k] : [];
            const seenIds = new Set<string>();
            const combined: AgentMessage[] = [];
            for (const m of [...diskList, ...localList]) {
              if (!m || !m.id || seenIds.has(m.id)) continue;
              seenIds.add(m.id);
              combined.push(m);
            }
            merged[k] = combined.slice(-60);
          }
          return merged;
        });
        if (!opts.activeProjectId) {
          const recoveredId = data.activeProjectId
            ? String(data.activeProjectId)
            : Object.entries(diskMap)
                .filter(([key, list]) => key !== '__workspace_empty__' && Array.isArray(list) && list.length > 0)
                .map(([key, list]) => ({
                  key,
                  latestId: Math.max(0, ...list.map((m) => Number(m?.id?.match(/(\d+)$/)?.[1] ?? 0))),
                }))
                .sort((a, b) => b.latestId - a.latestId)[0]?.key;
          if (recoveredId) opts.onRecoverProjectId(recoveredId);
        }
        if (!opts.activeSkillId && data.activeSkillId) {
          opts.onRecoverSkillId(String(data.activeSkillId));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) hydratedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const compacted = compactMessagesForStorage(messagesByKey);
    saveLocal(LS_MESSAGES_KEY, compacted);
    if (!hydratedRef.current) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void fetch('/api/chat/memory', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messagesByKey: compacted,
          activeProjectId: opts.activeProjectId,
          activeSkillId: opts.activeSkillId,
        }),
      }).catch(() => {});
    }, 400);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [messagesByKey, opts.activeProjectId, opts.activeSkillId]);

  return { messagesByKey, setMessagesByKey };
}
