import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { analyzeSessions } from '../src/analyzer.js';
import { parseClaudeSessionFile } from '../src/parsers/claude.js';
import { parseCodexSessionFile } from '../src/parsers/codex.js';
import { parseGeminiSessionFile } from '../src/parsers/gemini.js';
import { parseGenericTraceFile } from '../src/parsers/generic.js';

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-test-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Claude Code parser deduplicates multi-block usage by message.id and links tool results', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'session-1.jsonl');
    const lines = [
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-26T10:00:00.000Z',
        sessionId: 'cc-dedupe-test',
        cwd: '/Users/dev/code/my-app',
        message: {
          id: 'msg_01',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'Let me read the lockfile.' }],
          usage: {
            input_tokens: 1000,
            output_tokens: 200,
            cache_creation_input_tokens: 4000,
            cache_read_input_tokens: 0,
          },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-26T10:00:01.000Z',
        sessionId: 'cc-dedupe-test',
        message: {
          id: 'msg_01',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'package-lock.json' } }],
          usage: {
            input_tokens: 1000,
            output_tokens: 250,
            cache_creation_input_tokens: 4000,
            cache_read_input_tokens: 0,
          },
        },
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-26T10:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'x'.repeat(40_000), is_error: false }],
        },
      }),
      '{broken-json-line',
      'null',
      '12345',
      '["array"]',
      JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-26T10:01:00.000Z' }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-26T10:01:05.000Z',
        message: {
          id: 'msg_02',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'Compacted summary complete.' }],
          usage: {
            input_tokens: 300,
            output_tokens: 120,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 5000,
          },
        },
      }),
    ];
    fs.writeFileSync(file, lines.join('\n'), 'utf8');

    const session = parseClaudeSessionFile(file);
    assert.ok(session);
    assert.equal(session.id, 'cc-dedupe-test');
    assert.equal(session.project, 'my-app');
    assert.equal(session.parseWarnings, 4);
    assert.equal(session.turns.length, 2);

    assert.equal(session.turns[0]!.usage.input, 1000);
    assert.equal(session.turns[0]!.usage.output, 250);
    assert.equal(session.turns[0]!.usage.cacheWrite, 4000);
    assert.equal(session.turns[0]!.tools.length, 1);
    assert.equal(session.turns[0]!.tools[0]!.target, 'package-lock.json');
    assert.equal(session.turns[0]!.tools[0]!.resultTokens, 10_000);
    assert.equal(session.turns[1]!.compactionBefore, true);
  });
});

test('Codex CLI parser diffs cumulative-only usage and flushes trailing tool calls (Issue #6)', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'rollout-cum.jsonl');
    const lines = [
      'null',
      JSON.stringify({
        type: 'session_meta',
        timestamp: '2026-12-26T12:00:00.000Z',
        payload: { id: 'cx-cum', cwd: '/home/dev/billing-api' },
      }),
      JSON.stringify({
        type: 'turn_context',
        timestamp: '2026-12-26T12:00:01.000Z',
        payload: { model: 'gpt-5-codex' },
      }),
      // Three cumulative-only token_count events (no last_token_usage): 10k -> 20k -> 30k
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-26T12:00:02.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 10_000, cached_input_tokens: 0, output_tokens: 500, total_tokens: 10_500 } },
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-26T12:00:03.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 20_000, cached_input_tokens: 8_000, output_tokens: 1_000, total_tokens: 21_000 } },
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-26T12:00:04.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 30_000, cached_input_tokens: 16_000, output_tokens: 1_500, total_tokens: 31_500 } },
        },
      }),
      // Trailing heavy tool call AFTER the last token_count
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-26T12:00:05.000Z',
        payload: {
          type: 'function_call',
          call_id: 'call_tail',
          name: 'shell',
          arguments: JSON.stringify({ command: ['bash', '-lc', 'cat package-lock.json'] }),
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-26T12:00:06.000Z',
        payload: {
          type: 'function_call_output',
          call_id: 'call_tail',
          output: 'x'.repeat(200_000),
        },
      }),
    ];
    fs.writeFileSync(file, lines.join('\n'), 'utf8');

    const session = parseCodexSessionFile(file);
    assert.ok(session);
    assert.equal(session.turns.length, 3);
    assert.equal(session.parseWarnings, 1);

    // Total input + cacheRead across all 3 turns must equal 30,000 (not 60,000!)
    const totalInput = session.turns.reduce((s, t) => s + t.usage.input + t.usage.cacheRead, 0);
    const totalOutput = session.turns.reduce((s, t) => s + t.usage.output, 0);
    assert.equal(totalInput, 30_000);
    assert.equal(totalOutput, 1_500);

    // Trailing tool call is flushed onto the last turn and triggers snowball-bloat
    const lastTurn = session.turns[2]!;
    assert.equal(lastTurn.tools.length, 1);
    assert.equal(lastTurn.tools[0]!.target, 'package-lock.json');
    assert.equal(lastTurn.tools[0]!.resultTokens, 50_000);

    const report = analyzeSessions([session]);
    assert.ok(report.findings.some((f) => f.detector === 'snowball-bloat'));
  });
});

