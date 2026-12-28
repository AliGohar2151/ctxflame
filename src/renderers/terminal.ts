import { formatTokensCompact, formatUsd } from '../detectors/types.js';
import type { AnalysisReport, HealthGrade, RepoCheckReport, Severity } from '../types.js';

interface Palette {
  reset: string;
  bold: string;
  dim: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  cyan: string;
  gray: string;
  bgDark: string;
}

/**
 * Strips ANSI escape sequences (CSI/OSC) and raw C0/C1 control characters
 * from untrusted trace fields so malicious filenames/project names cannot
 * inject terminal escape codes.
 */
export function sanitizeTerminalText(str: string): string {
  return str
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[@-Z\\-_]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createPalette(useColor: boolean): Palette {
  if (!useColor) {
    return {
      reset: '',
      bold: '',
      dim: '',
      red: '',
      orange: '',
      yellow: '',
      green: '',
      cyan: '',
      gray: '',
      bgDark: '',
    };
  }
  return {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    dim: '\x1b[2m',
    red: '\x1b[38;5;203m',
    orange: '\x1b[38;5;208m',
    yellow: '\x1b[38;5;221m',
    green: '\x1b[38;5;78m',
    cyan: '\x1b[38;5;81m',
    gray: '\x1b[38;5;244m',
    bgDark: '\x1b[48;5;235m',
  };
}

function gradeColor(grade: HealthGrade, p: Palette): string {
  if (grade === 'N/A') return p.gray;
  if (grade === 'A+' || grade === 'A') return p.green;
  if (grade === 'B') return p.cyan;
  if (grade === 'C') return p.yellow;
  return p.red;
}

function severityTag(sev: Severity, p: Palette): string {
  if (sev === 'high') return `${p.red}${p.bold}HIGH${p.reset}`;
  if (sev === 'medium') return `${p.orange}${p.bold}MED ${p.reset}`;
  return `${p.cyan}${p.bold}LOW ${p.reset}`;
}

function renderBar(ratio: number, width: number, fillChar: string, emptyChar: string): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * width);
  return fillChar.repeat(filled) + emptyChar.repeat(Math.max(0, width - filled));
}

function padRight(str: string, width: number): string {
  return str.length >= width ? str.slice(0, width) : str + ' '.repeat(width - str.length);
}

function padLeft(str: string, width: number): string {
  return str.length >= width ? str : ' '.repeat(width - str.length) + str;
}

export function renderTerminalReport(report: AnalysisReport, options: { color?: boolean } = {}): string {
  const useColor = options.color ?? (process.stdout.isTTY === true && !process.env.NO_COLOR);
  const p = createPalette(useColor);
  const lines: string[] = [];

  const t = report.totals;
  const gColor = gradeColor(t.grade, p);
  const demoTag = report.isDemo ? ` ${p.orange}[DEMO DATASET]${p.reset}` : '';
  const scoreDisplay = t.healthScore === null ? 'N/A' : `${t.grade} (${t.healthScore}/100)`;

  lines.push('');
  lines.push(
    `${p.orange}${p.bold}🔥 ctxflame${p.reset}${p.dim} — Context Window Flamegraph & Waste Profiler${p.reset}${demoTag}`,
  );
  lines.push(`${p.gray}${'─'.repeat(74)}${p.reset}`);

  lines.push(
    `  ${p.bold}Context Health:${p.reset} ${gColor}${p.bold}${scoreDisplay}${p.reset}   ` +
      `${p.bold}Est. Spend:${p.reset} ${p.bold}${formatUsd(t.spendUsd)}${p.reset}   ` +
      `${p.bold}Recoverable Waste:${p.reset} ${p.red}${p.bold}${formatUsd(t.recoverableWasteUsd)} (${t.wastePercent.toFixed(1)}%)${p.reset}`,
  );
  lines.push(
    `  ${p.dim}Sessions: ${t.sessions}  •  Turns: ${t.turns}  •  Tokens: ${formatTokensCompact(t.totalTokens)}  •  Cache Hit: ${(t.cacheHitRate * 100).toFixed(1)}%${p.reset}`,
  );
  lines.push('');

  if (report.byAgent.length > 0) {
    lines.push(`${p.bold}Agents Analyzed${p.reset}`);
    for (const a of report.byAgent) {
      const share = t.spendUsd > 0 ? a.spendUsd / t.spendUsd : 0;
      const bar = renderBar(share, 18, '█', '░');
      lines.push(
        `  ${p.cyan}${padRight(sanitizeTerminalText(a.agent), 12)}${p.reset} ` +
          `${p.orange}${bar}${p.reset} ` +
          `${padLeft(formatUsd(a.spendUsd), 8)}  ` +
          `${p.red}waste ${padLeft(formatUsd(a.wasteUsd), 7)}${p.reset}  ` +
          `${p.dim}cache ${padLeft((a.cacheHitRate * 100).toFixed(0) + '%', 4)}  (${a.sessions} sess / ${a.turns} turns)${p.reset}`,
      );
    }
    lines.push('');
  }

  lines.push(`${p.bold}Top Context Leaks & Waste Findings${p.reset}`);
  if (report.findings.length === 0) {
    lines.push(`  ${p.green}✓ No major context waste patterns detected. Clean runs!${p.reset}`);
  } else {
    const shown = report.findings.slice(0, 8);
    for (const f of shown) {
      lines.push(
        `  [${severityTag(f.severity, p)}] ${p.bold}${sanitizeTerminalText(f.title)}${p.reset}  ${p.red}${p.bold}-${formatUsd(f.wastedUsd)}${p.reset}`,
      );
      lines.push(`         ${p.dim}${sanitizeTerminalText(f.summary)}${p.reset}`);
      lines.push(`         ${p.green}↳ Fix:${p.reset} ${sanitizeTerminalText(f.fix)}`);
    }
    if (report.findings.length > shown.length) {
      lines.push(`  ${p.dim}… +${report.findings.length - shown.length} more findings (run 'ctxflame flame' to inspect all)${p.reset}`);
    }
  }
  lines.push('');

  if (report.sessions.length > 0) {
    lines.push(`${p.bold}Session Flame Summary${p.reset}`);
    lines.push(
      `  ${p.dim}${padRight('PROJECT / SESSION', 26)} ${padRight('AGENT', 11)} ${padLeft('GRADE', 6)} ${padLeft('PEAK CTX', 9)} ${padLeft('SPEND', 8)} ${padLeft('WASTE', 8)}${p.reset}`,
    );
    for (const s of report.sessions.slice(0, 6)) {
      const label = `${sanitizeTerminalText(s.project)}/${sanitizeTerminalText(s.id).slice(0, 12)}`;
      const sg = gradeColor(s.grade, p);
      lines.push(
        `  ${padRight(label, 26)} ${p.dim}${padRight(sanitizeTerminalText(s.agent), 11)}${p.reset} ` +
          `${sg}${p.bold}${padLeft(s.grade, 6)}${p.reset} ` +
          `${padLeft(formatTokensCompact(s.peakContextTokens), 9)} ` +
          `${padLeft(formatUsd(s.totalSpendUsd), 8)} ` +
          `${p.red}${padLeft(formatUsd(s.recoverableWasteUsd), 8)}${p.reset}`,
      );
    }
    lines.push('');
  }

  lines.push(`${p.gray}${'─'.repeat(74)}${p.reset}`);
  lines.push(
    `  ${p.dim}Next:${p.reset} ${p.cyan}ctxflame flame${report.isDemo ? ' --demo' : ''}${p.reset} ${p.dim}(interactive HTML flamegraph)${p.reset}  •  ` +
      `${p.cyan}ctxflame card${report.isDemo ? ' --demo' : ''}${p.reset} ${p.dim}(shareable SVG)${p.reset}  •  ` +
      `${p.cyan}ctxflame fix${report.isDemo ? ' --demo' : ''}${p.reset}`,
  );
  if (report.parseWarnings > 0) {
    lines.push(`  ${p.dim}Note: skipped ${report.parseWarnings} malformed or invalid field/line(s).${p.reset}`);
  }
  lines.push('');

  return lines.join('\n');
}

