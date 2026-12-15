import 'fake-indexeddb/auto';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { db } from '@/lib/db/opencalory-db';
import { useLoggerStore } from '@/stores/logger-store';
import { setUserLocalOnly } from '@/lib/config/local-only';
import { FoodSearchDrawer, clearOnlineSearchCache } from '../food-search-drawer';
import { getFoodSourceBadge } from '../food-search/food-search-utils';
import * as clientCatalog from '@/lib/foods/client-catalog';
import type { FoodItem } from '@/types/nutrition';

vi.mock('@/lib/foods/client-catalog', async () => {
  const actual = await vi.importActual<typeof import('@/lib/foods/client-catalog')>(
    '@/lib/foods/client-catalog'
  );
  return {
    ...actual,
    initClientCatalog: vi.fn(),
    getCatalogSyncState: vi.fn(() => ({ status: 'ready' as const, foodCount: 1 })),
    subscribeCatalogSync: vi.fn(() => () => {}),
    searchClientCatalog: vi.fn(),
    lookupClientCatalogBarcode: vi.fn(async () => null),
    resolveClientLegacyIds: vi.fn(async () => new Map<string, FoodItem>()),
  };
});

const SLV_KVARG: FoodItem = {
  id: 'slv:1042',
  barcode: null,
  source: 'catalog',
  accuracyTier: 1,
  name: 'Kvarg naturell 0,2%',
  brand: 'Livsmedelsverket',
  region: 'SE',
  basis: 'per100g',
  servingSize: 100,
  servingUnit: 'g',
  servingWeightGrams: 100,
  servingOptions: [{ id: 'g', label: 'g', unit: 'g', grams: 1, defaultAmount: 100 }],
  nutrientsPerBasis: {
    calories: 62,
    protein: 11.4,
    carbs: 3.6,
    fat: 0.2,
    fiber: 0,
  },
  micronutrientsPerBasis: { calciumMg: 120 },
  updatedAt: 1_750_000_000_000,
};

const LOCAL_OATS: FoodItem = {
  id: 'staple:oats-local',
  source: 'staple',
  accuracyTier: 1,
  name: 'Rolled oats, dry',
  basis: 'per100g',
  servingSize: 100,
  servingUnit: 'g',
  nutrientsPerBasis: {
    calories: 389,
    protein: 16.9,
    carbs: 66.3,
    fat: 6.9,
    fiber: 10.6,
  },
  micronutrientsPerBasis: {},
  updatedAt: 1_000,
};

describe('Livsmedelsverket integration in FoodSearchDrawer', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    clearOnlineSearchCache();
    setUserLocalOnly(false);
    useLoggerStore.setState({
      activeDate: '2026-12-15',
      searchInitialQuery: '',
      undoToast: null,
    });
    await db.delete();
    await db.open();
    vi.mocked(clientCatalog.searchClientCatalog).mockResolvedValue({
      items: [],
      source: 'opfs',
    });
  });

  afterEach(async () => {
    cleanup();
    clearOnlineSearchCache();
    vi.unstubAllGlobals();
    await db.delete();
  });

  it('returns SLV source badge for Livsmedelsverket items', () => {
    expect(getFoodSourceBadge(SLV_KVARG).label).toBe('SLV');
    expect(getFoodSourceBadge(LOCAL_OATS).label).toBe('Verified');
  });

  it('searches /api/slv/search for Swedish queries, shows SLV badge, and logs selected grams to IndexedDB', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/slv/search')) {
        return new Response(
          JSON.stringify({ items: [SLV_KVARG], source: 'slv' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ items: [], source: 'catalog+live' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const onClose = vi.fn();
    render(<FoodSearchDrawer open={true} date="2026-12-15" onClose={onClose} />);

    const input = screen.getByLabelText(/search foods/i);
    fireEvent.change(input, { target: { value: 'kvarg' } });

    await waitFor(() => {
      expect(screen.getByText('Kvarg naturell 0,2%')).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/slv\/search\?q=kvarg/),
      expect.anything()
    );
    expect(screen.getByText('SLV')).toBeInTheDocument();
    expect(screen.getByText('Livsmedelsverket')).toBeInTheDocument();

    // Select item, adjust weight to 200g, and log
    fireEvent.click(screen.getByText('Kvarg naturell 0,2%'));

    const amountInput = await screen.findByLabelText(/amount/i);
    fireEvent.change(amountInput, { target: { value: '200' } });

    fireEvent.click(screen.getByRole('button', { name: /log food/i }));

    await waitFor(async () => {
      const logs = await db.foodLogs.where('date').equals('2026-12-15').toArray();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        foodId: 'slv:1042',
        name: 'Kvarg naturell 0,2%',
        amount: 200,
        unit: 'g',
        nutritionSnapshot: {
          calories: 124,
          protein: 22.8,
          carbs: 7.2,
          fat: 0.4,
        },
      });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps local offline search working smoothly when /api/slv/search fails or device is offline', async () => {
    vi.mocked(clientCatalog.searchClientCatalog).mockResolvedValue({
      items: [LOCAL_OATS],
      source: 'opfs',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/slv/search')) {
        return new Response(JSON.stringify({ error: 'Upstream down' }), { status: 502 });
      }
      return new Response(JSON.stringify({ items: [], source: 'catalog+live' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<FoodSearchDrawer open={true} date="2026-12-15" onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/search foods/i), {
      target: { value: 'oats' },
    });

    await waitFor(() => {
      expect(screen.getByText('Rolled oats, dry')).toBeInTheDocument();
    });

    // No blocking error message from SLV failure
    expect(screen.queryByText(/upstream down/i)).not.toBeInTheDocument();
  });
});
