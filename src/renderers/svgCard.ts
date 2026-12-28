import { formatTokensCompact, formatUsd } from '../detectors/types.js';
import type { AnalysisReport, HealthGrade } from '../types.js';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function gradeAccent(grade: HealthGrade): string {
  if (grade === 'N/A') return '#64748b';
  if (grade === 'A+' || grade === 'A') return '#22c55e';
  if (grade === 'B') return '#38bdf8';
  if (grade === 'C') return '#f59e0b';
  return '#f97316';
}

function truncateText(str: string, max: number): string {
  return str.length <= max ? str : `${str.slice(0, max - 1)}…`;
}

/**
 * Generates a crisp, dark-mode shareable SVG Health Card (760x290) suitable
 * for GitHub READMEs, PR summaries, and social posts.
 */
export function renderSvgHealthCard(report: AnalysisReport): string {
  const t = report.totals;
  const accent = gradeAccent(t.grade);
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const scoreRatio = t.healthScore === null ? 0 : Math.max(0.05, Math.min(1, t.healthScore / 100));
  const dashOffset = circumference * (1 - scoreRatio);
  const scoreSubtext = t.healthScore === null ? 'no data' : `${t.healthScore}/100`;

  const topFindings = report.findings.slice(0, 3);
  const agentsList = report.byAgent.map((a) => a.agent).join(' · ') || 'local traces';

  const findingsSvg =
    topFindings.length === 0
      ? `<text x="24" y="218" fill="#86efac" font-size="13" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">✓ Zero major context leaks detected across ${t.sessions} session(s)</text>`
      : topFindings
          .map((f, idx) => {
            const y = 196 + idx * 26;
            const dotColor = f.severity === 'high' ? '#ef4444' : f.severity === 'medium' ? '#f97316' : '#38bdf8';
            const title = escapeXml(truncateText(f.title, 62));
            const cost = escapeXml(`-${formatUsd(f.wastedUsd)}`);
            return `
    <g transform="translate(24, ${y})">
      <circle cx="5" cy="-4" r="4" fill="${dotColor}" />
      <text x="18" y="0" fill="#e2e8f0" font-size="12.5" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">${title}</text>
      <text x="712" y="0" text-anchor="end" fill="#fb923c" font-size="12.5" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${cost}</text>
    </g>`;
          })
          .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="292" viewBox="0 0 760 292" role="img" aria-label="ctxflame Context Health Card">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b0f19" />
      <stop offset="100%" stop-color="#131926" />
    </linearGradient>
    <linearGradient id="flame" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f97316" />
      <stop offset="100%" stop-color="#ef4444" />
    </linearGradient>
  </defs>

  <rect x="1" y="1" width="758" height="290" rx="16" fill="url(#bg)" stroke="#243045" stroke-width="1.5" />
  <rect x="1" y="1" width="758" height="4" rx="2" fill="url(#flame)" />

  <!-- Header -->
  <text x="24" y="38" fill="#fb923c" font-size="18" font-weight="800" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">ctxflame</text>
  <text x="112" y="38" fill="#94a3b8" font-size="13" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">Context Window Health &amp; Snowball Tax Report</text>
  <text x="736" y="38" text-anchor="end" fill="#64748b" font-size="11.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(agentsList)}</text>

  <!-- Score Ring -->
  <g transform="translate(80, 108)">
    <circle cx="0" cy="0" r="${radius}" fill="none" stroke="#1e293b" stroke-width="9" />
    <circle cx="0" cy="0" r="${radius}" fill="none" stroke="${accent}" stroke-width="9"
      stroke-dasharray="${circumference.toFixed(1)}"
      stroke-dashoffset="${dashOffset.toFixed(1)}"
      stroke-linecap="round" transform="rotate(-90)" />
    <text x="0" y="-2" text-anchor="middle" fill="#f8fafc" font-size="26" font-weight="800" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(t.grade)}</text>
    <text x="0" y="18" text-anchor="middle" fill="#94a3b8" font-size="12" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(scoreSubtext)}</text>
  </g>

  <!-- KPI Cards -->
  <g transform="translate(154, 62)">
    <rect x="0" y="0" width="136" height="86" rx="10" fill="#111827" stroke="#1f2937" />
    <text x="14" y="24" fill="#94a3b8" font-size="11" font-weight="600" font-family="ui-sans-serif, system-ui, sans-serif">EST. SPEND</text>
    <text x="14" y="56" fill="#f8fafc" font-size="23" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(formatUsd(t.spendUsd))}</text>
    <text x="14" y="74" fill="#64748b" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${t.sessions} sessions · ${t.turns} turns</text>
  </g>

  <g transform="translate(302, 62)">
    <rect x="0" y="0" width="146" height="86" rx="10" fill="#111827" stroke="#3b1f18" />
    <text x="14" y="24" fill="#fb923c" font-size="11" font-weight="600" font-family="ui-sans-serif, system-ui, sans-serif">RECOVERABLE WASTE</text>
    <text x="14" y="56" fill="#fb923c" font-size="23" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(formatUsd(t.recoverableWasteUsd))}</text>
    <text x="14" y="74" fill="#fdba74" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${t.wastePercent.toFixed(1)}% of total spend</text>
  </g>

  <g transform="translate(460, 62)">
    <rect x="0" y="0" width="132" height="86" rx="10" fill="#111827" stroke="#1f2937" />
    <text x="14" y="24" fill="#94a3b8" font-size="11" font-weight="600" font-family="ui-sans-serif, system-ui, sans-serif">CACHE HIT RATE</text>
    <text x="14" y="56" fill="#38bdf8" font-size="23" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${(t.cacheHitRate * 100).toFixed(1)}%</text>
    <text x="14" y="74" fill="#64748b" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(formatTokensCompact(t.cacheReadTokens))} cached</text>
  </g>

  <g transform="translate(604, 62)">
    <rect x="0" y="0" width="132" height="86" rx="10" fill="#111827" stroke="#1f2937" />
    <text x="14" y="24" fill="#94a3b8" font-size="11" font-weight="600" font-family="ui-sans-serif, system-ui, sans-serif">TOTAL TOKENS</text>
    <text x="14" y="56" fill="#f8fafc" font-size="23" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(formatTokensCompact(t.totalTokens))}</text>
    <text x="14" y="74" fill="#64748b" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${report.findings.length} leak finding(s)</text>
  </g>

  <!-- Divider & Top Leaks -->
  <line x1="24" y1="168" x2="736" y2="168" stroke="#1e293b" stroke-width="1" />
  ${findingsSvg}

  <!-- Footer -->
  <text x="24" y="276" fill="#64748b" font-size="11" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">npx github:AliGohar2151/ctxflame --demo   •   100% local · 0 deps</text>
  <text x="736" y="276" text-anchor="end" fill="#475569" font-size="11" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">github.com/AliGohar2151/ctxflame</text>
</svg>
`;
}