test('Gemini CLI parser reads JSON session, splits cached tokens, and survives malformed values', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'session-gm.json');
    const doc = {
      sessionId: 'gm-123',
      projectHash: 'abcdef1234567890',
      messages: [
        null,
        { type: 'user', content: 'Inspect routes.ts' },
        {
          id: 'g1',
          type: 'gemini',
          model: 'gemini-2.5-pro',
          timestamp: '2026-12-27T08:00:00.000Z',
          tokens: { input: 12_000, cached: 8_000, output: 500, thoughts: 300 },
          toolCalls: [
            { id: 'tc-bad' },
            {
              id: 'tc1',
              name: 'read_file',
              args: { path: 'src/routes.ts' },
              result: 'a'.repeat(4_000),
              status: 'success',
            },
          ],
        },
      ],
    };
    fs.writeFileSync(file, JSON.stringify(doc), 'utf8');

    const session = parseGeminiSessionFile(file);
    assert.ok(session);
    assert.equal(session.id, 'gm-123');
    assert.equal(session.project, 'gemini:abcdef12');
    assert.equal(session.turns.length, 1);
    assert.equal(session.turns[0]!.usage.input, 4_000);
    assert.equal(session.turns[0]!.usage.cacheRead, 8_000);
    assert.equal(session.turns[0]!.usage.output, 800);
    assert.equal(session.turns[0]!.tools.length, 1);
    assert.equal(session.turns[0]!.tools[0]!.resultTokens, 1_000);
    assert.ok(session.parseWarnings >= 2);
  });
});

test('Generic JSONL parser survives malformed tools, NaN/negative tokens, and oversized cache_read_tokens (Issue #4)', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'fuzzed.jsonl');
    const lines = [
      'null',
      JSON.stringify({ model: 'claude-sonnet-4-5', input_tokens: 'abc', output_tokens: 100 }),
      JSON.stringify({ model: 'claude-sonnet-4-5', input_tokens: -1000, output_tokens: 200 }),
      JSON.stringify({
        model: 'claude-sonnet-4-5',
        input_tokens: 5000,
        output_tokens: 400,
        cache_read_tokens: 9000, // larger than input_tokens -> must clamp to 5000
        tools: 'oops',
      }),
      JSON.stringify({
        model: 'claude-sonnet-4-5',
        input_tokens: 5000,
        output_tokens: 400,
        tools: [{ target: 'missing-name.ts' }, { name: 'Read', target: 'README.md', result_tokens: 1200 }],
      }),
    ];
    fs.writeFileSync(file, lines.join('\n'), 'utf8');

    const session = parseGenericTraceFile(file);
    assert.ok(session);
    assert.ok(session.parseWarnings >= 5);

    const report = analyzeSessions([session]);
    assert.ok(Number.isFinite(report.totals.spendUsd) && report.totals.spendUsd >= 0);
    assert.ok(report.totals.inputTokens >= 0);
    assert.ok(report.totals.cacheHitRate >= 0 && report.totals.cacheHitRate <= 1);

    // Verify oversized cache_read_tokens was clamped to input_tokens (5000)
    const clampedTurn = session.turns.find((t) => t.usage.cacheRead > 0);
    assert.ok(clampedTurn);
    assert.equal(clampedTurn.usage.cacheRead, 5000);
    assert.equal(clampedTurn.contextSize, 5000);
  });
});
