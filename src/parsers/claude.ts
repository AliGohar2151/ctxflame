import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { calculateTurnCost } from '../pricing.js';
import type { NormalizedSession, SessionTurn, TokenUsage, ToolEvent } from '../types.js';
import {
  classifyTool,
  decodeClaudeProjectDir,
  estimateContentTokens,
  extractTextPreview,
  walkFiles,
} from './utils.js';

interface RawClaudeLine {
  type?: string;
  subtype?: string;
  timestamp?: string;
  sessionId?: string;
  requestId?: string;
  isSidechain?: boolean;
  cwd?: string;
  message?: {
    id?: string;
    role?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
}

interface PendingTurn {
  key: string;
  id: string;
  timestamp?: string;
  model: string;
  usage: TokenUsage;
  isSidechain: boolean;
  compactionBefore: boolean;
  userPromptPreview?: string;
  assistantTextLength: number;
  tools: ToolEvent[];
}

export function getDefaultClaudeDirs(): string[] {
  const custom = process.env.CLAUDE_CONFIG_DIR;
  if (custom) {
    return custom
      .split(',')
      .map((s) => path.join(s.trim(), 'projects'))
      .filter(Boolean);
  }
  const home = os.homedir();
  return [
    path.join(home, '.claude', 'projects'),
    path.join(home, '.config', 'claude', 'projects'),
  ];
}

export function parseClaudeSessionFile(filePath: string): NormalizedSession | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  const turnOrder: string[] = [];
  const turnMap = new Map<string, PendingTurn>();
  const toolById = new Map<string, ToolEvent>();

  let parseWarnings = 0;
  let sessionId = path.basename(filePath, '.jsonl');
  let project = decodeClaudeProjectDir(path.basename(path.dirname(filePath)));
  let pendingCompaction = false;
  let lastUserPrompt: string | undefined;
  let anonymousCounter = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: RawClaudeLine;
    try {
      entry = JSON.parse(trimmed) as RawClaudeLine;
    } catch {
      parseWarnings++;
      continue;
    }

