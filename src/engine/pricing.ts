import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ToolKind } from '../types.js';

export interface ModelRate {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number;
  cacheWritePer1M: number;
  /** Default context window size in tokens. */
  contextWindow?: number;
  /** True when rate is a fallback or preview/internal tier estimate rather than an exact published API rate. */
  estimated?: boolean;
}

export interface ResolvedModelRate extends ModelRate {
  matchedModel: string;
  estimated: boolean;
}

export interface TurnUsageInput {
  model?: string;
  tool: ToolKind;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
}

export type PricingOverrides = Record<string, ModelRate>;

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Curated published API rates (USD per 1M tokens) matched by longest lowercase prefix.
 * Entries with `estimated: true` represent internal/preview tiers without fixed public API pricing.
 */
const BUILTIN_MODEL_RATES: Array<[string, ModelRate]> = [
  // Anthropic Claude 5.5
  ['claude-opus-5-5', { inputPer1M: 4.0, outputPer1M: 20.0, cacheReadPer1M: 0.2, cacheWritePer1M: 5.0 }],
  ['claude-opus-5.5', { inputPer1M: 4.0, outputPer1M: 20.0, cacheReadPer1M: 0.2, cacheWritePer1M: 5.0 }],
  ['claude-sonnet-5-5', { inputPer1M: 2.0, outputPer1M: 10.0, cacheReadPer1M: 0.1, cacheWritePer1M: 2.5 }],
  ['claude-sonnet-5.5', { inputPer1M: 2.0, outputPer1M: 10.0, cacheReadPer1M: 0.1, cacheWritePer1M: 2.5 }],
  ['claude-haiku-5-5', { inputPer1M: 0.1, outputPer1M: 0.5, cacheReadPer1M: 0.01, cacheWritePer1M: 0.125 }],
  ['claude-haiku-5.5', { inputPer1M: 0.1, outputPer1M: 0.5, cacheReadPer1M: 0.01, cacheWritePer1M: 0.125 }],

  // Anthropic Claude 4.5 / 4.6
  ['claude-opus-4-6', { inputPer1M: 5.0, outputPer1M: 25.0, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 }],
  ['claude-opus-4.6', { inputPer1M: 5.0, outputPer1M: 25.0, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 }],
  ['claude-opus-4-5', { inputPer1M: 5.0, outputPer1M: 25.0, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 }],
  ['claude-opus-4.5', { inputPer1M: 5.0, outputPer1M: 25.0, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 }],
  ['claude-opus-4', { inputPer1M: 15.0, outputPer1M: 75.0, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75 }],
  ['claude-sonnet-4', { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 }],
  ['claude-haiku-4', { inputPer1M: 1.0, outputPer1M: 5.0, cacheReadPer1M: 0.1, cacheWritePer1M: 1.25 }],

  // Anthropic Claude 3.5 / 3.7
  ['claude-3-7-sonnet', { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 }],
  ['claude-3-5-sonnet', { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 }],
  ['claude-3-5-haiku', { inputPer1M: 0.8, outputPer1M: 4.0, cacheReadPer1M: 0.08, cacheWritePer1M: 1.0 }],

  // Google Gemini 2.5
  ['gemini-2.5-flash-lite', { inputPer1M: 0.1, outputPer1M: 0.4, cacheReadPer1M: 0.01, cacheWritePer1M: 0.1 }],
  ['gemini-2.5-flash', { inputPer1M: 0.3, outputPer1M: 2.5, cacheReadPer1M: 0.03, cacheWritePer1M: 0.3 }],
  ['gemini-2.5-pro', { inputPer1M: 1.25, outputPer1M: 10.0, cacheReadPer1M: 0.125, cacheWritePer1M: 1.25 }],

  // Google Gemini 3.x
  ['gemini-3.8-flash', { inputPer1M: 0.75, outputPer1M: 3.75, cacheReadPer1M: 0.075, cacheWritePer1M: 0.75 }],
  ['gemini-3.6-flash', { inputPer1M: 0.75, outputPer1M: 3.75, cacheReadPer1M: 0.075, cacheWritePer1M: 0.75 }],
  ['gemini-3-flash', { inputPer1M: 0.75, outputPer1M: 3.75, cacheReadPer1M: 0.075, cacheWritePer1M: 0.75 }],
  ['gemini-3.1-pro', { inputPer1M: 2.0, outputPer1M: 12.0, cacheReadPer1M: 0.2, cacheWritePer1M: 2.0 }],
  ['gemini-3-pro', { inputPer1M: 2.0, outputPer1M: 12.0, cacheReadPer1M: 0.2, cacheWritePer1M: 2.0 }],

  // Google Gemini 4 preview / internal tiers (estimated)
  ['gemini-4-neon', { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.2, cacheWritePer1M: 3.0, estimated: true }],
  ['gemini-4-carbon', { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.2, cacheWritePer1M: 3.0, estimated: true }],
  ['gemini-4-helium', { inputPer1M: 1.0, outputPer1M: 5.0, cacheReadPer1M: 0.1, cacheWritePer1M: 1.0, estimated: true }],
  ['gemini-4-hydrogen', { inputPer1M: 1.0, outputPer1M: 5.0, cacheReadPer1M: 0.1, cacheWritePer1M: 1.0, estimated: true }],
];

