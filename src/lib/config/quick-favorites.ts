import * as React from 'react';

export const QUICK_FAVORITES_STORAGE_KEY = 'calorycheck_quick_favorites';

export interface QuickFavorite {
  id: string;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  mealSlot: string;
}

export type QuickFavoriteInput = Omit<QuickFavorite, 'id'>;

const EMPTY_FAVORITES: QuickFavorite[] = [];

type Listener = () => void;
const listeners = new Set<Listener>();
let storageListenerAttached = false;
let cachedRaw: string | null | undefined = undefined;
let cachedSnapshot: QuickFavorite[] = EMPTY_FAVORITES;

function safeGetLocalStorage(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetLocalStorage(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

function safeRemoveLocalStorage(key: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function notifyListeners(): void {
  cachedRaw = undefined;
  for (const listener of listeners) {
    listener();
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key === null || event.key === QUICK_FAVORITES_STORAGE_KEY) {
    notifyListeners();
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  if (
    typeof window !== 'undefined' &&
    !storageListenerAttached &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', handleStorageEvent);
    storageListenerAttached = true;
  }
  return () => {
    listeners.delete(listener);
    if (
      listeners.size === 0 &&
      storageListenerAttached &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('storage', handleStorageEvent);
      storageListenerAttached = false;
    }
  };
}

function sanitizeNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num * 10) / 10 : 0;
}

function parseFavorites(raw: string | null): QuickFavorite[] {
  if (!raw) return EMPTY_FAVORITES;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY_FAVORITES;
    const valid: QuickFavorite[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      const name = typeof record.name === 'string' ? record.name.trim() : '';
      if (!id || !name) continue;
      valid.push({
        id,
        name,
        calories: sanitizeNumber(record.calories),
        protein: sanitizeNumber(record.protein),
        carbs: sanitizeNumber(record.carbs),
        fat: sanitizeNumber(record.fat),
        mealSlot:
          typeof record.mealSlot === 'string' && record.mealSlot.trim()
            ? record.mealSlot.trim()
            : 'log',
      });
    }
    return valid;
  } catch {
    return EMPTY_FAVORITES;
  }
}

function generateFavoriteId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `fav-${crypto.randomUUID()}`;
  }
  return `fav-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Reads all saved Quick Favorites from localStorage.
 */
export function getQuickFavorites(): QuickFavorite[] {
  return parseFavorites(safeGetLocalStorage(QUICK_FAVORITES_STORAGE_KEY));
}

/**
 * Adds a new Quick Favorite to localStorage and notifies reactive subscribers.
 */
export function addQuickFavorite(input: QuickFavoriteInput): QuickFavorite {
  const name = input.name.trim();
  if (!name) {
    throw new Error('Favorite name is required');
  }
  const favorite: QuickFavorite = {
    id: generateFavoriteId(),
    name,
    calories: sanitizeNumber(input.calories),
    protein: sanitizeNumber(input.protein),
    carbs: sanitizeNumber(input.carbs),
    fat: sanitizeNumber(input.fat),
    mealSlot: input.mealSlot?.trim() || 'log',
  };
  const next = [...getQuickFavorites(), favorite];
  safeSetLocalStorage(QUICK_FAVORITES_STORAGE_KEY, JSON.stringify(next));
  notifyListeners();
  return favorite;
}

/**
 * Removes a Quick Favorite by ID from localStorage and notifies subscribers.
 */
export function removeQuickFavorite(id: string): void {
  const current = getQuickFavorites();
  const next = current.filter((item) => item.id !== id);
  if (next.length === current.length) return;
  if (next.length === 0) {
    safeRemoveLocalStorage(QUICK_FAVORITES_STORAGE_KEY);
  } else {
    safeSetLocalStorage(QUICK_FAVORITES_STORAGE_KEY, JSON.stringify(next));
  }
  notifyListeners();
}

/**
 * Clears all Quick Favorites from localStorage.
 */
export function resetQuickFavorites(): void {
  safeRemoveLocalStorage(QUICK_FAVORITES_STORAGE_KEY);
  notifyListeners();
}

function getSnapshot(): QuickFavorite[] {
  const raw = safeGetLocalStorage(QUICK_FAVORITES_STORAGE_KEY);
  if (raw === cachedRaw) {
    return cachedSnapshot;
  }
  cachedRaw = raw;
  cachedSnapshot = parseFavorites(raw);
  return cachedSnapshot;
}

function getServerSnapshot(): QuickFavorite[] {
  return EMPTY_FAVORITES;
}

export interface QuickFavoritesState {
  favorites: QuickFavorite[];
  addFavorite: (input: QuickFavoriteInput) => QuickFavorite;
  removeFavorite: (id: string) => void;
  resetFavorites: () => void;
}

/**
 * Reactive hook for Quick Favorites backed by `useSyncExternalStore`.
 */
export function useQuickFavorites(): QuickFavoritesState {
  const favorites = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot
  );

  return {
    favorites,
    addFavorite: addQuickFavorite,
    removeFavorite: removeQuickFavorite,
    resetFavorites: resetQuickFavorites,
  };
}
