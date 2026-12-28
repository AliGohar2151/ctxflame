import * as fs from 'node:fs';
import * as path from 'node:path';
import { calculateTurnCost } from '../pricing.js';
import type { NormalizedSession, SessionTurn, TokenUsage, ToolEvent } from '../types.js';
import { classifyTool, isPlainObject, parseNonNegativeToken } from './utils.js';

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

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parseWarnings++;
      continue;
    }

    if (!isPlainObject(parsed)) {
      parseWarnings++;
      continue;
    }

    if (typeof parsed.session_id === 'string' && parsed.session_id) sessionId = parsed.session_id;
    if (typeof parsed.project === 'string' && parsed.project) project = parsed.project;

    const hasTokenField =
      parsed.input_tokens !== undefined ||
      parsed.output_tokens !== undefined ||
      parsed.cache_write_tokens !== undefined ||
      parsed.cache_read_tokens !== undefined;

    const inp = parseNonNegativeToken(parsed.input_tokens);
    const out = parseNonNegativeToken(parsed.output_tokens);
    const cw = parseNonNegativeToken(parsed.cache_write_tokens);
    const cr = parseNonNegativeToken(parsed.cache_read_tokens);
    const reas = parseNonNegativeToken(parsed.reasoning_tokens);

    if (inp.invalid || out.invalid || cw.invalid || cr.invalid || reas.invalid) {
      parseWarnings++;
    }

    const turnIdx = turns.length;
    const tools: ToolEvent[] = [];
    const timestamp = typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined;

    if (parsed.tools !== undefined) {
      if (!Array.isArray(parsed.tools)) {
        parseWarnings++;
      } else {
        for (let i = 0; i < parsed.tools.length; i++) {
          const item = parsed.tools[i];
          if (!isPlainObject(item) || typeof item.name !== 'string' || !item.name.trim()) {
            parseWarnings++;
            continue;
          }
          const rt = parseNonNegativeToken(item.result_tokens);
          if (rt.invalid) parseWarnings++;
          const rawTarget = typeof item.target === 'string' && item.target ? item.target : undefined;
          const classified = classifyTool(item.name, rawTarget ? { path: rawTarget } : undefined);
          const evt: ToolEvent = {
            id: `gen-${turnIdx}-${tools.length}`,
            name: item.name,
            kind: classified.kind,
            resultTokens: rt.value,
            isError: item.is_error === true,
            turnIndex: turnIdx,
          };
          if (rawTarget ?? classified.target) evt.target = (rawTarget ?? classified.target)!;
          if (timestamp) evt.timestamp = timestamp;
          tools.push(evt);
        }
      }
    }

    // Skip lines that had no valid token values and no valid tools (e.g. completely invalid records)
    const totalRaw = inp.value + out.value + cw.value + cr.value;
    if (!hasTokenField && tools.length === 0) {
      parseWarnings++;
      continue;
    }
    if (totalRaw === 0 && tools.length === 0 && (inp.invalid || out.invalid || cw.invalid || cr.invalid)) {
      continue;
    }

    // Clamp cache_read_tokens <= input_tokens when input_tokens is provided so cacheRead cannot
    // inflate contextSize or cacheHitRate beyond 100%.
    let cacheRead = cr.value;
    let uncachedInput = inp.value;
    if (parsed.input_tokens !== undefined && cacheRead > inp.value) {
      parseWarnings++;
      cacheRead = inp.value;
    }
    if (parsed.input_tokens !== undefined && cacheRead > 0 && cw.value === 0) {
      uncachedInput = Math.max(0, inp.value - cacheRead);
    }

    const model = typeof parsed.model === 'string' && parsed.model ? parsed.model : 'claude-sonnet-4-5';
    const usage: TokenUsage = {
      input: uncachedInput,
      output: out.value,
      cacheWrite: cw.value,
      cacheRead,
    };
    if (reas.value > 0) usage.reasoning = reas.value;

    const turn: SessionTurn = {
      index: turnIdx,
      id: `generic-${turnIdx}`,
      model,
      usage,
      costUsd: calculateTurnCost(model, usage),
      contextSize: usage.input + usage.cacheWrite + usage.cacheRead,
      tools,
    };
    if (timestamp) turn.timestamp = timestamp;
    if (parsed.compaction_before === true) turn.compactionBefore = true;
    if (typeof parsed.prompt === 'string' && parsed.prompt) turn.userPromptPreview = parsed.prompt;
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