// Longest prefix first so more specific prefixes always win.
const SORTED_BUILTIN_RATES = [...BUILTIN_MODEL_RATES].sort((a, b) => b[0].length - a[0].length);

const TOOL_FALLBACK_RATES: Record<ToolKind, ModelRate> = {
  claude: { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75, estimated: true },
  agy: { inputPer1M: 2.0, outputPer1M: 12.0, cacheReadPer1M: 0.2, cacheWritePer1M: 2.0, estimated: true },
};

function safeNonNegative(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function isValidRateNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1_000_000;
}

function isValidContextWindow(val: unknown): val is number {
  return (
    typeof val === 'number' &&
    Number.isFinite(val) &&
    Number.isInteger(val) &&
    val >= 1_000 &&
    val <= 10_000_000
  );
}

export function defaultPricingOverridesPath(): string {
  return join(homedir(), '.cos-dash', 'pricing.json');
}

export async function loadPricingOverrides(
  filePath: string = defaultPricingOverridesPath(),
): Promise<PricingOverrides> {
  const result: PricingOverrides = Object.create(null);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    return result;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return result;
  }

  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    const normKey = key.trim().toLowerCase();
    if (!normKey || BLOCKED_KEYS.has(normKey)) continue;
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as Record<string, unknown>;
    if (!isValidRateNumber(obj.inputPer1M) || !isValidRateNumber(obj.outputPer1M)) continue;

    const cacheReadPer1M = isValidRateNumber(obj.cacheReadPer1M)
      ? obj.cacheReadPer1M
      : obj.inputPer1M * 0.1;
    const cacheWritePer1M = isValidRateNumber(obj.cacheWritePer1M)
      ? obj.cacheWritePer1M
      : obj.inputPer1M * 1.25;

    result[normKey] = {
      inputPer1M: obj.inputPer1M,
      outputPer1M: obj.outputPer1M,
      cacheReadPer1M,
      cacheWritePer1M,
      ...(isValidContextWindow(obj.contextWindow) ? { contextWindow: obj.contextWindow } : {}),
      estimated: false,
    };
  }

  return result;
}