    if (entry.sessionId && typeof entry.sessionId === 'string') {
      sessionId = entry.sessionId;
    }
    if (entry.cwd && typeof entry.cwd === 'string') {
      const segs = entry.cwd.replace(/\\/g, '/').split('/').filter(Boolean);
      if (segs.length > 0) project = segs[segs.length - 1]!;
    }

    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      pendingCompaction = true;
      continue;
    }

    const msg = entry.message;
    if (!msg) continue;

    // User messages carry user prompt previews AND tool_result blocks
    if (entry.type === 'user' || msg.role === 'user') {
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== 'object') continue;
          const rec = block as Record<string, unknown>;
          if (rec.type === 'tool_result' && typeof rec.tool_use_id === 'string') {
            const existingTool = toolById.get(rec.tool_use_id);
            if (existingTool) {
              existingTool.resultTokens = estimateContentTokens(rec.content);
              if (rec.is_error === true) {
                existingTool.isError = true;
              }
            }
          }
        }
      }
      const preview = extractTextPreview(msg.content);
      if (preview) {
        lastUserPrompt = preview;
      }
      continue;
    }

    // Assistant messages carry token usage and tool_use blocks
    if (entry.type === 'assistant' || msg.role === 'assistant') {
      const rawUsage = msg.usage;
      const model = typeof msg.model === 'string' && msg.model ? msg.model : 'claude-sonnet-4-5';
      const dedupeKey =
        (typeof msg.id === 'string' && msg.id) ||
        (typeof entry.requestId === 'string' && entry.requestId) ||
        `anon-${++anonymousCounter}`;

      let pending = turnMap.get(dedupeKey);
      if (!pending) {
        pending = {
          key: dedupeKey,
          id: dedupeKey,
          model,
          usage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
          isSidechain: entry.isSidechain === true,
          compactionBefore: pendingCompaction,
          assistantTextLength: 0,
          tools: [],
        };
        if (entry.timestamp) pending.timestamp = entry.timestamp;
        if (lastUserPrompt) pending.userPromptPreview = lastUserPrompt;
        pendingCompaction = false;
        turnMap.set(dedupeKey, pending);
        turnOrder.push(dedupeKey);
      }

      // Deduplicate: Claude Code repeats full response usage across content-block lines.
      // Taking the max observed values for a response id avoids 2-3x overcounting.
      if (rawUsage) {
        pending.usage.input = Math.max(pending.usage.input, Number(rawUsage.input_tokens ?? 0));
        pending.usage.output = Math.max(pending.usage.output, Number(rawUsage.output_tokens ?? 0));
        pending.usage.cacheWrite = Math.max(
          pending.usage.cacheWrite,
          Number(rawUsage.cache_creation_input_tokens ?? 0),
        );
        pending.usage.cacheRead = Math.max(
          pending.usage.cacheRead,
          Number(rawUsage.cache_read_input_tokens ?? 0),
        );
      }
      if (entry.timestamp && !pending.timestamp) {
        pending.timestamp = entry.timestamp;
      }
      if (model) {
        pending.model = model;
      }

      // Extract tool_use blocks and assistant text length
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== 'object') continue;
          const rec = block as Record<string, unknown>;
          if (rec.type === 'text' && typeof rec.text === 'string') {
            pending.assistantTextLength += rec.text.length;
          } else if (rec.type === 'tool_use' && typeof rec.name === 'string') {
            const toolId = typeof rec.id === 'string' ? rec.id : `${dedupeKey}-tool-${pending.tools.length}`;
            if (!toolById.has(toolId)) {
              const args =
                rec.input && typeof rec.input === 'object' && !Array.isArray(rec.input)
                  ? (rec.input as Record<string, unknown>)
                  : undefined;
              const classified = classifyTool(rec.name, args);
              const toolEvent: ToolEvent = {
                id: toolId,
                name: rec.name,
                kind: classified.kind,
                resultTokens: 0,
                isError: false,
                turnIndex: turnOrder.indexOf(dedupeKey),
              };
              if (classified.target) toolEvent.target = classified.target;
              if (pending.timestamp) toolEvent.timestamp = pending.timestamp;
              pending.tools.push(toolEvent);
              toolById.set(toolId, toolEvent);
            }
          }
        }
      }
    }
  }

  const turns: SessionTurn[] = [];
  for (const key of turnOrder) {
    const p = turnMap.get(key)!;
    const totalTokens = p.usage.input + p.usage.output + p.usage.cacheWrite + p.usage.cacheRead;
    if (totalTokens === 0 && p.tools.length === 0) continue;

    const idx = turns.length;
    for (const tool of p.tools) {
      tool.turnIndex = idx;
    }

    const turn: SessionTurn = {
      index: idx,
      id: p.id,
      model: p.model,
      usage: p.usage,
      costUsd: calculateTurnCost(p.model, p.usage),
      contextSize: p.usage.input + p.usage.cacheWrite + p.usage.cacheRead,
      tools: p.tools,
    };
    if (p.timestamp) turn.timestamp = p.timestamp;
    if (p.isSidechain) turn.isSidechain = true;
    if (p.compactionBefore) turn.compactionBefore = true;
    if (p.userPromptPreview) turn.userPromptPreview = p.userPromptPreview;
    if (p.assistantTextLength > 0) turn.assistantTextLength = p.assistantTextLength;
    turns.push(turn);
  }

  if (turns.length === 0) return null;

  const fallbackTime = new Date(fs.statSync(filePath).mtimeMs).toISOString();
  return {
    id: sessionId,
    agent: 'claude-code',
    project,
    sourcePath: filePath,
    startedAt: turns[0]?.timestamp ?? fallbackTime,
    endedAt: turns[turns.length - 1]?.timestamp ?? fallbackTime,
    turns,
    parseWarnings,
  };
}

export function discoverClaudeSessions(customDir?: string): NormalizedSession[] {
  const dirs = customDir ? [customDir] : getDefaultClaudeDirs();
  const files: string[] = [];
  for (const dir of dirs) {
    files.push(...walkFiles(dir, (fp) => fp.endsWith('.jsonl')));
  }
  const sessions: NormalizedSession[] = [];
  for (const file of files) {
    const parsed = parseClaudeSessionFile(file);
    if (parsed) sessions.push(parsed);
  }
  return sessions;
}
