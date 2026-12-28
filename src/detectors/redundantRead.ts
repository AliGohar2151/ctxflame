import { getModelPricing } from '../pricing.js';
import type { NormalizedSession, ToolEvent, WasteFinding } from '../types.js';
import {
  type ClaimLedger,
  type WasteDetector,
  countTurnsUntilCompaction,
  formatTokensCompact,
  formatUsd,
} from './types.js';

const MIN_REDUNDANT_READS = 3;

export const redundantReadDetector: WasteDetector = {
  id: 'redundant-read',
  name: 'Redundant File Re-Reads',
  description:
    'Flags files read 3+ times in the same session without any intervening edit to that file.',
  formula: 'wastedUsd = sum(extraReadTokens * (insertionRate + remainingTurns * cacheReadRate)) / 1M',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];
    const readStreaks = new Map<string, ToolEvent[]>();

    const evaluateFile = (fileTarget: string, reads: ToolEvent[]): void => {
      if (reads.length < MIN_REDUNDANT_READS) return;

      const redundantReads = reads.slice(1).filter((t) => !ledger.hasTool(session.id, t.id));
      if (redundantReads.length < 2) return;

      let wastedTokens = 0;
      let wastedUsd = 0;
      const turnIndices: number[] = [];

      for (const r of redundantReads) {
        const turn = session.turns[r.turnIndex];
        if (!turn) continue;
        const tok = r.resultTokens;
        if (tok <= 0) continue;
        const pricing = getModelPricing(turn.model);
        const remaining = countTurnsUntilCompaction(session, r.turnIndex);
        const insertionRate = session.agent === 'claude-code' ? pricing.cacheWritePerM : pricing.inputPerM;
        wastedTokens += tok * (1 + remaining);
        wastedUsd += (tok / 1_000_000) * (insertionRate + remaining * pricing.cacheReadPerM);
        turnIndices.push(r.turnIndex);
        ledger.claimTool(session.id, r.id);
      }

      if (wastedUsd < 0.003) return;

      findings.push({
        id: `${session.id}:redundant-read:${fileTarget}`,
        detector: 'redundant-read',
        severity: wastedUsd >= 0.15 || reads.length >= 4 ? 'medium' : 'low',
        sessionId: session.id,
        agent: session.agent,
        project: session.project,
        title: `Redundant reads: '${fileTarget}' read ${reads.length}× without edits`,
        summary: `Agent re-read '${fileTarget}' ${reads.length} times without modifying it, adding ${formatTokensCompact(wastedTokens)} cumulative tokens (${formatUsd(wastedUsd)}).`,
        wastedTokens,
        wastedUsd,
        turnIndices: [reads[0]!.turnIndex, ...turnIndices],
        evidence: [
          `File '${fileTarget}' read on turns: ${reads.map((r) => `#${r.turnIndex + 1}`).join(', ')}`,
          `Zero intervening edits to '${fileTarget}' between reads`,
        ],
        fix: `Pin key architecture invariants from '${fileTarget}' in CLAUDE.md / AGENTS.md or summarize the interface once instead of re-reading full files.`,
      });
    };

    for (const turn of session.turns) {
      if (turn.isSidechain) continue;
      if (turn.compactionBefore) {
        for (const [target, reads] of readStreaks.entries()) {
          evaluateFile(target, reads);
        }
        readStreaks.clear();
      }

      for (const tool of turn.tools) {
        if (!tool.target) continue;
        if (tool.kind === 'edit') {
          const prev = readStreaks.get(tool.target);
          if (prev) {
            evaluateFile(tool.target, prev);
            readStreaks.delete(tool.target);
          }
        } else if (tool.kind === 'read') {
          const list = readStreaks.get(tool.target) ?? [];
          list.push(tool);
          readStreaks.set(tool.target, list);
        }
      }
    }

    for (const [target, reads] of readStreaks.entries()) {
      evaluateFile(target, reads);
    }

    return findings;
  },
};
