// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  clearLiveProviderCache,
  searchLiveProviders,
  searchOffIndexProducts,
} from '../live-providers';
import { GET as offSearchRoute } from '@/app/api/off/search/route';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Open Food Facts 5xx Search Index Fallback', () => {
  beforeEach(() => {
    clearLiveProviderCache();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearLiveProviderCache();
    vi.restoreAllMocks();
  });

  it('falls back to search.openfoodfacts.org on legacy 503, escapes Lucene chars, bounds to 6 unique valid non-obsolete codes, filters unknown/zero-macro items, and tags accuracyTier 4', async () => {
    const specialQuery = 'coca-cola + (zero)! {diet} [1] ^ "a" ~ * ? : \\ / | &';
    const fetchedProductCodes: string[] = [];
    let indexSearchUrl = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);

      if (url.includes('world.openfoodfacts.org/cgi/search.pl')) {
        return makeJsonResponse({ error: 'Service Unavailable' }, 503);
      }

      if (url.startsWith('https://search.openfoodfacts.org/search')) {
        indexSearchUrl = url;
        return makeJsonResponse({
          hits: [
            { code: '4800016644800', obsolete: true },
            { code: 'abc12345' },
            { code: '1234567' }, // 7 digits: too short
            { code: '123456789012345' }, // 15 digits: too long
            { code: '4800016644801', obsolete: false },
            { code: '4800016644801', obsolete: false }, // duplicate
            { code: '4800016644802' },
            { code: '4800016644803' },
            { code: '4800016644804' },
            { code: '4800016644805' },
            { code: '4800016644806' },
            { code: '4800016644807' }, // 7th unique valid code - must not be fetched
            { code: '4800016644808' }, // 8th unique valid code - must not be fetched
          ],
        });
      }

      const productMatch = url.match(/world\.openfoodfacts\.org\/api\/v2\/product\/(\d+)\.json/);
      if (productMatch) {
        const code = productMatch[1];
        fetchedProductCodes.push(code);

        if (code === '4800016644801') {
          return makeJsonResponse({
            status: 1,
            product: {
              code,
              product_name: 'Cola Zero Classic',
              brands: 'Test Brand',
              nutriments: {
                'energy-kcal_100g': 42,
                proteins_100g: 1.5,
                carbohydrates_100g: 9.0,
                fat_100g: 0.2,
              },
              serving_size: '1 can (330ml)',
            },
          });
        }
        if (code === '4800016644802') {
          // Unknown Food (empty name) -> must be filtered out
          return makeJsonResponse({
            status: 1,
            product: {
              code,
              product_name: '',
              nutriments: {
                'energy-kcal_100g': 100,
                proteins_100g: 5,
              },
            },
          });
        }
        if (code === '4800016644803') {
          // All-zero macros -> must be filtered out
          return makeJsonResponse({
            status: 1,
            product: {
              code,
              product_name: 'Zero Macro Stub',
              nutriments: {
                'energy-kcal_100g': 0,
                proteins_100g: 0,
                carbohydrates_100g: 0,
                fat_100g: 0,
              },
            },
          });
        }
        if (code === '4800016644804') {
          return makeJsonResponse({ status: 0, status_verbose: 'product not found' });
        }
        if (code === '4800016644805') {
          throw new Error('Transient product fetch failure');
        }
        if (code === '4800016644806') {
          return makeJsonResponse({
            status: 1,
            product: {
              code,
              product_name: 'Diet Cola Lime',
              brands: 'Test Brand',
              nutriments: {
                'energy-kcal_100g': 120,
                proteins_100g: 2,
                carbohydrates_100g: 28,
                fat_100g: 0,
              },
            },
          });
        }
      }

      if (url.includes('api.nal.usda.gov')) {
        return makeJsonResponse({ foods: [] });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const result = await searchLiveProviders(specialQuery);

    expect(indexSearchUrl).not.toBe('');
    const parsedIndexUrl = new URL(indexSearchUrl);
    expect(parsedIndexUrl.searchParams.get('page_size')).toBe('12');
    expect(parsedIndexUrl.searchParams.get('fields')).toBe('code,obsolete');
    expect(parsedIndexUrl.searchParams.get('q')).toBe(
      'coca\\-cola \\+ \\(zero\\)\\! \\{diet\\} \\[1\\] \\^ \\"a\\" \\~ \\* \\? \\: \\\\ \\/ \\| \\&'
    );

    expect(fetchedProductCodes).toEqual([
      '4800016644801',
      '4800016644802',
      '4800016644803',
      '4800016644804',
      '4800016644805',
      '4800016644806',
    ]);
    expect(fetchedProductCodes).not.toContain('4800016644807');
    expect(fetchedProductCodes).not.toContain('4800016644808');

    expect(result.providersUsed).toContain('off');
    expect(result.partialError).toBeUndefined();
    expect(result.items).toHaveLength(2);
    expect(result.items.map((item) => item.name)).toEqual([
      'Cola Zero Classic',
      'Diet Cola Lime',
    ]);
    for (const item of result.items) {
      expect(item.accuracyTier).toBe(4);
      expect(Array.isArray(item.servingOptions)).toBe(true);
    }
  });

  it('does NOT fall back to search.openfoodfacts.org on 400 or 404 legacy responses', async () => {
    for (const status of [400, 404]) {
      clearLiveProviderCache();
      const calledUrls: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        calledUrls.push(url);

        if (url.includes('world.openfoodfacts.org/cgi/search.pl')) {
          return makeJsonResponse({ error: `HTTP ${status}` }, status);
        }
        if (url.includes('api.nal.usda.gov')) {
          return makeJsonResponse({ foods: [] });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      const result = await searchLiveProviders(`query-${status}`);
      expect(calledUrls.some((u) => u.includes('search.openfoodfacts.org'))).toBe(false);
      expect(result.providersUsed).toEqual(['usda']);
      expect(result.partialError).toContain(`off: OFF (world.openfoodfacts.org) returned ${status}`);
      vi.restoreAllMocks();
    }
  });

  it('does NOT fall back to search.openfoodfacts.org when signal is aborted', async () => {
    const controller = new AbortController();
    const calledUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);

      if (url.includes('world.openfoodfacts.org/cgi/search.pl')) {
        controller.abort(new DOMException('Aborted by caller', 'AbortError'));
        return makeJsonResponse({ error: 'Service Unavailable' }, 503);
      }
      if (url.includes('api.nal.usda.gov')) {
        return makeJsonResponse({ foods: [] });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const result = await searchLiveProviders('aborted-query', { signal: controller.signal });
    expect(calledUrls.some((u) => u.includes('search.openfoodfacts.org'))).toBe(false);
    expect(result.partialError).toContain('off:');
  });

  it('searchOffIndexProducts clamps limit to max 6 and filters invalid/unknown/zero-macro products', async () => {
    const fetchedCodes: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://search.openfoodfacts.org/search')) {
        return makeJsonResponse({
          hits: Array.from({ length: 10 }, (_, idx) => ({
            code: `1234567${idx}`,
            obsolete: false,
          })),
        });
      }
      const match = url.match(/world\.openfoodfacts\.org\/api\/v2\/product\/(\d+)\.json/);
      if (match) {
        const code = match[1];
        fetchedCodes.push(code);
        return makeJsonResponse({
          status: 1,
          product: {
            code,
            product_name: `Product ${code}`,
            nutriments: {
              'energy-kcal_100g': 150,
              proteins_100g: 5,
            },
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const products = await searchOffIndexProducts('oats', undefined, undefined, 12);
    expect(fetchedCodes).toHaveLength(6);
    expect(products).toHaveLength(6);
    expect(products[0].code).toBe('12345670');
  });

  it('/api/off/search falls back to searchOffIndexProducts on legacy 5xx and preserves 4xx/429 without fallback', async () => {
    const calledUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);

      if (url.includes('world.openfoodfacts.org/cgi/search.pl')) {
        return makeJsonResponse({ error: 'Bad Gateway' }, 502);
      }
      if (url.startsWith('https://search.openfoodfacts.org/search')) {
        return makeJsonResponse({
          hits: [{ code: '4800016644801', obsolete: false }],
        });
      }
      if (url.includes('world.openfoodfacts.org/api/v2/product/4800016644801.json')) {
        return makeJsonResponse({
          status: 1,
          product: {
            code: '4800016644801',
            product_name: 'Pancit Canton',
            nutriments: {
              'energy-kcal_100g': 450,
              proteins_100g: 9.5,
              carbohydrates_100g: 62,
              fat_100g: 18,
            },
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const req502 = new NextRequest('http://localhost:3000/api/off/search?query=pancit');
    const res502 = await offSearchRoute(req502);
    expect(res502.status).toBe(200);
    const body502 = (await res502.json()) as { products: Array<{ code: string; product_name?: string }> };
    expect(body502.products).toHaveLength(1);
    expect(body502.products[0].code).toBe('4800016644801');
    expect(body502.products[0].product_name).toBe('Pancit Canton');
    expect(calledUrls.some((u) => u.startsWith('https://search.openfoodfacts.org/search'))).toBe(true);

    // 429 must NOT trigger fallback
    vi.restoreAllMocks();
    const urls429: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      urls429.push(url);
      return makeJsonResponse({ error: 'Too Many Requests' }, 429);
    });

    const req429 = new NextRequest('http://localhost:3000/api/off/search?query=pancit');
    const res429 = await offSearchRoute(req429);
    expect(res429.status).toBe(429);
    expect(urls429.some((u) => u.includes('search.openfoodfacts.org'))).toBe(false);
  });
});
