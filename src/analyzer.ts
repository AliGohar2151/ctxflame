import { runDetectorsForSession } from './detectors/index.js';
import { countTurnsUntilCompaction } from './detectors/types.js';
import type {
  AgentBreakdown,
  AgentKind,
  AnalysisReport,
  FixSuggestion,
  FlameLayer,
  HealthGrade,
  NormalizedSession,
  SessionSummary,
  TurnFlameFrame,
  WasteFinding,
} from './types.js';

const MAX_WASTE_RATIO = 0.85;

export function scoreToGrade(score: number): HealthGrade {
  if (score >= 95) return 'A+';
  if (score >= 88) return 'A';
  if (score >= 76) return 'B';
  if (score >= 62) return 'C';
  if (score >= 48) return 'D';
  return 'F';
}

export function computeHealthScore(wastePercent: number, cacheHitRate: number, highFindings: number): number {
  // Base 100 minus waste penalty, cache miss penalty, and high-severity finding penalty
  const wastePenalty = Math.min(60, wastePercent * 1.15);
  const cachePenalty = cacheHitRate < 0.7 ? (0.7 - cacheHitRate) * 28 : 0;
  const severityPenalty = Math.min(18, highFindings * 4);
  return Math.max(5, Math.min(100, Math.round(100 - wastePenalty - cachePenalty - severityPenalty)));
}

function buildFlameFrames(session: NormalizedSession): TurnFlameFrame[] {
  const frames: TurnFlameFrame[] = [];
  const mainTurns = session.turns.filter((t) => !t.isSidechain);

  const cachingActive = mainTurns.some((t) => t.usage.cacheRead > 0 || t.usage.cacheWrite > 0);
  let baselineSystem = 0;
  let accumReads = 0;
  let accumShell = 0;
  let accumUser = 0;
  let accumAssistant = 0;
  let prevContextSize = 0;

  for (const turn of mainTurns) {
    if (turn.compactionBefore) {
      accumReads = Math.round(accumReads * 0.25);
      accumShell = Math.round(accumShell * 0.2);
      accumUser = Math.round(accumUser * 0.35);
      accumAssistant = Math.round(accumAssistant * 0.35);
    }

    if (turn.index === 0) {
      baselineSystem = Math.max(1200, Math.round(turn.contextSize * 0.65));
      accumUser = Math.max(200, turn.contextSize - baselineSystem);
    } else {
      accumUser += 350;
    }

    let topTool: TurnFlameFrame['topTool'];
    for (const tool of turn.tools) {
      const tok = Math.max(0, tool.resultTokens);
      if (tool.kind === 'read') accumReads += tok;
      else accumShell += tok;

      const mult = 1 + countTurnsUntilCompaction(session, turn.index);
      if (tok > 0 && (!topTool || tok * mult > topTool.resultTokens * topTool.snowballMultiplier)) {
        topTool = {
          name: tool.name,
          resultTokens: tok,
          snowballMultiplier: mult,
        };
        if (tool.target) topTool.target = tool.target;
      }
    }

    const totalContext = Math.max(0, turn.contextSize);
    const denom = Math.max(1, totalContext);
    const cacheHitRatio =
      totalContext > 0 ? Math.min(1, Math.max(0, turn.usage.cacheRead / totalContext)) : 0;
    const prefixRetention = prevContextSize > 0 ? turn.usage.cacheRead / prevContextSize : 1;
    const isColdMiss =
      cachingActive &&
      turn.index > 0 &&
      !turn.compactionBefore &&
      prevContextSize >= 10_000 &&
      totalContext >= prevContextSize * 0.75 &&
      prefixRetention < 0.5 &&
      totalContext >= 10_000;
    const coldTokens = isColdMiss
      ? Math.min(Math.max(0, prevContextSize - turn.usage.cacheRead), turn.usage.input + turn.usage.cacheWrite)
      : 0;
    prevContextSize = totalContext;

    // Normalize estimated layer breakdown so layers sum strictly to totalContext (100%)
    const rawTotal = Math.max(1, baselineSystem + accumReads + accumShell + accumUser + accumAssistant);
    const scale = totalContext / rawTotal;
    const sysTok = Math.round(baselineSystem * scale);
    const readTok = Math.round(accumReads * scale);
    const shellTok = Math.round(accumShell * scale);
    const asstTok = Math.round(accumAssistant * scale);
    const userTok = Math.max(0, totalContext - sysTok - readTok - shellTok - asstTok);

    const baseLayers: FlameLayer[] = [
      {
        category: 'system',
        tokens: sysTok,
        costUsd: turn.costUsd * (sysTok / denom),
        label: 'System & Rules',
      },
      {
        category: 'tool_reads',
        tokens: readTok,
        costUsd: turn.costUsd * (readTok / denom),
        label: 'File Reads',
      },
      {
        category: 'shell_outputs',
        tokens: shellTok,
        costUsd: turn.costUsd * (shellTok / denom),
        label: 'Shell & Search Outputs',
      },
      {
        category: 'user',
        tokens: userTok,
        costUsd: turn.costUsd * (userTok / denom),
        label: 'User Prompts',
      },
      {
        category: 'assistant',
        tokens: asstTok,
        costUsd: turn.costUsd * (asstTok / denom),
        label: 'Prior Assistant Turns',
      },
    ];
    const layers: FlameLayer[] = baseLayers.filter((l) => l.tokens > 0);
    // Reconcile any +/- 1 rounding drift on the largest layer so sum(layers) === totalContext
    if (layers.length > 0) {
      const layerSum = layers.reduce((acc, l) => acc + l.tokens, 0);
      const drift = totalContext - layerSum;
      if (drift !== 0) {
        layers[0]!.tokens = Math.max(0, layers[0]!.tokens + drift);
      }
    }

    const frame: TurnFlameFrame = {
      turnIndex: turn.index,
      model: turn.model,
      totalContext,
      outputTokens: turn.usage.output,
      costUsd: turn.costUsd,
      cacheHitRatio,
      compactionBefore: turn.compactionBefore === true,
      layers,
    };
    if (isColdMiss && coldTokens >= 10_000) {
      frame.coldCacheMiss = {
        coldTokens,
        estimatedExtraUsd: turn.costUsd * 0.65,
      };
    }
    if (turn.timestamp) frame.timestamp = turn.timestamp;
    if (topTool) frame.topTool = topTool;
    frames.push(frame);

    accumAssistant += Math.max(200, turn.usage.output);
  }

  return frames;
}

