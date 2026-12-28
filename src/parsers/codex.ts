import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { calculateTurnCost } from '../pricing.js';
import type { NormalizedSession, SessionTurn, TokenUsage, ToolEvent } from '../types.js';
import { classifyTool, estimateContentTokens, extractTextPreview, walkFiles } from './utils.js';

interface CodexTokenUsageBlock {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
}

interface RawCodexLine {
  timestamp?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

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
  let lastUserPrompt: string | undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: RawCodexLine;
    try {
      entry = JSON.parse(trimmed) as RawCodexLine;
    } catch {
      parseWarnings++;
      continue;
    }

    const payload = entry.payload ?? {};

    if (entry.type === 'session_meta') {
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

    if (entry.type === 'turn_context') {
      if (typeof payload.model === 'string' && payload.model) {
        currentModel = payload.model;
      }
      continue;
    }

    if (entry.type === 'response_item') {
      const itemType = payload.type;
      if (itemType === 'message' && payload.role === 'user') {
        const preview = extractTextPreview(payload.content);
        if (preview) lastUserPrompt = preview;
        continue;
      }

      if (itemType === 'function_call' || itemType === 'custom_tool_call') {
        const name = typeof payload.name === 'string' ? payload.name : 'shell';
        const callId =
          typeof payload.call_id === 'string' ? payload.call_id : `cx-tool-${turns.length}-${pendingTools.length}`;
        let parsedArgs: Record<string, unknown> | undefined;
        if (typeof payload.arguments === 'string') {
          try {
            const p = JSON.parse(payload.arguments) as unknown;
            if (p && typeof p === 'object' && !Array.isArray(p)) {
              parsedArgs = p as Record<string, unknown>;
            }
          } catch {
            parsedArgs = { command: payload.arguments };
          }
        } else if (payload.input && typeof payload.input === 'object') {
          parsedArgs = payload.input as Record<string, unknown>;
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
        if (entry.timestamp) toolEvent.timestamp = entry.timestamp;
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

    if (entry.type === 'event_msg' && payload.type === 'token_count') {
      const info = payload.info as Record<string, unknown> | undefined;
      if (!info) continue;

      const totalUsage = info.total_token_usage as CodexTokenUsageBlock | undefined;
      const lastUsage = (info.last_token_usage ?? totalUsage) as CodexTokenUsageBlock | undefined;
      if (!lastUsage) continue;

      const runningTotal = Number(totalUsage?.total_tokens ?? -1);
      if (runningTotal > 0 && runningTotal === lastTotalTokens) {
        // Codex occasionally emits duplicate unchanged token_count events.
        continue;
      }
      if (runningTotal > 0) lastTotalTokens = runningTotal;

      const rawInput = Number(lastUsage.input_tokens ?? 0);
      const cached = Number(lastUsage.cached_input_tokens ?? 0);
      const uncachedInput = Math.max(0, rawInput - cached);
      const output = Number(lastUsage.output_tokens ?? 0);
      const reasoning = Number(lastUsage.reasoning_output_tokens ?? 0);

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
      if (entry.timestamp) turn.timestamp = entry.timestamp;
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
