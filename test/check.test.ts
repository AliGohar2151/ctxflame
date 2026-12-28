import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { auditRepository } from '../src/check.js';

test('auditRepository measures instruction token tax and enforces maxTokens budget', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-check-'));
  try {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'rule '.repeat(400), 'utf8'); // ~500 tokens
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'spec '.repeat(800), 'utf8'); // ~1000 tokens
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}', 'utf8');

    const passResult = auditRepository(dir, { maxTokens: 3000 });
    assert.equal(passResult.passed, true);
    assert.equal(passResult.files.length, 2);
    assert.ok(passResult.unignoredHeavyPaths.includes('package-lock.json'));

    const failResult = auditRepository(dir, { maxTokens: 800 });
    assert.equal(failResult.passed, false);

    // Adding .claudeignore suppresses heavy path warning
    fs.writeFileSync(path.join(dir, '.claudeignore'), 'package-lock.json\n', 'utf8');
    const ignoredResult = auditRepository(dir, { maxTokens: 3000 });
    assert.equal(ignoredResult.unignoredHeavyPaths.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
