import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isServerLocalOnlyEnv,
  setServerLocalOnlyFlag,
  isEnvLocalOnly,
  isUserLocalOnly,
  isLocalOnlyMode,
  setUserLocalOnly,
  isOnlineFoodSearchAllowed,
  setAllowOnlineFoodSearchInLocalOnly,
} from '../local-only';
import { requireNotServerLocalOnly } from '../server-local-only';
import {
  isCloudSyncEnabled,
  setCloudSyncEnabledForTests,
} from '@/lib/db/cloud-sync';
import { GET as syncGet, POST as syncPost } from '@/app/api/db/sync/route';
import { GET as aiHealthGet } from '@/app/api/ai/health/route';
import { POST as mealScanPost } from '@/app/api/ai/meal-scan/route';
import { POST as mealIdeasPost } from '@/app/api/ai/meal-ideas/route';
import { POST as labelOcrPost } from '@/app/api/ai/label-ocr/route';
import { POST as refinePost } from '@/app/api/ai/refine/route';
import { GET as weightLatestGet } from '@/app/api/weight/latest/route';
import { POST as weightImportPost } from '@/app/api/weight/import/route';
import { GET as weightStatusGet } from '@/app/api/weight/status/route';

describe('Local-Only Mode configuration & server guards', () => {
  const originalLocalOnly = process.env.LOCAL_ONLY;
  const originalPublicLocalOnly = process.env.NEXT_PUBLIC_LOCAL_ONLY;

  beforeEach(() => {
    delete process.env.LOCAL_ONLY;
    delete process.env.NEXT_PUBLIC_LOCAL_ONLY;
    setServerLocalOnlyFlag(false);
    setUserLocalOnly(false);
    setAllowOnlineFoodSearchInLocalOnly(false);
    setCloudSyncEnabledForTests(false);
    window.localStorage.clear();
  });

  afterEach(() => {
    if (originalLocalOnly === undefined) {
      delete process.env.LOCAL_ONLY;
    } else {
      process.env.LOCAL_ONLY = originalLocalOnly;
    }
    if (originalPublicLocalOnly === undefined) {
      delete process.env.NEXT_PUBLIC_LOCAL_ONLY;
    } else {
      process.env.NEXT_PUBLIC_LOCAL_ONLY = originalPublicLocalOnly;
    }
    setServerLocalOnlyFlag(false);
    setUserLocalOnly(false);
    setAllowOnlineFoodSearchInLocalOnly(false);
    setCloudSyncEnabledForTests(false);
    window.localStorage.clear();
  });

  it('detects server LOCAL_ONLY and NEXT_PUBLIC_LOCAL_ONLY env flags and returns 403 with no-store', async () => {
    expect(isServerLocalOnlyEnv()).toBe(false);
    expect(requireNotServerLocalOnly()).toBeNull();

    process.env.LOCAL_ONLY = 'true';
    expect(isServerLocalOnlyEnv()).toBe(true);
    const res1 = requireNotServerLocalOnly();
    expect(res1).not.toBeNull();
    expect(res1!.status).toBe(403);
    expect(res1!.headers.get('cache-control')).toContain('no-store');
    await expect(res1!.json()).resolves.toEqual({
      error: 'Disabled in Local-Only mode',
    });

    delete process.env.LOCAL_ONLY;
    process.env.NEXT_PUBLIC_LOCAL_ONLY = 'true';
    expect(isServerLocalOnlyEnv()).toBe(true);
    const res2 = requireNotServerLocalOnly();
    expect(res2).not.toBeNull();
    expect(res2!.status).toBe(403);
  });

  it('enables isLocalOnlyMode, disables isCloudSyncEnabled, and defaults online food search off when user enables Local-Only', () => {
    setCloudSyncEnabledForTests(true);
    expect(isLocalOnlyMode()).toBe(false);
    expect(isCloudSyncEnabled()).toBe(true);
    expect(isOnlineFoodSearchAllowed()).toBe(true);

    setUserLocalOnly(true);
    expect(isUserLocalOnly()).toBe(true);
    expect(isLocalOnlyMode()).toBe(true);
    expect(isCloudSyncEnabled()).toBe(false);
    expect(isOnlineFoodSearchAllowed()).toBe(false);

    setAllowOnlineFoodSearchInLocalOnly(true);
    expect(isLocalOnlyMode()).toBe(true);
    expect(isCloudSyncEnabled()).toBe(false);
    expect(isOnlineFoodSearchAllowed()).toBe(true);

    setAllowOnlineFoodSearchInLocalOnly(false);
    expect(isOnlineFoodSearchAllowed()).toBe(false);
  });

  it('respects runtime serverLocalOnly flag hydrated via setServerLocalOnlyFlag', () => {
    setCloudSyncEnabledForTests(true);
    expect(isEnvLocalOnly()).toBe(false);

    setServerLocalOnlyFlag(true);
    expect(isEnvLocalOnly()).toBe(true);
    expect(isLocalOnlyMode()).toBe(true);
    expect(isCloudSyncEnabled()).toBe(false);
    expect(isOnlineFoodSearchAllowed()).toBe(false);
  });

  it('guards all sync, AI, and weight shortcut API routes with 403 when LOCAL_ONLY=true', async () => {
    process.env.LOCAL_ONLY = 'true';

    const responses = await Promise.all([
      syncGet(new Request('http://localhost/api/db/sync')),
      syncPost(
        new Request('http://localhost/api/db/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'sync', tables: {} }),
        })
      ),
      aiHealthGet(new Request('http://localhost/api/ai/health')),
      mealScanPost(
        new Request('http://localhost/api/ai/meal-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contextPrompt: 'chicken rice' }),
        })
      ),
      mealIdeasPost(
        new Request('http://localhost/api/ai/meal-ideas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ remaining: { calories: 500 } }),
        })
      ),
      labelOcrPost(
        new Request('http://localhost/api/ai/label-ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageDataUrl: 'data:image/png;base64,AA==' }),
        })
      ),
      refinePost(
        new Request('http://localhost/api/ai/refine', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: [{ name: 'Rice' }], instruction: 'double' }),
        })
      ),
      weightLatestGet(new Request('http://localhost/api/weight/latest')),
      weightImportPost(
        new Request('http://localhost/api/weight/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ weight_kg: 72 }),
        })
      ),
      weightStatusGet(),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toContain('no-store');
      const body = await res.json();
      expect(body).toEqual({ error: 'Disabled in Local-Only mode' });
    }
  });
});
