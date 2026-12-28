#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { analyzeSessions } from './analyzer.js';
import { auditRepository } from './check.js';
import { buildDemoSessions } from './demo.js';
import { DETECTORS } from './detectors/index.js';
import { formatUsd } from './detectors/types.js';
import { discoverSessions, filterSessions, parseSinceFilter } from './parsers/index.js';
import { renderFlamegraphHtml } from './renderers/flamegraphHtml.js';
import { renderMarkdownReport, renderRepoCheckMarkdown } from './renderers/markdown.js';
import { renderSvgHealthCard } from './renderers/svgCard.js';
import { renderRepoCheckTerminal, renderTerminalReport } from './renderers/terminal.js';
import type { AgentKind, AnalysisReport } from './types.js';

const VERSION = '0.1.1';

const KNOWN_COMMANDS = new Set(['report', 'flame', 'card', 'fix', 'check', 'detectors']);
const VALUE_FLAGS = new Set(['agent', 'since', 'project', 'dir', 'input', 'out', 'max-tokens']);
const BOOLEAN_FLAGS = new Set([
  'demo',
  'open',
  'github-summary',
  'json',
  'md',
  'no-color',
  'apply',
  'version',
  'help',
]);
const VALID_AGENTS: Record<string, AgentKind | 'all'> = {
  all: 'all',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  codex: 'codex',
  gemini: 'gemini-cli',
  'gemini-cli': 'gemini-cli',
  generic: 'generic',
};

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      const key = eqIdx !== -1 ? arg.slice(2, eqIdx) : arg.slice(2);
      if (VALUE_FLAGS.has(key)) {
        if (eqIdx !== -1) {
          const val = arg.slice(eqIdx + 1);
          if (!val) throw new CliError(`Flag --${key} requires a non-empty value.`);
          flags[key] = val;
        } else {
          const next = argv[i + 1];
          if (!next || next.startsWith('-')) {
            throw new CliError(`Flag --${key} requires a value.`);
          }
          flags[key] = next;
          i++;
        }
      } else if (BOOLEAN_FLAGS.has(key)) {
        if (eqIdx !== -1) {
          throw new CliError(`Flag --${key} does not accept a value.`);
        }
        flags[key] = true;
      } else {
        throw new CliError(`Unknown flag: --${key}. Run 'ctxflame --help' for usage.`);
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      const chars = arg.slice(1);
      for (let j = 0; j < chars.length; j++) {
        const ch = chars[j]!;
        if (ch === 'h') {
          flags.help = true;
        } else if (ch === 'v' || ch === 'V') {
          flags.version = true;
        } else if (ch === 'o') {
          if (j < chars.length - 1) {
            flags.out = chars.slice(j + 1);
            break;
          }
          const next = argv[i + 1];
          if (!next || next.startsWith('-')) {
            throw new CliError('Flag -o requires an output path.');
          }
          flags.out = next;
          i++;
        } else {
          throw new CliError(`Unknown short flag: -${ch}. Run 'ctxflame --help' for usage.`);
        }
      }
    } else {
      positionals.push(arg);
    }
  }

  // Help and version short-circuit command/positional validation
  if (flags.help === true || flags.version === true) {
    return { command: 'report', positionals, flags };
  }

  const first = positionals[0];
  if (!first) {
    return { command: 'report', positionals: [], flags };
  }
  if (KNOWN_COMMANDS.has(first)) {
    const rest = positionals.slice(1);
    if (first === 'check') {
      if (rest.length > 1) {
        throw new CliError(`Unexpected extra argument(s) for 'check': ${rest.slice(1).join(' ')}`);
      }
    } else if (rest.length > 0) {
      throw new CliError(`Unexpected argument(s) for '${first}': ${rest.join(' ')}`);
    }
    return { command: first, positionals: rest, flags };
  }

  throw new CliError(
    `Unknown command: "${first}". Available commands: report, flame, card, fix, check, detectors. Run 'ctxflame --help' for usage.`,
  );
}

function printHelp(): void {
  const help = `
🔥 ctxflame v${VERSION} — Context Window Flamegraph & Waste Profiler for AI Coding Agents

Usage:
  ctxflame [command] [options]

Commands:
  report (default)   Scan local agent logs and print terminal Context Health report
  flame              Generate an interactive, offline HTML Context Flamegraph dashboard
  card               Generate a shareable dark-mode SVG Context Health Card
  fix                Print concrete .claudeignore / rule fixes (--apply writes .claudeignore)
  check [dir]        Audit repo agent instruction files (CLAUDE.md, AGENTS.md, etc.) for CI
  detectors          List all built-in waste detectors and their formulas

Options:
  --demo             Run on the built-in multi-agent sample dataset (try in 3 seconds!)
  --agent <name>     Filter agent: all | claude-code | codex | gemini-cli | generic (default: all)
  --since <window>   Filter sessions by recency (e.g. 7d, 30d, 24h, 2026-12-01)
  --project <name>   Filter sessions by project name substring
  --dir <path>       Override log scan directory
  --input <file>     Analyze a single JSON/JSONL session file
  --out, -o <file>   Output path for 'flame' (.html) or 'card' (.svg)
  --open             Open generated HTML flamegraph in the default browser
  --max-tokens <n>   Token budget ceiling for 'check' command (default: 4000)
  --github-summary   Append Markdown summary to $GITHUB_STEP_SUMMARY (for CI)
  --json             Output structured JSON (schemaVersion: 1)
  --md               Output GitHub-Flavored Markdown report
  --no-color         Disable ANSI color output
  -v, --version      Print version
  -h, --help         Show this help message

Examples:
  npx --yes --allow-git=all github:AliGohar2151/ctxflame --demo
  npx --yes --allow-git=all github:AliGohar2151/ctxflame flame --demo --out ctxflame-report.html
  npx --yes --allow-git=all github:AliGohar2151/ctxflame card --demo --out ctxflame-card.svg
  ctxflame --agent claude-code --since 7d
  ctxflame check . --max-tokens 4000
`;
  process.stdout.write(help.trimStart());
}

