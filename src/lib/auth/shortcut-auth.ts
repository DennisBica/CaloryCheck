import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { NO_STORE_HEADERS } from '@/lib/auth/sync-auth';

export const DEFAULT_SHORTCUT_TIMEZONE = 'UTC';

export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

export function getTodayDateInTimezone(
  timeZone: string,
  now: Date = new Date()
): string | null {
  const trimmed = timeZone.trim();
  if (!trimmed) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: trimmed,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (!year || !month || !day) return null;
    return `${year}-${month}-${day}`;
  } catch {
    return null;
  }
}

function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

function verifyShortcutApiKey(candidate: string, secret: string): boolean {
  if (!secret || !candidate) return false;
  const digestA = crypto.createHmac('sha256', secret).update(candidate, 'utf8').digest();
  const digestB = crypto.createHmac('sha256', secret).update(secret, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function requireShortcutAuth(
  request: Request
): { ok: true } | { response: NextResponse } {
  const configuredSecret = process.env.SHORTCUT_API_KEY?.trim() ?? '';

  if (!configuredSecret) {
    return {
      response: NextResponse.json(
        { error: 'SHORTCUT_API_KEY is not configured on the server.' },
        { status: 503, headers: NO_STORE_HEADERS }
      ),
    };
  }

  const token = extractBearerToken(request.headers.get('authorization'));
  if (!token || !verifyShortcutApiKey(token, configuredSecret)) {
    return {
      response: NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS }
      ),
    };
  }

  return { ok: true };
}
