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
  isPlainObject,
  parseNonNegativeToken,
  walkFiles,
} from './utils.js';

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

    if (typeof parsed.sessionId === 'string' && parsed.sessionId) {
      sessionId = parsed.sessionId;
    }
    if (typeof parsed.cwd === 'string' && parsed.cwd) {
      const segs = parsed.cwd.replace(/\\/g, '/').split('/').filter(Boolean);
      if (segs.length > 0) project = segs[segs.length - 1]!;
    }

    if (parsed.type === 'system' && parsed.subtype === 'compact_boundary') {
      pendingCompaction = true;
      continue;
    }

    const msg = parsed.message;
    if (!isPlainObject(msg)) continue;

    const entryType = typeof parsed.type === 'string' ? parsed.type : undefined;
    const timestamp = typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined;

    // User messages carry user prompt previews AND tool_result blocks
    if (entryType === 'user' || msg.role === 'user') {
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!isPlainObject(block)) continue;
          if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
            const existingTool = toolById.get(block.tool_use_id);
            if (existingTool) {
              existingTool.resultTokens = estimateContentTokens(block.content);
              if (block.is_error === true) {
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
    if (entryType === 'assistant' || msg.role === 'assistant') {
      const rawUsage = isPlainObject(msg.usage) ? msg.usage : undefined;
      const model = typeof msg.model === 'string' && msg.model ? msg.model : 'claude-sonnet-4-5';
      const dedupeKey =
        (typeof msg.id === 'string' && msg.id) ||
        (typeof parsed.requestId === 'string' && parsed.requestId) ||
        `anon-${++anonymousCounter}`;

      let pending = turnMap.get(dedupeKey);
      if (!pending) {
        pending = {
          key: dedupeKey,
          id: dedupeKey,
          model,
          usage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
          isSidechain: parsed.isSidechain === true,
          compactionBefore: pendingCompaction,
          assistantTextLength: 0,
          tools: [],
        };
        if (timestamp) pending.timestamp = timestamp;
        if (lastUserPrompt) pending.userPromptPreview = lastUserPrompt;
        pendingCompaction = false;
        turnMap.set(dedupeKey, pending);
        turnOrder.push(dedupeKey);
      }

      if (rawUsage) {
        const inp = parseNonNegativeToken(rawUsage.input_tokens);
        const out = parseNonNegativeToken(rawUsage.output_tokens);
        const cw = parseNonNegativeToken(rawUsage.cache_creation_input_tokens);
        const cr = parseNonNegativeToken(rawUsage.cache_read_input_tokens);
        if (inp.invalid || out.invalid || cw.invalid || cr.invalid) {
          parseWarnings++;
        }
        pending.usage.input = Math.max(pending.usage.input, inp.value);
        pending.usage.output = Math.max(pending.usage.output, out.value);
        pending.usage.cacheWrite = Math.max(pending.usage.cacheWrite, cw.value);
        pending.usage.cacheRead = Math.max(pending.usage.cacheRead, cr.value);
      }
      if (timestamp && !pending.timestamp) {
        pending.timestamp = timestamp;
      }
      if (model) {
        pending.model = model;
      }

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!isPlainObject(block)) continue;
          if (block.type === 'text' && typeof block.text === 'string') {
            pending.assistantTextLength += block.text.length;
          } else if (block.type === 'tool_use') {
            if (typeof block.name !== 'string' || !block.name.trim()) {
              parseWarnings++;
              continue;
            }
            const toolId =
              typeof block.id === 'string' && block.id
                ? block.id
                : `${dedupeKey}-tool-${pending.tools.length}`;
            if (!toolById.has(toolId)) {
              const args = isPlainObject(block.input) ? block.input : undefined;
              const classified = classifyTool(block.name, args);
              const toolEvent: ToolEvent = {
                id: toolId,
                name: block.name,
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
