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

interface GeminiSessionDoc {
  sessionId?: string;
  projectHash?: string;
  startTime?: string;
  lastUpdated?: string;
  messages?: unknown[];
}

export function getDefaultGeminiDirs(): string[] {
  const custom = process.env.GEMINI_DATA_DIR;
  if (custom) {
    return custom
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [path.join(os.homedir(), '.gemini', 'tmp')];
}

function loadGeminiDocument(filePath: string): { doc: GeminiSessionDoc | null; warnings: number } {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { doc: null, warnings: 0 };
  }

  if (filePath.endsWith('.json')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isPlainObject(parsed)) return { doc: null, warnings: 1 };
      return { doc: parsed as unknown as GeminiSessionDoc, warnings: 0 };
    } catch {
      return { doc: null, warnings: 1 };
    }
  }

  let warnings = 0;
  let merged: GeminiSessionDoc = { messages: [] };
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed) as unknown;
      if (!isPlainObject(rec)) {
        warnings++;
        continue;
      }
      if (Array.isArray(rec.messages)) {
        merged = rec as unknown as GeminiSessionDoc;
      } else if (isPlainObject(rec.$set) && Array.isArray(rec.$set.messages)) {
        merged.messages = rec.$set.messages;
      } else if (rec.type === 'user' || rec.type === 'gemini') {
        merged.messages = merged.messages ?? [];
        merged.messages.push(rec);
      }
    } catch {
      warnings++;
    }
  }
  return { doc: merged.messages && merged.messages.length > 0 ? merged : null, warnings };
}

export function parseGeminiSessionFile(filePath: string): NormalizedSession | null {
  const { doc, warnings: initialWarnings } = loadGeminiDocument(filePath);
  if (!doc || !Array.isArray(doc.messages)) return null;

  let parseWarnings = initialWarnings;
  const turns: SessionTurn[] = [];
  let lastUserPrompt: string | undefined;

  for (const rawMsg of doc.messages) {
    if (!isPlainObject(rawMsg)) {
      parseWarnings++;
      continue;
    }
    if (rawMsg.type === 'user') {
      const preview = extractTextPreview(rawMsg.content);
      if (preview) lastUserPrompt = preview;
      continue;
    }
    if (rawMsg.type !== 'gemini') continue;

    const tok = rawMsg.tokens;
    if (!isPlainObject(tok)) continue;

    const inp = parseNonNegativeToken(tok.input);
    const cr = parseNonNegativeToken(tok.cached);
    const out = parseNonNegativeToken(tok.output);
    const th = parseNonNegativeToken(tok.thoughts);
    if (inp.invalid || cr.invalid || out.invalid || th.invalid) {
      parseWarnings++;
    }

    const rawInput = inp.value;
    let cached = cr.value;
    if (cached > rawInput) {
      parseWarnings++;
      cached = rawInput;
    }
    const uncachedInput = Math.max(0, rawInput - cached);
    const thoughts = th.value;
    const output = out.value + thoughts;

    const usage: TokenUsage = {
      input: uncachedInput,
      output,
      cacheWrite: 0,
      cacheRead: cached,
    };
    if (thoughts > 0) usage.reasoning = thoughts;

    const model = typeof rawMsg.model === 'string' && rawMsg.model ? rawMsg.model : 'gemini-2.5-pro';
    const turnIdx = turns.length;
    const tools: ToolEvent[] = [];
    const msgTimestamp = typeof rawMsg.timestamp === 'string' ? rawMsg.timestamp : undefined;

    if (rawMsg.toolCalls !== undefined && !Array.isArray(rawMsg.toolCalls)) {
      parseWarnings++;
    } else if (Array.isArray(rawMsg.toolCalls)) {
      for (const tc of rawMsg.toolCalls) {
        if (!isPlainObject(tc) || typeof tc.name !== 'string' || !tc.name.trim()) {
          parseWarnings++;
          continue;
        }
        const args = isPlainObject(tc.args) ? tc.args : undefined;
        const classified = classifyTool(tc.name, args);
        const toolEvent: ToolEvent = {
          id: typeof tc.id === 'string' && tc.id ? tc.id : `gm-${turnIdx}-${tools.length}`,
          name: tc.name,
          kind: classified.kind,
          resultTokens: estimateContentTokens(tc.result),
          isError: tc.status === 'error' || tc.status === 'failed',
          turnIndex: turnIdx,
        };
        if (classified.target) toolEvent.target = classified.target;
        const tcTs = typeof tc.timestamp === 'string' ? tc.timestamp : msgTimestamp;
        if (tcTs) toolEvent.timestamp = tcTs;
        tools.push(toolEvent);
      }
    }

    const turn: SessionTurn = {
      index: turnIdx,
      id: typeof rawMsg.id === 'string' && rawMsg.id ? rawMsg.id : `gemini-${turnIdx}`,
      model,
      usage,
      costUsd: calculateTurnCost(model, usage),
      contextSize: uncachedInput + cached,
      tools,
    };
    if (msgTimestamp) turn.timestamp = msgTimestamp;
    if (lastUserPrompt) turn.userPromptPreview = lastUserPrompt;
    if (typeof rawMsg.content === 'string') turn.assistantTextLength = rawMsg.content.length;
    turns.push(turn);
  }

  if (turns.length === 0) return null;

  const fallbackTime = new Date(fs.statSync(filePath).mtimeMs).toISOString();
  const shortHash =
    typeof doc.projectHash === 'string' && doc.projectHash
      ? doc.projectHash.slice(0, 8)
      : path.basename(path.dirname(path.dirname(filePath))).slice(0, 8);

  return {
    id: typeof doc.sessionId === 'string' && doc.sessionId ? doc.sessionId : path.basename(filePath, path.extname(filePath)),
    agent: 'gemini-cli',
    project: `gemini:${shortHash}`,
    sourcePath: filePath,
    startedAt: (typeof doc.startTime === 'string' && doc.startTime) || turns[0]?.timestamp || fallbackTime,
    endedAt: (typeof doc.lastUpdated === 'string' && doc.lastUpdated) || turns[turns.length - 1]?.timestamp || fallbackTime,
    turns,
    parseWarnings,
  };
}

export function discoverGeminiSessions(customDir?: string): NormalizedSession[] {
  const dirs = customDir ? [customDir] : getDefaultGeminiDirs();
  const files: string[] = [];
  for (const dir of dirs) {
    files.push(
      ...walkFiles(dir, (fp) => {
        const normalized = fp.replace(/\\/g, '/');
        const inChats = normalized.includes('/chats/') || Boolean(customDir);
        return inChats && (fp.endsWith('.json') || fp.endsWith('.jsonl'));
      }),
    );
  }
  const sessions: NormalizedSession[] = [];
  for (const file of files) {
    const parsed = parseGeminiSessionFile(file);
    if (parsed) sessions.push(parsed);
  }
  return sessions;
}
