import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeTurnCost,
  formatCostUsd,
  loadPricingOverrides,
  resolveContextWindow,
  resolveModelRate,
} from '../../src/engine/pricing.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('pricing engine (D16)', () => {
  it('resolves exact published Claude and Gemini models with estimated=false', () => {
    const sonnet = resolveModelRate('claude-sonnet-4-6-20260217', 'claude');
    expect(sonnet.estimated).toBe(false);
    expect(sonnet.inputPer1M).toBe(3.0);
    expect(sonnet.outputPer1M).toBe(15.0);
    expect(sonnet.cacheReadPer1M).toBe(0.3);
    expect(sonnet.cacheWritePer1M).toBe(3.75);

    const opus = resolveModelRate('claude-opus-4-6', 'claude');
    expect(opus.estimated).toBe(false);
    expect(opus.inputPer1M).toBe(5.0);
    expect(opus.outputPer1M).toBe(25.0);

    const flash = resolveModelRate('gemini-2.5-flash-preview-05-20', 'agy');
    expect(flash.estimated).toBe(false);
    expect(flash.inputPer1M).toBe(0.3);
    expect(flash.cacheReadPer1M).toBe(0.03);
  });

  it('marks internal/preview tiers and unknown models as estimated=true', () => {
    const neon = resolveModelRate('gemini-4-neon-medium', 'agy');
    expect(neon.estimated).toBe(true);
    expect(neon.inputPer1M).toBeGreaterThan(0);

    const unknown = resolveModelRate('mystery-model-9000', 'claude');
    expect(unknown.estimated).toBe(true);
    expect(unknown.matchedModel).toBe('fallback:claude');

    const missing = resolveModelRate(undefined, 'agy');
    expect(missing.estimated).toBe(true);
    expect(missing.matchedModel).toBe('fallback:agy');
  });

  it('computes bucketed turn cost accurately (cache reads ~10x cheaper than input)', () => {
    // 180k cache read + 18k input + 2k output on Sonnet 4.6:
    // 0.18 * 0.30 + 0.018 * 3.00 + 0.002 * 15.00 = 0.054 + 0.054 + 0.030 = 0.138
    const res = computeTurnCost({
      model: 'claude-sonnet-4-6',
      tool: 'claude',
      inputTokens: 18_000,
      outputTokens: 2_000,
      cacheReadTokens: 180_000,
      cacheWriteTokens: 0,
    });
    expect(res.estimated).toBe(false);
    expect(res.usd).toBeCloseTo(0.138, 6);
  });

  it('ignores negative, NaN, or infinite token inputs cleanly', () => {
    const res = computeTurnCost({
      model: 'claude-sonnet-4-6',
      tool: 'claude',
      inputTokens: -500,
      outputTokens: Number.NaN,
      cacheReadTokens: Number.POSITIVE_INFINITY,
      cacheWriteTokens: 1_000_000,
    });
    expect(res.usd).toBeCloseTo(3.75, 6);
  });

  it('formats exact vs estimated USD cleanly', () => {
    expect(formatCostUsd(0.138, false)).toBe('$0.14');
    expect(formatCostUsd(0.138, true)).toBe('~$0.14');
    expect(formatCostUsd(0, true)).toBe('$0.00');
  });

  it('loads valid ~/.cos-dash/pricing.json overrides and ignores invalid/missing files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-pricing-'));
    tempDirs.push(dir);

    // Missing file
    const missing = await loadPricingOverrides(join(dir, 'nope.json'));
    expect(Object.keys(missing)).toHaveLength(0);

    // Malformed JSON
    const badPath = join(dir, 'bad.json');
    await writeFile(badPath, '{not json', 'utf8');
    expect(Object.keys(await loadPricingOverrides(badPath))).toHaveLength(0);

    // Valid + partial invalid entries
    const validPath = join(dir, 'pricing.json');
    await writeFile(
      validPath,
      JSON.stringify({
        'gemini-4-neon': { inputPer1M: 2.5, outputPer1M: 12.5, cacheReadPer1M: 0.25 },
        'bad-neg': { inputPer1M: -1, outputPer1M: 5 },
        'bad-huge': { inputPer1M: 1e308, outputPer1M: 5 },
        __proto__: { inputPer1M: 99, outputPer1M: 99 },
      }),
      'utf8',
    );
    const overrides = await loadPricingOverrides(validPath);
    expect(Object.keys(overrides)).toEqual(['gemini-4-neon']);

    const resolved = resolveModelRate('gemini-4-neon-medium', 'agy', overrides);
    expect(resolved.estimated).toBe(false);
    expect(resolved.inputPer1M).toBe(2.5);
    expect(resolved.outputPer1M).toBe(12.5);
    expect(resolved.cacheReadPer1M).toBe(0.25);
  });

  it('resolves model context windows including 1m suffix, overrides, and explicit window', async () => {
    expect(resolveContextWindow('claude-sonnet-4-20250514', 'claude')).toBe(200_000);
    expect(resolveContextWindow('claude-opus-4-6[1m]', 'claude')).toBe(1_000_000);
    expect(resolveContextWindow('claude-sonnet-4-1m', 'claude')).toBe(1_000_000);
    expect(resolveContextWindow('gemini-4-neon-medium', 'agy')).toBe(1_000_000);
    expect(resolveContextWindow(undefined, 'claude')).toBe(200_000);
    expect(resolveContextWindow(undefined, 'agy')).toBe(1_000_000);
    expect(resolveContextWindow('claude-sonnet-4', 'claude', undefined, 1_000_000)).toBe(1_000_000);

    const dir = await mkdtemp(join(tmpdir(), 'cos-ctx-win-'));
    tempDirs.push(dir);
    const p = join(dir, 'pricing.json');
    await writeFile(
      p,
      JSON.stringify({
        'claude-sonnet-4': { inputPer1M: 3, outputPer1M: 15, contextWindow: 500_000 },
      }),
      'utf8',
    );
    const overrides = await loadPricingOverrides(p);
    expect(resolveContextWindow('claude-sonnet-4-6', 'claude', overrides)).toBe(500_000);
    // [1m] suffix must not be clobbered by a non-1m base-model override
    expect(resolveContextWindow('claude-sonnet-4-6[1m]', 'claude', overrides)).toBe(1_000_000);
  });

  it('infers 1M context window when observed Claude context tokens exceed 200k without explicit window', async () => {
    // Models without [1m] suffix whose occupancy exceeds 200k are 1M-context sessions
    expect(resolveContextWindow('claude-sonnet-5-5', 'claude', undefined, undefined, 295_679)).toBe(
      1_000_000,
    );
    expect(resolveContextWindow('claude-opus-5-5', 'claude', undefined, undefined, 209_404)).toBe(
      1_000_000,
    );
    // Exactly 200k or below stays at 200k default
    expect(resolveContextWindow('claude-sonnet-5-5', 'claude', undefined, undefined, 200_000)).toBe(
      200_000,
    );
    expect(resolveContextWindow('claude-sonnet-5-5', 'claude', undefined, undefined, 180_000)).toBe(
      200_000,
    );
    // Explicit statusLine window still takes precedence
    expect(resolveContextWindow('claude-sonnet-5-5', 'claude', undefined, 200_000, 210_000)).toBe(
      200_000,
    );
  });
});
