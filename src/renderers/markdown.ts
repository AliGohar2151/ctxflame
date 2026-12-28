import { formatTokensCompact, formatUsd } from '../detectors/types.js';
import type { AnalysisReport, RepoCheckReport } from '../types.js';

/**
 * Escapes untrusted text for safe embedding inside GitHub-Flavored Markdown
 * tables and summaries (prevents raw HTML injection and table row breakouts).
 */
export function escapeMarkdown(str: string): string {
  return str
    .replace(/\r?\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`');
}

export function renderMarkdownReport(report: AnalysisReport): string {
  const t = report.totals;
  const lines: string[] = [];
  const scoreDisplay = t.healthScore === null ? 'N/A' : `${t.grade} (${t.healthScore}/100)`;

  lines.push(`## 🔥 ctxflame Context Health Report${report.isDemo ? ' (Demo)' : ''}`);
  lines.push('');
  lines.push(
    `| Context Health | Est. Spend | Recoverable Waste | Cache Hit Rate | Sessions / Turns |`,
  );
  lines.push(`| :--- | ---: | ---: | ---: | ---: |`);
  lines.push(
    `| **${scoreDisplay}** | ${formatUsd(t.spendUsd)} | **${formatUsd(t.recoverableWasteUsd)}** (${t.wastePercent.toFixed(1)}%) | ${(t.cacheHitRate * 100).toFixed(1)}% | ${t.sessions} / ${t.turns} |`,
  );
  lines.push('');

  if (report.findings.length > 0) {
    lines.push('### Top Context Leaks');
    lines.push('');
    lines.push('| Severity | Detector | Finding | Est. Waste | Recommended Fix |');
    lines.push('| :--- | :--- | :--- | ---: | :--- |');
    for (const f of report.findings.slice(0, 12)) {
      lines.push(
        `| \`${f.severity.toUpperCase()}\` | \`${f.detector}\` | ${escapeMarkdown(f.title)} | **${formatUsd(f.wastedUsd)}** | ${escapeMarkdown(f.fix)} |`,
      );
    }
    lines.push('');
  }

  if (report.fixes.length > 0) {
    lines.push('### Prioritized Fix Playbook');
    lines.push('');
    for (const fix of report.fixes) {
      lines.push(
        `- **${escapeMarkdown(fix.title)}** (~${formatUsd(fix.estimatedSavingsUsd)} saved): ${escapeMarkdown(fix.action)}`,
      );
    }
    lines.push('');
  }

  lines.push('_Generated locally by [ctxflame](https://github.com/AliGohar2151/ctxflame) — 0 runtime deps._');
  return lines.join('\n');
}

export function renderRepoCheckMarkdown(check: RepoCheckReport): string {
  const lines: string[] = [];
  lines.push(`## 🔥 ctxflame Repository Instruction Budget Audit`);
  lines.push('');
  lines.push(
    `**Status:** ${check.passed ? '✅ PASS' : '❌ FAIL'} · **Total Startup Tax:** \`${formatTokensCompact(check.totalInstructionTokens)} tokens/turn\` (limit: \`${formatTokensCompact(check.maxTokens)}\`) · **Est. Team Tax:** \`${formatUsd(check.estimatedMonthlyTeamTaxUsd)}/mo\``,
  );
  lines.push('');

  if (check.files.length > 0) {
    lines.push('| File | Est. Tokens | Size | Status |');
    lines.push('| :--- | ---: | ---: | :--- |');
    for (const f of check.files) {
      lines.push(
        `| \`${escapeMarkdown(f.relativePath)}\` | ${formatTokensCompact(f.estimatedTokens)} | ${(f.bytes / 1024).toFixed(1)} KB | \`${f.status.toUpperCase()}\` |`,
      );
    }
    lines.push('');
  }

  if (check.unignoredHeavyPaths.length > 0) {
    lines.push(
      `**Unignored heavy paths:** ${check.unignoredHeavyPaths.map((p) => `\`${escapeMarkdown(p)}\``).join(', ')}`,
    );
    lines.push('');
  }

  return lines.join('\n');
}