function synthesizeFixes(findings: WasteFinding[]): FixSuggestion[] {
  const fixes: FixSuggestion[] = [];

  const ignoreTargets = new Set<string>();
  let ignoreSavings = 0;
  for (const f of findings) {
    if (f.ignoreCandidate) {
      ignoreTargets.add(f.ignoreCandidate);
      ignoreSavings += f.wastedUsd;
    }
  }
  if (ignoreTargets.size > 0) {
    const entries = [...ignoreTargets].sort();
    fixes.push({
      id: 'fix-ignore-files',
      title: `Block ${entries.length} heavy/generated path(s) in .claudeignore & .geminiignore`,
      estimatedSavingsUsd: ignoreSavings,
      category: 'ignore-file',
      action: 'Add lockfiles, build bundles, and generated directories to your agent ignore file so they never enter context.',
      snippet: `# Generated by ctxflame\n${entries.join('\n')}\nnode_modules/\ndist/\n*.min.js\n`,
    });
  }

  const cacheSavings = findings
    .filter((f) => f.detector === 'cache-thrash')
    .reduce((acc, f) => acc + f.wastedUsd, 0);
  if (cacheSavings > 0) {
    fixes.push({
      id: 'fix-cache-hygiene',
      title: 'Eliminate mid-session prompt cache breaks',
      estimatedSavingsUsd: cacheSavings,
      category: 'cache-hygiene',
      action:
        'Start a fresh session or run /compact after >5-minute breaks, and avoid editing CLAUDE.md/AGENTS.md or switching models mid-thread.',
    });
  }

  const loopSavings = findings
    .filter((f) => f.detector === 'doom-loop' || (f.detector === 'snowball-bloat' && !f.ignoreCandidate))
    .reduce((acc, f) => acc + f.wastedUsd, 0);
  if (loopSavings > 0) {
    fixes.push({
      id: 'fix-tool-discipline',
      title: 'Cap verbose test/shell output & stop retry loops early',
      estimatedSavingsUsd: loopSavings,
      category: 'tool-discipline',
      action:
        'Add a rule to CLAUDE.md / AGENTS.md instructing agents to run targeted tests with quiet flags and pause after 2 consecutive identical failures.',
      snippet:
        '## Agent Efficiency Rules\n- Run single test files with quiet flags (`npm test -- <file>` / `pytest -q`).\n- Pipe verbose outputs through `| tail -n 80`.\n- Stop and inspect root cause after 2 consecutive identical command failures.\n',
    });
  }

  const overkillSavings = findings
    .filter((f) => f.detector === 'overkill-model')
    .reduce((acc, f) => acc + f.wastedUsd, 0);
  if (overkillSavings > 0) {
    fixes.push({
      id: 'fix-model-routing',
      title: 'Route quick Q&A and formatting turns to fast-tier models',
      estimatedSavingsUsd: overkillSavings,
      category: 'model-routing',
      action: 'Use Haiku, Flash, or o4-mini for one-shot questions and reserve Opus / o3 / Pro for multi-file engineering tasks.',
    });
  }

  const rotSavings = findings
    .filter((f) => f.detector === 'context-rot' || f.detector === 'redundant-read')
    .reduce((acc, f) => acc + f.wastedUsd, 0);
  if (rotSavings > 0) {
    fixes.push({
      id: 'fix-compaction',
      title: 'Compact sessions before 60% context saturation',
      estimatedSavingsUsd: rotSavings,
      category: 'compaction',
      action: 'Run /compact or start a new task with a short bullet summary once context passes 100k tokens to avoid quadratic re-bill costs and context rot.',
    });
  }

  fixes.sort((a, b) => b.estimatedSavingsUsd - a.estimatedSavingsUsd);
  return fixes;
}

