import { getModelPricing } from '../pricing.js';
import type { NormalizedSession, Severity, WasteFinding } from '../types.js';
import { type ClaimLedger, type WasteDetector, formatTokensCompact, formatUsd } from './types.js';

const SATURATION_THRESHOLD = 0.65;

export const contextRotDetector: WasteDetector = {
  id: 'context-rot',
  name: 'Context Saturation & Compaction Cliff',
  description:
    'Flags turns operating above 65% of the model context window without compaction, where reasoning quality degrades and per-turn costs spike.',
  formula: 'wastedUsd = 0.45 * sum(turnCost of uncompacted saturated turns > 65% window)',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];
    const saturatedTurns = session.turns.filter((turn) => {
      if (turn.isSidechain) return false;
      if (ledger.hasTurn(session.id, turn.index)) return false;
      const pricing = getModelPricing(turn.model);
      return turn.contextSize / pricing.contextWindow >= SATURATION_THRESHOLD;
    });

    if (saturatedTurns.length < 2) return findings;

    let wastedUsd = 0;
    let wastedTokens = 0;
    let peakTokens = 0;
    let peakPct = 0;
    const turnIndices: number[] = [];

    for (const turn of saturatedTurns) {
      const pricing = getModelPricing(turn.model);
      const pct = Math.round((turn.contextSize / pricing.contextWindow) * 100);
      if (turn.contextSize > peakTokens) {
        peakTokens = turn.contextSize;
        peakPct = pct;
      }
      // Compacting around 50% typically cuts prompt carry-over cost by ~45% on saturated turns
      wastedUsd += turn.costUsd * 0.45;
      wastedTokens += Math.round(turn.contextSize * 0.45);
      turnIndices.push(turn.index);
      ledger.claimTurn(session.id, turn.index);
    }

    if (wastedUsd < 0.02) return findings;

    const severity: Severity = peakPct >= 80 || wastedUsd >= 0.35 ? 'high' : 'medium';

    findings.push({
      id: `${session.id}:context-rot`,
      detector: 'context-rot',
      severity,
      sessionId: session.id,
      agent: session.agent,
      project: session.project,
      title: `Context saturation cliff: peaked at ${peakPct}% (${formatTokensCompact(peakTokens)} tokens)`,
      summary: `${saturatedTurns.length} turns ran above 65% context capacity without compaction, adding ~${formatUsd(wastedUsd)} in avoidable carry-over tax.`,
      wastedTokens,
      wastedUsd,
      turnIndices,
      evidence: [
        `Peak context: ${formatTokensCompact(peakTokens)} tokens (${peakPct}% of model window)`,
        `Saturated turns: ${saturatedTurns.map((t) => `#${t.index + 1}`).join(', ')}`,
      ],
      fix: 'Trigger /compact or start a clean follow-up task with a written handoff summary once context crosses 50–60%.',
    });

    return findings;
  },
};
