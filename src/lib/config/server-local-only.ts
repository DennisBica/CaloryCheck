import { NextResponse } from 'next/server';
import { isServerLocalOnlyEnv } from './local-only';

const LOCAL_ONLY_NO_STORE_HEADERS = {
  'Cache-Control':
    'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
};

export { isServerLocalOnlyEnv };

/**
 * Server guard for API routes that must be disabled when the server runs in Local-Only mode.
 * Returns a 403 JSON response with `Cache-Control: no-store` headers, or `null` if allowed.
 */
export function requireNotServerLocalOnly(): NextResponse | null {
  if (!isServerLocalOnlyEnv()) {
    return null;
  }
  return NextResponse.json(
    { error: 'Disabled in Local-Only mode' },
    { status: 403, headers: LOCAL_ONLY_NO_STORE_HEADERS }
  );
}