export function renderRepoCheckTerminal(check: RepoCheckReport, options: { color?: boolean } = {}): string {
  const useColor = options.color ?? (process.stdout.isTTY === true && !process.env.NO_COLOR);
  const p = createPalette(useColor);
  const lines: string[] = [];

  lines.push('');
  lines.push(`${p.orange}${p.bold}🔥 ctxflame check${p.reset}${p.dim} — Repository Agent Instruction Budget Audit${p.reset}`);
  lines.push(`${p.gray}${'─'.repeat(74)}${p.reset}`);

  const statusText = check.passed
    ? `${p.green}${p.bold}PASS${p.reset}`
    : `${p.red}${p.bold}FAIL (exceeds ${formatTokensCompact(check.maxTokens)} token budget)${p.reset}`;

  lines.push(
    `  ${p.bold}Status:${p.reset} ${statusText}   ` +
      `${p.bold}Startup Tax:${p.reset} ${p.bold}${formatTokensCompact(check.totalInstructionTokens)} tokens/turn${p.reset}   ` +
      `${p.bold}Est. Team Cost:${p.reset} ${p.yellow}${formatUsd(check.estimatedMonthlyTeamTaxUsd)}/mo${p.reset}`,
  );
  lines.push('');

  if (check.files.length === 0) {
    lines.push(`  ${p.dim}No agent instruction files (CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules) found.${p.reset}`);
  } else {
    lines.push(`${p.bold}Instruction Files Scanned${p.reset}`);
    for (const f of check.files) {
      const badge =
        f.status === 'bloat'
          ? `${p.red}BLOAT${p.reset}`
          : f.status === 'warn'
            ? `${p.yellow}WARN ${p.reset}`
            : `${p.green}OK   ${p.reset}`;
      lines.push(
        `  [${badge}] ${padRight(sanitizeTerminalText(f.relativePath), 38)} ${padLeft(formatTokensCompact(f.estimatedTokens) + ' tok', 11)} ${p.dim}(${(f.bytes / 1024).toFixed(1)} KB)${p.reset}`,
      );
    }
  }

  if (check.unignoredHeavyPaths.length > 0) {
    lines.push('');
    lines.push(`${p.yellow}${p.bold}Unignored Heavy Paths Detected${p.reset} ${p.dim}(missing from .claudeignore / .geminiignore)${p.reset}`);
    for (const hp of check.unignoredHeavyPaths) {
      lines.push(`  • ${sanitizeTerminalText(hp)}`);
    }
  }

  if (check.recommendations.length > 0) {
    lines.push('');
    lines.push(`${p.bold}Recommendations${p.reset}`);
    for (const rec of check.recommendations) {
      lines.push(`  ${p.green}↳${p.reset} ${sanitizeTerminalText(rec)}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
