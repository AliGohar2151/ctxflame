import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { auditRepository, matchesIgnorePattern } from '../src/check.js';

test('auditRepository measures instruction token tax and enforces maxTokens budget', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-check-'));
  try {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'rule '.repeat(400), 'utf8');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'spec '.repeat(800), 'utf8');
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}', 'utf8');

    const passResult = auditRepository(dir, { maxTokens: 3000 });
    assert.equal(passResult.passed, true);
    assert.equal(passResult.files.length, 2);
    assert.ok(passResult.unignoredHeavyPaths.includes('package-lock.json'));

    const failResult = auditRepository(dir, { maxTokens: 800 });
    assert.equal(failResult.passed, false);

    // Glob ignore patterns: leading /, **/, trailing /** (Issue #2)
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.mkdirSync(path.join(dir, 'build'));
    fs.writeFileSync(path.join(dir, '.claudeignore'), '**/dist/\n/package-lock.json\nbuild/**\n', 'utf8');
    const ignoredResult = auditRepository(dir, { maxTokens: 3000 });
    assert.equal(ignoredResult.unignoredHeavyPaths.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRepository throws on nonexistent path, non-directory path, and invalid maxTokens (Issue #2)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxflame-check-err-'));
  try {
    const missingPath = path.join(dir, 'does-not-exist-xyz');
    assert.throws(() => auditRepository(missingPath), /does not exist/i);

    const filePath = path.join(dir, 'file.txt');
    fs.writeFileSync(filePath, 'hello', 'utf8');
    assert.throws(() => auditRepository(filePath), /not a directory/i);

    assert.throws(() => auditRepository(dir, { maxTokens: 0 }), /Invalid --max-tokens/i);
    assert.throws(() => auditRepository(dir, { maxTokens: -5 }), /Invalid --max-tokens/i);
    assert.throws(() => auditRepository(dir, { maxTokens: Number.NaN }), /Invalid --max-tokens/i);

    assert.equal(matchesIgnorePattern('dist', '**/dist/'), true);
    assert.equal(matchesIgnorePattern('package-lock.json', '/package-lock.json'), true);
    assert.equal(matchesIgnorePattern('build', './build/**'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
