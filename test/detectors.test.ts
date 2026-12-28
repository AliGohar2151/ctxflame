import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSessions } from '../src/analyzer.js';
import { buildDemoSessions } from '../src/demo.js';
import { calculateTurnCost } from '../src/pricing.js';
import type { NormalizedSession, SessionTurn } from '../src/types.js';

function makeTurn(index: number, model: string, input: number, output: number, cacheRead = 0, cacheWrite = 0): SessionTurn {
  const usage = { input, output, cacheWrite, cacheRead };
  return {
    index,
    id: `t-${index}`,
    timestamp: new Date(Date.parse('2026-12-27T10:00:00.000Z') + index * 30_000).toISOString(),
    model,
    usage,
    costUsd: calculateTurnCost(model, usage),
    contextSize: input + cacheWrite + cacheRead,
    tools: [],
  };
}

test('Demo dataset triggers all 6 waste detectors with bounded waste and 100% flamegraph layers', () => {
  const sessions = buildDemoSessions();
  const report = analyzeSessions(sessions, { isDemo: true });

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.isDemo, true);
  assert.equal(report.totals.sessions, 5);
  assert.ok(report.totals.spendUsd > 0);
  assert.ok(report.totals.recoverableWasteUsd > 0);
  assert.ok(report.totals.recoverableWasteUsd <= report.totals.spendUsd * 0.8501);

  const triggeredDetectors = new Set(report.findings.map((f) => f.detector));
  assert.ok(triggeredDetectors.has('snowball-bloat'));
  assert.ok(triggeredDetectors.has('cache-thrash'));
  assert.ok(triggeredDetectors.has('doom-loop'));
  assert.ok(triggeredDetectors.has('redundant-read'));
  assert.ok(triggeredDetectors.has('overkill-model'));
  assert.ok(triggeredDetectors.has('context-rot'));

  // Issue #7: Every flamegraph frame's layer tokens must sum strictly to totalContext (never 200%)
  for (const s of report.sessions) {
    for (const frame of s.frames) {
      const layerSum = frame.layers.reduce((sum, l) => sum + l.tokens, 0);
      assert.equal(layerSum, frame.totalContext, `Session ${s.id} turn ${frame.turnIndex} layer sum mismatch`);
    }
  }

  // Turn #10 in demo-cc-auth-refactor should carry coldCacheMiss overlay without doubling layer sum
  const authSession = report.sessions.find((s) => s.id === 'demo-cc-auth-refactor')!;
  const turn10 = authSession.frames.find((f) => f.turnIndex === 9)!;
  assert.ok(turn10.coldCacheMiss && turn10.coldCacheMiss.coldTokens >= 10_000);
});

test('cache-thrash produces no findings on context shrink or no-cache sessions, and waste <= turn cost (Issue #5)', () => {
  // Repro 1: Context shrink 200k -> 10k -> 10k (even with caching active on turn 3)
  const shrinkSession: NormalizedSession = {
    id: 'shrink-test',
    agent: 'generic',
    project: 'test',
    sourcePath: 'shrink.jsonl',
    startedAt: '2026-12-27T10:00:00.000Z',
    endedAt: '2026-12-27T10:02:00.000Z',
    parseWarnings: 0,
    turns: [
      makeTurn(0, 'claude-sonnet-4-5', 200_000, 100, 0, 0),
      makeTurn(1, 'claude-sonnet-4-5', 10_000, 100, 0, 0),
      makeTurn(2, 'claude-sonnet-4-5', 2_000, 100, 8_000, 0),
    ],
  };
  const shrinkReport = analyzeSessions([shrinkSession]);
  assert.equal(
    shrinkReport.findings.filter((f) => f.detector === 'cache-thrash').length,
    0,
    'Context shrink should not trigger cache-thrash',
  );

  // Repro 2: No-cache agent (cacheRead = 0, cacheWrite = 0 on every turn)
  const noCacheSession: NormalizedSession = {
    id: 'no-cache-test',
    agent: 'generic',
    project: 'test',
    sourcePath: 'nocache.jsonl',
    startedAt: '2026-12-27T10:00:00.000Z',
    endedAt: '2026-12-27T10:02:00.000Z',
    parseWarnings: 0,
    turns: [
      makeTurn(0, 'gpt-5', 20_000, 100, 0, 0),
      makeTurn(1, 'gpt-5', 25_000, 100, 0, 0),
      makeTurn(2, 'gpt-5', 30_000, 100, 0, 0),
    ],
  };
  const noCacheReport = analyzeSessions([noCacheSession]);
  assert.equal(
    noCacheReport.findings.filter((f) => f.detector === 'cache-thrash').length,
    0,
    'No-cache session should not trigger cache-thrash',
  );

  // Invariant: for any cache-thrash finding, wastedUsd <= turn.costUsd
  const demoSessions = buildDemoSessions();
  const demoReport = analyzeSessions(demoSessions);
  for (const f of demoReport.findings.filter((x) => x.detector === 'cache-thrash')) {
    const sess = demoSessions.find((s) => s.id === f.sessionId)!;
    const turn = sess.turns[f.turnIndices[0]!]!;
    assert.ok(f.wastedUsd <= turn.costUsd + 1e-9, `cache-thrash waste ${f.wastedUsd} exceeded turn cost ${turn.costUsd}`);
  }
});

test('doom-loop does not merge 3 unrelated shell failures, and empty report returns N/A (Issues #3 & #7)', () => {
  const emptyReport = analyzeSessions([]);
  assert.equal(emptyReport.totals.healthScore, null);
  assert.equal(emptyReport.totals.grade, 'N/A');

  const unrelatedSession: NormalizedSession = {
    id: 'unrelated-errors',
    agent: 'codex',
    project: 'test',
    sourcePath: 'unrelated.jsonl',
    startedAt: '2026-12-27T10:00:00.000Z',
    endedAt: '2026-12-27T10:02:00.000Z',
    parseWarnings: 0,
    turns: [
      {
        ...makeTurn(0, 'gpt-5', 5000, 500),
        tools: [{ id: 'e1', name: 'shell', kind: 'shell', target: 'npm run lint', resultTokens: 400, isError: true, turnIndex: 0 }],
      },
      {
        ...makeTurn(1, 'gpt-5', 6000, 500),
        tools: [{ id: 'e2', name: 'shell', kind: 'shell', target: 'git push origin main', resultTokens: 400, isError: true, turnIndex: 1 }],
      },
      {
        ...makeTurn(2, 'gpt-5', 7000, 500),
        tools: [{ id: 'e3', name: 'shell', kind: 'shell', target: 'curl https://example.com', resultTokens: 400, isError: true, turnIndex: 2 }],
      },
    ],
  };
  const unrelatedReport = analyzeSessions([unrelatedSession]);
  assert.equal(
    unrelatedReport.findings.filter((f) => f.detector === 'doom-loop').length,
    0,
    '3 different shell failures should not merge into one doom-loop',
  );
});
