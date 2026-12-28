import { renderMarkdownReport } from './markdown.js';
import { renderSvgHealthCard } from './svgCard.js';
import type { AnalysisReport } from '../types.js';

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generates a single, self-contained, strictly offline HTML dashboard
 * with an interactive Context Window Flamegraph, Turn Snowball Inspector,
 * Waste Findings Explorer, and copyable Fix Playbook.
 */
export function renderFlamegraphHtml(report: AnalysisReport): string {
  const payload = {
    report,
    markdown: renderMarkdownReport(report),
    svgCard: renderSvgHealthCard(report),
  };

  const titlePrefix = report.isDemo ? 'Demo Report' : `${report.totals.sessions} Session(s)`;

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;">
  <title>ctxflame — Context Flamegraph (${titlePrefix})</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #080c14;
      --surface: #101726;
      --surface-2: #162033;
      --border: #233047;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --subtle: #64748b;
      --flame: #f97316;
      --flame-soft: rgba(249, 115, 22, 0.14);
      --danger: #ef4444;
      --danger-soft: rgba(239, 68, 68, 0.14);
      --warn: #f59e0b;
      --ok: #22c55e;
      --sky: #38bdf8;
      --violet: #a78bfa;
      --focus: #fb923c;
      --radius: 12px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    html[data-theme="light"] {
      color-scheme: light;
      --bg: #f8fafc;
      --surface: #ffffff;
      --surface-2: #f1f5f9;
      --border: #cbd5e1;
      --text: #0f172a;
      --muted: #475569;
      --subtle: #64748b;
      --flame: #ea580c;
      --flame-soft: rgba(234, 88, 12, 0.10);
      --danger: #dc2626;
      --danger-soft: rgba(220, 38, 38, 0.10);
      --warn: #d97706;
      --ok: #16a34a;
      --sky: #0284c7;
      --violet: #7c3aed;
      --focus: #c2410c;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      line-height: 1.5;
      min-height: 100vh;
    }

    .skip-link {
      position: absolute;
      left: -9999px;
      top: 8px;
      background: var(--flame);
      color: #fff;
      padding: 8px 14px;
      border-radius: 8px;
      font-weight: 700;
      text-decoration: none;
      z-index: 100;
    }
    .skip-link:focus { left: 12px; }

    :where(a, button, input, select, summary):focus-visible {
      outline: 3px solid var(--focus);
      outline-offset: 2px;
    }

    .container {
      max-width: 1280px;
      margin: 0 auto;
      padding: 20px 20px 56px;
    }

    header.topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 22px;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-icon {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      background: linear-gradient(135deg, #f97316, #ef4444);
      display: grid;
      place-items: center;
      font-size: 20px;
      color: #fff;
      font-weight: 900;
      flex-shrink: 0;
    }

    .brand h1 {
      margin: 0;
      font-size: 1.35rem;
      letter-spacing: -0.02em;
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .brand p {
      margin: 2px 0 0;
      color: var(--muted);
      font-size: 0.86rem;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--muted);
    }
    .pill.flame { background: var(--flame-soft); border-color: rgba(249, 115, 22, 0.4); color: var(--flame); }
    .pill.high { background: var(--danger-soft); border-color: rgba(239, 68, 68, 0.4); color: var(--danger); }
    .pill.medium { background: var(--flame-soft); border-color: rgba(245, 158, 11, 0.4); color: var(--warn); }
    .pill.low { background: rgba(56, 189, 248, 0.14); border-color: rgba(56, 189, 248, 0.35); color: var(--sky); }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    button.btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-family: inherit;
      font-size: 0.84rem;
      font-weight: 600;
      padding: 8px 13px;
      min-height: 36px;
      border-radius: 8px;
      cursor: pointer;
      transition: border-color 120ms ease, background 120ms ease;
    }
    button.btn:hover { border-color: var(--flame); background: var(--surface-2); }
    button.btn.primary {
      background: linear-gradient(135deg, #f97316, #ea580c);
      border-color: transparent;
      color: #fff;
    }
    button.btn.primary:hover { filter: brightness(1.06); }
    button.btn[aria-pressed="true"] {
      background: var(--flame-soft);
      border-color: var(--flame);
      color: var(--flame);
    }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 14px;
      margin-bottom: 24px;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
    }

    .kpi-card {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 6px;
    }
    .kpi-card.waste { border-color: rgba(249, 115, 22, 0.45); }
    .kpi-label {
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .kpi-value {
      font-family: var(--mono);
      font-size: 1.75rem;
      font-weight: 800;
      letter-spacing: -0.02em;
    }
    .kpi-sub { font-size: 0.82rem; color: var(--muted); }
    .kpi-grade {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .grade-badge {
      width: 54px;
      height: 54px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      font-size: 1.4rem;
      font-weight: 900;
      border: 3px solid var(--flame);
      background: var(--surface-2);
      flex-shrink: 0;
    }

    section.panel {
      margin-bottom: 24px;
    }

    .panel-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }

    .panel-header h2 {
      margin: 0;
      font-size: 1.08rem;
      letter-spacing: -0.01em;
    }

    .session-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 16px;
    }

    .session-tab {
      text-align: left;
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 9px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      cursor: pointer;
      min-width: 175px;
      font-family: inherit;
    }
    .session-tab:hover { border-color: var(--flame); }
    .session-tab[aria-pressed="true"] {
      border-color: var(--flame);
      background: var(--flame-soft);
    }
    .session-tab .st-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 0.84rem;
      font-weight: 700;
    }
    .session-tab .st-meta {
      font-size: 0.75rem;
      color: var(--muted);
      font-family: var(--mono);
    }

    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      font-size: 0.8rem;
      color: var(--muted);
      margin-bottom: 12px;
    }
    .legend-item {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .swatch {
      width: 11px;
      height: 11px;
      border-radius: 3px;
      display: inline-block;
    }

    .flame-wrap {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 12px 10px;
      overflow-x: auto;
    }

    .flame-svg {
      display: block;
      width: 100%;
      min-width: 640px;
      height: 290px;
    }

    .turn-col { cursor: pointer; }
    .turn-col:hover .turn-hover-bg { fill: rgba(249, 115, 22, 0.14); }
    .turn-col.selected .turn-hover-bg { fill: rgba(249, 115, 22, 0.22); stroke: var(--flame); stroke-width: 1.5; }

    .inspector {
      margin-top: 14px;
      display: grid;
      grid-template-columns: 1.15fr 1fr;
      gap: 14px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    @media (max-width: 820px) {
      .inspector { grid-template-columns: 1fr; }
    }
    .inspector h3 {
      margin: 0 0 8px;
      font-size: 0.94rem;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .kv-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px 14px;
      font-size: 0.84rem;
    }
    .kv-label { color: var(--muted); font-size: 0.76rem; }
    .kv-val { font-family: var(--mono); font-weight: 700; }

    .layer-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .layer-row {
      display: grid;
      grid-template-columns: 150px 1fr 74px;
      align-items: center;
      gap: 10px;
      font-size: 0.8rem;
    }
    .layer-bar-track {
      height: 10px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.16);
      overflow: hidden;
    }
    .layer-bar-fill {
      height: 100%;
      border-radius: 999px;
    }

    .filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    .search-input {
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      padding: 7px 11px;
      min-height: 36px;
      font-size: 0.85rem;
      min-width: 210px;
    }

    .findings-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .finding-card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 13px 15px;
    }
    .finding-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 6px;
    }
    .finding-title {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      font-size: 0.94rem;
    }
    .finding-cost {
      font-family: var(--mono);
      font-weight: 800;
      color: var(--flame);
      font-size: 0.96rem;
    }
    .finding-summary {
      margin: 0 0 8px;
      font-size: 0.86rem;
      color: var(--muted);
    }
    .finding-fix {
      font-size: 0.84rem;
      color: var(--ok);
      margin: 0;
    }
    details.evidence {
      margin-top: 8px;
      font-size: 0.82rem;
      color: var(--muted);
    }
    details.evidence summary {
      cursor: pointer;
      color: var(--sky);
      font-weight: 600;
    }
    details.evidence ul {
      margin: 6px 0 0;
      padding-left: 18px;
      font-family: var(--mono);
      font-size: 0.78rem;
    }

    .fixes-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 14px;
    }
    .fix-card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .fix-card pre {
      margin: 4px 0 0;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--bg);
      border: 1px solid var(--border);
      overflow-x: auto;
      font-family: var(--mono);
      font-size: 0.78rem;
      color: var(--text);
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    footer {
      margin-top: 32px;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 10px;
      font-size: 0.8rem;
      color: var(--subtle);
    }

    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
  </style>
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to profiler report</a>
  <div id="live-status" class="sr-only" aria-live="polite"></div>

  <div class="container">
    <header class="topbar">
      <div class="brand">
        <div class="brand-icon" aria-hidden="true">🔥</div>
        <div>
          <h1>
            ctxflame
            <span class="pill flame" id="mode-badge">LOCAL TRACE</span>
          </h1>
          <p>Interactive Context Window Flamegraph &amp; Snowball Tax Profiler — 100% offline</p>
        </div>
      </div>
      <div class="actions">
        <button type="button" class="btn" id="btn-theme">Light Mode</button>
        <button type="button" class="btn" id="btn-copy-md">Copy Markdown</button>
        <button type="button" class="btn primary" id="btn-download-svg">Download SVG Card</button>
      </div>
    </header>

    <main id="main-content" tabindex="-1">
      <!-- KPI Strip -->
      <section class="kpi-grid" aria-label="Summary metrics" id="kpi-grid"></section>

      <!-- Flamegraph Panel -->
      <section class="card panel">
        <div class="panel-header">
          <div>
            <h2>Context Window Flamegraph &amp; Snowball Waterfall</h2>
            <p style="margin: 2px 0 0; font-size: 0.82rem; color: var(--muted);">
              Click any turn bar to inspect exact context layers, cache hits, and Snowball Multiplier.
            </p>
          </div>
          <div class="legend" aria-label="Layer color legend">
            <span class="legend-item"><span class="swatch" style="background:#6366f1"></span>System &amp; Rules</span>
            <span class="legend-item"><span class="swatch" style="background:#f97316"></span>File Reads</span>
            <span class="legend-item"><span class="swatch" style="background:#ef4444"></span>Shell &amp; Search</span>
            <span class="legend-item"><span class="swatch" style="background:#38bdf8"></span>User Prompts</span>
            <span class="legend-item"><span class="swatch" style="background:#22c55e"></span>Assistant History</span>
            <span class="legend-item"><span class="swatch" style="background:#fbbf24"></span>Cold Cache Miss</span>
          </div>
        </div>

        <div class="session-tabs" id="session-tabs" role="group" aria-label="Select session"></div>

        <figure style="margin:0">
          <div class="flame-wrap">
            <svg id="flame-svg" class="flame-svg" role="img" aria-label="Interactive turn-by-turn context window flamegraph"></svg>
          </div>
          <figcaption id="flame-caption" style="margin-top:8px; font-size:0.8rem; color:var(--muted);"></figcaption>
        </figure>

        <div class="inspector" id="turn-inspector" aria-live="polite"></div>
      </section>

      <!-- Waste Findings -->
      <section class="card panel">
        <div class="panel-header">
          <h2 id="findings-heading">Detected Context Leaks</h2>
          <div class="filters">
            <button type="button" class="btn" data-sev="all" aria-pressed="true">All</button>
            <button type="button" class="btn" data-sev="high" aria-pressed="false">High</button>
            <button type="button" class="btn" data-sev="medium" aria-pressed="false">Medium</button>
            <button type="button" class="btn" data-sev="low" aria-pressed="false">Low</button>
            <label for="finding-search" class="sr-only">Filter findings</label>
            <input id="finding-search" class="search-input" type="search" placeholder="Filter by file, detector, project…">
          </div>
        </div>
        <div class="findings-list" id="findings-list"></div>
      </section>

      <!-- Fix Playbook -->
      <section class="card panel">
        <div class="panel-header">
          <h2>Prioritized Optimization Playbook</h2>
        </div>
        <div class="fixes-grid" id="fixes-grid"></div>
      </section>
    </main>

    <footer>
      <span>Generated locally by <strong>ctxflame</strong> · Strict offline CSP (zero network requests)</span>
      <span id="gen-meta"></span>
    </footer>
  </div>

  <script id="ctxflame-data" type="application/json">${escapeScriptJson(payload)}</script>
  <script>
    (function () {
      const data = JSON.parse(document.getElementById('ctxflame-data').textContent);
      const report = data.report;
      const liveStatus = document.getElementById('live-status');

      const LAYER_COLORS = {
        system: '#6366f1',
        tool_reads: '#f97316',
        shell_outputs: '#ef4444',
        user: '#38bdf8',
        assistant: '#22c55e',
        cache_miss: '#fbbf24'
      };

      const LAYER_LABELS = {
        system: 'System & Rules',
        tool_reads: 'File Reads',
        shell_outputs: 'Shell & Search',
        user: 'User Prompts',
        assistant: 'Assistant History',
        cache_miss: 'Cold Cache Rewrite'
      };

      function fmtTok(n) {
        if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
        if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
        return String(Math.round(n));
      }

      function fmtUsd(n) {
        if (n <= 0) return '$0.00';
        if (n >= 0.01) return '$' + n.toFixed(2);
        return '$' + n.toFixed(4);
      }

      function esc(str) {
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function announce(msg) {
        liveStatus.textContent = msg;
      }

      // Mode badge & footer meta
      document.getElementById('mode-badge').textContent = report.isDemo ? 'DEMO DATASET' : 'LOCAL TRACES';
      document.getElementById('gen-meta').textContent =
        'Schema v' + report.schemaVersion + ' · Generated ' + new Date(report.generatedAt).toLocaleString();

      // KPI Strip
      const t = report.totals;
      const gradeColor = t.healthScore === null ? 'var(--subtle)' : t.healthScore >= 88 ? 'var(--ok)' : t.healthScore >= 72 ? 'var(--sky)' : t.healthScore >= 55 ? 'var(--warn)' : 'var(--danger)';
      const scoreHtml = t.healthScore === null
        ? 'N/A'
        : t.healthScore + '<span style="font-size:0.95rem;color:var(--muted)">/100</span>';
      document.getElementById('kpi-grid').innerHTML = [
        '<div class="card kpi-card"><span class="kpi-label">Context Health</span>' +
          '<div class="kpi-grade"><div class="grade-badge" style="border-color:' + gradeColor + '; color:' + gradeColor + '">' + esc(t.grade) + '</div>' +
          '<div><div class="kpi-value">' + scoreHtml + '</div>' +
          '<div class="kpi-sub">' + report.findings.length + ' waste finding(s)</div></div></div></div>',
        '<div class="card kpi-card"><span class="kpi-label">Estimated Spend</span>' +
          '<div class="kpi-value">' + fmtUsd(t.spendUsd) + '</div>' +
          '<div class="kpi-sub">' + t.sessions + ' sessions · ' + t.turns + ' turns</div></div>',
        '<div class="card kpi-card waste"><span class="kpi-label" style="color:var(--flame)">Recoverable Waste</span>' +
          '<div class="kpi-value" style="color:var(--flame)">' + fmtUsd(t.recoverableWasteUsd) + '</div>' +
          '<div class="kpi-sub">' + t.wastePercent.toFixed(1) + '% of spend flagged</div></div>',
        '<div class="card kpi-card"><span class="kpi-label">Prompt Cache Hit Rate</span>' +
          '<div class="kpi-value" style="color:var(--sky)">' + (t.cacheHitRate * 100).toFixed(1) + '%</div>' +
          '<div class="kpi-sub">' + fmtTok(t.cacheReadTokens) + ' cached / ' + fmtTok(t.totalTokens) + ' total</div></div>'
      ].join('');

      function pickHighlightTurn(session) {
        if (!session || !session.frames || session.frames.length === 0) return 0;
        let bestIdx = 0;
        let bestScore = -1;
        session.frames.forEach(function (f, i) {
          const sb = f.topTool && f.topTool.resultTokens >= 6000 ? f.topTool.resultTokens * f.topTool.snowballMultiplier : 0;
          const score = sb + f.costUsd * 10000;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        });
        return bestIdx;
      }

      // Session tabs + Flamegraph state
      let activeSessionIdx = 0;
      let activeTurnIdx = pickHighlightTurn(report.sessions[0]);

      function renderSessionTabs() {
        const host = document.getElementById('session-tabs');
        if (report.sessions.length === 0) {
          host.innerHTML = '<p style="color:var(--muted); margin:0;">No sessions found.</p>';
          return;
        }
        host.innerHTML = report.sessions.map(function (s, idx) {
          const pressed = idx === activeSessionIdx ? 'true' : 'false';
          return '<button type="button" class="session-tab" data-sidx="' + idx + '" aria-pressed="' + pressed + '">' +
            '<span class="st-top"><span>' + esc(s.project) + '</span><span class="pill">' + esc(s.grade) + '</span></span>' +
            '<span class="st-meta">' + esc(s.agent) + ' · ' + fmtUsd(s.totalSpendUsd) + ' · -' + fmtUsd(s.recoverableWasteUsd) + '</span>' +
            '</button>';
        }).join('');

        host.querySelectorAll('.session-tab').forEach(function (btn) {
          btn.addEventListener('click', function () {
            activeSessionIdx = Number(btn.getAttribute('data-sidx'));
            activeTurnIdx = pickHighlightTurn(report.sessions[activeSessionIdx]);
            renderSessionTabs();
            renderFlamegraph();
          });
        });
      }

      function renderFlamegraph() {
        const svg = document.getElementById('flame-svg');
        const caption = document.getElementById('flame-caption');
        const session = report.sessions[activeSessionIdx];
        if (!session || session.frames.length === 0) {
          svg.innerHTML = '<text x="20" y="40" fill="currentColor">No turn frames available.</text>';
          document.getElementById('turn-inspector').innerHTML = '';
          return;
        }

        const frames = session.frames;
        if (activeTurnIdx >= frames.length) activeTurnIdx = 0;

        const maxCtx = Math.max(10_000, ...frames.map(function (f) { return f.totalContext; }));
        const padLeft = 58;
        const padRight = 22;
        const padTop = 24;
        const padBottom = 38;
        const width = Math.max(760, padLeft + padRight + frames.length * 52);
        const height = 290;
        const chartW = width - padLeft - padRight;
        const chartH = height - padTop - padBottom;
        const colW = chartW / frames.length;
        const barW = Math.max(18, Math.min(44, colW * 0.72));

        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

        const parts = [];
        // Horizontal gridlines
        for (let g = 0; g <= 4; g++) {
          const val = (maxCtx * g) / 4;
          const y = padTop + chartH - (chartH * g) / 4;
          parts.push('<line x1="' + padLeft + '" y1="' + y.toFixed(1) + '" x2="' + (width - padRight) + '" y2="' + y.toFixed(1) + '" stroke="var(--border)" stroke-dasharray="3,4" />');
          parts.push('<text x="' + (padLeft - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" fill="var(--subtle)" font-size="11" font-family="var(--mono)">' + fmtTok(val) + '</text>');
        }

        // Stacked turn bars
        frames.forEach(function (frame, i) {
          const xCenter = padLeft + i * colW + colW / 2;
          const xBar = xCenter - barW / 2;
          const isSelected = i === activeTurnIdx;
          const hasColdMiss = Boolean(frame.coldCacheMiss);

          parts.push('<g class="turn-col' + (isSelected ? ' selected' : '') + '" data-tidx="' + i + '" tabindex="0" role="button" aria-label="Turn ' + (frame.turnIndex + 1) + ', ' + fmtTok(frame.totalContext) + ' tokens, ' + fmtUsd(frame.costUsd) + '">');
          parts.push('<rect class="turn-hover-bg" x="' + (xBar - 4).toFixed(1) + '" y="' + (padTop - 4) + '" width="' + (barW + 8).toFixed(1) + '" height="' + (chartH + 8) + '" rx="6" fill="transparent" />');

          // Compaction boundary vertical dashed divider
          if (frame.compactionBefore) {
            parts.push('<line x1="' + (xBar - 5).toFixed(1) + '" y1="' + padTop + '" x2="' + (xBar - 5).toFixed(1) + '" y2="' + (padTop + chartH) + '" stroke="var(--ok)" stroke-width="2" stroke-dasharray="4,3" />');
          }

          let yCursor = padTop + chartH;
          frame.layers.forEach(function (layer) {
            const h = Math.max(2, (layer.tokens / maxCtx) * chartH);
            yCursor -= h;
            const color = LAYER_COLORS[layer.category] || '#94a3b8';
            parts.push('<rect x="' + xBar.toFixed(1) + '" y="' + yCursor.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="' + color + '" opacity="0.92" />');
          });

          const hasSnowball = Boolean(frame.topTool && frame.topTool.resultTokens >= 6000);

          // Highlight major snowball tool call badge
          if (hasSnowball) {
            parts.push('<text x="' + xCenter.toFixed(1) + '" y="' + Math.max(padTop + 10, yCursor - 5).toFixed(1) + '" text-anchor="middle" fill="#fb923c" font-size="10" font-weight="800" font-family="var(--mono)">×' + frame.topTool.snowballMultiplier + '</text>');
          }

          // Highlight cold cache miss cap (stacked cleanly above snowball badge if both appear)
          if (hasColdMiss) {
            const capOffset = hasSnowball ? 22 : 7;
            parts.push('<rect x="' + xBar.toFixed(1) + '" y="' + Math.max(padTop, yCursor - capOffset).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="5" rx="2" fill="#fbbf24" />');
            parts.push('<text x="' + xCenter.toFixed(1) + '" y="' + Math.max(padTop - 6, yCursor - capOffset - 4).toFixed(1) + '" text-anchor="middle" fill="#fbbf24" font-size="10" font-weight="700" font-family="var(--mono)">MISS</text>');
          }

          parts.push('<text x="' + xCenter.toFixed(1) + '" y="' + (height - 14) + '" text-anchor="middle" fill="' + (isSelected ? 'var(--flame)' : 'var(--muted)') + '" font-size="11" font-weight="' + (isSelected ? '800' : '500') + '" font-family="var(--mono)">T' + (frame.turnIndex + 1) + '</text>');
          parts.push('</g>');
        });

        svg.innerHTML = parts.join('');
        caption.textContent =
          'Session ' + session.id + ' (' + session.agent + ' · ' + session.project + ') — Peak context: ' +
          fmtTok(session.peakContextTokens) + ' tokens · Cache hit: ' + (session.cacheHitRate * 100).toFixed(1) +
          '% · Health: ' + session.grade + ' (' + session.healthScore + '/100)';

        svg.querySelectorAll('.turn-col').forEach(function (el) {
          const selectTurn = function () {
            activeTurnIdx = Number(el.getAttribute('data-tidx'));
            renderFlamegraph();
          };
          el.addEventListener('click', selectTurn);
          el.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              selectTurn();
            }
          });
        });

        renderTurnInspector(session, frames[activeTurnIdx]);
      }

      function renderTurnInspector(session, frame) {
        const host = document.getElementById('turn-inspector');
        const topToolHtml = frame.topTool
          ? '<div style="margin-top:10px; padding:8px 10px; border-radius:8px; background:var(--flame-soft); border:1px solid rgba(249,115,22,0.35); font-size:0.82rem;">' +
              '<strong>Heaviest Tool Output:</strong> <code>' + esc(frame.topTool.name) + '</code> ' +
              (frame.topTool.target ? 'on <code>' + esc(frame.topTool.target) + '</code> ' : '') +
              '— <strong>' + fmtTok(frame.topTool.resultTokens) + ' tok</strong> · Snowball Multiplier: <strong>×' + frame.topTool.snowballMultiplier + ' turns</strong>' +
            '</div>'
          : '';

        const coldMissHtml = frame.coldCacheMiss
          ? '<div style="margin-top:8px; padding:8px 10px; border-radius:8px; background:rgba(251,191,36,0.12); border:1px solid rgba(251,191,36,0.4); font-size:0.82rem; color:var(--warn);">' +
              '<strong>Cold Cache Miss Overlay:</strong> ' + fmtTok(frame.coldCacheMiss.coldTokens) + ' prefix tokens rewritten cold' +
            '</div>'
          : '';

        const layersHtml = frame.layers.map(function (l) {
          const pct = frame.totalContext > 0 ? Math.min(100, (l.tokens / frame.totalContext) * 100) : 0;
          const color = LAYER_COLORS[l.category] || '#94a3b8';
          return '<li class="layer-row">' +
            '<span>' + esc(LAYER_LABELS[l.category] || l.label) + '</span>' +
            '<span class="layer-bar-track"><span class="layer-bar-fill" style="display:block;width:' + pct.toFixed(1) + '%;background:' + color + '"></span></span>' +
            '<span style="text-align:right;font-family:var(--mono)">' + fmtTok(l.tokens) + '</span>' +
          '</li>';
        }).join('');

        host.innerHTML =
          '<div>' +
            '<h3>Turn #' + (frame.turnIndex + 1) + ' Inspector <span class="pill">' + esc(frame.model) + '</span></h3>' +
            '<div class="kv-grid">' +
              '<div><div class="kv-label">Prompt Context</div><div class="kv-val">' + fmtTok(frame.totalContext) + ' tokens</div></div>' +
              '<div><div class="kv-label">Turn Cost</div><div class="kv-val" style="color:var(--flame)">' + fmtUsd(frame.costUsd) + '</div></div>' +
              '<div><div class="kv-label">Cache Hit Ratio</div><div class="kv-val" style="color:var(--sky)">' + (frame.cacheHitRatio * 100).toFixed(1) + '%</div></div>' +
              '<div><div class="kv-label">Output Tokens</div><div class="kv-val">' + fmtTok(frame.outputTokens) + '</div></div>' +
            '</div>' +
            topToolHtml +
            coldMissHtml +
          '</div>' +
          '<div>' +
            '<h3>Context Layer Composition</h3>' +
            '<ul class="layer-list">' + layersHtml + '</ul>' +
          '</div>';
      }

      // Findings filter & render
      let activeSev = 'all';
      let searchQuery = '';

      function renderFindings() {
        const list = document.getElementById('findings-list');
        const q = searchQuery.trim().toLowerCase();
        const filtered = report.findings.filter(function (f) {
          if (activeSev !== 'all' && f.severity !== activeSev) return false;
          if (!q) return true;
          return (
            f.title.toLowerCase().includes(q) ||
            f.summary.toLowerCase().includes(q) ||
            f.detector.toLowerCase().includes(q) ||
            f.project.toLowerCase().includes(q) ||
            f.agent.toLowerCase().includes(q)
          );
        });

        document.getElementById('findings-heading').textContent =
          'Detected Context Leaks (' + filtered.length + ' / ' + report.findings.length + ')';

        if (filtered.length === 0) {
          list.innerHTML = '<p style="color:var(--muted); margin:6px 0;">No findings match the current filter.</p>';
          return;
        }

        list.innerHTML = filtered.map(function (f) {
          const evItems = f.evidence.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('');
          return '<article class="finding-card">' +
            '<div class="finding-top">' +
              '<div class="finding-title">' +
                '<span class="pill ' + esc(f.severity) + '">' + esc(f.severity) + '</span>' +
                '<span class="pill">' + esc(f.detector) + '</span>' +
                '<span>' + esc(f.title) + '</span>' +
              '</div>' +
              '<span class="finding-cost">-' + fmtUsd(f.wastedUsd) + '</span>' +
            '</div>' +
            '<p class="finding-summary">' + esc(f.summary) + '</p>' +
            '<p class="finding-fix">↳ Fix: ' + esc(f.fix) + '</p>' +
            '<details class="evidence"><summary>View evidence (' + esc(f.agent) + ' · ' + esc(f.project) + ')</summary><ul>' + evItems + '</ul></details>' +
          '</article>';
        }).join('');
      }

      document.querySelectorAll('[data-sev]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          activeSev = btn.getAttribute('data-sev');
          document.querySelectorAll('[data-sev]').forEach(function (b) {
            b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
          });
          renderFindings();
        });
      });

      document.getElementById('finding-search').addEventListener('input', function (ev) {
        searchQuery = ev.target.value;
        renderFindings();
      });

      // Fixes grid
      function renderFixes() {
        const host = document.getElementById('fixes-grid');
        if (report.fixes.length === 0) {
          host.innerHTML = '<p style="color:var(--muted); margin:0;">No optimizations needed — your agent sessions look crisp.</p>';
          return;
        }
        host.innerHTML = report.fixes.map(function (fix) {
          return '<div class="fix-card">' +
            '<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
              '<strong style="font-size:0.92rem;">' + esc(fix.title) + '</strong>' +
              '<span class="pill flame">~' + fmtUsd(fix.estimatedSavingsUsd) + '</span>' +
            '</div>' +
            '<p style="margin:0;font-size:0.84rem;color:var(--muted);">' + esc(fix.action) + '</p>' +
            (fix.snippet ? '<pre><code>' + esc(fix.snippet) + '</code></pre>' : '') +
          '</div>';
        }).join('');
      }

      // Theme toggle, copy MD, download SVG
      const themeBtn = document.getElementById('btn-theme');
      themeBtn.addEventListener('click', function () {
        const html = document.documentElement;
        const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        html.setAttribute('data-theme', next);
        themeBtn.textContent = next === 'dark' ? 'Light Mode' : 'Dark Mode';
      });

      document.getElementById('btn-copy-md').addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(data.markdown).then(function () {
            const btn = document.getElementById('btn-copy-md');
            const orig = btn.textContent;
            btn.textContent = 'Copied!';
            announce('Markdown summary copied to clipboard.');
            setTimeout(function () { btn.textContent = orig; }, 1600);
          });
        }
      });

      document.getElementById('btn-download-svg').addEventListener('click', function () {
        const blob = new Blob([data.svgCard], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'ctxflame-card.svg';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        announce('SVG Health Card downloaded.');
      });

      // Initial render
      renderSessionTabs();
      renderFlamegraph();
      renderFindings();
      renderFixes();
    })();
  </script>
</body>
</html>
`;
}
