import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSessions } from '../src/analyzer.js';
import { buildDemoSessions } from '../src/demo.js';

test('Demo dataset triggers all 6 waste detectors with bounded waste and valid flame frames', () => {
  const sessions = buildDemoSessions();
  const report = analyzeSessions(sessions, { isDemo: true });

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.isDemo, true);
  assert.equal(report.totals.sessions, 5);
  assert.ok(report.totals.spendUsd > 0);
  assert.ok(report.totals.recoverableWasteUsd > 0);
  assert.ok(report.totals.recoverableWasteUsd <= report.totals.spendUsd * 0.8501);

  const triggeredDetectors = new Set(report.findings.map((f) => f.detector));
  assert.ok(triggeredDetectors.has('snowball-bloat'), 'expected snowball-bloat');
  assert.ok(triggeredDetectors.has('cache-thrash'), 'expected cache-thrash');
  assert.ok(triggeredDetectors.has('doom-loop'), 'expected doom-loop');
  assert.ok(triggeredDetectors.has('redundant-read'), 'expected redundant-read');
  assert.ok(triggeredDetectors.has('overkill-model'), 'expected overkill-model');
  assert.ok(triggeredDetectors.has('context-rot'), 'expected context-rot');

  // Verify clean Gemini session gets high health grade while bloated sessions get lower grades
  const geminiSummary = report.sessions.find((s) => s.agent === 'gemini-cli');
  const bloatedSummary = report.sessions.find((s) => s.id === 'demo-cc-auth-refactor');
  assert.ok(geminiSummary && bloatedSummary);
  assert.ok(geminiSummary.healthScore >= 85, `Expected clean session >= 85, got ${geminiSummary.healthScore}`);
  assert.ok(bloatedSummary.healthScore < geminiSummary.healthScore);

  // Verify flamegraph frames exist and carry snowball multipliers
  const lockfileFrame = bloatedSummary.frames.find((f) => f.turnIndex === 2);
  assert.ok(lockfileFrame?.topTool);
  assert.equal(lockfileFrame.topTool.target, 'package-lock.json');
  assert.equal(lockfileFrame.topTool.snowballMultiplier, 14);

  // Verify fix playbook recommends blocking package-lock.json
  const ignoreFix = report.fixes.find((f) => f.category === 'ignore-file');
  assert.ok(ignoreFix?.snippet?.includes('package-lock.json'));
});
