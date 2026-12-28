import * as fs from 'node:fs';
import type { TokenUsage } from './types.js';

export interface ModelPricing {
  /** Family display label */
  family: string;
  /** USD per 1M uncached input tokens */
  inputPerM: number;
  /** USD per 1M output tokens */
  outputPerM: number;
  /** USD per 1M prompt cache write tokens */
  cacheWritePerM: number;
  /** USD per 1M prompt cache read tokens */
  cacheReadPerM: number;
  /** Effective context window size in tokens */
  contextWindow: number;
  /** Whether model is considered a high-cost flagship/reasoning tier */
  isFlagship: boolean;
}

const DEFAULT_PRICING: Record<string, ModelPricing> = {
  'claude-opus': {
    family: 'Claude Opus',
    inputPerM: 15.0,
    outputPerM: 75.0,
    cacheWritePerM: 18.75,
    cacheReadPerM: 1.5,
    contextWindow: 200_000,
    isFlagship: true,
  },
  'claude-sonnet': {
    family: 'Claude Sonnet',
    inputPerM: 3.0,
    outputPerM: 15.0,
    cacheWritePerM: 3.75,
    cacheReadPerM: 0.3,
    contextWindow: 200_000,
    isFlagship: false,
  },
  'claude-haiku': {
    family: 'Claude Haiku',
    inputPerM: 0.8,
    outputPerM: 4.0,
    cacheWritePerM: 1.0,
    cacheReadPerM: 0.08,
    contextWindow: 200_000,
    isFlagship: false,
  },
  'gpt-5-pro': {
    family: 'GPT-5 Pro',
    inputPerM: 10.0,
    outputPerM: 40.0,
    cacheWritePerM: 10.0,
    cacheReadPerM: 1.0,
    contextWindow: 256_000,
    isFlagship: true,
  },
  'gpt-5': {
    family: 'GPT-5 / Codex',
    inputPerM: 2.5,
    outputPerM: 10.0,
    cacheWritePerM: 2.5,
    cacheReadPerM: 0.25,
    contextWindow: 256_000,
    isFlagship: false,
  },
  'o3': {
    family: 'OpenAI o3',
    inputPerM: 10.0,
    outputPerM: 40.0,
    cacheWritePerM: 10.0,
    cacheReadPerM: 2.5,
    contextWindow: 200_000,
    isFlagship: true,
  },
  'o4-mini': {
    family: 'OpenAI o4-mini',
    inputPerM: 1.1,
    outputPerM: 4.4,
    cacheWritePerM: 1.1,
    cacheReadPerM: 0.275,
    contextWindow: 200_000,
    isFlagship: false,
  },
  'gpt-4.1': {
    family: 'GPT-4.1',
    inputPerM: 2.0,
    outputPerM: 8.0,
    cacheWritePerM: 2.0,
    cacheReadPerM: 0.5,
    contextWindow: 1_000_000,
    isFlagship: false,
  },
  'gemini-pro': {
    family: 'Gemini Pro',
    inputPerM: 1.25,
    outputPerM: 10.0,
    cacheWritePerM: 1.25,
    cacheReadPerM: 0.31,
    contextWindow: 1_000_000,
    isFlagship: true,
  },
  'gemini-flash': {
    family: 'Gemini Flash',
    inputPerM: 0.15,
    outputPerM: 0.6,
    cacheWritePerM: 0.15,
    cacheReadPerM: 0.0375,
    contextWindow: 1_000_000,
    isFlagship: false,
  },
  default: {
    family: 'Generic Frontier Model',
    inputPerM: 3.0,
    outputPerM: 15.0,
    cacheWritePerM: 3.75,
    cacheReadPerM: 0.3,
    contextWindow: 200_000,
    isFlagship: false,
  },
};

let customOverridesCache: Record<string, Partial<ModelPricing>> | null = null;
let customOverridesPath: string | undefined;

export function resetPricingCache(): void {
  customOverridesCache = null;
  customOverridesPath = undefined;
}

