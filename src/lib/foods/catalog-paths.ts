import fsp from 'node:fs/promises';
import path from 'node:path';
import type { CatalogManifest } from '@/lib/foods/catalog-schema';

export const CATALOG_GZIP_FILENAME = 'food-catalog.db.gz';
export const CATALOG_MANIFEST_FILENAME = 'catalog-manifest.json';

function normalizeDirKey(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function getBundledPublicCatalogDir(): string {
  return path.resolve(process.cwd(), 'public', 'data');
}

export function isBundledPublicDir(dir: string): boolean {
  return normalizeDirKey(dir) === normalizeDirKey(getBundledPublicCatalogDir());
}

export function getCandidateCatalogDirs(): string[] {
  const candidates: string[] = [];
  const envDir = process.env.FOOD_CATALOG_DIR?.trim();
  if (envDir) {
    candidates.push(path.resolve(envDir));
  }
  candidates.push(path.resolve(process.cwd(), 'data', 'catalog'));
  candidates.push('/app/data/catalog');
  candidates.push(getBundledPublicCatalogDir());

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const dir of candidates) {
    const key = normalizeDirKey(dir);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(dir);
    }
  }
  return unique;
}

export async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function readManifestFromDir(dir: string): Promise<CatalogManifest | null> {
  const manifestPath = path.join(dir, CATALOG_MANIFEST_FILENAME);
  try {
    const raw = await fsp.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CatalogManifest>;
    if (
      parsed &&
      typeof parsed.version === 'string' &&
      typeof parsed.sha256 === 'string' &&
      typeof parsed.foodCount === 'number'
    ) {
      return parsed as CatalogManifest;
    }
    return null;
  } catch {
    return null;
  }
}

function buildCatalogUrl(manifest: CatalogManifest, isBundledPublic: boolean): string {
  if (!isBundledPublic) {
    return '/api/foods/catalog';
  }
  const safeHash = manifest.sha256.replace(/[^a-f0-9]/gi, '').slice(0, 12);
  return safeHash
    ? `/data/${CATALOG_GZIP_FILENAME}?v=${safeHash.toLowerCase()}`
    : `/data/${CATALOG_GZIP_FILENAME}`;
}

export async function getActiveCatalogManifest(): Promise<CatalogManifest | null> {
  for (const dir of getCandidateCatalogDirs()) {
    const bundled = isBundledPublicDir(dir);
    if (!bundled) {
      const gzipPath = path.join(dir, CATALOG_GZIP_FILENAME);
      if (!(await fileExistsNonEmpty(gzipPath))) {
        continue;
      }
    }
    const manifest = await readManifestFromDir(dir);
    if (manifest) {
      return {
        ...manifest,
        catalogUrl: buildCatalogUrl(manifest, bundled),
      };
    }
  }
  return null;
}

export async function getActiveCatalogGzipPath(): Promise<{
  path: string;
  manifest: CatalogManifest | null;
  isBundledPublic: boolean;
} | null> {
  for (const dir of getCandidateCatalogDirs()) {
    const gzipPath = path.join(dir, CATALOG_GZIP_FILENAME);
    if (await fileExistsNonEmpty(gzipPath)) {
      const bundled = isBundledPublicDir(dir);
      const manifest = await readManifestFromDir(dir);
      return {
        path: gzipPath,
        manifest: manifest
          ? {
              ...manifest,
              catalogUrl: buildCatalogUrl(manifest, bundled),
            }
          : null,
        isBundledPublic: bundled,
      };
    }
  }
  return null;
}
