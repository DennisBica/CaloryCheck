import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  clearSlvCacheForTests,
  normalizeSlvFoodItem,
  normalizeSlvNutrients,
  searchSlvCatalogIndex,
  type SlvFoodSummary,
  type SlvNutrientEntry,
} from '@/lib/foods/slv-adapter';
import { GET as searchGet } from '@/app/api/slv/search/route';
import { GET as foodGet } from '@/app/api/slv/food/[nummer]/route';

const SAMPLE_OATS_NUTRIENTS: SlvNutrientEntry[] = [
  { namn: 'Energi (kJ)', euroFIRkod: 'ENERC', forkortning: 'Ener', varde: 1550, enhet: 'kJ', viktGram: 100 },
  { namn: 'Energi (kcal)', euroFIRkod: 'ENERC', forkortning: 'Ener', varde: 370, enhet: 'kcal', viktGram: 100 },
  { namn: 'Protein', euroFIRkod: 'PROT', forkortning: 'Prot', varde: 13.3, enhet: 'g', viktGram: 100 },
  { namn: 'Kolhydrater, tillgängliga', euroFIRkod: 'CHO', forkortning: 'Kolh', varde: '56,2', enhet: 'g', viktGram: 100 },
  { namn: 'Fett, totalt', euroFIRkod: 'FAT', forkortning: 'Fett', varde: 7.1, enhet: 'g', viktGram: 100 },
  { namn: 'Fiber', euroFIRkod: 'FIBT', forkortning: 'Fibe', varde: 10.1, enhet: 'g', viktGram: 100 },
  { namn: 'Natrium, Na', euroFIRkod: 'NA', forkortning: 'Na', varde: 2, enhet: 'mg', viktGram: 100 },
  { namn: 'Kalium, K', euroFIRkod: 'K', forkortning: 'K', varde: 390, enhet: 'mg', viktGram: 100 },
  { namn: 'Järn, Fe', euroFIRkod: 'FE', forkortning: 'Fe', varde: 4.5, enhet: 'mg', viktGram: 100 },
  { namn: 'Summa mättade fettsyror', euroFIRkod: 'FASAT', forkortning: 'Mfet', varde: 1.3, enhet: 'g', viktGram: 100 },
  { namn: 'Sockerarter, totalt', euroFIRkod: 'SUGAR', forkortning: 'Mono/disack', varde: 1.2, enhet: 'g', viktGram: 100 },
  { namn: 'Vitamin D', euroFIRkod: 'VITD', forkortning: 'VitD', varde: 0, enhet: 'µg', viktGram: 100 },
];

describe('Livsmedelsverket normalizer', () => {
  it('maps kcal (not kJ), protein, carbs, fat, fiber, and micronutrients accurately', () => {
    const { nutrientsPerBasis, micronutrientsPerBasis } =
      normalizeSlvNutrients(SAMPLE_OATS_NUTRIENTS);

    expect(nutrientsPerBasis).toEqual({
      calories: 370,
      protein: 13.3,
      carbs: 56.2,
      fat: 7.1,
      fiber: 10.1,
    });
    expect(micronutrientsPerBasis).toMatchObject({
      sodiumMg: 2,
      potassiumMg: 390,
      ironMg: 4.5,
      saturatedFatG: 1.3,
      sugarG: 1.2,
      vitaminDMcg: 0,
    });
  });

  it('keeps kcal even when kJ appears after kcal in the nutrient array', () => {
    const reversed: SlvNutrientEntry[] = [
      { namn: 'Energi (kcal)', euroFIRkod: 'ENERC', varde: 66, enhet: 'kcal' },
      { namn: 'Energi (kJ)', euroFIRkod: 'ENERC', varde: 277, enhet: 'kJ' },
    ];
    const { nutrientsPerBasis } = normalizeSlvNutrients(reversed);
    expect(nutrientsPerBasis.calories).toBe(66);
  });

  it('falls back to converting kJ to kcal when kcal row is absent', () => {
    const kjOnly: SlvNutrientEntry[] = [
      { namn: 'Energi (kJ)', euroFIRkod: 'ENERC', varde: 418.4, enhet: 'kJ' },
    ];
    const { nutrientsPerBasis } = normalizeSlvNutrients(kjOnly);
    expect(nutrientsPerBasis.calories).toBe(100);
  });

  it('handles missing, null, negative, or empty nutrient values safely', () => {
    const sparse: SlvNutrientEntry[] = [
      { namn: 'Energi (kcal)', euroFIRkod: 'ENERC', varde: null, enhet: 'kcal' },
      { namn: 'Protein', euroFIRkod: 'PROT', varde: '', enhet: 'g' },
      { namn: 'Fett, totalt', euroFIRkod: 'FAT', varde: -5, enhet: 'g' },
    ];
    const { nutrientsPerBasis, micronutrientsPerBasis } = normalizeSlvNutrients(sparse);
    expect(nutrientsPerBasis).toEqual({
      calories: 0,
      protein: 0,
      carbs: 0,
      fat: 0,
      fiber: 0,
    });
    expect(micronutrientsPerBasis).toEqual({});
    expect(normalizeSlvNutrients(undefined).nutrientsPerBasis.calories).toBe(0);
  });

  it('builds a CaloryCheck FoodItem with per100g basis and Livsmedelsverket metadata', () => {
    const item = normalizeSlvFoodItem(
      { nummer: 702, namn: 'Havregryn fullkorn', livsmedelsTyp: 'Analyserat' },
      SAMPLE_OATS_NUTRIENTS,
      1_750_000_000_000
    );

    expect(item).toMatchObject({
      id: 'slv:702',
      source: 'catalog',
      accuracyTier: 1,
      name: 'Havregryn fullkorn',
      brand: 'Livsmedelsverket',
      region: 'SE',
      basis: 'per100g',
      servingSize: 100,
      servingUnit: 'g',
      servingWeightGrams: 100,
      updatedAt: 1_750_000_000_000,
      nutrientsPerBasis: {
        calories: 370,
        protein: 13.3,
        carbs: 56.2,
        fat: 7.1,
        fiber: 10.1,
      },
    });
  });

  it('ranks Swedish catalog search matches with exact/prefix matches first', () => {
    const catalog: SlvFoodSummary[] = [
      { nummer: 683, namn: 'Kruskagröt fullkorn m. havregryn vetekli russin' },
      { nummer: 677, namn: 'Havregrynsgröt fullkorn' },
      { nummer: 702, namn: 'Havregryn fullkorn' },
      { nummer: 10, namn: 'Kvarg naturell 0,2%' },
    ];

    const matches = searchSlvCatalogIndex(catalog, 'havregryn', 10);
    expect(matches.map((m) => m.nummer)).toEqual([702, 677, 683]);
  });
});

