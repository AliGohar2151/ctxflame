import * as fs from 'node:fs';
import * as path from 'node:path';
import { estimateTokens, getModelPricing } from './pricing.js';
import type { InstructionFileAudit, RepoCheckReport } from './types.js';

const STATIC_INSTRUCTION_FILES = [
  'CLAUDE.md',
  'AGENTS.md',
  'GEMINI.md',
  '.cursorrules',
  '.github/copilot-instructions.md',
  '.windsurfrules',
];

const HEAVY_PATH_CANDIDATES = [
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'Cargo.lock',
  'poetry.lock',
  'dist',
  'build',
  '.next',
];

function collectDirectoryMarkdown(rootDir: string, relDir: string, exts: string[]): string[] {
  const abs = path.join(rootDir, relDir);
  if (!fs.existsSync(abs)) return [];
  const results: string[] = [];
  try {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
        results.push(path.join(relDir, entry.name));
      }
    }
  } catch {
    // Ignore unreadable directories
  }
  return results;
}

function globToRegex(pattern: string): RegExp {
  let escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  escaped = escaped.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

export function matchesIgnorePattern(candidate: string, rawPattern: string): boolean {
  let pat = rawPattern.trim().replace(/\\/g, '/');
  if (!pat || pat.startsWith('#') || pat.startsWith('!')) return false;

  // Strip leading ./, leading /, leading **/, and trailing /**, /*, /
  pat = pat.replace(/^\.\//, '').replace(/^\/+/, '');
  while (pat.startsWith('**/')) {
    pat = pat.slice(3);
  }
  pat = pat.replace(/\/\*\*$/, '').replace(/\/\*$/, '').replace(/\/+$/, '');
  if (!pat) return false;

  const normCandidate = candidate.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (pat === normCandidate) return true;
  if (globToRegex(pat).test(normCandidate)) return true;
  if (normCandidate.includes('/') && globToRegex(pat).test(path.posix.basename(normCandidate))) {
    return true;
  }
  return false;
}

function readIgnorePatterns(rootDir: string): string[] {
  const patterns: string[] = [];
  for (const ignoreName of ['.claudeignore', '.geminiignore', '.cursorignore']) {
    const full = path.join(rootDir, ignoreName);
    if (!fs.existsSync(full)) continue;
    try {
      const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const clean = raw.trim();
        if (clean && !clean.startsWith('#')) patterns.push(clean);
      }
    } catch {
      // Ignore unreadable ignore file
    }
  }
  return patterns;
}

export function auditRepository(rootDir: string, options: { maxTokens?: number } = {}): RepoCheckReport {
  const resolvedRoot = path.resolve(rootDir);

  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Target directory does not exist: ${rootDir}`);
  }
  const rootStat = fs.statSync(resolvedRoot);
  if (!rootStat.isDirectory()) {
    throw new Error(`Target path is not a directory: ${rootDir}`);
  }

  const maxTokens = options.maxTokens ?? 4_000;
  if (typeof maxTokens !== 'number' || !Number.isFinite(maxTokens) || maxTokens <= 0) {
    throw new Error(`Invalid --max-tokens value "${String(maxTokens)}": must be a positive number.`);
  }

  const candidateRelPaths = [
    ...STATIC_INSTRUCTION_FILES,
    ...collectDirectoryMarkdown(resolvedRoot, '.claude/rules', ['.md']),
    ...collectDirectoryMarkdown(resolvedRoot, '.cursor/rules', ['.md', '.mdc']),
  ];

  const files: InstructionFileAudit[] = [];
  let totalInstructionTokens = 0;

  for (const rel of candidateRelPaths) {
    const abs = path.join(resolvedRoot, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      const content = fs.readFileSync(abs, 'utf8');
      const tokens = estimateTokens(content);
      totalInstructionTokens += tokens;
      const status: InstructionFileAudit['status'] =
        tokens >= 2_500 ? 'bloat' : tokens >= 1_200 ? 'warn' : 'ok';

      const audit: InstructionFileAudit = {
        relativePath: rel.replace(/\\/g, '/'),
        bytes: stat.size,
        estimatedTokens: tokens,
        status,
      };
      if (status === 'bloat') {
        audit.note = 'Loaded on every turn — consider moving deep reference docs to on-demand files.';
      }
      files.push(audit);
    } catch {
      // Ignore unreadable file
    }
  }

  files.sort((a, b) => b.estimatedTokens - a.estimatedTokens);

  const ignorePatterns = readIgnorePatterns(resolvedRoot);
  const unignoredHeavyPaths: string[] = [];
  for (const candidate of HEAVY_PATH_CANDIDATES) {
    const abs = path.join(resolvedRoot, candidate);
    const isIgnored = ignorePatterns.some((pat) => matchesIgnorePattern(candidate, pat));
    if (fs.existsSync(abs) && !isIgnored) {
      unignoredHeavyPaths.push(candidate);
    }
  }

  // Estimate monthly team tax for 5 developers × 40 agent turns/day × 22 workdays = 4,400 turns/month
  const sonnet = getModelPricing('claude-sonnet-4-5');
  const monthlyTurns = 4_400;
  const blendedPerM = sonnet.cacheWritePerM * 0.2 + sonnet.cacheReadPerM * 0.8;
  const estimatedMonthlyTeamTaxUsd = ((totalInstructionTokens * monthlyTurns) / 1_000_000) * blendedPerM;

  const recommendations: string[] = [];
  if (totalInstructionTokens > maxTokens) {
    recommendations.push(
      `Trim instruction files below ${maxTokens} tokens (currently ${totalInstructionTokens}); move long examples into docs/ so agents only load them when needed.`,
    );
  }
  if (unignoredHeavyPaths.length > 0) {
    recommendations.push(
      `Add ${unignoredHeavyPaths.join(', ')} to .claudeignore / .geminiignore to prevent Snowball Context Bloat.`,
    );
  }
  if (files.length === 0) {
    recommendations.push(
      'Optional: add a concise (<600 token) AGENTS.md or CLAUDE.md with build/test commands to reduce exploratory file reads.',
    );
  }

  return {
    rootDir: resolvedRoot,
    maxTokens,
    passed: totalInstructionTokens <= maxTokens,
    totalInstructionTokens,
    estimatedMonthlyTeamTaxUsd,
    files,
    unignoredHeavyPaths,
    recommendations,
  };
}
