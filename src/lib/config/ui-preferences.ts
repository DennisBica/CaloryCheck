import * as React from 'react';

export const UI_PREFS_STORAGE_KEY = 'calorycheck_ui_prefs';

export interface UiPreferences {
  showMicronutrients: boolean;
  showHabitsHeatmap: boolean;
  showAiActions: boolean;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  showMicronutrients: true,
  showHabitsHeatmap: true,
  showAiActions: true,
};

type Listener = () => void;
const listeners = new Set<Listener>();
let storageListenerAttached = false;
let cachedSnapshot: UiPreferences = DEFAULT_UI_PREFERENCES;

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
  for (const listener of listeners) {
    listener();
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key === null || event.key === UI_PREFS_STORAGE_KEY) {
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

function parseUiPreferences(raw: string | null): UiPreferences {
  if (!raw) return DEFAULT_UI_PREFERENCES;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof UiPreferences, unknown>> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_UI_PREFERENCES;
    return {
      showMicronutrients:
        typeof parsed.showMicronutrients === 'boolean'
          ? parsed.showMicronutrients
          : DEFAULT_UI_PREFERENCES.showMicronutrients,
      showHabitsHeatmap:
        typeof parsed.showHabitsHeatmap === 'boolean'
          ? parsed.showHabitsHeatmap
          : DEFAULT_UI_PREFERENCES.showHabitsHeatmap,
      showAiActions:
        typeof parsed.showAiActions === 'boolean'
          ? parsed.showAiActions
          : DEFAULT_UI_PREFERENCES.showAiActions,
    };
  } catch {
    return DEFAULT_UI_PREFERENCES;
  }
}

/**
 * Reads the current UI visibility preferences from localStorage.
 */
export function getUiPreferences(): UiPreferences {
  return parseUiPreferences(safeGetLocalStorage(UI_PREFS_STORAGE_KEY));
}

/**
 * Updates one or more UI visibility preferences in localStorage and notifies subscribers.
 */
export function setUiPreferences(partial: Partial<UiPreferences>): void {
  const current = getUiPreferences();
  const next: UiPreferences = {
    showMicronutrients:
      typeof partial.showMicronutrients === 'boolean'
        ? partial.showMicronutrients
        : current.showMicronutrients,
    showHabitsHeatmap:
      typeof partial.showHabitsHeatmap === 'boolean'
        ? partial.showHabitsHeatmap
        : current.showHabitsHeatmap,
    showAiActions:
      typeof partial.showAiActions === 'boolean'
        ? partial.showAiActions
        : current.showAiActions,
  };
  safeSetLocalStorage(UI_PREFS_STORAGE_KEY, JSON.stringify(next));
  notifyListeners();
}

/**
 * Updates a single UI visibility preference flag.
 */
export function setUiPreference<K extends keyof UiPreferences>(
  key: K,
  value: UiPreferences[K]
): void {
  setUiPreferences({ [key]: value });
}

/**
 * Resets all UI visibility preferences back to defaults (all visible).
 */
export function resetUiPreferences(): void {
  safeRemoveLocalStorage(UI_PREFS_STORAGE_KEY);
  notifyListeners();
}

function getSnapshot(): UiPreferences {
  const next = getUiPreferences();
  if (
    cachedSnapshot.showMicronutrients === next.showMicronutrients &&
    cachedSnapshot.showHabitsHeatmap === next.showHabitsHeatmap &&
    cachedSnapshot.showAiActions === next.showAiActions
  ) {
    return cachedSnapshot;
  }
  cachedSnapshot = next;
  return cachedSnapshot;
}

function getServerSnapshot(): UiPreferences {
  return DEFAULT_UI_PREFERENCES;
}

export interface UiPreferencesState extends UiPreferences {
  setPreference: <K extends keyof UiPreferences>(
    key: K,
    value: UiPreferences[K]
  ) => void;
  setPreferences: (partial: Partial<UiPreferences>) => void;
  resetPreferences: () => void;
}

/**
 * Reactive hook for UI visibility preferences backed by `useSyncExternalStore`.
 */
export function useUiPreferences(): UiPreferencesState {
  const snapshot = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot
  );

  return {
    showMicronutrients: snapshot.showMicronutrients,
    showHabitsHeatmap: snapshot.showHabitsHeatmap,
    showAiActions: snapshot.showAiActions,
    setPreference: setUiPreference,
    setPreferences: setUiPreferences,
    resetPreferences: resetUiPreferences,
  };
}
