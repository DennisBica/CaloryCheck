// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import type { CatalogFoodRow } from '@/lib/foods/catalog-schema';
import {
  rankCandidates,
  rankCandidatesJs,
  tokenizeQuery,
  type CandidateRow,
} from '@/lib/foods/fts-query';
import {
  initFtsRankerWasmFromBytes,
  isFtsRankerWasmReady,
  setFtsRankerWasmDisabled,
} from '@/lib/foods/fts-ranker-wasm';

function makeCandidate(
  id: string,
  overrides: Partial<CatalogFoodRow> & { bm25?: number }
): CandidateRow {
  const { bm25 = -8, ...rowOverrides } = overrides;
  return {
    bm25,
    row: {
      rowid: 1,
      id,
      barcode: null,
      source: 'usda',
      accuracy_tier: 1,
      region: 'GLOBAL',
      category: 'General',
      name: 'Sample Food',
      brand: '',
      aliases: '',
      basis: 'per100g',
      serving_size: 100,
      serving_unit: 'g',
      serving_weight_grams: 100,
      calories: 100,
      protein: 10,
      carbs: 10,
      fat: 2,
      fiber: 1,
      micronutrients_json: '{}',
      serving_options_json: '[]',
      search_rank: 50,
      ...rowOverrides,
    },
  };
}

describe('Rust-WASM FTS5 candidate ranker parity & resilience', () => {
  const wasmPath = path.resolve(process.cwd(), 'public', 'wasm', 'fts-ranker.wasm');

  beforeAll(async () => {
    expect(fs.existsSync(wasmPath)).toBe(true);
    const bytes = fs.readFileSync(wasmPath);
    const loaded = await initFtsRankerWasmFromBytes(bytes);
    expect(loaded).toBe(true);
    expect(isFtsRankerWasmReady()).toBe(true);
  });

  afterEach(() => {
    setFtsRankerWasmDisabled(false);
  });

  it('matches TypeScript ranking identically across exact, plural, alias, subpart, typo, and regional cases', () => {
    const candidates: CandidateRow[] = [
      makeCandidate('egg-whole', { name: 'Egg, whole, raw', accuracy_tier: 1, search_rank: 95, bm25: -12 }),
      makeCandidate('egg-yolk', { name: 'Egg yolk, raw', accuracy_tier: 1, search_rank: 80, bm25: -15 }),
      makeCandidate('egg-white', { name: 'Egg white, dried powder', accuracy_tier: 1, search_rank: 75, bm25: -14 }),
      makeCandidate('eggs-scrambled', { name: 'Eggs, scrambled', accuracy_tier: 1, search_rank: 70, bm25: -11 }),
      makeCandidate('chicken-breast', { name: 'Chicken Breast, grilled', brand: 'USDA', accuracy_tier: 1, search_rank: 90, bm25: -10 }),
      makeCandidate('chicken-nuggets', { name: 'Chicken Breast Nuggets', brand: 'BrandX', accuracy_tier: 4, search_rank: 30, bm25: -11 }),
      makeCandidate('jp-rice', {
        name: 'Short-Grain Rice, cooked',
        aliases: 'japanese white rice | sushi rice | gohan',
        region: 'JP',
        accuracy_tier: 2,
        search_rank: 85,
        bm25: -9,
      }),
      makeCandidate('us-rice', {
        name: 'White Rice, long-grain, cooked',
        aliases: 'steamed rice',
        region: 'US',
        accuracy_tier: 1,
        search_rank: 85,
        bm25: -9,
      }),
      makeCandidate('creme-brulee', {
        name: 'Crème Brûlée',
        aliases: 'creme brulee | burnt cream',
        region: 'FR',
        accuracy_tier: 3,
        search_rank: 40,
        bm25: -10,
      }),
      makeCandidate('banh-mi', {
        name: 'Bánh Mì Th\u1ecbt',
        aliases: 'vietnamese pork sandwich',
        region: 'VN',
        accuracy_tier: 3,
        search_rank: 55,
        bm25: -10,
      }),
      makeCandidate('jalapeno', {
        name: 'Jalapeño Peppers, raw',
        brand: 'Fresh',
        region: 'US',
        accuracy_tier: 1,
        search_rank: 60,
        bm25: -8,
      }),
      makeCandidate('tie-a', { name: 'Tofu, firm', accuracy_tier: 2, search_rank: 50, bm25: -10 }),
      makeCandidate('tie-b', { name: 'Tofu, soft', accuracy_tier: 1, search_rank: 50, bm25: -10 }),
      makeCandidate('tie-c', { name: 'Tofu', accuracy_tier: 2, search_rank: 70, bm25: -10 }),
    ];

    const scenarios: Array<{ query: string; region?: string; limit?: number }> = [
      { query: 'egg' },
      { query: 'egg white' },
      { query: 'chiken brest' },
      { query: 'white japanese rice', region: 'JP' },
      { query: 'white japanese rice', region: 'US' },
      { query: 'creme brulee' },
      { query: 'banh mi' },
      { query: 'jalapeno', region: ' us ' },
      { query: 'tofu', limit: 3 },
      { query: 'brandx' },
      { query: '' },
    ];

    for (const { query, region, limit } of scenarios) {
      const tokens = tokenizeQuery(query);
      const opts = { limit, region };
      const jsIds = rankCandidatesJs(candidates, tokens, opts).map((r) => r.id);
      const wasmIds = rankCandidates(candidates, tokens, opts).map((r) => r.id);
      expect(wasmIds, `Parity mismatch for query="${query}" region="${region ?? ''}"`).toEqual(jsIds);
    }
  });

  it('handles Iterable inputs, limit bounds, NaN bm25, and transparent JS fallback', () => {
    const map = new Map<string, CandidateRow>([
      ['a', makeCandidate('a', { name: 'Oatmeal', bm25: Number.NaN, accuracy_tier: 2, search_rank: 40 })],
      ['b', makeCandidate('b', { name: 'Oatmeal, cooked', bm25: -6, accuracy_tier: 1, search_rank: 80 })],
      ['c', makeCandidate('c', { name: 'Oatmeal Cookie', bm25: -6, accuracy_tier: 4, search_rank: 20 })],
    ]);

    const tokens = tokenizeQuery('oatmeal');

    // Iterable (MapIterator) input
    const wasmFromIter = rankCandidates(map.values(), tokens, { limit: 2 }).map((r) => r.id);
    const jsFromIter = rankCandidatesJs(map.values(), tokens, { limit: 2 }).map((r) => r.id);
    expect(wasmFromIter).toEqual(jsFromIter);

    // Limit clamping (0 -> 1, 500 -> 100, NaN -> [])
    expect(rankCandidates(map.values(), tokens, { limit: 0 })).toHaveLength(1);
    expect(rankCandidates(map.values(), tokens, { limit: Number.NaN })).toEqual([]);
    expect(rankCandidates([], tokens, { limit: 10 })).toEqual([]);

    // Transparent JS fallback when WASM is disabled
    setFtsRankerWasmDisabled(true);
    expect(isFtsRankerWasmReady()).toBe(false);
    const fallbackIds = rankCandidates(map.values(), tokens, { limit: 3 }).map((r) => r.id);
    const jsIds = rankCandidatesJs(map.values(), tokens, { limit: 3 }).map((r) => r.id);
    expect(fallbackIds).toEqual(jsIds);
  });
});
