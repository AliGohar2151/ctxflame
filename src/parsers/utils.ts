import * as fs from 'node:fs';
import * as path from 'node:path';
import { estimateTokens } from '../pricing.js';
import type { ToolKind } from '../types.js';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseNonNegativeToken(raw: unknown): { value: number; invalid: boolean } {
  if (raw === undefined) return { value: 0, invalid: false };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return { value: 0, invalid: true };
  }
  return { value: Math.round(raw), invalid: false };
}

export function walkFiles(dir: string, matcher: (filePath: string) => boolean, maxDepth = 6): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  function visit(current: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath, depth + 1);
      } else if (entry.isFile() && matcher(fullPath)) {
        results.push(fullPath);
      }
    }
  }

  visit(dir, 0);
  results.sort();
  return results;
}

export function classifyTool(name: unknown, args?: Record<string, unknown>): { kind: ToolKind; target?: string } {
  const lower = typeof name === 'string' ? name.toLowerCase() : '';
  if (!lower) return withTarget('other', extractTarget(args));

  if (lower.startsWith('mcp__') || lower.includes('mcp_')) {
    return withTarget('mcp', extractTarget(args));
  }

  if (
    lower === 'read' ||
    lower === 'read_file' ||
    lower === 'view_file' ||
    lower === 'cat' ||
    lower === 'readfile'
  ) {
    return withTarget('read', extractTarget(args));
  }

  if (
    lower === 'edit' ||
    lower === 'write' ||
    lower === 'write_file' ||
    lower === 'replace' ||
    lower === 'apply_patch' ||
    lower === 'multiedit' ||
    lower === 'edit_file'
  ) {
    return withTarget('edit', extractTarget(args));
  }

  if (
    lower === 'grep' ||
    lower === 'glob' ||
    lower === 'search' ||
    lower === 'find' ||
    lower === 'list_directory' ||
    lower === 'ripgrep'
  ) {
    return withTarget('search', extractTarget(args));
  }

  if (
    lower === 'bash' ||
    lower === 'shell' ||
    lower === 'run_shell_command' ||
    lower === 'run_command' ||
    lower === 'exec_command' ||
    lower === 'terminal'
  ) {
    const cmd = extractCommand(args);
    if (cmd) {
      const readTarget = detectShellFileRead(cmd);
      if (readTarget) {
        return { kind: 'read', target: readTarget };
      }
      return { kind: 'shell', target: truncate(cmd, 120) };
    }
    return { kind: 'shell' };
  }

  return withTarget('other', extractTarget(args));
}

function withTarget(kind: ToolKind, target?: string): { kind: ToolKind; target?: string } {
  return target ? { kind, target } : { kind };
}

function extractTarget(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined;
  const candidateKeys = [
    'file_path',
    'filePath',
    'path',
    'AbsolutePath',
    'target_file',
    'TargetFile',
    'filename',
    'pattern',
    'query',
    'command',
    'cmd',
  ];
  for (const key of candidateKeys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return normalizePathLabel(val.trim());
    }
  }
  return undefined;
}

function extractCommand(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined;
  const raw = args.command ?? args.cmd ?? args.CommandLine ?? args.script;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  if (Array.isArray(raw)) {
    const parts = raw.filter((v): v is string => typeof v === 'string');
    if (parts.length >= 3 && (parts[0] === 'bash' || parts[0] === 'sh') && parts[1] === '-lc') {
      return parts.slice(2).join(' ').trim();
    }
    if (parts.length > 0) return parts.join(' ').trim();
  }
  return undefined;
}

/**
 * Detects simple single-file read shell commands (`cat path`, `sed -n ... path`, `head/tail path`)
 * so shell-first agents like Codex CLI also benefit from redundant-read detection.
 */
export function detectShellFileRead(cmd: string): string | undefined {
  const trimmed = cmd.trim();
  if (trimmed.includes('&&') || trimmed.includes('|') || trimmed.includes('>') || trimmed.includes(';')) {
    return undefined;
  }
  const catMatch = /^(?:cat|nl|bat)\s+(?:-[a-zA-Z0-9]+\s+)*([^\s-][^\s]*)$/.exec(trimmed);
  if (catMatch?.[1]) return normalizePathLabel(catMatch[1]);

  const headTailMatch = /^(?:head|tail)\s+(?:-[nc]\s+\d+\s+|-n\d+\s+)*([^\s-][^\s]*)$/.exec(trimmed);
  if (headTailMatch?.[1]) return normalizePathLabel(headTailMatch[1]);

  const sedMatch = /^sed\s+-n\s+['"][0-9,$p;]+['"]\s+([^\s-][^\s]*)$/.exec(trimmed);
  if (sedMatch?.[1]) return normalizePathLabel(sedMatch[1]);

  return undefined;
}

export function normalizePathLabel(raw: string): string {
  const cleaned = raw.replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
  // Keep relative-looking trailing segments for cleaner reports
  const segments = cleaned.split('/').filter(Boolean);
  if (cleaned.startsWith('/') && segments.length > 4) {
    return segments.slice(-3).join('/');
  }
  return cleaned;
}

export function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') return estimateTokens(content);
  if (Array.isArray(content)) {
    let total = 0;
    for (const block of content) {
      if (typeof block === 'string') {
        total += estimateTokens(block);
      } else if (block && typeof block === 'object') {
        const rec = block as Record<string, unknown>;
        if (rec.type === 'image') {
          total += 1500;
        } else if (typeof rec.text === 'string') {
          total += estimateTokens(rec.text);
        } else {
          total += estimateTokens(JSON.stringify(rec));
        }
      }
    }
    return total;
  }
  if (content && typeof content === 'object') {
    return estimateTokens(JSON.stringify(content));
  }
  return 0;
}

export function extractTextPreview(content: unknown, maxLen = 110): string | undefined {
  if (typeof content === 'string') {
    const clean = content.replace(/\s+/g, ' ').trim();
    return clean ? truncate(clean, maxLen) : undefined;
  }
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') texts.push(item);
      else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (rec.type === 'text' && typeof rec.text === 'string') {
          texts.push(rec.text);
        }
      }
    }
    const joined = texts.join(' ').replace(/\s+/g, ' ').trim();
    return joined ? truncate(joined, maxLen) : undefined;
  }
  return undefined;
}

export function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return `${str.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function decodeClaudeProjectDir(encodedName: string): string {
  // Claude Code encodes `/Users/alice/code/my-app` as `-Users-alice-code-my-app`
  const parts = encodedName.split('-').filter(Boolean);
  if (parts.length === 0) return encodedName;
  return parts.slice(-2).join('/');
}
