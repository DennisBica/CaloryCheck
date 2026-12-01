import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../opencalory-db';
import {
  PENDING_REPLACE_SYNC_KEY,
  setCloudSyncEnabledForTests,
  syncWithCentralDb,
} from '../cloud-sync';
import type { FoodLogEntry } from '@/types/nutrition';

const makeLog = (id: string, name = 'Chicken Breast'): FoodLogEntry => ({
  id,
  date: '2026-12-01',
  mealSlot: 'lunch',
  foodId: 'staple:chicken',
  name,
  source: 'staple',
  amount: 150,
  unit: 'g',
  nutritionSnapshot: {
    calories: 248,
    protein: 46.5,
    carbs: 0,
    fat: 5.4,
    fiber: 0,
    micros: { sodiumMg: 111 },
  },
  createdAt: 1700000000000,
});

const emptyEphemeralResponse = () => ({
  ok: true,
  configured: false,
  mode: 'vercel-ephemeral',
  label: 'Ephemeral (/tmp)',
  tables: {
    foodLogs: [],
    foodsCache: [],
    customRecipes: [],
    userGoals: [],
    weightLogs: [],
    pinnedFoods: [],
    tombstones: [],
  },
});

describe('cloud-sync ephemeral /tmp local-data guard', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    localStorage.clear();
    setCloudSyncEnabledForTests(false);
  });

  afterEach(() => {
    setCloudSyncEnabledForTests(false);
    vi.restoreAllMocks();
  });

  it('preserves local Dexie data and marks dirty sync on GET hydration when configured is false', async () => {
    const seeded = makeLog('ephemeral-get-1', 'Greek Yogurt');
    await db.foodLogs.put(seeded);
    localStorage.setItem('opencalory_central_migrated_v1', '1');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(emptyEphemeralResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const result = await syncWithCentralDb(db);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1]?.method).toBe('GET');

    expect(result.ok).toBe(true);
    expect(result.configured).toBe(false);
    expect(result.mode).toBe('vercel-ephemeral');
    expect(result.label).toBe('Ephemeral (/tmp)');
    expect(result.counts.foodLogs).toBe(1);

    const localLogs = await db.foodLogs.toArray();
    expect(localLogs).toHaveLength(1);
    expect(localLogs[0].id).toBe('ephemeral-get-1');
    expect(localLogs[0].name).toBe('Greek Yogurt');
    expect(localStorage.getItem('opencalory_dirty_sync')).toBe('1');
  });

  it('preserves local Dexie data and keeps dirty sync flag on POST sync when configured is false', async () => {
    const seeded = makeLog('ephemeral-post-1', 'Rolled Oats');
    await db.foodLogs.put(seeded);
    localStorage.setItem(PENDING_REPLACE_SYNC_KEY, '1');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(emptyEphemeralResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const result = await syncWithCentralDb(db);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1]?.method).toBe('POST');

    expect(result.ok).toBe(true);
    expect(result.configured).toBe(false);
    expect(result.mode).toBe('vercel-ephemeral');
    expect(result.counts.foodLogs).toBe(1);

    const localLogs = await db.foodLogs.toArray();
    expect(localLogs).toHaveLength(1);
    expect(localLogs[0].id).toBe('ephemeral-post-1');
    expect(localStorage.getItem('opencalory_dirty_sync')).toBe('1');
    expect(localStorage.getItem(PENDING_REPLACE_SYNC_KEY)).toBe('1');
  });
});
