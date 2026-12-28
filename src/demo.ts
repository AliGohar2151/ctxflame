import { calculateTurnCost } from './pricing.js';
import type { NormalizedSession, SessionTurn, ToolEvent } from './types.js';

function makeTurn(
  index: number,
  id: string,
  timestamp: string,
  model: string,
  usage: { input: number; output: number; cacheWrite: number; cacheRead: number; reasoning?: number },
  tools: ToolEvent[],
  extras?: { compactionBefore?: boolean; userPromptPreview?: string; assistantTextLength?: number },
): SessionTurn {
  const contextSize = usage.input + usage.cacheWrite + usage.cacheRead;
  const turn: SessionTurn = {
    index,
    id,
    timestamp,
    model,
    usage,
    costUsd: calculateTurnCost(model, usage),
    contextSize,
    tools,
  };
  if (extras?.compactionBefore !== undefined) turn.compactionBefore = extras.compactionBefore;
  if (extras?.userPromptPreview !== undefined) turn.userPromptPreview = extras.userPromptPreview;
  if (extras?.assistantTextLength !== undefined) turn.assistantTextLength = extras.assistantTextLength;
  return turn;
}

/**
 * Generates a deterministic, realistic multi-agent session dataset with
 * representative anti-patterns so `npx ctxflame --demo` works out of the box.
 */
