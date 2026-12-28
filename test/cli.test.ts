import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CLI_PATH = path.resolve(process.cwd(), 'dist/cli.js');

function runCli(args: string[]): string {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
}

test('CLI --demo outputs terminal summary, JSON, Markdown, HTML flamegraph, and SVG card', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-cli-'));
  try {
    const term = runCli(['--demo']);
    assert.match(term, /ctxflame/);
    assert.match(term, /Context Health:/);
    assert.match(term, /Snowball bloat:/);

    const jsonRaw = runCli(['--demo', '--json']);
    const parsed = JSON.parse(jsonRaw) as { schemaVersion: number; totals: { sessions: number } };
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.totals.sessions, 5);

    const md = runCli(['--demo', '--md']);
    assert.match(md, /## 🔥 ctxflame Context Health Report/);

    const htmlOut = path.join(tmp, 'flame.html');
    runCli(['flame', '--demo', '--out', htmlOut]);
    const html = fs.readFileSync(htmlOut, 'utf8');
    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /Context Window Flamegraph/);
    assert.match(html, /Content-Security-Policy/);

    const svgOut = path.join(tmp, 'card.svg');
    runCli(['card', '--demo', '--out', svgOut]);
    const svg = fs.readFileSync(svgOut, 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /RECOVERABLE WASTE/);

    const detectorsOut = runCli(['detectors']);
    assert.match(detectorsOut, /snowball-bloat/);
    assert.match(detectorsOut, /cache-thrash/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