function validatePricingOverride(
  modelKey: string,
  raw: unknown,
  warnings: string[],
): Partial<ModelPricing> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push(`CTXFLAME_PRICES: ignoring non-object entry for "${modelKey}"`);
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const clean: Partial<ModelPricing> = {};

  if (typeof rec.family === 'string' && rec.family.trim()) {
    clean.family = rec.family.trim();
  }
  if (typeof rec.isFlagship === 'boolean') {
    clean.isFlagship = rec.isFlagship;
  }

  const rateFields = ['inputPerM', 'outputPerM', 'cacheWritePerM', 'cacheReadPerM'] as const;
  for (const field of rateFields) {
    if (rec[field] === undefined) continue;
    const val = rec[field];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      clean[field] = val;
    } else {
      warnings.push(
        `CTXFLAME_PRICES: ignoring invalid "${modelKey}.${field}" (${String(val)}; expected finite number >= 0)`,
      );
    }
  }

  if (rec.contextWindow !== undefined) {
    const cw = rec.contextWindow;
    if (typeof cw === 'number' && Number.isFinite(cw) && cw > 0) {
      clean.contextWindow = Math.round(cw);
    } else {
      warnings.push(
        `CTXFLAME_PRICES: ignoring invalid "${modelKey}.contextWindow" (${String(cw)}; expected finite number > 0)`,
      );
    }
  }

  return clean;
}

function loadCustomOverrides(): Record<string, Partial<ModelPricing>> {
  const envPath = process.env.CTXFLAME_PRICES;
  if (envPath === customOverridesPath && customOverridesCache !== null) {
    return customOverridesCache;
  }
  customOverridesPath = envPath;
  if (!envPath) {
    customOverridesCache = {};
    return customOverridesCache;
  }
  const warnings: string[] = [];
  const validated: Record<string, Partial<ModelPricing>> = {};
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      warnings.push(`CTXFLAME_PRICES: "${envPath}" must contain a JSON object; using default prices.`);
    } else {
      for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
        const entry = validatePricingOverride(key, val, warnings);
        if (entry && Object.keys(entry).length > 0) {
          validated[key] = entry;
        }
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`CTXFLAME_PRICES: failed to load "${envPath}" (${msg}); using default prices.`);
  }

  for (const w of warnings) {
    process.stderr.write(`Warning: ${w}\n`);
  }

  customOverridesCache = validated;
  return customOverridesCache;
}

export function resolveModelKey(model: string): string {
  const m = model.toLowerCase();
  if (m.includes('opus')) return 'claude-opus';
  if (m.includes('haiku')) return 'claude-haiku';
  if (m.includes('sonnet') || m.includes('claude')) return 'claude-sonnet';
  if (m.includes('gpt-5-pro') || m.includes('gpt-5.2-pro')) return 'gpt-5-pro';
  if (m.includes('gpt-5') || m.includes('codex')) return 'gpt-5';
  if (m.startsWith('o3') || m.includes('/o3')) return 'o3';
  if (m.includes('o4-mini') || m.includes('mini')) return 'o4-mini';
  if (m.includes('gpt-4')) return 'gpt-4.1';
  if (m.includes('gemini') && m.includes('flash')) return 'gemini-flash';
  if (m.includes('gemini')) return 'gemini-pro';
  return 'default';
}

export function getModelPricing(model: string): ModelPricing {
  const key = resolveModelKey(model);
  const base = DEFAULT_PRICING[key] ?? DEFAULT_PRICING.default!;
  const overrides = loadCustomOverrides();
  const specific = overrides[model] ?? overrides[key];
  if (!specific) return base;
  return {
    ...base,
    ...specific,
  };
}

export function calculateTurnCost(model: string, usage: TokenUsage): number {
  const p = getModelPricing(model);
  const inputUsd = (Math.max(0, usage.input) / 1_000_000) * p.inputPerM;
  const outputUsd = (Math.max(0, usage.output) / 1_000_000) * p.outputPerM;
  const cacheWriteUsd = (Math.max(0, usage.cacheWrite) / 1_000_000) * p.cacheWritePerM;
  const cacheReadUsd = (Math.max(0, usage.cacheRead) / 1_000_000) * p.cacheReadPerM;
  return inputUsd + outputUsd + cacheWriteUsd + cacheReadUsd;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function getAllDefaultPricing(): Record<string, ModelPricing> {
  return { ...DEFAULT_PRICING };
}
