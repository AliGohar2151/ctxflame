#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { analyzeSessions } from './analyzer.js';
import { auditRepository } from './check.js';
import { buildDemoSessions } from './demo.js';
import { DETECTORS } from './detectors/index.js';
import { formatUsd } from './detectors/types.js';
import { discoverSessions } from './parsers/index.js';
import { renderFlamegraphHtml } from './renderers/flamegraphHtml.js';
import { renderMarkdownReport, renderRepoCheckMarkdown } from './renderers/markdown.js';
import { renderSvgHealthCard } from './renderers/svgCard.js';
import { renderRepoCheckTerminal, renderTerminalReport } from './renderers/terminal.js';
import type { AgentKind, AnalysisReport } from './types.js';

const VERSION = '0.1.0';

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        const valueFlags = new Set(['agent', 'since', 'project', 'dir', 'input', 'out', 'max-tokens']);
        if (valueFlags.has(key) && next && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else if (arg === '-v' || arg === '-V') {
      flags.version = true;
    } else if (arg === '-o') {
      const next = argv[i + 1];
      if (next) {
        flags.out = next;
        i++;
      }
    } else {
      positionals.push(arg);
    }
  }

  const knownCommands = new Set(['report', 'flame', 'card', 'fix', 'check', 'detectors']);
  const first = positionals[0];
  if (first && knownCommands.has(first)) {
    return { command: first, positionals: positionals.slice(1), flags };
  }
  return { command: 'report', positionals, flags };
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
  --agent <name>     Filter agent: all | claude-code | codex | gemini-cli (default: all)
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

function normalizeAgentFlag(val: string | boolean | undefined): AgentKind | 'all' {
  if (typeof val !== 'string') return 'all';
  const v = val.toLowerCase();
  if (v === 'claude' || v === 'claude-code') return 'claude-code';
  if (v === 'codex') return 'codex';
  if (v === 'gemini' || v === 'gemini-cli') return 'gemini-cli';
  if (v === 'generic') return 'generic';
  return 'all';
}

function loadReport(flags: Record<string, string | boolean>): AnalysisReport {
  if (flags.demo === true) {
    return analyzeSessions(buildDemoSessions(), { isDemo: true });
  }

  const discoverOpts: Parameters<typeof discoverSessions>[0] = {
    agent: normalizeAgentFlag(flags.agent),
  };
  if (typeof flags.dir === 'string') discoverOpts.dir = flags.dir;
  if (typeof flags.input === 'string') discoverOpts.inputFile = flags.input;
  if (typeof flags.since === 'string') discoverOpts.since = flags.since;
  if (typeof flags.project === 'string') discoverOpts.project = flags.project;

  const sessions = discoverSessions(discoverOpts);
  return analyzeSessions(sessions, { isDemo: false });
}

function appendGithubSummary(markdown: string): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    fs.appendFileSync(summaryPath, `\n${markdown}\n`, 'utf8');
  } catch {
    // Ignore if summary file cannot be written
  }
}

function main(): void {
  const parsed = parseArgs(process.argv.slice(2));
  const { command, positionals, flags } = parsed;

  if (flags.version === true) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (flags.help === true) {
    printHelp();
    return;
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
    const maxTokens = typeof flags['max-tokens'] === 'string' ? Number(flags['max-tokens']) : 4_000;
    const result = auditRepository(targetDir, {
      maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 4_000,
    });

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
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, html, 'utf8');
    process.stdout.write(`🔥 Wrote interactive Context Flamegraph to ${outPath}\n`);
    if (flags.open === true) {
      openInBrowser(outPath);
    }
    return;
  }

  if (command === 'card') {
    const outPath = typeof flags.out === 'string' ? flags.out : 'ctxflame-card.svg';
    const svg = renderSvgHealthCard(report);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, svg, 'utf8');
    process.stdout.write(`🔥 Wrote shareable SVG Health Card to ${outPath}\n`);
    return;
  }

  if (command === 'fix') {
    if (flags.json === true) {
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

    if (flags.apply === true) {
      const ignoreFix = report.fixes.find((f) => f.category === 'ignore-file' && f.snippet);
      if (ignoreFix?.snippet) {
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
          process.stdout.write(`  ✓ Appended ${additions.length} entries to ${targetFile}\n\n`);
        } else {
          process.stdout.write(`  ✓ ${targetFile} already contains all recommended ignore entries.\n\n`);
        }
      }
    }
    return;
  }

  // Default: report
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

main();
