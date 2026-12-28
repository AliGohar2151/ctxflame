import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { calculateTurnCost } from '../pricing.js';
import type { NormalizedSession, SessionTurn, TokenUsage, ToolEvent } from '../types.js';
import {
  classifyTool,
  estimateContentTokens,
  extractTextPreview,
  isPlainObject,
  parseNonNegativeToken,
  walkFiles,
} from './utils.js';

export function getDefaultCodexDirs(): string[] {
  const base = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
  return [path.join(base, 'sessions'), path.join(base, 'archived_sessions')];
}

export function parseCodexSessionFile(filePath: string): NormalizedSession | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  const turns: SessionTurn[] = [];
  const pendingTools: ToolEvent[] = [];
  const toolByCallId = new Map<string, ToolEvent>();

  let parseWarnings = 0;
  let sessionId = path.basename(filePath, '.jsonl');
  let project = 'codex-workspace';
  let currentModel = 'gpt-5-codex';
  let lastTotalTokens = -1;
  let prevCumulative = { input: 0, cached: 0, output: 0, reasoning: 0 };
  let lastUserPrompt: string | undefined;
  let lastTimestamp: string | undefined;

  for (const line of lines) {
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

    const entryType = typeof parsed.type === 'string' ? parsed.type : undefined;
    const timestamp = typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined;
    if (timestamp) lastTimestamp = timestamp;
    const payload = parsed.payload;
    if (!isPlainObject(payload)) {
      if (entryType) parseWarnings++;
      continue;
    }

    if (entryType === 'session_meta') {
      if (typeof payload.id === 'string' && payload.id) sessionId = payload.id;
      const cwd =
        (typeof payload.cwd === 'string' && payload.cwd) ||
        (typeof payload.working_directory === 'string' && payload.working_directory);
      if (cwd) {
        const segs = cwd.replace(/\\/g, '/').split('/').filter(Boolean);
        if (segs.length > 0) project = segs[segs.length - 1]!;
      }
      continue;
    }

    if (entryType === 'turn_context') {
      if (typeof payload.model === 'string' && payload.model) {
        currentModel = payload.model;
      }
      continue;
    }

    if (entryType === 'response_item') {
      const itemType = payload.type;
      if (itemType === 'message' && payload.role === 'user') {
        const preview = extractTextPreview(payload.content);
        if (preview) lastUserPrompt = preview;
        continue;
      }

      if (itemType === 'function_call' || itemType === 'custom_tool_call') {
        const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name : 'shell';
        const callId =
          typeof payload.call_id === 'string' && payload.call_id
            ? payload.call_id
            : `cx-tool-${turns.length}-${pendingTools.length}`;
        let parsedArgs: Record<string, unknown> | undefined;
        if (typeof payload.arguments === 'string') {
          try {
            const p = JSON.parse(payload.arguments) as unknown;
            if (isPlainObject(p)) {
              parsedArgs = p;
            }
          } catch {
            parsedArgs = { command: payload.arguments };
          }
        } else if (isPlainObject(payload.input)) {
          parsedArgs = payload.input;
        } else if (typeof payload.input === 'string') {
          parsedArgs = { command: payload.input };
        }

        const classified = classifyTool(name, parsedArgs);
        const toolEvent: ToolEvent = {
          id: callId,
          name,
          kind: classified.kind,
          resultTokens: 0,
          isError: false,
          turnIndex: turns.length,
        };
        if (classified.target) toolEvent.target = classified.target;
        if (timestamp) toolEvent.timestamp = timestamp;
        pendingTools.push(toolEvent);
        toolByCallId.set(callId, toolEvent);
        continue;
      }

      if (itemType === 'function_call_output' || itemType === 'custom_tool_call_output') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
        const target = toolByCallId.get(callId);
        if (target) {
          target.resultTokens = estimateContentTokens(payload.output);
          if (typeof payload.output === 'string') {
            if (
              /exit code:\s*[1-9]/i.test(payload.output) ||
              /Process exited with code [1-9]/i.test(payload.output) ||
              /\bFAILED\b|\bTraceback\b|\bError:/i.test(payload.output)
            ) {
              target.isError = true;
            }
          }
        }
        continue;
      }
    }

    if (entryType === 'event_msg' && payload.type === 'token_count') {
      const info = payload.info;
      if (!isPlainObject(info)) {
        parseWarnings++;
        continue;
      }

      const totalUsage = isPlainObject(info.total_token_usage) ? info.total_token_usage : undefined;
      const lastUsage = isPlainObject(info.last_token_usage) ? info.last_token_usage : undefined;
      if (!lastUsage && !totalUsage) continue;

      const totalTokCheck = parseNonNegativeToken(totalUsage?.total_tokens);
      if (totalTokCheck.invalid) parseWarnings++;
      const runningTotal = totalUsage?.total_tokens !== undefined ? totalTokCheck.value : -1;
      if (runningTotal > 0 && runningTotal === lastTotalTokens) {
        // Codex occasionally emits duplicate unchanged token_count events.
        continue;
      }
      if (runningTotal > 0) lastTotalTokens = runningTotal;

      let rawInput = 0;
      let cached = 0;
      let output = 0;
      let reasoning = 0;

      if (lastUsage) {
        const inp = parseNonNegativeToken(lastUsage.input_tokens);
        const cr = parseNonNegativeToken(lastUsage.cached_input_tokens);
        const out = parseNonNegativeToken(lastUsage.output_tokens);
        const reas = parseNonNegativeToken(lastUsage.reasoning_output_tokens);
        if (inp.invalid || cr.invalid || out.invalid || reas.invalid) parseWarnings++;
        rawInput = inp.value;
        cached = cr.value;
        output = out.value;
        reasoning = reas.value;

        if (totalUsage) {
          const ti = parseNonNegativeToken(totalUsage.input_tokens);
          const tc = parseNonNegativeToken(totalUsage.cached_input_tokens);
          const to = parseNonNegativeToken(totalUsage.output_tokens);
          const tr = parseNonNegativeToken(totalUsage.reasoning_output_tokens);
          prevCumulative = {
            input: Math.max(prevCumulative.input, ti.value),
            cached: Math.max(prevCumulative.cached, tc.value),
            output: Math.max(prevCumulative.output, to.value),
            reasoning: Math.max(prevCumulative.reasoning, tr.value),
          };
        }
      } else if (totalUsage) {
        // Cumulative-only event: diff against previous cumulative totals so we never double-count.
        const ti = parseNonNegativeToken(totalUsage.input_tokens);
        const tc = parseNonNegativeToken(totalUsage.cached_input_tokens);
        const to = parseNonNegativeToken(totalUsage.output_tokens);
        const tr = parseNonNegativeToken(totalUsage.reasoning_output_tokens);
        if (ti.invalid || tc.invalid || to.invalid || tr.invalid) parseWarnings++;

        rawInput = Math.max(0, ti.value - prevCumulative.input);
        cached = Math.max(0, tc.value - prevCumulative.cached);
        output = Math.max(0, to.value - prevCumulative.output);
        reasoning = Math.max(0, tr.value - prevCumulative.reasoning);

        prevCumulative = {
          input: Math.max(prevCumulative.input, ti.value),
          cached: Math.max(prevCumulative.cached, tc.value),
          output: Math.max(prevCumulative.output, to.value),
          reasoning: Math.max(prevCumulative.reasoning, tr.value),
        };

        if (rawInput === 0 && output === 0 && cached === 0) {
          continue;
        }
      }

      if (cached > rawInput) {
        parseWarnings++;
        cached = rawInput;
      }
      const uncachedInput = Math.max(0, rawInput - cached);

      const usage: TokenUsage = {
        input: uncachedInput,
        output,
        cacheWrite: 0,
        cacheRead: cached,
      };
      if (reasoning > 0) usage.reasoning = reasoning;

      const turnIdx = turns.length;
      const attachedTools = pendingTools.splice(0, pendingTools.length).map((t) => ({
        ...t,
        turnIndex: turnIdx,
      }));

      const turn: SessionTurn = {
        index: turnIdx,
        id: `codex-${turnIdx}`,
        model: currentModel,
        usage,
        costUsd: calculateTurnCost(currentModel, usage),
        contextSize: uncachedInput + cached,
        tools: attachedTools,
      };
      if (timestamp) turn.timestamp = timestamp;
      if (lastUserPrompt) turn.userPromptPreview = lastUserPrompt;
      turns.push(turn);
    }
  }

  // Flush trailing tool calls emitted after the last token_count event so they are never dropped.
  if (pendingTools.length > 0) {
    if (turns.length > 0) {
      const lastTurn = turns[turns.length - 1]!;
      for (const tool of pendingTools.splice(0, pendingTools.length)) {
        lastTurn.tools.push({ ...tool, turnIndex: lastTurn.index });
      }
    } else {
      const usage: TokenUsage = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
      const attached = pendingTools.splice(0, pendingTools.length).map((t) => ({
        ...t,
        turnIndex: 0,
      }));
      const turn: SessionTurn = {
        index: 0,
        id: 'codex-0',
        model: currentModel,
        usage,
        costUsd: 0,
        contextSize: 0,
        tools: attached,
      };
      if (lastTimestamp) turn.timestamp = lastTimestamp;
      if (lastUserPrompt) turn.userPromptPreview = lastUserPrompt;
      turns.push(turn);
    }
  }

  if (turns.length === 0) return null;

  const fallbackTime = new Date(fs.statSync(filePath).mtimeMs).toISOString();
  return {
    id: sessionId,
    agent: 'codex',
    project,
    sourcePath: filePath,
    startedAt: turns[0]?.timestamp ?? fallbackTime,
    endedAt: turns[turns.length - 1]?.timestamp ?? fallbackTime,
    turns,
    parseWarnings,
  };
}

export function discoverCodexSessions(customDir?: string): NormalizedSession[] {
  const dirs = customDir ? [customDir] : getDefaultCodexDirs();
  const files: string[] = [];
  for (const dir of dirs) {
    files.push(...walkFiles(dir, (fp) => fp.endsWith('.jsonl')));
  }
  const sessions: NormalizedSession[] = [];
  for (const file of files) {
    const parsed = parseCodexSessionFile(file);
    if (parsed) sessions.push(parsed);
  }
  return sessions;
}
