import { getModelPricing } from '../pricing.js';
import type { NormalizedSession, Severity, WasteFinding } from '../types.js';
import {
  type ClaimLedger,
  type WasteDetector,
  countTurnsUntilCompaction,
  formatTokensCompact,
  formatUsd,
} from './types.js';

const BLOAT_TOKEN_THRESHOLD = 6_000;

const LOCK_OR_BUILD_PATTERN =
  /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|dist\/|build\/|\.next\/|node_modules\/|bundle\.js|\.min\.js|\.map$)/i;

export const snowballBloatDetector: WasteDetector = {
  id: 'snowball-bloat',
  name: 'Snowball Context Bloat',
  description:
    'Flags oversized tool outputs (>= 6k tokens) that remain in context and get re-billed on every subsequent turn.',
  formula:
    'snowballUsd = resultTokens * (insertionRate + subsequentCachedTurns * cacheReadRate + subsequentUncachedTurns * inputRate) / 1M',

  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[] {
    const findings: WasteFinding[] = [];

    for (const turn of session.turns) {
      if (turn.isSidechain) continue;
      const pricing = getModelPricing(turn.model);

      for (const tool of turn.tools) {
        if (tool.isError) continue;
        if (tool.resultTokens < BLOAT_TOKEN_THRESHOLD) continue;
        if (ledger.hasTool(session.id, tool.id)) continue;

        const remainingTurns = countTurnsUntilCompaction(session, turn.index);
        if (remainingTurns === 0 && tool.resultTokens < 12_000) continue;

        // Calculate exact re-bill cost across subsequent turns until next compaction
        let subsequentCached = 0;
        let subsequentUncached = 0;
        for (let i = turn.index + 1; i < session.turns.length; i++) {
          const next = session.turns[i]!;
          if (next.isSidechain) continue;
          if (next.compactionBefore) break;
          const totalIn = next.usage.input + next.usage.cacheWrite + next.usage.cacheRead;
          const cacheRatio = totalIn > 0 ? next.usage.cacheRead / totalIn : 0;
          if (cacheRatio >= 0.35) subsequentCached++;
          else subsequentUncached++;
        }

        // Assume 80% of an oversized dump was avoidable via targeted slices or ignore rules
        const avoidableFraction = tool.target && LOCK_OR_BUILD_PATTERN.test(tool.target) ? 0.95 : 0.75;
        const avoidableTokens = Math.round(tool.resultTokens * avoidableFraction);
        const totalRebilledTokens = avoidableTokens * (1 + remainingTurns);

        const insertionRate = session.agent === 'claude-code' ? pricing.cacheWritePerM : pricing.inputPerM;
        const wastedUsd =
          (avoidableTokens / 1_000_000) *
          (insertionRate +
            subsequentCached * pricing.cacheReadPerM +
            subsequentUncached * pricing.inputPerM);

        if (wastedUsd < 0.005) continue;

        ledger.claimTool(session.id, tool.id);
        const multiplier = 1 + remainingTurns;
        const targetLabel = tool.target ?? tool.name;
        const severity: Severity = wastedUsd >= 0.4 || totalRebilledTokens >= 250_000 ? 'high' : 'medium';
        const isIgnorable = Boolean(tool.target && LOCK_OR_BUILD_PATTERN.test(tool.target));

        const finding: WasteFinding = {
          id: `${session.id}:snowball:${tool.id}`,
          detector: 'snowball-bloat',
          severity,
          sessionId: session.id,
          agent: session.agent,
          project: session.project,
          title: `Snowball bloat: ${targetLabel} (${formatTokensCompact(tool.resultTokens)} × ${multiplier} turns)`,
          summary: `${tool.name} dumped ~${formatTokensCompact(tool.resultTokens)} tokens on turn #${turn.index + 1}, then got re-billed across ${remainingTurns} subsequent turns (${formatTokensCompact(totalRebilledTokens)} cumulative tokens, ${formatUsd(wastedUsd)}).`,
          wastedTokens: totalRebilledTokens,
          wastedUsd,
          turnIndices: [turn.index],
          evidence: [
            `Turn #${turn.index + 1} (${turn.model}): ${tool.name}(${targetLabel}) returned ~${formatTokensCompact(tool.resultTokens)} tokens`,
            `Lived in context for ${remainingTurns} subsequent turns (Snowball Multiplier: ×${multiplier})`,
            `Re-bill breakdown: ${subsequentCached} cached turns + ${subsequentUncached} uncached turns`,
          ],
          fix: isIgnorable
            ? `Add '${tool.target}' to .claudeignore / .geminiignore so agents never read generated or lock files.`
            : tool.kind === 'shell'
              ? `Pipe verbose commands through '| tail -n 80' or use quiet flags (e.g. '-q', '--reporter=dot') so test output stays compact.`
              : `Read specific line ranges or grep for symbols instead of loading the entire '${targetLabel}' file.`,
        };

        if (isIgnorable && tool.target) {
          finding.ignoreCandidate = tool.target;
        }

        findings.push(finding);
      }
    }

    return findings;
  },
};
