import type { NormalizedSession, Severity, ToolEvent, WasteFinding } from '../types.js';
import { type ClaimLedger, type WasteDetector, formatTokensCompact, formatUsd } from './types.js';

const MIN_CONSECUTIVE_FAILURES = 3;

function normalizeFailureKey(tool: ToolEvent): string {
  const raw = (tool.target ?? tool.name).trim().toLowerCase();
  if (tool.kind === 'shell') {
    // Group retries of the same command/test runner (first two tokens, e.g. "pytest tests/test_billing.py" or "npm test")
    const parts = raw.split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).join(' ') || tool.name.toLowerCase();
  }
  return `${tool.kind}:${raw}`;
}

export const doomLoopDetector: WasteDetector = {
  id: 'doom-loop',
  name: 'Failing Retry Doom Loop',
  description:
    'Detects 3+ consecutive failing retries of the same command or tool target where the agent spins without making progress.',
  formula: 'wastedUsd = sum(turnCost of redundant retry turns from 2nd consecutive failure onward)',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];
    const mainTurns = session.turns.filter((t) => !t.isSidechain);

    let streakTurns: number[] = [];
    let streakTools: ToolEvent[] = [];
    let streakKey = '';
    let streakLabel = '';

    const flushStreak = (): void => {
      if (streakTools.length < MIN_CONSECUTIVE_FAILURES) {
        streakTurns = [];
        streakTools = [];
        streakKey = '';
        streakLabel = '';
        return;
      }

      const uniqueTurns = [...new Set(streakTurns)];
      const wastedTurnIndices = uniqueTurns.slice(1);
      let wastedUsd = 0;
      let wastedTokens = 0;

      for (const idx of wastedTurnIndices) {
        const turn = session.turns[idx];
        if (!turn) continue;
        if (!ledger.hasTurn(session.id, idx)) {
          wastedUsd += turn.costUsd;
          wastedTokens += turn.usage.input + turn.usage.output + turn.usage.cacheWrite + turn.usage.cacheRead;
          ledger.claimTurn(session.id, idx);
        }
      }
      for (const tool of streakTools) {
        ledger.claimTool(session.id, tool.id);
      }

      if (wastedUsd >= 0.005) {
        const severity: Severity = streakTools.length >= 4 || wastedUsd >= 0.25 ? 'high' : 'medium';
        findings.push({
          id: `${session.id}:doom-loop:${uniqueTurns[0]}`,
          detector: 'doom-loop',
          severity,
          sessionId: session.id,
          agent: session.agent,
          project: session.project,
          title: `Retry doom loop: ${streakTools.length}× consecutive failures (${streakLabel || 'shell'})`,
          summary: `Agent failed ${streakTools.length} consecutive times across turns #${uniqueTurns[0]! + 1}–#${uniqueTurns[uniqueTurns.length - 1]! + 1}, burning ${formatUsd(wastedUsd)} (${formatTokensCompact(wastedTokens)} tokens).`,
          wastedTokens,
          wastedUsd,
          turnIndices: uniqueTurns,
          evidence: [
            `Failing command/tool: ${streakLabel || streakTools[0]?.name || 'unknown'}`,
            `${streakTools.length} consecutive errors without a successful intermediate run`,
            `Wasted ${wastedTurnIndices.length} retry turns (${formatUsd(wastedUsd)})`,
          ],
          fix: 'Interrupt after 2 identical test/build failures, inspect the root error directly, or add a concise reproduction test case.',
        });
      }

      streakTurns = [];
      streakTools = [];
      streakKey = '';
      streakLabel = '';
    };

    for (const turn of mainTurns) {
      const errorTools = turn.tools.filter((t) => t.isError);
      const nonErrorEdits = turn.tools.filter((t) => !t.isError && t.kind === 'edit');

      if (errorTools.length > 0 && nonErrorEdits.length === 0) {
        for (const err of errorTools) {
          const key = normalizeFailureKey(err);
          const label = err.target ?? err.name;
          if (streakTools.length === 0 || streakKey === key) {
            if (!streakKey) {
              streakKey = key;
              streakLabel = label;
            }
            streakTools.push(err);
            streakTurns.push(turn.index);
          } else {
            flushStreak();
            streakKey = key;
            streakLabel = label;
            streakTools.push(err);
            streakTurns.push(turn.index);
          }
        }
      } else if (turn.tools.length > 0) {
        flushStreak();
      }
    }
    flushStreak();

    return findings;
  },
};