function openInBrowser(filePath: string): void {
  const abs = path.resolve(filePath);
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', abs] : [abs];
  const child = execFile(cmd, args, () => {
    // Best-effort browser open; ignore errors in headless environments
  });
  child.unref();
}

function parseAgentFlag(val: string | boolean | undefined): AgentKind | 'all' {
  if (val === undefined) return 'all';
  if (typeof val !== 'string') throw new CliError('Flag --agent requires a value.');
  const normalized = VALID_AGENTS[val.toLowerCase()];
  if (!normalized) {
    throw new CliError(
      `Invalid --agent value "${val}". Expected one of: all, claude-code, codex, gemini-cli, generic.`,
    );
  }
  return normalized;
}

function validateSinceFlag(val: string | boolean | undefined): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'string') throw new CliError('Flag --since requires a value.');
  if (parseSinceFilter(val) === null) {
    throw new CliError(`Invalid --since value "${val}". Use e.g. 7d, 24h, 30m, or YYYY-MM-DD.`);
  }
  return val;
}

function writeOutputFileSafe(outPath: string, content: string): void {
  const resolved = path.resolve(outPath);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    throw new CliError(`Output path is a directory, expected a file path: ${outPath}`);
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content, 'utf8');
}

function loadReport(flags: Record<string, string | boolean>): AnalysisReport {
  const agent = parseAgentFlag(flags.agent);
  const since = validateSinceFlag(flags.since);
  const project = typeof flags.project === 'string' ? flags.project : undefined;

  if (flags.demo === true) {
    if (typeof flags.input === 'string' || typeof flags.dir === 'string') {
      throw new CliError('Cannot combine --demo with --input or --dir.');
    }
    const filterOpts: Parameters<typeof filterSessions>[1] = { agent };
    if (since) filterOpts.since = since;
    if (project) filterOpts.project = project;
    const filteredDemo = filterSessions(buildDemoSessions(), filterOpts);
    return analyzeSessions(filteredDemo, { isDemo: true });
  }

  if (typeof flags.input === 'string' && typeof flags.dir === 'string') {
    throw new CliError('Cannot combine --input with --dir.');
  }

  const discoverOpts: Parameters<typeof discoverSessions>[0] = { agent };
  if (typeof flags.dir === 'string') discoverOpts.dir = flags.dir;
  if (typeof flags.input === 'string') discoverOpts.inputFile = flags.input;
  if (since) discoverOpts.since = since;
  if (project) discoverOpts.project = project;

  const sessions = discoverSessions(discoverOpts);
  return analyzeSessions(sessions, { isDemo: false });
}

function appendGithubSummary(markdown: string): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    fs.appendFileSync(summaryPath, `\n${markdown}\n`, 'utf8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Warning: failed to write $GITHUB_STEP_SUMMARY (${msg})\n`);
  }
}

function applyIgnoreFixes(report: AnalysisReport): { file: string; added: number } | null {
  const ignoreFix = report.fixes.find((f) => f.category === 'ignore-file' && f.snippet);
  if (!ignoreFix?.snippet) return null;

  const targetFile = path.resolve('.claudeignore');
  const existing = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
  const existingSet = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
  const additions = ignoreFix.snippet
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !existingSet.has(l));
  if (additions.length > 0) {
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(targetFile, `${prefix}${additions.join('\n')}\n`, 'utf8');
  }
  return { file: targetFile, added: additions.length };
}