export function buildDemoSessions(): NormalizedSession[] {
  // Session 1: Claude Code — Snowball bloat (package-lock.json) + Cache thrash (7m idle) + Redundant reads
  const s1Turns: SessionTurn[] = [];
  const base1 = Date.parse('2026-12-26T14:00:00.000Z');
  let ctx1 = 6200;

  for (let i = 0; i < 16; i++) {
    const gapMinutes = i === 9 ? 8 : 1; // 8-minute break on turn 9 invalidates 5m prompt cache
    const ts = new Date(base1 + (i < 9 ? i * 55_000 : 8 * 55_000 + gapMinutes * 60_000 + (i - 9) * 50_000)).toISOString();
    const tools: ToolEvent[] = [];
    let addedTokens = 1400;

    if (i === 2) {
      // Massive lockfile read — lives for 13 remaining turns!
      addedTokens = 41_500;
      tools.push({
        id: `t1-${i}-1`,
        name: 'Read',
        kind: 'read',
        target: 'package-lock.json',
        resultTokens: 41_500,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      });
    } else if (i === 4 || i === 7 || i === 11 || i === 14) {
      // Same file read 4 times without any edit
      addedTokens = 2400;
      tools.push({
        id: `t1-${i}-1`,
        name: 'Read',
        kind: 'read',
        target: 'src/auth/session.ts',
        resultTokens: 2400,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      });
    } else if (i === 6) {
      addedTokens = 18_200;
      tools.push({
        id: `t1-${i}-1`,
        name: 'Bash',
        kind: 'shell',
        target: 'npm test -- --verbose',
        resultTokens: 18_200,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      });
    } else if (i === 12) {
      tools.push({
        id: `t1-${i}-1`,
        name: 'Edit',
        kind: 'edit',
        target: 'src/auth/middleware.ts',
        resultTokens: 420,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      });
    }

    const isCacheMiss = i === 0 || i === 9;
    const usage = isCacheMiss
      ? {
          input: Math.round(ctx1 * 0.15) + addedTokens,
          cacheWrite: Math.round(ctx1 * 0.85),
          cacheRead: 0,
          output: 950 + (i % 3) * 280,
        }
      : {
          input: 450,
          cacheWrite: addedTokens,
          cacheRead: ctx1,
          output: 880 + (i % 4) * 240,
        };

    s1Turns.push(
      makeTurn(i, `cc-msg-${i}`, ts, 'claude-opus-4-5', usage, tools, {
        userPromptPreview:
          i === 0
            ? 'Refactor OAuth token refresh middleware and update tests'
            : i === 9
              ? 'Looks good, now check edge cases for expired refresh tokens'
              : 'Continue fixing the remaining auth checks',
        assistantTextLength: 1400,
      }),
    );

    ctx1 += addedTokens + 900;
  }

  // Session 2: OpenAI Codex CLI — Failing test doom loop (5 consecutive errors) + context bloat
  const s2Turns: SessionTurn[] = [];
  const base2 = Date.parse('2026-12-26T17:15:00.000Z');
  let ctx2 = 9500;
  for (let i = 0; i < 12; i++) {
    const ts = new Date(base2 + i * 42_000).toISOString();
    const tools: ToolEvent[] = [];
    let delta = 1800;

    if (i >= 3 && i <= 7) {
      // 5 consecutive failing pytest runs
      delta = 9600;
      tools.push({
        id: `cx-${i}-1`,
        name: 'shell',
        kind: 'shell',
        target: 'pytest tests/test_billing.py -vv',
        resultTokens: 9600,
        isError: true,
        turnIndex: i,
        timestamp: ts,
      });
    } else if (i === 8) {
      tools.push({
        id: `cx-${i}-1`,
        name: 'apply_patch',
        kind: 'edit',
        target: 'src/billing/proration.py',
        resultTokens: 320,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      });
    } else if (i === 9) {
      tools.push({
        id: `cx-${i}-1`,
        name: 'shell',
        kind: 'shell',
        target: 'pytest tests/test_billing.py -q',
        resultTokens: 540,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      });
    }

    const usage =
      i === 0
        ? { input: ctx2, cacheWrite: 0, cacheRead: 0, output: 1100, reasoning: 420 }
        : { input: delta, cacheWrite: 0, cacheRead: ctx2, output: 1350, reasoning: 610 };

    s2Turns.push(
      makeTurn(i, `codex-turn-${i}`, ts, 'gpt-5-codex', usage, tools, {
        userPromptPreview: i === 0 ? 'Fix invoice proration rounding bug in billing module' : 'Retry billing test suite',
        assistantTextLength: 920,
      }),
    );
    ctx2 += delta + 1100;
  }

  // Session 3: Claude Code — Overkill model (Opus used for trivial 1-turn git questions)
  const base3 = Date.parse('2026-12-27T09:10:00.000Z');
  const s3Turns: SessionTurn[] = [
    makeTurn(
      0,
      'cc-quick-0',
      new Date(base3).toISOString(),
      'claude-opus-4-5',
      { input: 4200, cacheWrite: 0, cacheRead: 0, output: 190 },
      [],
      { userPromptPreview: 'what does git stash pop vs apply do?', assistantTextLength: 420 },
    ),
    makeTurn(
      1,
      'cc-quick-1',
      new Date(base3 + 45_000).toISOString(),
      'claude-opus-4-5',
      { input: 180, cacheWrite: 0, cacheRead: 4390, output: 140 },
      [],
      { userPromptPreview: 'format this json snippet nicely', assistantTextLength: 310 },
    ),
    makeTurn(
      2,
      'cc-quick-2',
      new Date(base3 + 95_000).toISOString(),
      'claude-opus-4-5',
      { input: 160, cacheWrite: 0, cacheRead: 4530, output: 165 },
      [],
      { userPromptPreview: 'regex to match semantic version?', assistantTextLength: 290 },
    ),
  ];

  // Session 4: Claude Code — Context Rot (runs up to 168k / 200k without compaction)
  const s4Turns: SessionTurn[] = [];
  const base4 = Date.parse('2026-12-27T11:30:00.000Z');
  let ctx4 = 98_000;
  for (let i = 0; i < 8; i++) {
    const ts = new Date(base4 + i * 50_000).toISOString();
    const delta = 10_500;
    const tools: ToolEvent[] = [
      {
        id: `cc4-${i}`,
        name: 'Grep',
        kind: 'search',
        target: 'dist/bundle.js',
        resultTokens: delta,
        isError: false,
        turnIndex: i,
        timestamp: ts,
      },
    ];
    const usage =
      i === 0
        ? { input: 2400, cacheWrite: ctx4, cacheRead: 0, output: 900 }
        : { input: 350, cacheWrite: delta, cacheRead: ctx4, output: 1120 };
    s4Turns.push(
      makeTurn(i, `cc4-msg-${i}`, ts, 'claude-sonnet-4-5', usage, tools, {
        userPromptPreview: i === 0 ? 'Audit bundle size regressions across frontend chunks' : 'Check next chunk',
        assistantTextLength: 1050,
      }),
    );
    ctx4 += delta;
  }

  // Session 5: Gemini CLI — Clean, well-cached session (shows contrast / high score!)
  const s5Turns: SessionTurn[] = [];
  const base5 = Date.parse('2026-12-27T15:00:00.000Z');
  let ctx5 = 7400;
  for (let i = 0; i < 6; i++) {
    const ts = new Date(base5 + i * 35_000).toISOString();
    const tools: ToolEvent[] =
      i === 1
        ? [
            {
              id: `gm-${i}`,
              name: 'read_file',
              kind: 'read',
              target: 'src/api/routes.ts',
              resultTokens: 1650,
              isError: false,
              turnIndex: i,
              timestamp: ts,
            },
          ]
        : i === 3
          ? [
              {
                id: `gm-${i}`,
                name: 'replace',
                kind: 'edit',
                target: 'src/api/routes.ts',
                resultTokens: 280,
                isError: false,
                turnIndex: i,
                timestamp: ts,
              },
            ]
          : [];
    const usage =
      i === 0
        ? { input: ctx5, cacheWrite: 0, cacheRead: 0, output: 780, reasoning: 220 }
        : { input: 850, cacheWrite: 0, cacheRead: ctx5, output: 640, reasoning: 180 };
    s5Turns.push(
      makeTurn(i, `gm-turn-${i}`, ts, 'gemini-2.5-pro', usage, tools, {
        userPromptPreview: i === 0 ? 'Add rate limiting middleware to /api/v1/export' : 'Run typecheck and verify',
        assistantTextLength: 820,
      }),
    );
    ctx5 += 1800;
  }

  return [
    {
      id: 'demo-cc-auth-refactor',
      agent: 'claude-code',
      project: 'acme-web-app',
      sourcePath: '~/.claude/projects/acme-web-app/demo-cc-auth-refactor.jsonl',
      startedAt: s1Turns[0]!.timestamp!,
      endedAt: s1Turns[s1Turns.length - 1]!.timestamp!,
      turns: s1Turns,
      parseWarnings: 0,
    },
    {
      id: 'demo-codex-billing-fix',
      agent: 'codex',
      project: 'acme-billing-api',
      sourcePath: '~/.codex/sessions/2026/12/26/rollout-billing.jsonl',
      startedAt: s2Turns[0]!.timestamp!,
      endedAt: s2Turns[s2Turns.length - 1]!.timestamp!,
      turns: s2Turns,
      parseWarnings: 0,
    },
    {
      id: 'demo-cc-quick-qa',
      agent: 'claude-code',
      project: 'scratchpad',
      sourcePath: '~/.claude/projects/scratchpad/demo-cc-quick-qa.jsonl',
      startedAt: s3Turns[0]!.timestamp!,
      endedAt: s3Turns[s3Turns.length - 1]!.timestamp!,
      turns: s3Turns,
      parseWarnings: 0,
    },
    {
      id: 'demo-cc-bundle-audit',
      agent: 'claude-code',
      project: 'acme-web-app',
      sourcePath: '~/.claude/projects/acme-web-app/demo-cc-bundle-audit.jsonl',
      startedAt: s4Turns[0]!.timestamp!,
      endedAt: s4Turns[s4Turns.length - 1]!.timestamp!,
      turns: s4Turns,
      parseWarnings: 0,
    },
    {
      id: 'demo-gemini-rate-limit',
      agent: 'gemini-cli',
      project: 'acme-export-svc',
      sourcePath: '~/.gemini/tmp/8f21a9c0/chats/session-rate-limit.json',
      startedAt: s5Turns[0]!.timestamp!,
      endedAt: s5Turns[s5Turns.length - 1]!.timestamp!,
      turns: s5Turns,
      parseWarnings: 0,
    },
  ];
}
