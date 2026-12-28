export type AgentKind = 'claude-code' | 'codex' | 'gemini-cli' | 'generic';

export type ToolKind = 'read' | 'edit' | 'shell' | 'search' | 'mcp' | 'other';

export type Severity = 'high' | 'medium' | 'low';

export type DetectorId =
  | 'snowball-bloat'
  | 'cache-thrash'
  | 'doom-loop'
  | 'redundant-read'
  | 'overkill-model'
  | 'context-rot';

export type HealthGrade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'F' | 'N/A';

export interface TokenUsage {
  /** Uncached input tokens billed at standard input rate. */
  input: number;
  /** Output tokens including reasoning/thinking tokens where billed as output. */
  output: number;
  /** Tokens written into prompt cache. */
  cacheWrite: number;
  /** Tokens read from prompt cache at discounted rate. */
  cacheRead: number;
  /** Optional subset of output tokens spent on reasoning/thinking. */
  reasoning?: number;
}

export interface ToolEvent {
  id: string;
  name: string;
  kind: ToolKind;
  target?: string;
  resultTokens: number;
  isError: boolean;
  turnIndex: number;
  timestamp?: string;
}

export interface SessionTurn {
  index: number;
  id: string;
  timestamp?: string;
  model: string;
  usage: TokenUsage;
  costUsd: number;
  /** Total prompt context sent on this turn (input + cacheWrite + cacheRead). */
  contextSize: number;
  isSidechain?: boolean;
  compactionBefore?: boolean;
  userPromptPreview?: string;
  assistantTextLength?: number;
  tools: ToolEvent[];
}

export interface NormalizedSession {
  id: string;
  agent: AgentKind;
  project: string;
  sourcePath: string;
  startedAt: string;
  endedAt: string;
  turns: SessionTurn[];
  parseWarnings: number;
}

export interface FlameLayer {
  category: 'system' | 'user' | 'tool_reads' | 'shell_outputs' | 'assistant';
  tokens: number;
  costUsd: number;
  label: string;
}

export interface TurnFlameFrame {
  turnIndex: number;
  model: string;
  timestamp?: string;
  totalContext: number;
  outputTokens: number;
  costUsd: number;
  cacheHitRatio: number;
  compactionBefore: boolean;
  layers: FlameLayer[];
  /** Non-additive overlay flag when turn suffered a cold prompt cache miss. */
  coldCacheMiss?: {
    coldTokens: number;
    estimatedExtraUsd: number;
  };
  topTool?: {
    name: string;
    target?: string;
    resultTokens: number;
    snowballMultiplier: number;
  };
}

export interface WasteFinding {
  id: string;
  detector: DetectorId;
  severity: Severity;
  sessionId: string;
  agent: AgentKind;
  project: string;
  title: string;
  summary: string;
  wastedTokens: number;
  wastedUsd: number;
  turnIndices: number[];
  evidence: string[];
  fix: string;
  ignoreCandidate?: string;
}

export interface FixSuggestion {
  id: string;
  title: string;
  estimatedSavingsUsd: number;
  category: 'ignore-file' | 'cache-hygiene' | 'tool-discipline' | 'model-routing' | 'compaction';
  action: string;
  snippet?: string;
}

export interface SessionSummary {
  id: string;
  agent: AgentKind;
  project: string;
  startedAt: string;
  endedAt: string;
  turnCount: number;
  models: string[];
  totalSpendUsd: number;
  recoverableWasteUsd: number;
  wastePercent: number;
  cacheHitRate: number;
  peakContextTokens: number;
  healthScore: number;
  grade: HealthGrade;
  findingsCount: number;
  frames: TurnFlameFrame[];
}

export interface AgentBreakdown {
  agent: AgentKind;
  sessions: number;
  turns: number;
  spendUsd: number;
  wasteUsd: number;
  cacheHitRate: number;
}

export interface AnalysisReport {
  schemaVersion: 1;
  generatedAt: string;
  isDemo: boolean;
  totals: {
    sessions: number;
    turns: number;
    inputTokens: number;
    outputTokens: number;
    cacheWriteTokens: number;
    cacheReadTokens: number;
    totalTokens: number;
    spendUsd: number;
    recoverableWasteUsd: number;
    wastePercent: number;
    cacheHitRate: number;
    healthScore: number | null;
    grade: HealthGrade;
  };
  byAgent: AgentBreakdown[];
  sessions: SessionSummary[];
  findings: WasteFinding[];
  fixes: FixSuggestion[];
  parseWarnings: number;
}

export interface InstructionFileAudit {
  relativePath: string;
  bytes: number;
  estimatedTokens: number;
  status: 'ok' | 'warn' | 'bloat';
  note?: string;
}

export interface RepoCheckReport {
  rootDir: string;
  maxTokens: number;
  passed: boolean;
  totalInstructionTokens: number;
  estimatedMonthlyTeamTaxUsd: number;
  files: InstructionFileAudit[];
  unignoredHeavyPaths: string[];
  recommendations: string[];
}