function run(): void {
  const parsed = parseArgs(process.argv.slice(2));
  const { command, positionals, flags } = parsed;

  if (flags.help === true) {
    printHelp();
    return;
  }
  if (flags.version === true) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  if (flags.json === true && flags.md === true) {
    throw new CliError('Cannot combine --json and --md.');
  }

  const colorOpt = flags['no-color'] === true ? false : undefined;

  if (command === 'detectors') {
    if (flags.json === true) {
      process.stdout.write(
        `${JSON.stringify(
          DETECTORS.map((d) => ({
            id: d.id,
            name: d.name,
            description: d.description,
            formula: d.formula,
          })),
          null,
          2,
        )}\n`,
      );
      return;
    }
    process.stdout.write('\n🔥 ctxflame Waste Detectors (6 deterministic offline rules)\n');
    process.stdout.write(`${'─'.repeat(72)}\n`);
    for (const d of DETECTORS) {
      process.stdout.write(`  • ${d.id} — ${d.name}\n`);
      process.stdout.write(`    ${d.description}\n`);
      process.stdout.write(`    Formula: ${d.formula}\n\n`);
    }
    return;
  }

  if (command === 'check') {
    const targetDir = positionals[0] ?? '.';
    let maxTokens = 4_000;
    if (flags['max-tokens'] !== undefined) {
      const raw = String(flags['max-tokens']);
      const parsedNum = Number(raw);
      if (!/^\d+(\.\d+)?$/.test(raw) || !Number.isFinite(parsedNum) || parsedNum <= 0) {
        throw new CliError(`Invalid --max-tokens value "${raw}": must be a positive number.`);
      }
      maxTokens = Math.round(parsedNum);
    }

    const result = auditRepository(targetDir, { maxTokens });

    if (flags['github-summary'] === true) {
      appendGithubSummary(renderRepoCheckMarkdown(result));
    }

    if (flags.json === true) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (flags.md === true) {
      process.stdout.write(`${renderRepoCheckMarkdown(result)}\n`);
    } else {
      process.stdout.write(
        renderRepoCheckTerminal(result, colorOpt !== undefined ? { color: colorOpt } : {}),
      );
    }

    if (!result.passed) {
      process.exitCode = 1;
    }
    return;
  }

  const report = loadReport(flags);

  if (report.totals.sessions === 0 && !report.isDemo && flags.json !== true && flags.md !== true) {
    process.stdout.write('\n🔥 ctxflame — No local agent transcripts found.\n\n');
    process.stdout.write('  Checked default locations:\n');
    process.stdout.write('    • Claude Code: ~/.claude/projects/**/*.jsonl\n');
    process.stdout.write('    • Codex CLI:   ~/.codex/sessions/**/rollout-*.jsonl\n');
    process.stdout.write('    • Gemini CLI:  ~/.gemini/tmp/*/chats/*.{json,jsonl}\n\n');
    process.stdout.write('  Try the built-in multi-agent demo right now:\n');
    process.stdout.write('    npx --yes --allow-git=all github:AliGohar2151/ctxflame --demo\n');
    process.stdout.write('    npx --yes --allow-git=all github:AliGohar2151/ctxflame flame --demo\n\n');
    return;
  }

  if (command === 'flame') {
    const outPath = typeof flags.out === 'string' ? flags.out : 'ctxflame-report.html';
    const html = renderFlamegraphHtml(report);
    writeOutputFileSafe(outPath, html);
    process.stdout.write(`🔥 Wrote interactive Context Flamegraph to ${outPath}\n`);
    if (flags.open === true) {
      openInBrowser(outPath);
    }
    return;
  }

  if (command === 'card') {
    const outPath = typeof flags.out === 'string' ? flags.out : 'ctxflame-card.svg';
    const svg = renderSvgHealthCard(report);
    writeOutputFileSafe(outPath, svg);
    process.stdout.write(`🔥 Wrote shareable SVG Health Card to ${outPath}\n`);
    return;
  }

  if (command === 'fix') {
    const applied = flags.apply === true ? applyIgnoreFixes(report) : null;

    if (flags.json === true) {
      if (applied) {
        process.stderr.write(
          applied.added > 0
            ? `Applied ${applied.added} ignore entry(s) to ${applied.file}\n`
            : `${applied.file} already contains all recommended ignore entries.\n`,
        );
      }
      process.stdout.write(`${JSON.stringify(report.fixes, null, 2)}\n`);
      return;
    }

    process.stdout.write('\n🔥 ctxflame Fix Playbook\n');
    process.stdout.write(`${'─'.repeat(72)}\n`);
    if (report.fixes.length === 0) {
      process.stdout.write('  ✓ No context leaks found to fix.\n\n');
      return;
    }
    for (const fix of report.fixes) {
      process.stdout.write(`  • ${fix.title} (est. savings: ${formatUsd(fix.estimatedSavingsUsd)})\n`);
      process.stdout.write(`    ${fix.action}\n`);
      if (fix.snippet) {
        process.stdout.write('\n    Suggested snippet:\n');
        for (const line of fix.snippet.trimEnd().split('\n')) {
          process.stdout.write(`      ${line}\n`);
        }
      }
      process.stdout.write('\n');
    }

    if (applied) {
      if (applied.added > 0) {
        process.stdout.write(`  ✓ Appended ${applied.added} entries to ${applied.file}\n\n`);
      } else {
        process.stdout.write(`  ✓ ${applied.file} already contains all recommended ignore entries.\n\n`);
      }
    }
    return;
  }

  if (flags['github-summary'] === true) {
    appendGithubSummary(renderMarkdownReport(report));
  }

  if (flags.json === true) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (flags.md === true) {
    process.stdout.write(`${renderMarkdownReport(report)}\n`);
  } else {
    process.stdout.write(
      renderTerminalReport(report, colorOpt !== undefined ? { color: colorOpt } : {}),
    );
  }
}

try {
  run();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
}
