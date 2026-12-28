import { calculateTurnCost, getModelPricing } from '../pricing.js';
import type { NormalizedSession, WasteFinding } from '../types.js';
import { type ClaimLedger, type WasteDetector, formatTokensCompact, formatUsd } from './types.js';

export const overkillModelDetector: WasteDetector = {
  id: 'overkill-model',
  name: 'Overkill Flagship Model on Trivial Turns',
  description:
    'Flags expensive flagship/reasoning models (Opus, o3, GPT-5 Pro) used for short, zero-tool Q&A or simple formatting turns.',
  formula: 'wastedUsd = flagshipTurnCost - fastTierEquivalentCost',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];
    const trivialTurns = session.turns.filter((turn) => {
      if (turn.isSidechain) return false;
      if (ledger.hasTurn(session.id, turn.index)) return false;
      const pricing = getModelPricing(turn.model);
      if (!pricing.isFlagship) return false;
      if (turn.tools.length > 0) return false;
      // Short prompt context (< 12k) and short output (< 350 tokens) -> trivial Q&A
      return turn.contextSize < 12_000 && turn.usage.output > 0 && turn.usage.output <= 350;
    });

    if (trivialTurns.length === 0) return findings;
    // Only flag if at least 2 trivial turns in a session OR entire short session is trivial Q&A
    const ratio = trivialTurns.length / Math.max(1, session.turns.length);
    if (trivialTurns.length < 2 && ratio < 0.6) return findings;

    let wastedUsd = 0;
    let wastedTokens = 0;
    const turnIndices: number[] = [];

    for (const turn of trivialTurns) {
      const fastModel = turn.model.toLowerCase().includes('claude')
        ? 'claude-haiku-4-5'
        : turn.model.toLowerCase().includes('gemini')
          ? 'gemini-2.5-flash'
          : 'o4-mini';
      const fastCost = calculateTurnCost(fastModel, turn.usage);
      const diff = Math.max(0, turn.costUsd - fastCost);
      if (diff <= 0) continue;

      wastedUsd += diff;
      wastedTokens += turn.usage.input + turn.usage.output + turn.usage.cacheWrite + turn.usage.cacheRead;
      turnIndices.push(turn.index);
      ledger.claimTurn(session.id, turn.index);
    }

    if (wastedUsd < 0.01) return findings;

    const sampleModel = trivialTurns[0]!.model;
    const samplePrompt = trivialTurns[0]!.userPromptPreview;

    findings.push({
      id: `${session.id}:overkill-model`,
      detector: 'overkill-model',
      severity: wastedUsd >= 0.2 ? 'medium' : 'low',
      sessionId: session.id,
      agent: session.agent,
      project: session.project,
      title: `Overkill model: ${sampleModel} used on ${trivialTurns.length} trivial zero-tool turns`,
      summary: `Routing ${trivialTurns.length} short Q&A/formatting turns to a fast tier (Haiku / Flash / o4-mini) instead of ${sampleModel} would save ${formatUsd(wastedUsd)}.`,
      wastedTokens,
      wastedUsd,
      turnIndices,
      evidence: [
        `${trivialTurns.length}/${session.turns.length} turns used ${sampleModel} with 0 tool calls and <= 350 output tokens`,
        ...(samplePrompt ? [`Example prompt: "${samplePrompt}"`] : []),
        `Tokens processed on flagship tier: ${formatTokensCompact(wastedTokens)}`,
      ],
      fix: 'Switch to a fast model (/model sonnet, haiku, or flash) for quick questions, regexes, and formatting tasks.',
    });

    return findings;
  },
};
