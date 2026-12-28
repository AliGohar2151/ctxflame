import * as fs from 'node:fs';
import * as path from 'node:path';
import { calculateTurnCost } from '../pricing.js';
import type { NormalizedSession, SessionTurn, TokenUsage, ToolEvent } from '../types.js';
import { classifyTool } from './utils.js';

interface GenericTraceLine {
  session_id?: string;
  project?: string;
  timestamp?: string;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_write_tokens?: number;
  cache_read_tokens?: number;
  reasoning_tokens?: number;
  compaction_before?: boolean;
  prompt?: string;
  tools?: Array<{
    name: string;
    target?: string;
    result_tokens?: number;
    is_error?: boolean;
  }>;
}

/**
 * Parses a simple, documented generic JSONL format so custom in-house agents
 * can feed traces directly into `ctxflame --input trace.jsonl`.
 */
export function parseGenericTraceFile(filePath: string): NormalizedSession | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const turns: SessionTurn[] = [];
  let parseWarnings = 0;
  let sessionId = path.basename(filePath, path.extname(filePath));
  let project = 'custom-agent';

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let rec: GenericTraceLine;
    try {
      rec = JSON.parse(trimmed) as GenericTraceLine;
    } catch {
      parseWarnings++;
      continue;
    }

    if (rec.session_id) sessionId = rec.session_id;
    if (rec.project) project = rec.project;

    const model = rec.model ?? 'claude-sonnet-4-5';
    const usage: TokenUsage = {
      input: Number(rec.input_tokens ?? 0),
      output: Number(rec.output_tokens ?? 0),
      cacheWrite: Number(rec.cache_write_tokens ?? 0),
      cacheRead: Number(rec.cache_read_tokens ?? 0),
    };
    if (rec.reasoning_tokens && rec.reasoning_tokens > 0) {
      usage.reasoning = Number(rec.reasoning_tokens);
    }

    const turnIdx = turns.length;
    const tools: ToolEvent[] = (rec.tools ?? []).map((t, i) => {
      const classified = classifyTool(t.name, t.target ? { path: t.target } : undefined);
      const evt: ToolEvent = {
        id: `gen-${turnIdx}-${i}`,
        name: t.name,
        kind: classified.kind,
        resultTokens: Number(t.result_tokens ?? 0),
        isError: t.is_error === true,
        turnIndex: turnIdx,
      };
      if (t.target ?? classified.target) evt.target = (t.target ?? classified.target)!;
      if (rec.timestamp) evt.timestamp = rec.timestamp;
      return evt;
    });

    const turn: SessionTurn = {
      index: turnIdx,
      id: `generic-${turnIdx}`,
      model,
      usage,
      costUsd: calculateTurnCost(model, usage),
      contextSize: usage.input + usage.cacheWrite + usage.cacheRead,
      tools,
    };
    if (rec.timestamp) turn.timestamp = rec.timestamp;
    if (rec.compaction_before) turn.compactionBefore = true;
    if (rec.prompt) turn.userPromptPreview = rec.prompt;
    turns.push(turn);
  }

  if (turns.length === 0) return null;

  const fallbackTime = new Date(fs.statSync(filePath).mtimeMs).toISOString();
  return {
    id: sessionId,
    agent: 'generic',
    project,
    sourcePath: filePath,
    startedAt: turns[0]?.timestamp ?? fallbackTime,
    endedAt: turns[turns.length - 1]?.timestamp ?? fallbackTime,
    turns,
    parseWarnings,
  };
}
