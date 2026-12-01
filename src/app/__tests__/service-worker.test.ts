// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

interface MockRequest {
  url: string;
  method: string;
  destination: string;
  mode: string;
}

interface MockResponse {
  status: number;
  body: string;
  clone(): MockResponse;
}

function makeMockResponse(body: string, status = 200): MockResponse {
  return {
    status,
    body,
    clone() {
      return makeMockResponse(body, status);
    },
  };
}

async function loadServiceWorkerHarness(initialCaches: Record<string, Record<string, MockResponse>> = {}) {
  const swPath = path.resolve(process.cwd(), 'public', 'sw.js');
  const code = await fs.readFile(swPath, 'utf8');

  const store = new Map<string, Map<string, MockResponse>>();
  for (const [cacheName, entries] of Object.entries(initialCaches)) {
    store.set(cacheName, new Map(Object.entries(entries)));
  }

  const normalizeKey = (req: string | MockRequest) => {
    const raw = typeof req === 'string' ? req : req.url;
    return new URL(raw, 'https://opencalory.app').href;
  };

  const addedUrls: string[] = [];

  const makeCacheHandle = (cacheName: string) => {
    if (!store.has(cacheName)) {
      store.set(cacheName, new Map());
    }
    const map = store.get(cacheName)!;
    return {
      async add(url: string) {
        addedUrls.push(url);
        map.set(normalizeKey(url), makeMockResponse(`precached:${url}`));
      },
      async put(req: string | MockRequest, res: MockResponse) {
        map.set(normalizeKey(req), res);
      },
      async match(req: string | MockRequest) {
        return map.get(normalizeKey(req));
      },
    };
  };

  const cachesMock = {
    async open(cacheName: string) {
      return makeCacheHandle(cacheName);
    },
    async keys() {
      return Array.from(store.keys());
    },
    async delete(cacheName: string) {
      return store.delete(cacheName);
    },
    async match(req: string | MockRequest) {
      const key = normalizeKey(req);
      for (const map of store.values()) {
        if (map.has(key)) return map.get(key);
      }
      return undefined;
    },
  };

  const listeners = new Map<string, (ev: unknown) => void>();
  const fetchMock = vi.fn(async (req: MockRequest | string) => {
    const url = typeof req === 'string' ? req : req.url;
    return makeMockResponse(`network:${url}`, 200);
  });

  const selfMock = {
    location: { origin: 'https://opencalory.app' },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { claim: vi.fn(() => Promise.resolve()) },
    addEventListener(type: string, cb: (ev: unknown) => void) {
      listeners.set(type, cb);
    },
  };

  const context = vm.createContext({
    self: selfMock,
    caches: cachesMock,
    fetch: fetchMock,
    URL,
    Set,
    Promise,
  });

  vm.runInContext(code, context, { filename: swPath });

  const dispatchLifecycle = async (type: 'install' | 'activate') => {
    const cb = listeners.get(type);
    expect(cb).toBeTypeOf('function');
    const promises: Promise<unknown>[] = [];
    cb!({
      waitUntil(p: Promise<unknown>) {
        promises.push(p);
      },
    });
    await Promise.all(promises);
  };

  const dispatchFetch = async (
    urlPath: string,
    opts: Partial<Omit<MockRequest, 'url'>> = {}
  ): Promise<MockResponse | undefined> => {
    const cb = listeners.get('fetch');
    expect(cb).toBeTypeOf('function');
    let responded: Promise<MockResponse> | undefined;
    const background: Promise<unknown>[] = [];
    const request: MockRequest = {
      url: new URL(urlPath, 'https://opencalory.app').href,
      method: opts.method ?? 'GET',
      destination: opts.destination ?? '',
      mode: opts.mode ?? 'cors',
    };
    cb!({
      request,
      respondWith(p: Promise<MockResponse>) {
        responded = p;
      },
      waitUntil(p: Promise<unknown>) {
        background.push(p);
      },
    });
    const res = responded ? await responded : undefined;
    await Promise.allSettled(background);
    return res;
  };

  return { store, addedUrls, fetchMock, dispatchLifecycle, dispatchFetch };
}

