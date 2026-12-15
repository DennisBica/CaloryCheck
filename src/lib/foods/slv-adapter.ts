import type {
  FoodItem,
  MacroNutrients,
  Micronutrients,
} from '@/types/nutrition';

export const SLV_API_BASE_URL =
  'https://dataportal.livsmedelsverket.se/livsmedel/api/v1';

const SLV_USER_AGENT = 'CaloryCheck/1.0 (https://github.com/DennisBica/CaloryCheck)';
const SLV_REQUEST_TIMEOUT_MS = 8000;
const SLV_LIST_PAGE_SIZE = 3000;
const SLV_INDEX_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const SLV_FOOD_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SLV_FOOD_CACHE_MAX_ENTRIES = 500;
const KJ_PER_KCAL = 4.184;

export interface SlvFoodSummary {
  nummer: number;
  namn: string;
  livsmedelsTyp?: string;
  vetenskapligtNamn?: string;
  version?: string;
}

export interface SlvListResponse {
  _meta?: {
    totalRecords?: number;
    offset?: number;
    limit?: number;
    count?: number;
  };
  livsmedel?: SlvFoodSummary[];
}

export interface SlvNutrientEntry {
  namn?: string;
  euroFIRkod?: string;
  forkortning?: string;
  varde?: number | string | null;
  enhet?: string;
  viktGram?: number;
}

export class SlvUpstreamError extends Error {
  readonly status: number;
  readonly isTimeout: boolean;

  constructor(message: string, options: { status: number; isTimeout?: boolean }) {
    super(message);
    this.name = 'SlvUpstreamError';
    this.status = options.status;
    this.isTimeout = Boolean(options.isTimeout);
  }
}

const EUROFIR_MICRO_MAP: Record<string, keyof Micronutrients> = {
  NA: 'sodiumMg',
  K: 'potassiumMg',
  CA: 'calciumMg',
  FE: 'ironMg',
  MG: 'magnesiumMg',
  ZN: 'zincMg',
  VITA: 'vitaminAMcg',
  VITC: 'vitaminCMg',
  VITD: 'vitaminDMcg',
  VITB6: 'vitaminB6Mg',
  VITB12: 'vitaminB12Mcg',
  FOL: 'folateMcg',
  SUGAR: 'sugarG',
  SUGAD: 'addedSugarG',
  FASAT: 'saturatedFatG',
  CHORL: 'cholesterolMg',
  ALC: 'alcoholG',
};

const round2 = (val: number): number =>
  Math.round((val + Number.EPSILON) * 100) / 100;

function parseSlvNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().replace(',', '.');
    if (!normalized) return null;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

/**
 * Normalizes Livsmedelsverket `/livsmedel/{nummer}/naringsvarden` nutrient rows
 * into CaloryCheck's per-100g macro and micronutrient structures.
 *
 * Livsmedelsverket returns both `Energi (kcal)` and `Energi (kJ)` under the same
 * `euroFIRkod: "ENERC"`, distinguished by `enhet` ("kcal" vs "kJ"). We always
 * prefer `kcal` and only fall back to converting `kJ / 4.184` if `kcal` is absent.
 */
export function normalizeSlvNutrients(
  nutrients: SlvNutrientEntry[] | null | undefined
): {
  nutrientsPerBasis: MacroNutrients;
  micronutrientsPerBasis: Micronutrients;
} {
  let caloriesKcal: number | null = null;
  let caloriesKj: number | null = null;
  let protein = 0;
  let carbs = 0;
  let fat = 0;
  let fiber = 0;
  const micros: Micronutrients = {};

  const rows = Array.isArray(nutrients) ? nutrients : [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const value = parseSlvNumber(row.varde);
    if (value === null) continue;

    const code = (row.euroFIRkod ?? '').trim().toUpperCase();
    const unit = (row.enhet ?? '').trim().toLowerCase();
    const nameLower = (row.namn ?? '').trim().toLowerCase();

    if (code === 'ENERC' || nameLower.startsWith('energi')) {
      if (unit === 'kcal' || (!unit && nameLower.includes('kcal'))) {
        caloriesKcal = round2(value);
      } else if (unit === 'kj' || (!unit && nameLower.includes('kj'))) {
        caloriesKj = value;
      }
      continue;
    }

    if (code === 'PROT') {
      protein = round2(value);
      continue;
    }
    if (code === 'CHO') {
      carbs = round2(value);
      continue;
    }
    if (code === 'FAT') {
      fat = round2(value);
      continue;
    }
    if (code === 'FIBT') {
      fiber = round2(value);
      continue;
    }

    const microKey = EUROFIR_MICRO_MAP[code];
    if (microKey) {
      micros[microKey] = round2(value);
    }
  }

  const calories =
    caloriesKcal !== null
      ? caloriesKcal
      : caloriesKj !== null
        ? round2(caloriesKj / KJ_PER_KCAL)
        : 0;

  return {
    nutrientsPerBasis: {
      calories,
      protein,
      carbs,
      fat,
      fiber,
    },
    micronutrientsPerBasis: micros,
  };
}

