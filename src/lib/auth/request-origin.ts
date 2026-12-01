interface PublicOriginState {
  configured: boolean;
  origin: string | null;
}

/**
 * Parses a strict origin string (no userinfo, path, query, hash, or trailing slash).
 */
function parseStrictOrigin(
  raw: string,
  allowedProtocols: readonly string[]
): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!allowedProtocols.includes(parsed.protocol)) {
    return null;
  }
  if (parsed.origin !== trimmed.toLowerCase()) {
    return null;
  }
  return parsed.origin;
}

function resolveConfiguredPublicOrigin(): PublicOriginState {
  const raw = process.env.OPENCALORY_PUBLIC_ORIGIN?.trim() ?? '';
  if (!raw) {
    return { configured: false, origin: null };
  }
  return {
    configured: true,
    origin: parseStrictOrigin(raw, ['https:']),
  };
}

/**
 * Validates that a mutating request comes from the expected same-origin context.
 * Rejects `sec-fetch-site: cross-site`, invalid `OPENCALORY_PUBLIC_ORIGIN` values,
 * and mismatched `Origin` headers without trusting spoofable `X-Forwarded-Host`.
 */
export function hasValidRequestOrigin(request?: Request): boolean {
  const publicOrigin = resolveConfiguredPublicOrigin();
  if (publicOrigin.configured && !publicOrigin.origin) {
    return false;
  }

  if (!request) {
    return true;
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const originHeader = request.headers.get('origin');
  if (originHeader === null) {
    return true;
  }

  const requestOrigin = parseStrictOrigin(originHeader, ['http:', 'https:']);
  if (!requestOrigin) {
    return false;
  }

  let expectedOrigin: string;
  if (publicOrigin.origin) {
    expectedOrigin = publicOrigin.origin;
  } else {
    try {
      expectedOrigin = new URL(request.url).origin;
    } catch {
      return false;
    }
  }

  return requestOrigin === expectedOrigin;
}

/**
 * Determines whether session cookies should carry the `Secure` attribute.
 * Returns `false` for plain-HTTP local/LAN hosts so Docker LAN installs keep cookies.
 */
export function shouldUseSecureCookie(request?: Request): boolean {
  if (process.env.VERCEL === '1') {
    return true;
  }

  const publicOrigin = resolveConfiguredPublicOrigin();
  if (publicOrigin.origin) {
    return true;
  }

  if (!request) {
    return false;
  }

  try {
    if (new URL(request.url).protocol === 'https:') {
      return true;
    }
  } catch {
    // Ignore malformed request URLs and inspect forwarded proto below.
  }

  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    const primaryProto = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (primaryProto === 'https') {
      return true;
    }
  }

  return false;
}
