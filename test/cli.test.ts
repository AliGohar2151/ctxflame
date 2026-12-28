import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { analyzeSessions } from '../src/analyzer.js';
import { renderMarkdownReport } from '../src/renderers/markdown.js';
import { renderTerminalReport } from '../src/renderers/terminal.js';
import type { NormalizedSession } from '../src/types.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist/cli.js');

function runCliRaw(args: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', ...(options.env ?? {}) },
  });
}

test('CLI --demo outputs terminal summary, JSON, Markdown, HTML flamegraph, SVG card, and filters', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-cli-'));
  try {
    const term = runCliRaw(['--demo']);
    assert.equal(term.status, 0);
    assert.match(term.stdout, /ctxflame/);
    assert.match(term.stdout, /Context Health:/);
    assert.match(term.stdout, /Snowball bloat:/);

    const jsonRes = runCliRaw(['--demo', '--json']);
    assert.equal(jsonRes.status, 0);
    const parsed = JSON.parse(jsonRes.stdout) as { schemaVersion: number; totals: { sessions: number } };
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.totals.sessions, 5);

    // Issue #7: --demo respects --agent and --project filters
    const filteredRes = runCliRaw(['--demo', '--agent', 'codex', '--json']);
    assert.equal(filteredRes.status, 0);
    const filtered = JSON.parse(filteredRes.stdout) as { totals: { sessions: number }; byAgent: Array<{ agent: string }> };
    assert.equal(filtered.totals.sessions, 1);
    assert.equal(filtered.byAgent[0]?.agent, 'codex');

    const mdRes = runCliRaw(['--demo', '--md']);
    assert.equal(mdRes.status, 0);
    assert.match(mdRes.stdout, /## 🔥 ctxflame Context Health Report/);

    const htmlOut = path.join(tmp, 'flame.html');
    assert.equal(runCliRaw(['flame', '--demo', '--out', htmlOut]).status, 0);
    const html = fs.readFileSync(htmlOut, 'utf8');
    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /Context Window Flamegraph/);
    assert.match(html, /Content-Security-Policy/);

    const svgOut = path.join(tmp, 'card.svg');
    assert.equal(runCliRaw(['card', '--demo', '--out', svgOut]).status, 0);
    const svg = fs.readFileSync(svgOut, 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /RECOVERABLE WASTE/);

    // Issue #7: fix --json --apply applies .claudeignore AND outputs valid JSON
    const fixRes = runCliRaw(['fix', '--demo', '--json', '--apply'], { cwd: tmp });
    assert.equal(fixRes.status, 0);
    const fixesJson = JSON.parse(fixRes.stdout) as Array<{ category: string }>;
    assert.ok(Array.isArray(fixesJson) && fixesJson.length > 0);
    assert.ok(fs.existsSync(path.join(tmp, '.claudeignore')));
    assert.match(fs.readFileSync(path.join(tmp, '.claudeignore'), 'utf8'), /package-lock\.json/);

    // Combined short flags (-hv) print help cleanly without scanning logs (Issue #3)
    const hvRes = runCliRaw(['-hv']);
    assert.equal(hvRes.status, 0);
    assert.match(hvRes.stdout, /Usage:/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI rejects invalid commands, flags, missing --input, bad check args, and EISDIR without raw stack trace (Issues #2, #3, #7)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-cli-err-'));
  try {
    const cases: Array<{ args: string[]; pattern: RegExp }> = [
      { args: ['typo-command', '--demo'], pattern: /Unknown command/i },
      { args: ['--unknown-flag', '--demo'], pattern: /Unknown flag/i },
      { args: ['--agent', 'bogus', '--demo'], pattern: /Invalid --agent/i },
      { args: ['--since', 'bogus', '--demo'], pattern: /Invalid --since/i },
      { args: ['--input', path.join(tmp, 'missing.jsonl')], pattern: /does not exist/i },
      { args: ['--demo', '--input', path.join(tmp, 'x.jsonl')], pattern: /Cannot combine --demo/i },
      { args: ['check', path.join(tmp, 'nonexistent-dir')], pattern: /does not exist/i },
      { args: ['check', '.', '--max-tokens', 'abc'], pattern: /Invalid --max-tokens/i },
      { args: ['check', '.', '--max-tokens', '0'], pattern: /Invalid --max-tokens/i },
      { args: ['check', '.', '/other'], pattern: /Unexpected extra argument/i },
      { args: ['flame', '--demo', '--out', tmp], pattern: /Output path is a directory/i },
    ];

    for (const tc of cases) {
      const res = runCliRaw(tc.args);
      assert.notEqual(res.status, 0, `Expected non-zero exit for: ${tc.args.join(' ')}`);
      assert.match(res.stderr, tc.pattern, `Unexpected stderr for ${tc.args.join(' ')}: ${res.stderr}`);
      assert.doesNotMatch(res.stderr, /^\s+at\s+/m, `Raw stack trace leaked for ${tc.args.join(' ')}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Markdown escapes HTML injection, Terminal strips ANSI escapes, and CTXFLAME_PRICES validates overrides (Issue #7)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-safe-'));
  try {
    const maliciousSession: NormalizedSession = {
      id: '\x1b[31mevil-sess\x1b[0m',
      agent: 'claude-code',
      project: '\x1b[31mred-proj\x1b[0m',
      sourcePath: 'evil.jsonl',
      startedAt: '2026-12-27T10:00:00.000Z',
      endedAt: '2026-12-27T10:05:00.000Z',
      parseWarnings: 0,
      turns: [
        {
          index: 0,
          id: 'm0',
          model: 'claude-opus-4-5',
          usage: { input: 2000, output: 300, cacheWrite: 40_000, cacheRead: 0 },
          costUsd: 0.8,
          contextSize: 42_000,
          tools: [
            {
              id: 't0',
              name: 'Read',
              kind: 'read',
              target: '<img src=x onerror=alert(2)>package-lock.json\n|break|',
              resultTokens: 40_000,
              isError: false,
              turnIndex: 0,
            },
          ],
        },
        {
          index: 1,
          id: 'm1',
          model: 'claude-opus-4-5',
          usage: { input: 200, output: 200, cacheWrite: 0, cacheRead: 42_000 },
          costUsd: 0.1,
          contextSize: 42_200,
          tools: [],
        },
      ],
    };

    const report = analyzeSessions([maliciousSession]);
    const md = renderMarkdownReport(report);
    assert.doesNotMatch(md, /<img\s+src=x/i, 'Raw HTML tag must be escaped in Markdown');
    assert.match(md, /&lt;img src=x onerror=alert\(2\)&gt;/);

    const term = renderTerminalReport(report, { color: false });
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(term, /\x1b/, 'ANSI escape codes must be stripped in --no-color terminal output');

    // Invalid CTXFLAME_PRICES file (negative price & contextWindow: 0) warns and never yields Infinity%
    const badPrices = path.join(tmp, 'bad-prices.json');
    fs.writeFileSync(
      badPrices,
      JSON.stringify({ 'claude-sonnet': { inputPerM: -10, contextWindow: 0 } }),
      'utf8',
    );
    const res = runCliRaw(['--demo', '--json'], { env: { CTXFLAME_PRICES: badPrices } });
    assert.equal(res.status, 0);
    assert.match(res.stderr, /Warning: CTXFLAME_PRICES/);
    assert.doesNotMatch(res.stdout, /Infinity/);

    // Missing CTXFLAME_PRICES file also prints a visible warning
    const missRes = runCliRaw(['--demo', '--json'], { env: { CTXFLAME_PRICES: path.join(tmp, 'nope.json') } });
    assert.equal(missRes.status, 0);
    assert.match(missRes.stderr, /Warning: CTXFLAME_PRICES/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
