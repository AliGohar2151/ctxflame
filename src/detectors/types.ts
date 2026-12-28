import type { DetectorId, NormalizedSession, WasteFinding } from '../types.js';

export class ClaimLedger {
  private readonly claimedTools = new Set<string>();
  private readonly claimedTurns = new Set<string>();

  hasTool(sessionId: string, toolId: string): boolean {
    return this.claimedTools.has(`${sessionId}:${toolId}`);
  }

  claimTool(sessionId: string, toolId: string): void {
    this.claimedTools.add(`${sessionId}:${toolId}`);
  }

  hasTurn(sessionId: string, turnIndex: number): boolean {
    return this.claimedTurns.has(`${sessionId}:${turnIndex}`);
  }

  claimTurn(sessionId: string, turnIndex: number): void {
    this.claimedTurns.add(`${sessionId}:${turnIndex}`);
  }
}

export interface WasteDetector {
  id: DetectorId;
  name: string;
  description: string;
  formula: string;
  run(session: NormalizedSession, ledger: ClaimLedger): WasteFinding[];
}

export function countTurnsUntilCompaction(session: NormalizedSession, startTurnIndex: number): number {
  let count = 0;
  for (let i = startTurnIndex + 1; i < session.turns.length; i++) {
    const turn = session.turns[i]!;
    if (turn.isSidechain) continue;
    if (turn.compactionBefore) break;
    count++;
  }
  return count;
}

export function formatTokensCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function formatUsd(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd >= 0.01) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(4)}`;
}