/**
 * Normalizes a Livsmedelsverket food summary and its nutrient entries into a
 * CaloryCheck `FoodItem` (per 100 g).
 */
export function normalizeSlvFoodItem(
  food: SlvFoodSummary,
  nutrients: SlvNutrientEntry[] | null | undefined,
  updatedAt: number = Date.now()
): FoodItem {
  const { nutrientsPerBasis, micronutrientsPerBasis } =
    normalizeSlvNutrients(nutrients);

  return {
    id: `slv:${food.nummer}`,
    barcode: null,
    source: 'catalog',
    accuracyTier: 1,
    name: (food.namn ?? '').trim() || `Livsmedel #${food.nummer}`,
    brand: 'Livsmedelsverket',
    region: 'SE',
    basis: 'per100g',
    servingSize: 100,
    servingUnit: 'g',
    servingWeightGrams: 100,
    servingOptions: [
      { id: 'g', label: 'g', unit: 'g', grams: 1, defaultAmount: 100 },
    ],
    nutrientsPerBasis,
    micronutrientsPerBasis,
    updatedAt,
  };
}

/**
 * Searches and ranks Swedish food summaries from the Livsmedelsverket catalog index.
 */
export function searchSlvCatalogIndex(
  catalog: SlvFoodSummary[],
  query: string,
  limit: number = 10
): SlvFoodSummary[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const scored: Array<{ food: SlvFoodSummary; score: number }> = [];

  for (const food of catalog) {
    const name = (food?.namn ?? '').trim();
    if (!name) continue;
    const nameLower = name.toLowerCase();

    if (!tokens.every((token) => nameLower.includes(token))) {
      continue;
    }

    let score = 0;
    if (nameLower === normalizedQuery) {
      score += 1000;
    } else if (nameLower.startsWith(normalizedQuery)) {
      score += 500;
    } else if (
      nameLower.includes(` ${normalizedQuery}`) ||
      nameLower.includes(`,${normalizedQuery}`)
    ) {
      score += 250;
    } else {
      score += 100;
    }

    // Prefer shorter/simpler staple names over long composite dishes on tie
    score -= Math.min(name.length, 80);

    scored.push({ food, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.food.namn.localeCompare(b.food.namn, 'sv');
  });

  return scored.slice(0, Math.max(1, limit)).map((entry) => entry.food);
}

// --- Server-side in-memory caching & upstream HTTP helpers ---

interface CachedIndex {
  items: SlvFoodSummary[];
  expiresAt: number;
}

interface CachedFoodEntry {
  item: FoodItem;
  expiresAt: number;
}

let cachedIndex: CachedIndex | null = null;
let inFlightIndexPromise: Promise<SlvFoodSummary[]> | null = null;
const cachedFoodByNummer = new Map<number, CachedFoodEntry>();

export function clearSlvCacheForTests(): void {
  cachedIndex = null;
  inFlightIndexPromise = null;
  cachedFoodByNummer.clear();
}

async function fetchSlvJson<T>(
  path: string,
  signal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) {
    controller.abort(signal.reason);
  } else {
    signal?.addEventListener('abort', onAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(), SLV_REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(`${SLV_API_BASE_URL}${path}`, {
      method: 'GET',
      headers: {
        'User-Agent': SLV_USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
      next: { revalidate: 3600 },
    });

    if (!res.ok) {
      throw new SlvUpstreamError(
        `Livsmedelsverket API upstream error: ${res.status}`,
        { status: res.status }
      );
    }

    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof SlvUpstreamError) {
      throw err;
    }
    const isTimeout =
      (err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
      controller.signal.aborted;
    throw new SlvUpstreamError(
      isTimeout
        ? 'Livsmedelsverket API request timed out.'
        : 'Failed to communicate with Livsmedelsverket API.',
      { status: isTimeout ? 504 : 502, isTimeout }
    );
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Loads the full Livsmedelsverket Swedish food index (cached in memory for 12h).
 */
export async function fetchSlvFoodIndex(
  signal?: AbortSignal
): Promise<SlvFoodSummary[]> {
  const now = Date.now();
  if (cachedIndex && cachedIndex.expiresAt > now) {
    return cachedIndex.items;
  }

  if (inFlightIndexPromise) {
    return inFlightIndexPromise;
  }

  const loadPromise = (async () => {
    const allItems: SlvFoodSummary[] = [];
    let offset = 0;

    while (true) {
      const page = await fetchSlvJson<SlvListResponse>(
        `/livsmedel?offset=${offset}&limit=${SLV_LIST_PAGE_SIZE}&sprak=1`,
        signal
      );
      const batch = Array.isArray(page?.livsmedel) ? page.livsmedel : [];
      allItems.push(...batch);

      const totalRecords = page?._meta?.totalRecords ?? allItems.length;
      if (batch.length === 0 || allItems.length >= totalRecords) {
        break;
      }
      offset += batch.length;
    }

    cachedIndex = {
      items: allItems,
      expiresAt: Date.now() + SLV_INDEX_CACHE_TTL_MS,
    };
    return allItems;
  })();

  inFlightIndexPromise = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (inFlightIndexPromise === loadPromise) {
      inFlightIndexPromise = null;
    }
  }
}

function setCachedFoodItem(nummer: number, item: FoodItem): void {
  if (cachedFoodByNummer.size >= SLV_FOOD_CACHE_MAX_ENTRIES) {
    const firstKey = cachedFoodByNummer.keys().next().value;
    if (typeof firstKey === 'number') {
      cachedFoodByNummer.delete(firstKey);
    }
  }
  cachedFoodByNummer.set(nummer, {
    item,
    expiresAt: Date.now() + SLV_FOOD_CACHE_TTL_MS,
  });
}

/**
 * Fetches and normalizes a single Livsmedelsverket food item by `nummer`
 * (cached in memory for 24h). Returns `null` if the food does not exist (404).
 */
export async function fetchSlvFoodByNummer(
  nummer: number,
  options?: { summary?: SlvFoodSummary; signal?: AbortSignal }
): Promise<FoodItem | null> {
  const now = Date.now();
  const cached = cachedFoodByNummer.get(nummer);
  if (cached && cached.expiresAt > now) {
    return cached.item;
  }

  let summary = options?.summary;
  if (!summary && cachedIndex && cachedIndex.expiresAt > now) {
    summary = cachedIndex.items.find((entry) => entry.nummer === nummer);
  }

  try {
    const [resolvedSummary, nutrients] = await Promise.all([
      summary
        ? Promise.resolve(summary)
        : fetchSlvJson<SlvFoodSummary>(
            `/livsmedel/${nummer}?sprak=1`,
            options?.signal
          ),
      fetchSlvJson<SlvNutrientEntry[]>(
        `/livsmedel/${nummer}/naringsvarden?sprak=1`,
        options?.signal
      ),
    ]);

    const item = normalizeSlvFoodItem(resolvedSummary, nutrients);
    setCachedFoodItem(nummer, item);
    return item;
  } catch (err) {
    if (err instanceof SlvUpstreamError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

/**
 * Searches Swedish foods in Livsmedelsverket and returns normalized `FoodItem[]`
 * with per-100g nutrition values.
 */
export async function searchSlvFoods(
  query: string,
  options?: { limit?: number; signal?: AbortSignal }
): Promise<FoodItem[]> {
  const limit = Math.max(1, Math.min(25, Math.round(options?.limit ?? 10)));
  const index = await fetchSlvFoodIndex(options?.signal);
  const matches = searchSlvCatalogIndex(index, query, limit);
  if (matches.length === 0) return [];

  const settled = await Promise.allSettled(
    matches.map((summary) =>
      fetchSlvFoodByNummer(summary.nummer, {
        summary,
        signal: options?.signal,
      })
    )
  );

  const items: FoodItem[] = [];
  let firstError: unknown = null;
  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value) {
      items.push(result.value);
    } else if (result.status === 'rejected' && !firstError) {
      firstError = result.reason;
    }
  }

  if (items.length === 0 && firstError) {
    throw firstError;
  }

  return items;
}
