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
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const unit = relMatch[2]!.toLowerCase();
    const mult = unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000;
    return Date.now() - amount * mult;
  }
  const parsed = Date.parse(since);
  return Number.isNaN(parsed) ? null : parsed;
}

export function parseSingleFileAuto(filePath: string): NormalizedSession | null {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Input file does not exist: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`Input path is not a file: ${filePath}`);
  }

  const parsers = [parseClaudeSessionFile, parseCodexSessionFile, parseGeminiSessionFile, parseGenericTraceFile];
  for (const parser of parsers) {
    const result = parser(filePath);
    if (result && result.turns.length > 0) return result;
  }
  throw new Error(`Could not parse any valid agent turns from file: ${filePath}`);
}

export function filterSessions(
  sessions: NormalizedSession[],
  options: Pick<DiscoverOptions, 'agent' | 'since' | 'project'> = {},
): NormalizedSession[] {
  let filtered = [...sessions];

  if (options.agent && options.agent !== 'all') {
    filtered = filtered.filter((s) => s.agent === options.agent);
  }

  if (options.since) {
    const cutoff = parseSinceFilter(options.since);
    if (cutoff === null) {
      throw new Error(`Invalid --since window "${options.since}". Use e.g. 7d, 24h, 30m, or YYYY-MM-DD.`);
    }
    filtered = filtered.filter((s) => Date.parse(s.endedAt) >= cutoff);
  }

  if (options.project) {
    const needle = options.project.toLowerCase();
    filtered = filtered.filter((s) => s.project.toLowerCase().includes(needle));
  }

  filtered.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return filtered;
}

export function discoverSessions(options: DiscoverOptions = {}): NormalizedSession[] {
  let sessions: NormalizedSession[] = [];

  if (options.inputFile) {
    const single = parseSingleFileAuto(options.inputFile);
    if (single) sessions.push(single);
  } else {
    if (options.dir) {
      if (!fs.existsSync(options.dir)) {
        throw new Error(`Log directory does not exist: ${options.dir}`);
      }
      if (!fs.statSync(options.dir).isDirectory()) {
        throw new Error(`Log path is not a directory: ${options.dir}`);
      }
    }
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

  return filterSessions(sessions, options);
}
