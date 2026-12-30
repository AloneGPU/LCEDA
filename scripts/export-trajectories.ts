/**
 * Phase 5.1 Offline SFT Exporter:
 * Converts sanitized verified runs (`data/trajectories/verified-runs.jsonl`)
 * into OpenAI Function-Calling SFT JSONL (`data/trajectories/sft-export.jsonl`).
 *
 * Usage:
 *   npx tsx scripts/export-trajectories.ts
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  readVerifiedTrajectories,
  hasReleaseEvidence,
  sanitizeForTrajectory,
  trajectoryFilePath,
  type VerifiedTrajectoryEntry,
} from '../src/engine/trajectoryStore.ts';

interface OpenAiSftSample {
  messages: Array<Record<string, unknown>>;
  metadata: {
    trajectoryId: string;
    workflowMode: string;
    source: string;
    ercErrors: number;
    drcErrors: number;
    overlaps: number;
  };
}

function stepSummary(steps: VerifiedTrajectoryEntry['steps']) {
  return steps.map(step => step.resultSummary).join('\n');
}

export function convertTrajectoryToOpenAiSft(entry: VerifiedTrajectoryEntry): OpenAiSftSample {
  const safe = sanitizeForTrajectory(entry);
  const messages: Array<Record<string, unknown>> = [
    {
      role: 'system',
      content: `You are LCEDA Co-Design Agent operating in workflowMode=${safe.workflowMode}. Always use real verified LCSC C-parts, obey workflow mode hard guards, and verify ERC/DRC/overlap = 0.`,
    },
    {
      role: 'user',
      content: safe.prompt,
    },
  ];

  safe.steps.forEach((step, idx) => {
    const callId = `call_${safe.id}_${idx}`;
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: callId,
          type: 'function',
          function: {
            name: step.toolName,
            arguments: JSON.stringify(step.args ?? {}),
          },
        },
      ],
    });
    messages.push({
      role: 'tool',
      tool_call_id: callId,
      content: JSON.stringify({ ok: step.ok, summary: step.resultSummary }),
    });
  });

  messages.push({
    role: 'assistant',
    content: safe.finalReply || stepSummary(safe.steps),
  });

  return {
    messages,
    metadata: {
      trajectoryId: safe.id,
      workflowMode: safe.workflowMode,
      source: safe.source,
      ercErrors: safe.verification.ercErrors,
      drcErrors: safe.verification.drcErrors,
      overlaps: safe.verification.overlaps,
    },
  };
}

async function main() {
  const inputPath = trajectoryFilePath();
  const outputPath = path.resolve(process.cwd(), 'data', 'trajectories', 'sft-export.jsonl');
  const entries = await readVerifiedTrajectories(10_000);
  const verified = entries.filter(hasReleaseEvidence);

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const lines = verified.map((e) => JSON.stringify(convertTrajectoryToOpenAiSft(e)));
  await fs.writeFile(outputPath, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        inputPath,
        outputPath,
        totalRead: entries.length,
        exportedVerified: verified.length,
      },
      null,
      2
    )
  );
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith('export-trajectories.ts');

if (isDirectRun) {
  main().catch((err) => {
    console.error('export-trajectories failed:', err);
    process.exit(1);
  });
}
