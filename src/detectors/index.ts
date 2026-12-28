import { cacheThrashDetector } from './cacheThrash.js';
import { contextRotDetector } from './contextRot.js';
import { doomLoopDetector } from './doomLoop.js';
import { overkillModelDetector } from './overkillModel.js';
import { redundantReadDetector } from './redundantRead.js';
import { snowballBloatDetector } from './snowball.js';
import { ClaimLedger, type WasteDetector } from './types.js';
import type { NormalizedSession, WasteFinding } from '../types.js';

/**
 * Detectors run in strict priority order. Each detector claims the tools or turns
 * it explains in a shared ClaimLedger so the same waste is never double-counted.
 */
export const DETECTORS: readonly WasteDetector[] = [
  snowballBloatDetector,
  doomLoopDetector,
  cacheThrashDetector,
  redundantReadDetector,
  overkillModelDetector,
  contextRotDetector,
];

export function runDetectorsForSession(session: NormalizedSession): WasteFinding[] {
  const ledger = new ClaimLedger();
  const findings: WasteFinding[] = [];
  for (const detector of DETECTORS) {
    findings.push(...detector.run(session, ledger));
  }
  findings.sort((a, b) => b.wastedUsd - a.wastedUsd);
  return findings;
}
