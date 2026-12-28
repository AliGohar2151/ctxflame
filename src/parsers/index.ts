import * as fs from 'node:fs';
import { discoverClaudeSessions, parseClaudeSessionFile } from './claude.js';
import { discoverCodexSessions, parseCodexSessionFile } from './codex.js';
import { discoverGeminiSessions, parseGeminiSessionFile } from './gemini.js';
import { parseGenericTraceFile } from './generic.js';
import type { AgentKind, NormalizedSession } from '../types.js';

export interface DiscoverOptions {
  agent?: AgentKind | 'all';
  dir?: string;
  inputFile?: string;
  since?: string;
  project?: string;
}

export function parseSinceFilter(since: string): number | null {
  const relMatch = /^(\d+)([dhm])$/i.exec(since.trim());
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2]!.toLowerCase();
    const mult = unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000;
    return Date.now() - amount * mult;
  }
  const parsed = Date.parse(since);
  return Number.isNaN(parsed) ? null : parsed;
}

export function parseSingleFileAuto(filePath: string): NormalizedSession | null {
  if (!fs.existsSync(filePath)) return null;
  const parsers = [parseClaudeSessionFile, parseCodexSessionFile, parseGeminiSessionFile, parseGenericTraceFile];
  for (const parser of parsers) {
    const result = parser(filePath);
    if (result && result.turns.length > 0) return result;
  }
  return null;
}

export function discoverSessions(options: DiscoverOptions = {}): NormalizedSession[] {
  let sessions: NormalizedSession[] = [];

  if (options.inputFile) {
    const single = parseSingleFileAuto(options.inputFile);
    if (single) sessions.push(single);
  } else {
    const agent = options.agent ?? 'all';
    if (agent === 'all' || agent === 'claude-code') {
      sessions.push(...discoverClaudeSessions(options.dir));
    }
    if (agent === 'all' || agent === 'codex') {
      sessions.push(...discoverCodexSessions(options.dir));
    }
    if (agent === 'all' || agent === 'gemini-cli') {
      sessions.push(...discoverGeminiSessions(options.dir));
    }
  }

  if (options.since) {
    const cutoff = parseSinceFilter(options.since);
    if (cutoff !== null) {
      sessions = sessions.filter((s) => Date.parse(s.endedAt) >= cutoff);
    }
  }

  if (options.project) {
    const needle = options.project.toLowerCase();
    sessions = sessions.filter((s) => s.project.toLowerCase().includes(needle));
  }

  sessions.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return sessions;
}