describe('SLV API routes (/api/slv/search & /api/slv/food/[nummer])', () => {
  beforeEach(() => {
    clearSlvCacheForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearSlvCacheForTests();
    vi.unstubAllGlobals();
  });

  it('returns 400 when search query q is missing', async () => {
    const res = await searchGet(new NextRequest('http://localhost:3000/api/slv/search'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/missing required search query/i);
  });

  it('searches Swedish foods, normalizes nutrients, and caches the catalog index', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/livsmedel?')) {
        return new Response(
          JSON.stringify({
            _meta: { totalRecords: 2, offset: 0, limit: 3000, count: 2 },
            livsmedel: [
              { nummer: 702, namn: 'Havregryn fullkorn' },
              { nummer: 10, namn: 'Kvarg naturell 0,2%' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/livsmedel/702/naringsvarden')) {
        return new Response(JSON.stringify(SAMPLE_OATS_NUTRIENTS), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res1 = await searchGet(
      new NextRequest('http://localhost:3000/api/slv/search?q=havregryn')
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toContain('max-age=3600');
    const body1 = await res1.json();
    expect(body1.source).toBe('slv');
    expect(body1.items).toHaveLength(1);
    expect(body1.items[0]).toMatchObject({
      id: 'slv:702',
      name: 'Havregryn fullkorn',
      brand: 'Livsmedelsverket',
      nutrientsPerBasis: { calories: 370, protein: 13.3, carbs: 56.2, fat: 7.1, fiber: 10.1 },
    });

    // Second search hits both in-memory index cache and food cache (0 extra upstream calls)
    const callCountAfterFirst = fetchMock.mock.calls.length;
    const res2 = await searchGet(
      new NextRequest('http://localhost:3000/api/slv/search?q=havregryn')
    );
    expect(res2.status).toBe(200);
    expect(fetchMock.mock.calls.length).toBe(callCountAfterFirst);
  });

  it('returns 504 on timeout and 502 on upstream failure without crashing', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortErr));

    const timeoutRes = await searchGet(
      new NextRequest('http://localhost:3000/api/slv/search?q=havregryn')
    );
    expect(timeoutRes.status).toBe(504);
    expect(timeoutRes.headers.get('cache-control')).toBe('no-store');

    clearSlvCacheForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 }))
    );

    const errorRes = await searchGet(
      new NextRequest('http://localhost:3000/api/slv/search?q=havregryn')
    );
    expect(errorRes.status).toBe(502);
    expect(errorRes.headers.get('cache-control')).toBe('no-store');
  });

  it('handles /api/slv/food/[nummer] validation, 200 success, and 404 not found', async () => {
    const invalidRes = await foodGet(
      new NextRequest('http://localhost:3000/api/slv/food/abc'),
      { params: { nummer: 'abc' } }
    );
    expect(invalidRes.status).toBe(400);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const urlStr = String(url);
        if (urlStr.includes('/livsmedel/702/naringsvarden')) {
          return new Response(JSON.stringify(SAMPLE_OATS_NUTRIENTS), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (urlStr.includes('/livsmedel/702')) {
          return new Response(
            JSON.stringify({ nummer: 702, namn: 'Havregryn fullkorn' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('Not found', { status: 404 });
      })
    );

    const okRes = await foodGet(
      new NextRequest('http://localhost:3000/api/slv/food/702'),
      { params: { nummer: '702' } }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toContain('max-age=86400');
    const okBody = await okRes.json();
    expect(okBody.item.id).toBe('slv:702');
    expect(okBody.item.nutrientsPerBasis.calories).toBe(370);

    const notFoundRes = await foodGet(
      new NextRequest('http://localhost:3000/api/slv/food/999999'),
      { params: { nummer: '999999' } }
    );
    expect(notFoundRes.status).toBe(404);
  });
});
