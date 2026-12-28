import type { NormalizedSession, Severity, ToolEvent, WasteFinding } from '../types.js';
import { type ClaimLedger, type WasteDetector, formatTokensCompact, formatUsd } from './types.js';

const MIN_CONSECUTIVE_FAILURES = 3;

export const doomLoopDetector: WasteDetector = {
  id: 'doom-loop',
  name: 'Failing Retry Doom Loop',
  description:
    'Detects 3+ consecutive failing tool or shell invocations where the agent spins without making progress.',
  formula: 'wastedUsd = sum(turnCost of redundant retry turns from 2nd consecutive failure onward)',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];
    const mainTurns = session.turns.filter((t) => !t.isSidechain);

    let streakTurns: number[] = [];
    let streakTools: ToolEvent[] = [];
    let streakTarget = '';

    const flushStreak = (): void => {
      if (streakTools.length < MIN_CONSECUTIVE_FAILURES) {
        streakTurns = [];
        streakTools = [];
        streakTarget = '';
        return;
      }

      // First failure is normal debugging; turns from the 2nd consecutive failure onward are retry waste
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
          title: `Retry doom loop: ${streakTools.length}× consecutive failures (${streakTarget || 'shell'})`,
          summary: `Agent failed ${streakTools.length} consecutive times across turns #${uniqueTurns[0]! + 1}–#${uniqueTurns[uniqueTurns.length - 1]! + 1}, burning ${formatUsd(wastedUsd)} (${formatTokensCompact(wastedTokens)} tokens).`,
          wastedTokens,
          wastedUsd,
          turnIndices: uniqueTurns,
          evidence: [
            `Failing command/tool: ${streakTarget || streakTools[0]?.name || 'unknown'}`,
            `${streakTools.length} consecutive errors without a successful intermediate run`,
            `Wasted ${wastedTurnIndices.length} retry turns (${formatUsd(wastedUsd)})`,
          ],
          fix: 'Interrupt after 2 identical test/build failures, inspect the root error directly, or add a concise reproduction test case.',
        });
      }

      streakTurns = [];
      streakTools = [];
      streakTarget = '';
    };

    for (const turn of mainTurns) {
      const errorTools = turn.tools.filter((t) => t.isError);
      const nonErrorEdits = turn.tools.filter((t) => !t.isError && t.kind === 'edit');

      if (errorTools.length > 0 && nonErrorEdits.length === 0) {
        for (const err of errorTools) {
          const label = err.target ?? err.name;
          if (streakTools.length === 0 || streakTarget === label || err.kind === 'shell') {
            if (!streakTarget) streakTarget = label;
            streakTools.push(err);
            streakTurns.push(turn.index);
          } else {
            flushStreak();
            streakTarget = label;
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
