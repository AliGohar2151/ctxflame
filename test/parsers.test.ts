import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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
      // Duplicate message.id across two content blocks (thinking + tool_use) with repeated usage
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
      // Malformed line should be counted as warning, not crash
      '{broken-json-line',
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
    assert.equal(session.parseWarnings, 1);
    assert.equal(session.turns.length, 2);

    // Must be deduplicated (not 2000 input / 8000 cacheWrite)
    assert.equal(session.turns[0]!.usage.input, 1000);
    assert.equal(session.turns[0]!.usage.output, 250);
    assert.equal(session.turns[0]!.usage.cacheWrite, 4000);
    assert.equal(session.turns[0]!.tools.length, 1);
    assert.equal(session.turns[0]!.tools[0]!.target, 'package-lock.json');
    assert.equal(session.turns[0]!.tools[0]!.resultTokens, 10_000);

    // Compaction flag applied to turn 2
    assert.equal(session.turns[1]!.compactionBefore, true);
  });
});

test('Codex CLI parser splits cached input, ignores duplicate token_count, and detects shell reads', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'rollout-01.jsonl');
    const lines = [
      JSON.stringify({
        type: 'session_meta',
        timestamp: '2026-12-26T12:00:00.000Z',
        payload: { id: 'cx-01', cwd: '/home/dev/billing-api' },
      }),
      JSON.stringify({
        type: 'turn_context',
        timestamp: '2026-12-26T12:00:01.000Z',
        payload: { model: 'gpt-5-codex' },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-26T12:00:02.000Z',
        payload: {
          type: 'function_call',
          call_id: 'call_1',
          name: 'shell',
          arguments: JSON.stringify({ command: ['bash', '-lc', 'cat src/main.py'] }),
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-26T12:00:03.000Z',
        payload: {
          type: 'function_call_output',
          call_id: 'call_1',
          output: 'print("hello")\n'.repeat(100),
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-26T12:00:04.000Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { total_tokens: 15_000 },
            last_token_usage: {
              input_tokens: 14_000,
              cached_input_tokens: 10_000,
              output_tokens: 1_000,
              reasoning_output_tokens: 300,
            },
          },
        },
      }),
      // Duplicate identical total_tokens must be ignored
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-26T12:00:05.000Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { total_tokens: 15_000 },
            last_token_usage: {
              input_tokens: 14_000,
              cached_input_tokens: 10_000,
              output_tokens: 1_000,
            },
          },
        },
      }),
    ];
    fs.writeFileSync(file, lines.join('\n'), 'utf8');

    const session = parseCodexSessionFile(file);
    assert.ok(session);
    assert.equal(session.project, 'billing-api');
    assert.equal(session.turns.length, 1);
    assert.equal(session.turns[0]!.usage.input, 4_000);
    assert.equal(session.turns[0]!.usage.cacheRead, 10_000);
    assert.equal(session.turns[0]!.usage.output, 1_000);
    assert.equal(session.turns[0]!.tools[0]!.kind, 'read');
    assert.equal(session.turns[0]!.tools[0]!.target, 'src/main.py');
  });
});

test('Gemini CLI parser reads JSON session, splits cached tokens, and adds thoughts to output', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'session-gm.json');
    const doc = {
      sessionId: 'gm-123',
      projectHash: 'abcdef1234567890',
      messages: [
        { type: 'user', content: 'Inspect routes.ts' },
        {
          id: 'g1',
          type: 'gemini',
          model: 'gemini-2.5-pro',
          timestamp: '2026-12-27T08:00:00.000Z',
          tokens: { input: 12_000, cached: 8_000, output: 500, thoughts: 300 },
          toolCalls: [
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
    assert.equal(session.turns[0]!.tools[0]!.resultTokens, 1_000);
  });
});

test('Generic JSONL parser loads custom traces cleanly', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'custom.jsonl');
    fs.writeFileSync(
      file,
      JSON.stringify({
        session_id: 'custom-1',
        project: 'internal-agent',
        model: 'claude-sonnet-4-5',
        input_tokens: 5000,
        output_tokens: 400,
        cache_read_tokens: 2000,
        tools: [{ name: 'Read', target: 'README.md', result_tokens: 1200 }],
      }),
      'utf8',
    );
    const session = parseGenericTraceFile(file);
    assert.ok(session);
    assert.equal(session.agent, 'generic');
    assert.equal(session.turns.length, 1);
    assert.equal(session.turns[0]!.tools[0]!.target, 'README.md');
  });
});
