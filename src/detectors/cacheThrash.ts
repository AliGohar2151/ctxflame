import { getModelPricing } from '../pricing.js';
import type { NormalizedSession, Severity, WasteFinding } from '../types.js';
import { type ClaimLedger, type WasteDetector, formatTokensCompact, formatUsd } from './types.js';

const MIN_PREFIX_TOKENS = 10_000;
const CLAUDE_CACHE_TTL_MS = 5 * 60 * 1000;

export const cacheThrashDetector: WasteDetector = {
  id: 'cache-thrash',
  name: 'Prompt Cache Thrashing',
  description:
    'Detects mid-session prompt cache misses caused by >5-minute idle breaks or prefix mutations that force full cache rewrites.',
  formula:
    'wastedUsd = uncachedOrRewrittenPrefix * (coldRate - cacheReadRate) / 1M',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];
    const mainTurns = session.turns.filter((t) => !t.isSidechain);
    if (mainTurns.length < 3) return findings;

    for (let i = 1; i < mainTurns.length; i++) {
      const prev = mainTurns[i - 1]!;
      const curr = mainTurns[i]!;
      if (curr.compactionBefore) continue;
      if (ledger.hasTurn(session.id, curr.index)) continue;

      const totalPrompt = curr.usage.input + curr.usage.cacheWrite + curr.usage.cacheRead;
      if (totalPrompt < MIN_PREFIX_TOKENS || prev.contextSize < MIN_PREFIX_TOKENS) continue;

      const prefixRetention = prev.contextSize > 0 ? curr.usage.cacheRead / prev.contextSize : 0;
      if (prefixRetention >= 0.5) continue;

      const coldPrefix = Math.max(0, prev.contextSize - curr.usage.cacheRead);
      if (coldPrefix < MIN_PREFIX_TOKENS) continue;
      const cacheHitRatio = totalPrompt > 0 ? curr.usage.cacheRead / totalPrompt : 0;

      const pricing = getModelPricing(curr.model);
      const coldInputPart = Math.min(curr.usage.input, coldPrefix);
      const coldWritePart = Math.max(0, coldPrefix - coldInputPart);

      const actualColdCost =
        (coldInputPart / 1_000_000) * pricing.inputPerM +
        (coldWritePart / 1_000_000) * pricing.cacheWritePerM;
      const warmCost = (coldPrefix / 1_000_000) * pricing.cacheReadPerM;
      const wastedUsd = Math.max(0, actualColdCost - warmCost);

      if (wastedUsd < 0.01) continue;

      let reason = 'Prefix mutation (rules/system prompt changed or model switched mid-session)';
      if (prev.model !== curr.model) {
        reason = `Model switched mid-session (${prev.model} → ${curr.model})`;
      } else if (prev.timestamp && curr.timestamp) {
        const gapMs = Date.parse(curr.timestamp) - Date.parse(prev.timestamp);
        if (gapMs > CLAUDE_CACHE_TTL_MS) {
          const mins = (gapMs / 60_000).toFixed(1);
          reason = `Idle gap of ${mins}m exceeded the 5-minute ephemeral prompt cache TTL`;
        }
      }

      ledger.claimTurn(session.id, curr.index);
      const severity: Severity = wastedUsd >= 0.25 ? 'high' : 'medium';

      findings.push({
        id: `${session.id}:cache-thrash:${curr.index}`,
        detector: 'cache-thrash',
        severity,
        sessionId: session.id,
        agent: session.agent,
        project: session.project,
        title: `Cache miss on turn #${curr.index + 1} (${formatTokensCompact(coldPrefix)} cold tokens)`,
        summary: `Turn #${curr.index + 1} dropped to ${Math.round(cacheHitRatio * 100)}% cache hit rate (${reason}), costing an extra ${formatUsd(wastedUsd)}.`,
        wastedTokens: coldPrefix,
        wastedUsd,
        turnIndices: [curr.index],
        evidence: [
          `Previous turn #${prev.index + 1} context: ${formatTokensCompact(prev.contextSize)} tokens`,
          `Turn #${curr.index + 1} cache read: ${formatTokensCompact(curr.usage.cacheRead)} vs cold rewrite: ${formatTokensCompact(coldPrefix)}`,
          `Likely cause: ${reason}`,
        ],
        fix:
          reason.includes('Idle gap')
            ? 'Run /compact or start a fresh session after stepping away >5 minutes, or enable 1-hour prompt caching when available.'
            : 'Avoid editing CLAUDE.md / AGENTS.md or switching models mid-session; keep system prefixes stable.',
      });
    }

    return findings;
  },
};
