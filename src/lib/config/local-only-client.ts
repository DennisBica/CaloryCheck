'use client';

import { useLoggerStore } from '@/stores/logger-store';
import { setUserLocalOnly } from './local-only';

/**
 * Turns Local-Only Mode OFF after re-checking `/api/auth/sync-session`.
 * Ensures that bypassing a `SYNC_ACCESS_KEY` lock screen in Local-Only Mode
 * cannot let background sync fire unauthenticated 401s when returning to Standard Mode.
 * Always clears the user's Local-Only flag in `finally` so offline fallback keeps working.
 */
export async function disableLocalOnlyWithSessionCheck(): Promise<void> {
  try {
    const res = await fetch('/api/auth/sync-session', {
      method: 'GET',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = (await res.json()) as {
        authRequired?: boolean;
        authenticated?: boolean;
      };
      useLoggerStore
        .getState()
        .setSyncAuthLocked(Boolean(data.authRequired && !data.authenticated));
    }
  } catch {
    // Offline or unreachable: leave syncAuthLocked untouched so offline usage keeps working
  } finally {
    setUserLocalOnly(false);
  }
}