export function resolveModelRate(
  model: string | undefined,
  tool: ToolKind,
  overrides?: PricingOverrides,
): ResolvedModelRate {
  const norm = typeof model === 'string' ? model.trim().toLowerCase() : '';

  if (norm && overrides) {
    const overridePrefixes = Object.keys(overrides).sort((a, b) => b.length - a.length);
    for (const prefix of overridePrefixes) {
      if (norm.startsWith(prefix)) {
        const rate = overrides[prefix];
        return {
          ...rate,
          matchedModel: prefix,
          estimated: Boolean(rate.estimated),
        };
      }
    }
  }

  if (norm) {
    for (const [prefix, rate] of SORTED_BUILTIN_RATES) {
      if (norm.startsWith(prefix)) {
        return {
          ...rate,
          matchedModel: prefix,
          estimated: Boolean(rate.estimated),
        };
      }
    }
  }

  const fallback = TOOL_FALLBACK_RATES[tool] ?? TOOL_FALLBACK_RATES.agy;
  return {
    ...fallback,
    matchedModel: `fallback:${tool}`,
    estimated: true,
  };
}

export function computeTurnCost(
  turn: TurnUsageInput,
  overrides?: PricingOverrides,
): { usd: number; estimated: boolean; matchedModel: string } {
  const rate = resolveModelRate(turn.model, turn.tool, overrides);
  const input = safeNonNegative(turn.inputTokens);
  const output = safeNonNegative(turn.outputTokens);
  const cacheRead = safeNonNegative(turn.cacheReadTokens);
  const cacheWrite = safeNonNegative(turn.cacheWriteTokens);

  const rawUsd =
    (input * rate.inputPer1M +
      output * rate.outputPer1M +
      cacheRead * rate.cacheReadPer1M +
      cacheWrite * rate.cacheWritePer1M) /
    1_000_000;
  const usd = Number.isFinite(rawUsd) && rawUsd > 0 ? rawUsd : 0;

  return {
    usd,
    estimated: rate.estimated,
    matchedModel: rate.matchedModel,
  };
}

export function resolveContextWindow(
  model: string | undefined,
  tool: ToolKind,
  overrides?: PricingOverrides,
  explicitWindow?: number,
  observedContextTokens?: number,
): number {
  if (isValidContextWindow(explicitWindow)) {
    return explicitWindow;
  }
  const norm = typeof model === 'string' ? model.trim().toLowerCase() : '';
  const isExplicit1mModel = Boolean(norm && /(\[1m\]|-1m\b)/i.test(norm));
  if (norm && overrides) {
    const overridePrefixes = Object.keys(overrides).sort((a, b) => b.length - a.length);
    for (const prefix of overridePrefixes) {
      if (norm.startsWith(prefix) && isValidContextWindow(overrides[prefix]?.contextWindow)) {
        // Do not let a non-1m base-model override clobber an explicit 1M-context model suffix
        if (isExplicit1mModel && !/(\[1m\]|-1m\b)/i.test(prefix)) {
          continue;
        }
        return overrides[prefix].contextWindow!;
      }
    }
  }
  if (isExplicit1mModel) {
    return 1_000_000;
  }
  let resolved: number | undefined;
  if (norm) {
    for (const [prefix, rate] of SORTED_BUILTIN_RATES) {
      if (norm.startsWith(prefix) && isValidContextWindow(rate.contextWindow)) {
        resolved = rate.contextWindow!;
        break;
      }
    }
    if (resolved === undefined) {
      if (norm.startsWith('gemini-')) {
        resolved = 1_000_000;
      } else if (norm.startsWith('claude-')) {
        resolved = 200_000;
      }
    }
  }
  const baseWindow = resolved ?? (tool === 'claude' ? 200_000 : 1_000_000);
  if (
    baseWindow === 200_000 &&
    typeof observedContextTokens === 'number' &&
    Number.isFinite(observedContextTokens) &&
    observedContextTokens > 200_000
  ) {
    return 1_000_000;
  }
  return baseWindow;
}

export function formatCostUsd(usd: number, estimated = false): string {
  const safe = Number.isFinite(usd) && usd > 0 ? usd : 0;
  const prefix = estimated && safe > 0 ? '~' : '';
  return `${prefix}$${safe.toFixed(2)}`;
}
