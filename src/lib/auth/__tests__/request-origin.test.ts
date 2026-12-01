import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hasValidRequestOrigin,
  shouldUseSecureCookie,
} from '@/lib/auth/request-origin';
import { DELETE, POST } from '@/app/api/auth/sync-session/route';

describe('request-origin', () => {
  const originalPublicOrigin = process.env.OPENCALORY_PUBLIC_ORIGIN;
  const originalVercel = process.env.VERCEL;
  const originalSyncAccessKey = process.env.SYNC_ACCESS_KEY;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    delete process.env.OPENCALORY_PUBLIC_ORIGIN;
    delete process.env.VERCEL;
    delete process.env.SYNC_ACCESS_KEY;
  });

  afterEach(() => {
    if (originalPublicOrigin === undefined) {
      delete process.env.OPENCALORY_PUBLIC_ORIGIN;
    } else {
      process.env.OPENCALORY_PUBLIC_ORIGIN = originalPublicOrigin;
    }

    if (originalVercel === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = originalVercel;
    }

    if (originalSyncAccessKey === undefined) {
      delete process.env.SYNC_ACCESS_KEY;
    } else {
      process.env.SYNC_ACCESS_KEY = originalSyncAccessKey;
    }

    if (originalNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        originalNodeEnv;
    }
  });

  describe('hasValidRequestOrigin', () => {
    it('rejects sec-fetch-site: cross-site', () => {
      const request = new Request('http://localhost:3000/api/auth/sync-session', {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'cross-site',
          origin: 'http://localhost:3000',
        },
      });

      expect(hasValidRequestOrigin(request)).toBe(false);
    });

    it('accepts matching Origin against request.url origin and rejects mismatched Origin when OPENCALORY_PUBLIC_ORIGIN is unset', () => {
      const matching = new Request('http://localhost:3000/api/auth/sync-session', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'sec-fetch-site': 'same-origin',
        },
      });
      expect(hasValidRequestOrigin(matching)).toBe(true);

      const mismatched = new Request(
        'http://localhost:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            origin: 'https://evil.example',
          },
        }
      );
      expect(hasValidRequestOrigin(mismatched)).toBe(false);
    });

    it('accepts absent Origin header (non-browser / curl / same-origin without Origin) when sec-fetch-site is not cross-site and OPENCALORY_PUBLIC_ORIGIN is unset or valid HTTPS', () => {
      const noOrigin = new Request('http://localhost:3000/api/auth/sync-session', {
        method: 'POST',
      });
      expect(hasValidRequestOrigin(noOrigin)).toBe(true);
      expect(hasValidRequestOrigin(undefined)).toBe(true);

      process.env.OPENCALORY_PUBLIC_ORIGIN = 'https://calory.example.com';
      const noOriginBehindProxy = new Request(
        'http://127.0.0.1:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            'sec-fetch-site': 'same-origin',
          },
        }
      );
      expect(hasValidRequestOrigin(noOriginBehindProxy)).toBe(true);

      const literalNullOrigin = new Request(
        'http://localhost:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            origin: 'null',
          },
        }
      );
      expect(hasValidRequestOrigin(literalNullOrigin)).toBe(false);
    });

    it('accepts OPENCALORY_PUBLIC_ORIGIN HTTPS match even when request.url is internal http://127.0.0.1:3000', () => {
      process.env.OPENCALORY_PUBLIC_ORIGIN = 'https://calory.example.com';

      const validProxyReq = new Request(
        'http://127.0.0.1:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            origin: 'https://calory.example.com',
            'sec-fetch-site': 'same-origin',
          },
        }
      );
      expect(hasValidRequestOrigin(validProxyReq)).toBe(true);

      const wrongOriginReq = new Request(
        'http://127.0.0.1:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            origin: 'http://127.0.0.1:3000',
          },
        }
      );
      expect(hasValidRequestOrigin(wrongOriginReq)).toBe(false);
    });

    it('rejects http:// or non-origin values in OPENCALORY_PUBLIC_ORIGIN', () => {
      const invalidOrigins = [
        'http://calory.example.com',
        'https://calory.example.com/subpath',
        'https://calory.example.com/',
        'https://calory.example.com?foo=bar',
        'https://calory.example.com#frag',
        'https://user:pass@calory.example.com',
        'not-a-valid-origin',
      ];

      for (const candidate of invalidOrigins) {
        process.env.OPENCALORY_PUBLIC_ORIGIN = candidate;
        const reqWithOrigin = new Request(
          'http://127.0.0.1:3000/api/auth/sync-session',
          {
            method: 'POST',
            headers: {
              origin: 'https://calory.example.com',
            },
          }
        );
        expect(hasValidRequestOrigin(reqWithOrigin), candidate).toBe(false);

        const reqWithoutOrigin = new Request(
          'http://127.0.0.1:3000/api/auth/sync-session',
          {
            method: 'POST',
          }
        );
        expect(hasValidRequestOrigin(reqWithoutOrigin), candidate).toBe(false);
      }
    });

    it('never trusts spoofed X-Forwarded-Host to bypass origin checks', () => {
      const spoofedWithoutEnv = new Request(
        'http://127.0.0.1:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            origin: 'https://evil.example',
            'x-forwarded-host': 'evil.example',
            'x-forwarded-proto': 'https',
          },
        }
      );
      expect(hasValidRequestOrigin(spoofedWithoutEnv)).toBe(false);

      process.env.OPENCALORY_PUBLIC_ORIGIN = 'https://calory.example.com';
      const spoofedWithEnv = new Request(
        'http://127.0.0.1:3000/api/auth/sync-session',
        {
          method: 'POST',
          headers: {
            origin: 'https://evil.example',
            'x-forwarded-host': 'evil.example',
          },
        }
      );
      expect(hasValidRequestOrigin(spoofedWithEnv)).toBe(false);
    });
  });

  describe('shouldUseSecureCookie', () => {
    it('returns true for valid HTTPS OPENCALORY_PUBLIC_ORIGIN', () => {
      process.env.OPENCALORY_PUBLIC_ORIGIN = 'https://calory.example.com';
      const req = new Request('http://127.0.0.1:3000/api/auth/sync-session');
      expect(shouldUseSecureCookie(req)).toBe(true);
    });

    it('returns true for HTTPS request.url', () => {
      const req = new Request('https://calory.example.com/api/auth/sync-session');
      expect(shouldUseSecureCookie(req)).toBe(true);
    });

    it('returns true for x-forwarded-proto: https', () => {
      const req = new Request('http://127.0.0.1:3000/api/auth/sync-session', {
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(shouldUseSecureCookie(req)).toBe(true);

      const multiHopReq = new Request(
        'http://127.0.0.1:3000/api/auth/sync-session',
        {
          headers: { 'x-forwarded-proto': 'https, http' },
        }
      );
      expect(shouldUseSecureCookie(multiHopReq)).toBe(true);
    });

    it('returns true when VERCEL=1', () => {
      process.env.VERCEL = '1';
      const req = new Request('http://127.0.0.1:3000/api/auth/sync-session');
      expect(shouldUseSecureCookie(req)).toBe(true);
    });

    it('returns false for plain HTTP LAN hosts even in production', () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        'production';
      const req = new Request('http://192.168.1.50:3000/api/auth/sync-session');
      expect(shouldUseSecureCookie(req)).toBe(false);
    });

    it('does not treat invalid OPENCALORY_PUBLIC_ORIGIN as HTTPS', () => {
      process.env.OPENCALORY_PUBLIC_ORIGIN = 'http://calory.example.com';
      const req = new Request('http://192.168.1.50:3000/api/auth/sync-session');
      expect(shouldUseSecureCookie(req)).toBe(false);
    });
  });

  describe('/api/auth/sync-session integration', () => {
    it('returns 403 { ok: false, error: "Invalid origin" } on POST and DELETE when origin is invalid', async () => {
      process.env.SYNC_ACCESS_KEY = 'secret-passphrase';

      const badPost = await POST(
        new Request('http://localhost:3000/api/auth/sync-session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            origin: 'https://evil.example',
          },
          body: JSON.stringify({ passphrase: 'secret-passphrase' }),
        })
      );
      expect(badPost.status).toBe(403);
      expect(await badPost.json()).toEqual({
        ok: false,
        error: 'Invalid origin',
      });
      expect(badPost.headers.get('Cache-Control')).toContain('no-store');

      const badDelete = await DELETE(
        new Request('http://localhost:3000/api/auth/sync-session', {
          method: 'DELETE',
          headers: {
            'sec-fetch-site': 'cross-site',
          },
        })
      );
      expect(badDelete.status).toBe(403);
      expect(await badDelete.json()).toEqual({
        ok: false,
        error: 'Invalid origin',
      });
      expect(badDelete.headers.get('Cache-Control')).toContain('no-store');
    });

    it('sets Secure cookie behind HTTPS reverse proxy and omits Secure on plain HTTP LAN host', async () => {
      process.env.SYNC_ACCESS_KEY = 'secret-passphrase';
      (process.env as Record<string, string | undefined>).NODE_ENV =
        'production';

      // Plain HTTP LAN Docker install
      const lanPost = await POST(
        new Request('http://192.168.1.50:3000/api/auth/sync-session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            origin: 'http://192.168.1.50:3000',
          },
          body: JSON.stringify({ passphrase: 'secret-passphrase' }),
        })
      );
      expect(lanPost.status).toBe(200);
      const lanCookie = lanPost.headers.get('set-cookie') ?? '';
      expect(lanCookie).toContain('opencalory_sync_session=');
      expect(lanCookie.toLowerCase()).not.toContain('; secure');

      const lanDelete = await DELETE(
        new Request('http://192.168.1.50:3000/api/auth/sync-session', {
          method: 'DELETE',
          headers: {
            origin: 'http://192.168.1.50:3000',
          },
        })
      );
      expect(lanDelete.status).toBe(200);
      const lanCleared = lanDelete.headers.get('set-cookie') ?? '';
      expect(lanCleared.toLowerCase()).not.toContain('; secure');

      // Reverse-proxy HTTPS with OPENCALORY_PUBLIC_ORIGIN
      process.env.OPENCALORY_PUBLIC_ORIGIN = 'https://calory.example.com';

      const proxyPost = await POST(
        new Request('http://127.0.0.1:3000/api/auth/sync-session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            origin: 'https://calory.example.com',
          },
          body: JSON.stringify({ passphrase: 'secret-passphrase' }),
        })
      );
      expect(proxyPost.status).toBe(200);
      const proxyCookie = proxyPost.headers.get('set-cookie') ?? '';
      expect(proxyCookie.toLowerCase()).toContain('secure');

      const proxyDelete = await DELETE(
        new Request('http://127.0.0.1:3000/api/auth/sync-session', {
          method: 'DELETE',
          headers: {
            origin: 'https://calory.example.com',
          },
        })
      );
      expect(proxyDelete.status).toBe(200);
      const proxyCleared = proxyDelete.headers.get('set-cookie') ?? '';
      expect(proxyCleared.toLowerCase()).toContain('secure');
    });
  });
});