describe('public/sw.js (opencalory-v6)', () => {
  it('precaches /wasm/sqlite3.wasm and /wasm/fts-ranker.wasm and does NOT precache the 21MB /data/food-catalog.db.gz archive', async () => {
    const harness = await loadServiceWorkerHarness();
    await harness.dispatchLifecycle('install');

    expect(harness.store.has('opencalory-v6')).toBe(true);
    expect(harness.addedUrls).toContain('/wasm/sqlite3.wasm');
    expect(harness.addedUrls).toContain('/wasm/fts-ranker.wasm');
    expect(harness.addedUrls).not.toContain('/data/food-catalog.db.gz');
  });

  it('evicts legacy opencalory-v4 and opencalory-v5 caches on activate while keeping opencalory-v6 (Review Focus #5)', async () => {
    const harness = await loadServiceWorkerHarness({
      'opencalory-v4': {
        'https://opencalory.app/data/food-catalog.db.gz': makeMockResponse('stale-21mb'),
      },
      'opencalory-v5': {
        'https://opencalory.app/wasm/sqlite3.wasm': makeMockResponse('old-wasm'),
      },
      'opencalory-v6': {
        'https://opencalory.app/wasm/sqlite3.wasm': makeMockResponse('wasm-bytes'),
      },
    });

    await harness.dispatchLifecycle('activate');

    expect(harness.store.has('opencalory-v4')).toBe(false);
    expect(harness.store.has('opencalory-v5')).toBe(false);
    expect(harness.store.has('opencalory-v6')).toBe(true);
  });

  it('routes /api/* and /data/food-catalog.db.gz?v=... Network-only without caching in Cache Storage', async () => {
    const harness = await loadServiceWorkerHarness();
    await harness.dispatchLifecycle('install');

    const dbRes = await harness.dispatchFetch('/data/food-catalog.db.gz?v=56e02788ae3c');
    expect(dbRes?.body).toBe('network:https://opencalory.app/data/food-catalog.db.gz?v=56e02788ae3c');

    const apiRes = await harness.dispatchFetch('/api/foods/manifest');
    expect(apiRes?.body).toBe('network:https://opencalory.app/api/foods/manifest');

    const v6 = harness.store.get('opencalory-v6')!;
    expect(v6.has('https://opencalory.app/data/food-catalog.db.gz?v=56e02788ae3c')).toBe(false);
    expect(v6.has('https://opencalory.app/api/foods/manifest')).toBe(false);
  });

  it('serves /wasm/sqlite3.wasm and /wasm/fts-ranker.wasm Cache-first so offline reloads work with 0 network calls', async () => {
    const harness = await loadServiceWorkerHarness();
    await harness.dispatchLifecycle('install');
    harness.fetchMock.mockClear();

    const cachedWasm = await harness.dispatchFetch('/wasm/sqlite3.wasm');
    expect(cachedWasm?.body).toBe('precached:/wasm/sqlite3.wasm');
    const cachedRanker = await harness.dispatchFetch('/wasm/fts-ranker.wasm');
    expect(cachedRanker?.body).toBe('precached:/wasm/fts-ranker.wasm');
    expect(harness.fetchMock).not.toHaveBeenCalled();
  });

  it('caches versioned/hashed worker scripts Cache-first by full URL including query string (Review Focus #5)', async () => {
    const harness = await loadServiceWorkerHarness();
    await harness.dispatchLifecycle('install');
    harness.fetchMock.mockClear();

    // First load of worker v1 -> network + cached
    const v1First = await harness.dispatchFetch('/wasm/catalog-worker.js?v=old111', {
      destination: 'worker',
    });
    expect(v1First?.body).toBe('network:https://opencalory.app/wasm/catalog-worker.js?v=old111');
    expect(harness.fetchMock).toHaveBeenCalledTimes(1);

    // Offline reload of worker v1 -> served from cache without hitting network
    harness.fetchMock.mockClear();
    const v1Offline = await harness.dispatchFetch('/wasm/catalog-worker.js?v=old111', {
      destination: 'worker',
    });
    expect(v1Offline?.body).toBe('network:https://opencalory.app/wasm/catalog-worker.js?v=old111');
    expect(harness.fetchMock).not.toHaveBeenCalled();

    // New deployment worker v2 (?v=new222) -> must NOT serve v1; fetches network
    const v2 = await harness.dispatchFetch('/wasm/catalog-worker.js?v=new222', {
      destination: 'worker',
    });
    expect(v2?.body).toBe('network:https://opencalory.app/wasm/catalog-worker.js?v=new222');
    expect(harness.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('precaches /wasm/catalog-worker.js and falls back to it when a cold-install ?v=<hash> worker fetch fails offline', async () => {
    const harness = await loadServiceWorkerHarness();
    await harness.dispatchLifecycle('install');

    expect(harness.addedUrls).toContain('/wasm/catalog-worker.js');

    // Simulate cold install where first worker request bypassed SW, then user goes offline and reloads
    harness.fetchMock.mockRejectedValueOnce(new TypeError('Offline'));
    const offlineWorker = await harness.dispatchFetch('/wasm/catalog-worker.js?v=coldhash999', {
      destination: 'worker',
    });
    expect(offlineWorker?.body).toBe('precached:/wasm/catalog-worker.js');
  });
});