export function analyzeSessions(sessions: NormalizedSession[], options: { isDemo?: boolean } = {}): AnalysisReport {
  const sessionSummaries: SessionSummary[] = [];
  const allFindings: WasteFinding[] = [];
  const agentMap = new Map<
    AgentKind,
    { sessions: number; turns: number; spendUsd: number; wasteUsd: number; cacheRead: number; totalPrompt: number }
  >();

  let totalTurns = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheWrite = 0;
  let totalCacheRead = 0;
  let totalSpend = 0;
  let totalWaste = 0;
  let totalWarnings = 0;

  for (const session of sessions) {
    totalWarnings += session.parseWarnings;
    const rawFindings = runDetectorsForSession(session);

    let sessionSpend = 0;
    let sessionCacheRead = 0;
    let sessionPromptTokens = 0;
    let peakContext = 0;
    const modelSet = new Set<string>();

    for (const turn of session.turns) {
      totalTurns++;
      totalInput += turn.usage.input;
      totalOutput += turn.usage.output;
      totalCacheWrite += turn.usage.cacheWrite;
      totalCacheRead += turn.usage.cacheRead;
      sessionSpend += turn.costUsd;
      sessionCacheRead += turn.usage.cacheRead;
      sessionPromptTokens += turn.usage.input + turn.usage.cacheWrite + turn.usage.cacheRead;
      if (turn.contextSize > peakContext) peakContext = turn.contextSize;
      modelSet.add(turn.model);
    }

    const rawWaste = rawFindings.reduce((sum, f) => sum + f.wastedUsd, 0);
    const cappedWaste = Math.min(rawWaste, sessionSpend * MAX_WASTE_RATIO);
    const scale = rawWaste > 0 && cappedWaste < rawWaste ? cappedWaste / rawWaste : 1;

    const scaledFindings = rawFindings.map((f) => ({
      ...f,
      wastedUsd: f.wastedUsd * scale,
    }));

    allFindings.push(...scaledFindings);

    const wastePercent = sessionSpend > 0 ? Math.round(((cappedWaste / sessionSpend) * 100) * 100) / 100 : 0;
    const cacheHitRate = sessionPromptTokens > 0 ? sessionCacheRead / sessionPromptTokens : 0;
    const highCount = scaledFindings.filter((f) => f.severity === 'high').length;
    const healthScore = computeHealthScore(wastePercent, cacheHitRate, highCount);

    sessionSummaries.push({
      id: session.id,
      agent: session.agent,
      project: session.project,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      turnCount: session.turns.length,
      models: [...modelSet],
      totalSpendUsd: sessionSpend,
      recoverableWasteUsd: cappedWaste,
      wastePercent,
      cacheHitRate,
      peakContextTokens: peakContext,
      healthScore,
      grade: scoreToGrade(healthScore),
      findingsCount: scaledFindings.length,
      frames: buildFlameFrames(session),
    });

    totalSpend += sessionSpend;
    totalWaste += cappedWaste;

    const bucket = agentMap.get(session.agent) ?? {
      sessions: 0,
      turns: 0,
      spendUsd: 0,
      wasteUsd: 0,
      cacheRead: 0,
      totalPrompt: 0,
    };
    bucket.sessions += 1;
    bucket.turns += session.turns.length;
    bucket.spendUsd += sessionSpend;
    bucket.wasteUsd += cappedWaste;
    bucket.cacheRead += sessionCacheRead;
    bucket.totalPrompt += sessionPromptTokens;
    agentMap.set(session.agent, bucket);
  }

  allFindings.sort((a, b) => b.wastedUsd - a.wastedUsd);
  sessionSummaries.sort((a, b) => b.totalSpendUsd - a.totalSpendUsd);

  const totalPrompt = totalInput + totalCacheWrite + totalCacheRead;
  const overallCacheHitRate = totalPrompt > 0 ? totalCacheRead / totalPrompt : 0;
  const overallWastePercent = totalSpend > 0 ? Math.round(((totalWaste / totalSpend) * 100) * 100) / 100 : 0;
  const overallHigh = allFindings.filter((f) => f.severity === 'high').length;
  const overallHealth =
    sessions.length === 0 ? null : computeHealthScore(overallWastePercent, overallCacheHitRate, overallHigh);
  const overallGrade: HealthGrade = overallHealth === null ? 'N/A' : scoreToGrade(overallHealth);

  const byAgent: AgentBreakdown[] = [...agentMap.entries()]
    .map(([agent, b]) => ({
      agent,
      sessions: b.sessions,
      turns: b.turns,
      spendUsd: b.spendUsd,
      wasteUsd: b.wasteUsd,
      cacheHitRate: b.totalPrompt > 0 ? b.cacheRead / b.totalPrompt : 0,
    }))
    .sort((a, b) => b.spendUsd - a.spendUsd);

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    isDemo: options.isDemo === true,
    totals: {
      sessions: sessions.length,
      turns: totalTurns,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cacheWriteTokens: totalCacheWrite,
      cacheReadTokens: totalCacheRead,
      totalTokens: totalInput + totalOutput + totalCacheWrite + totalCacheRead,
      spendUsd: totalSpend,
      recoverableWasteUsd: totalWaste,
      wastePercent: overallWastePercent,
      cacheHitRate: overallCacheHitRate,
      healthScore: overallHealth,
      grade: overallGrade,
    },
    byAgent,
    sessions: sessionSummaries,
    findings: allFindings,
    fixes: synthesizeFixes(allFindings),
    parseWarnings: totalWarnings,
  };
}
