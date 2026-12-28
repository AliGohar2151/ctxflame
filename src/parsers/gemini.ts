import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { calculateTurnCost } from '../pricing.js';
import type { NormalizedSession, SessionTurn, TokenUsage, ToolEvent } from '../types.js';
import { classifyTool, estimateContentTokens, extractTextPreview, walkFiles } from './utils.js';

interface GeminiToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: string;
  timestamp?: string;
}

interface GeminiMessage {
  id?: string;
  type?: string;
  timestamp?: string;
  model?: string;
  content?: unknown;
  tokens?: {
    input?: number;
    output?: number;
    cached?: number;
    thoughts?: number;
    tool?: number;
  };
  toolCalls?: GeminiToolCall[];
}

interface GeminiSessionDoc {
  sessionId?: string;
  projectHash?: string;
  startTime?: string;
  lastUpdated?: string;
  messages?: GeminiMessage[];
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
      const parsed = JSON.parse(raw) as GeminiSessionDoc;
      return { doc: parsed, warnings: 0 };
    } catch {
      return { doc: null, warnings: 1 };
    }
  }

  // Newer Gemini CLI builds may write JSONL snapshots or `$set` updates
  let warnings = 0;
  let merged: GeminiSessionDoc = { messages: [] };
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed) as Record<string, unknown>;
      if (Array.isArray(rec.messages)) {
        merged = rec as unknown as GeminiSessionDoc;
      } else if (rec.$set && typeof rec.$set === 'object') {
        const setObj = rec.$set as Record<string, unknown>;
        if (Array.isArray(setObj.messages)) {
          merged.messages = setObj.messages as GeminiMessage[];
        }
      } else if (rec.type === 'user' || rec.type === 'gemini') {
        merged.messages = merged.messages ?? [];
        merged.messages.push(rec as unknown as GeminiMessage);
      }
    } catch {
      warnings++;
    }
  }
  return { doc: merged.messages && merged.messages.length > 0 ? merged : null, warnings };
}

export function parseGeminiSessionFile(filePath: string): NormalizedSession | null {
  const { doc, warnings } = loadGeminiDocument(filePath);
  if (!doc || !Array.isArray(doc.messages)) return null;

  const turns: SessionTurn[] = [];
  let lastUserPrompt: string | undefined;

  for (const msg of doc.messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.type === 'user') {
      const preview = extractTextPreview(msg.content);
      if (preview) lastUserPrompt = preview;
      continue;
    }
    if (msg.type !== 'gemini') continue;

    const tok = msg.tokens;
    if (!tok) continue;

    const rawInput = Number(tok.input ?? 0);
    const cached = Number(tok.cached ?? 0);
    const uncachedInput = Math.max(0, rawInput - cached);
    const thoughts = Number(tok.thoughts ?? 0);
    const output = Number(tok.output ?? 0) + thoughts;

    const usage: TokenUsage = {
      input: uncachedInput,
      output,
      cacheWrite: 0,
      cacheRead: cached,
    };
    if (thoughts > 0) usage.reasoning = thoughts;

    const model = typeof msg.model === 'string' && msg.model ? msg.model : 'gemini-2.5-pro';
    const turnIdx = turns.length;
    const tools: ToolEvent[] = [];

    if (Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (!tc || typeof tc.name !== 'string') continue;
        const classified = classifyTool(tc.name, tc.args);
        const toolEvent: ToolEvent = {
          id: tc.id ?? `gm-${turnIdx}-${tools.length}`,
          name: tc.name,
          kind: classified.kind,
          resultTokens: estimateContentTokens(tc.result),
          isError: tc.status === 'error' || tc.status === 'failed',
          turnIndex: turnIdx,
        };
        if (classified.target) toolEvent.target = classified.target;
        if (tc.timestamp ?? msg.timestamp) toolEvent.timestamp = (tc.timestamp ?? msg.timestamp)!;
        tools.push(toolEvent);
      }
    }

    const turn: SessionTurn = {
      index: turnIdx,
      id: msg.id ?? `gemini-${turnIdx}`,
      model,
      usage,
      costUsd: calculateTurnCost(model, usage),
      contextSize: uncachedInput + cached,
      tools,
    };
    if (msg.timestamp) turn.timestamp = msg.timestamp;
    if (lastUserPrompt) turn.userPromptPreview = lastUserPrompt;
    if (typeof msg.content === 'string') turn.assistantTextLength = msg.content.length;
    turns.push(turn);
  }

  if (turns.length === 0) return null;

  const fallbackTime = new Date(fs.statSync(filePath).mtimeMs).toISOString();
  const shortHash =
    typeof doc.projectHash === 'string' && doc.projectHash
      ? doc.projectHash.slice(0, 8)
      : path.basename(path.dirname(path.dirname(filePath))).slice(0, 8);

  return {
    id: doc.sessionId ?? path.basename(filePath, path.extname(filePath)),
    agent: 'gemini-cli',
    project: `gemini:${shortHash}`,
    sourcePath: filePath,
    startedAt: doc.startTime ?? turns[0]?.timestamp ?? fallbackTime,
    endedAt: doc.lastUpdated ?? turns[turns.length - 1]?.timestamp ?? fallbackTime,
    turns,
    parseWarnings: warnings,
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
