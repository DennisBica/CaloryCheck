"use client";

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  EASE_EXPRESSIVE,
  SPRING_SHEET,
  isTestEnvironment,
  runViewTransition,
  triggerHaptic,
} from '@/lib/motion';
import {
  Search,
  X,
  ArrowLeft,
  Globe,
  Loader2,
} from 'lucide-react';
import { db, generateId } from '@/lib/db/opencalory-db';
import {
  formatPortionUnit,
  getServingOptionsForFood,
  scaleFoodByOption,
} from '@/lib/nutrition/scaling';
import { resolveNewMealSlot } from '@/lib/nutrition/meal-category';
import { MealCategorySelect } from '@/components/log/diary-entries-view';
import { useLoggerStore } from '@/stores/logger-store';
import {
  isOnlineFoodSearchAllowed,
  useLocalOnlyConfig,
} from '@/lib/config/local-only';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { filterStaples } from '@/lib/foods/staples-search';
import {
  initClientCatalog,
  getCatalogSyncState,
  subscribeCatalogSync,
  searchClientCatalog,
  resolveClientLegacyIds,
  type CatalogSyncState,
} from '@/lib/foods/client-catalog';
import { deduplicateSearchResults } from '@/lib/foods/dedup';
import {
  computeRecentEntries,
  computeFrequentEntries,
  computePinnedEntries,
  togglePinEntry,
  searchCustomRecipes,
  recipeToFoodItem,
  type SearchableEntry,
} from '@/lib/foods/search-history';
import { FoodRowSkeleton } from '@/components/ui/skeleton';
import { FoodSearchRow } from './food-search/food-search-row';
import { FoodPortionPanel } from './food-search/food-portion-panel';
import { FoodStagedTray } from './food-search/food-staged-tray';
import { resolveDefaultFoodSelection } from './food-search/food-search-utils';
import type {
  CustomRecipe,
  FoodItem,
  FoodLogEntry,
  FoodServingOption,
  PinnedFood,
} from '@/types/nutrition';

const onlineQueryCache = new Map<string, FoodItem[]>();
const EMPTY_LEGACY_FOODS_MAP = new Map<string, FoodItem>();
const EMPTY_LEGACY_ALIAS_MAP = new Map<string, string>();

/**
 * Clears in-memory online food query caches (intended for tests/reset).
 */
export function clearOnlineSearchCache(): void {
  onlineQueryCache.clear();
}

export interface FoodSearchDrawerProps {
  open: boolean;
  date?: string;
  mealSlot?: string;
  onClose: () => void;
  searchDebounceMs?: number;
}

interface FoodSearchContentProps {
  date?: string;
  mealSlot?: string;
  onClose: () => void;
  searchDebounceMs?: number;
}

type HistoryTab = 'recents' | 'frequent' | 'pinned';

const MAX_HISTORY_LOGS = 500;

function runDrawerTransition(
  updateCb: () => void,
  direction: 'forward' | 'backward'
): void {
  if (
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('keyboard-open')
  ) {
    updateCb();
    return;
  }
  runViewTransition(updateCb, { direction });
}

function FoodSearchContent({
  date,
  mealSlot,
  onClose,
  searchDebounceMs,
}: FoodSearchContentProps) {
  const storeDate = useLoggerStore((s) => s.activeDate);
  const storeMealSlot = useLoggerStore((s) => s.activeMealSlot);
  const searchInitialQuery = useLoggerStore((s) => s.searchInitialQuery);
  const setSearchInitialQuery = useLoggerStore((s) => s.setSearchInitialQuery);
  const showUndoToast = useLoggerStore((s) => s.showUndoToast);
  const { isLocalOnly, allowOnlineFoodSearch } = useLocalOnlyConfig();
  const onlineSearchEnabled = !isLocalOnly || allowOnlineFoodSearch;

  const effectiveDate = date ?? storeDate;
  const [selectedMealSlot, setSelectedMealSlot] = useState<string>(
    () => mealSlot ?? storeMealSlot ?? 'log'
  );

  const [query, setQuery] = useState(() => searchInitialQuery || '');
  const [activeTab, setActiveTab] = useState<HistoryTab>('recents');
  const [catalogSyncState, setCatalogSyncState] = useState<CatalogSyncState>(() =>
    getCatalogSyncState()
  );
  const [cachedFoods, setCachedFoods] = useState<FoodItem[]>([]);
  const [customRecipes, setCustomRecipes] = useState<CustomRecipe[]>([]);
  const [pinnedFoods, setPinnedFoods] = useState<PinnedFood[]>([]);
  const [historyLogs, setHistoryLogs] = useState<FoodLogEntry[]>([]);
  const [catalogResults, setCatalogResults] = useState<FoodItem[]>([]);
  const [catalogSettledQuery, setCatalogSettledQuery] = useState<string>('');
  const [resolvedLegacyFoodsState, setResolvedLegacyFoodsState] = useState<
    Map<string, FoodItem>
  >(() => new Map());
  const [legacyAliasMapState, setLegacyAliasMapState] = useState<Map<string, string>>(
    () => new Map()
  );
  const [onlineResults, setOnlineResults] = useState<FoodItem[]>(() => {
    if (!isOnlineFoodSearchAllowed()) return [];
    const initKey = (searchInitialQuery || '').trim().toLowerCase();
    return initKey ? (onlineQueryCache.get(initKey) ?? []) : [];
  });
  const [isOnlineLoading, setIsOnlineLoading] = useState<boolean>(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(sheetRef, true);

  // Portion selection state
  const [selectedFood, setSelectedFood] = useState<FoodItem | null>(null);
  const [selectedRecipe, setSelectedRecipe] = useState<CustomRecipe | null>(null);
  const [selectedOptionId, setSelectedOptionId] = useState<string>('');
  const [amount, setAmount] = useState<string>('100');
  const [unit, setUnit] = useState<string>('g');
  const [isLogging, setIsLogging] = useState(false);

  // Multi-Add staging tray state
  const [stagedEntries, setStagedEntries] = useState<FoodLogEntry[]>([]);

  const isMountedRef = useRef(true);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const onlineAbortRef = useRef<AbortController | null>(null);
  const resultsContainerRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef<number>(0);
  const lastNormalizedQueryRef = useRef<string>(
    (searchInitialQuery || '').trim().toLowerCase()
  );

  // Initialize OPFS SQLite catalog and load bounded Dexie history/cache on mount
  useEffect(() => {
    isMountedRef.current = true;
    initClientCatalog();
    const unsubscribe = subscribeCatalogSync((nextState) => {
      if (isMountedRef.current) {
        setCatalogSyncState(nextState);
      }
    });

    async function initLocalData() {
      try {
        const [cached, recipes, pins, logs] = await Promise.all([
          db.foodsCache.toArray(),
          db.customRecipes.toArray(),
          db.pinnedFoods.toArray(),
          db.foodLogs.orderBy('createdAt').reverse().limit(MAX_HISTORY_LOGS).toArray(),
        ]);
        if (isMountedRef.current) {
          setCachedFoods(cached);
          setCustomRecipes(recipes);
          setPinnedFoods(pins);
          setHistoryLogs(logs);
        }
      } catch (err) {
        console.error('Failed to load local cache/history:', err);
      }
    }
    void initLocalData();
    return () => {
      isMountedRef.current = false;
      unsubscribe();
      catalogAbortRef.current?.abort();
      onlineAbortRef.current?.abort();
    };
  }, []);

  // Review Focus #5: Lazily resolve legacy foodIds (staple:*, usda:*, ph:*) in foodLogs & pinnedFoods
  const legacyCandidateIds = React.useMemo(() => {
    const candidateIds = new Set<string>();
    for (const log of historyLogs) {
      const id = (log.foodId || '').trim();
      if (id && log.source !== 'recipe' && !id.startsWith('recipe:')) {
        candidateIds.add(id);
      }
    }
    for (const pin of pinnedFoods) {
      if (pin.kind === 'food' && pin.refId) {
        candidateIds.add(pin.refId.trim());
      }
    }
    return Array.from(candidateIds);
  }, [historyLogs, pinnedFoods]);

  const legacyAliasMap =
    legacyCandidateIds.length === 0 ? EMPTY_LEGACY_ALIAS_MAP : legacyAliasMapState;
  const resolvedLegacyFoods =
    legacyCandidateIds.length === 0 ? EMPTY_LEGACY_FOODS_MAP : resolvedLegacyFoodsState;

  useEffect(() => {
    if (legacyCandidateIds.length === 0) {
      return;
    }

    let cancelled = false;
    void resolveClientLegacyIds(legacyCandidateIds)
      .then((resolved) => {
        if (cancelled || !isMountedRef.current) return;
        const nextAliasMap = new Map<string, string>();
        const nextResolvedFoods = new Map<string, FoodItem>();
        for (const [legacyId, canonicalFood] of resolved.entries()) {
          if (canonicalFood?.id) {
            nextAliasMap.set(legacyId, canonicalFood.id);
            nextResolvedFoods.set(canonicalFood.id, canonicalFood);
          }
        }
        setLegacyAliasMapState(nextAliasMap);
        setResolvedLegacyFoodsState(nextResolvedFoods);
      })
      .catch(() => {
        // Non-fatal: fallback to Dexie foodsCache or synthesized log entries
      });

    return () => {
      cancelled = true;
    };
  }, [legacyCandidateIds, catalogSyncState.status]);

  const runOnlineSearch = React.useCallback(async (trimmedQuery: string, normKey: string) => {
    if (!trimmedQuery || !normKey) return;
    if (!isOnlineFoodSearchAllowed()) return;
    if (onlineAbortRef.current) {
      onlineAbortRef.current.abort();
    }
    const abortController = new AbortController();
    onlineAbortRef.current = abortController;

    setIsOnlineLoading(true);
    setOnlineError(null);

    try {
      const params = new URLSearchParams({
        q: trimmedQuery,
        online: '1',
        limit: '35',
      });
      const res = await fetch(`/api/foods/search?${params.toString()}`, {
        signal: abortController.signal,
      });
      if (abortController.signal.aborted || !isMountedRef.current) return;

      if (!res.ok) {
        setOnlineError('Online search unavailable. Showing local & cached matches.');
        setIsOnlineLoading(false);
        return;
      }

      const data = (await res.json()) as {
        items?: FoodItem[];
        partialError?: string;
      };
      if (abortController.signal.aborted || !isMountedRef.current) return;

      const items = Array.isArray(data?.items) ? data.items : [];
      onlineQueryCache.set(normKey, items);
      setOnlineResults(items);
      if (data?.partialError) {
        setOnlineError(data.partialError);
      }
      setIsOnlineLoading(false);
    } catch {
      if (abortController.signal.aborted || !isMountedRef.current) return;
      setOnlineError('Online search unavailable. Showing local & cached matches.');
      setIsOnlineLoading(false);
    }
  }, []);

  const handleQueryChange = (val: string) => {
    setQuery(val);
    setHighlightedIndex(-1);
    if (!val && searchInitialQuery) {
      setSearchInitialQuery('');
    }
    if (onlineAbortRef.current) {
      onlineAbortRef.current.abort();
    }
    const normKey = val.trim().toLowerCase();
    if (normKey !== lastNormalizedQueryRef.current) {
      lastNormalizedQueryRef.current = normKey;
      savedScrollTopRef.current = 0;
      if (resultsContainerRef.current) {
        resultsContainerRef.current.scrollTop = 0;
      }
    }
    if (!normKey) {
      setCatalogResults([]);
      setCatalogSettledQuery('');
      setOnlineResults([]);
      setIsOnlineLoading(false);
      setOnlineError(null);
      return;
    }
    const cachedHit = onlineSearchEnabled ? onlineQueryCache.get(normKey) : undefined;
    if (cachedHit) {
      setOnlineResults(cachedHit);
      setIsOnlineLoading(false);
      setOnlineError(null);
      return;
    }
    setOnlineResults([]);
    setIsOnlineLoading(false);
    setOnlineError(null);
  };

  const effectiveDebounceMs =
    searchDebounceMs !== undefined
      ? searchDebounceMs
      : isTestEnvironment()
        ? 0
        : 70;

  // Debounced, transition-wrapped local OPFS SQLite FTS5 catalog search
  useEffect(() => {
    const trimmed = query.trim();
    const normKey = trimmed.toLowerCase();
    if (!trimmed) {
      return;
    }

    if (catalogAbortRef.current) {
      catalogAbortRef.current.abort();
    }
    const abortController = new AbortController();
    catalogAbortRef.current = abortController;

    const executeSearch = () => {
      if (abortController.signal.aborted) return;
      void searchClientCatalog(trimmed, {
        limit: 35,
        signal: abortController.signal,
      })
        .then((res) => {
          if (abortController.signal.aborted || !isMountedRef.current) return;
          React.startTransition(() => {
            setCatalogResults(Array.isArray(res?.items) ? res.items : []);
            setCatalogSettledQuery(normKey);
          });
        })
        .catch(() => {
          if (abortController.signal.aborted || !isMountedRef.current) return;
          React.startTransition(() => {
            setCatalogResults([]);
            setCatalogSettledQuery(normKey);
          });
        });
    };

    if (effectiveDebounceMs <= 0) {
      executeSearch();
      return () => {
        abortController.abort();
      };
    }

    const timerId = window.setTimeout(executeSearch, effectiveDebounceMs);
    return () => {
      window.clearTimeout(timerId);
      abortController.abort();
    };
  }, [query, catalogSyncState.status, effectiveDebounceMs]);

  // Deduplicated local results for the active query (custom foods -> catalog -> foodsCache)
  const localMergedFoods = React.useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const matchingCached = filterStaples(cachedFoods, trimmed, 30);
    const customCached = matchingCached.filter(
      (f) => f.source === 'custom_food' || f.source === 'custom_barcode'
    );
    const otherCached = matchingCached.filter(
      (f) => f.source !== 'custom_food' && f.source !== 'custom_barcode'
    );

    return deduplicateSearchResults(
      [...customCached, ...catalogResults, ...otherCached],
      legacyAliasMap
    );
  }, [query, cachedFoods, catalogResults, legacyAliasMap]);

  // Smart live fallback: auto-fire /api/foods/search?online=1 ONLY when local results < 5 and online
  useEffect(() => {
    const trimmed = query.trim();
    const normKey = trimmed.toLowerCase();
    if (!trimmed) return;
    if (!onlineSearchEnabled) return;
    if (catalogSettledQuery !== normKey) return;
    if (onlineQueryCache.has(normKey)) return;
    if (localMergedFoods.length >= 5) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void runOnlineSearch(trimmed, normKey);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    query,
    catalogSettledQuery,
    localMergedFoods.length,
    onlineSearchEnabled,
    runOnlineSearch,
  ]);

  // History lookup map decoupled from live catalogResults/onlineResults so typing never recomputes 60-day history
  const historyFoodsById = React.useMemo(() => {
    const map = new Map<string, FoodItem>();
    for (const item of cachedFoods) {
      map.set(item.id, item);
    }
    for (const [id, item] of resolvedLegacyFoods.entries()) {
      map.set(id, item);
    }
    return map;
  }, [cachedFoods, resolvedLegacyFoods]);

  const recipesById = React.useMemo(
    () => new Map<string, CustomRecipe>(customRecipes.map((r) => [r.id, r])),
    [customRecipes]
  );

  const pinnedIdSet = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of pinnedFoods) {
      set.add(p.id);
      if (p.kind === 'food') {
        const canonical = legacyAliasMap.get(p.refId);
        if (canonical) {
          set.add(`food:${canonical}`);
        }
      }
    }
    return set;
  }, [pinnedFoods, legacyAliasMap]);

  const recentEntries = React.useMemo(
    () => computeRecentEntries(historyLogs, historyFoodsById, recipesById, 25, legacyAliasMap),
    [historyLogs, historyFoodsById, recipesById, legacyAliasMap]
  );

  const frequentEntries = React.useMemo(
    () => computeFrequentEntries(historyLogs, historyFoodsById, recipesById, 60, 25, legacyAliasMap),
    [historyLogs, historyFoodsById, recipesById, legacyAliasMap]
  );

  const pinnedEntries = React.useMemo(
    () => computePinnedEntries(pinnedFoods, historyFoodsById, recipesById, historyLogs, legacyAliasMap),
    [pinnedFoods, historyFoodsById, recipesById, historyLogs, legacyAliasMap]
  );

  const lastPortionMap = React.useMemo(() => {
    const map = new Map<string, { lastAmount: number; lastUnit: string }>();
    for (const entry of recentEntries) {
      const key =
        entry.kind === 'food' ? `food:${entry.food.id}` : `recipe:${entry.recipe.id}`;
      if (entry.lastAmount !== undefined && entry.lastUnit !== undefined) {
        map.set(key, { lastAmount: entry.lastAmount, lastUnit: entry.lastUnit });
      }
    }
    return map;
  }, [recentEntries]);

  const displayedEntries = React.useMemo((): SearchableEntry[] => {
    const trimmed = query.trim();
    if (!trimmed) {
      if (activeTab === 'frequent') {
        return frequentEntries;
      }
      if (activeTab === 'pinned') {
        return pinnedEntries;
      }
      // Recents tab: show recent entries first, followed by unlogged cached local foods
      const seenFoodIds = new Set<string>();
      for (const r of recentEntries) {
        if (r.kind === 'food') {
          seenFoodIds.add(r.food.id);
        }
      }
      const fallbackLocal = deduplicateSearchResults(cachedFoods, legacyAliasMap)
        .filter((f) => !seenFoodIds.has(f.id) && !seenFoodIds.has(legacyAliasMap.get(f.id) ?? f.id))
        .slice(0, 40)
        .map((food) => ({
          kind: 'food' as const,
          food,
        }));
      return [...recentEntries, ...fallbackLocal].slice(0, 40);
    }

    const matchingRecipes = searchCustomRecipes(customRecipes, trimmed, 12);
    const activeOnlineResults = onlineSearchEnabled ? onlineResults : [];
    const combinedFoods = deduplicateSearchResults(
      [...localMergedFoods, ...activeOnlineResults],
      legacyAliasMap
    ).slice(0, 48);

    const entries: SearchableEntry[] = [];
    for (const recipe of matchingRecipes) {
      const last = lastPortionMap.get(`recipe:${recipe.id}`);
      entries.push({
        kind: 'recipe',
        recipe,
        ...(last ?? {}),
      });
    }
    for (const food of combinedFoods) {
      const last = lastPortionMap.get(`food:${food.id}`);
      entries.push({
        kind: 'food',
        food,
        ...(last ?? {}),
      });
    }

    return entries;
  }, [
    query,
    activeTab,
    frequentEntries,
    pinnedEntries,
    recentEntries,
    cachedFoods,
    customRecipes,
    localMergedFoods,
    onlineResults,
    onlineSearchEnabled,
    legacyAliasMap,
    lastPortionMap,
  ]);

  const servingOptions = React.useMemo(
    () => (selectedFood ? getServingOptionsForFood(selectedFood) : []),
    [selectedFood]
  );

  const activeServingOption = React.useMemo(
    () =>
      servingOptions.find((o) => o.id === selectedOptionId) ?? servingOptions[0],
    [servingOptions, selectedOptionId]
  );

  const handleSelectServingOption = useCallback((opt: FoodServingOption) => {
    setSelectedOptionId(opt.id);
    const nextAmount =
      opt.defaultAmount ?? (opt.unit === 'g' || opt.unit === 'ml' ? 100 : 1);
    setAmount(String(nextAmount));
    setUnit(formatPortionUnit(nextAmount, opt.unit));
  }, []);

  const handleSelectEntry = useCallback((entry: SearchableEntry) => {
    const targetFood =
      entry.kind === 'recipe' ? recipeToFoodItem(entry.recipe) : entry.food;
    const { option: preferred, amount: initialAmount, unit: initialUnit } =
      resolveDefaultFoodSelection(targetFood, entry.lastAmount, entry.lastUnit);

    if (resultsContainerRef.current) {
      savedScrollTopRef.current = resultsContainerRef.current.scrollTop;
    }
    triggerHaptic(8);
    runDrawerTransition(() => {
      setSelectedRecipe(entry.kind === 'recipe' ? entry.recipe : null);
      setSelectedFood(targetFood);
      setSelectedOptionId(preferred?.id ?? '');
      setAmount(String(initialAmount));
      setUnit(initialUnit);
    }, 'forward');
  }, []);

  const handleBackToResults = useCallback(() => {
    triggerHaptic(6);
    runDrawerTransition(() => {
      setSelectedFood(null);
      setSelectedRecipe(null);
    }, 'backward');
  }, []);

  useLayoutEffect(() => {
    if (!selectedFood && resultsContainerRef.current) {
      resultsContainerRef.current.scrollTop = savedScrollTopRef.current;
    }
  }, [selectedFood]);

  const handleAmountChange = (val: string) => {
    setAmount(val);
    if (
      activeServingOption &&
      activeServingOption.unit !== 'g' &&
      activeServingOption.unit !== 'ml'
    ) {
      const parsed = parseFloat(val);
      if (Number.isFinite(parsed) && parsed > 0) {
        setUnit(formatPortionUnit(parsed, activeServingOption.unit));
      }
    }
  };

  const parsedAmount = Math.max(0, parseFloat(amount) || 0);

  const scaledNutrition = React.useMemo(() => {
    if (!selectedFood) return null;
    return scaleFoodByOption(selectedFood, parsedAmount, activeServingOption);
  }, [selectedFood, parsedAmount, activeServingOption]);

  const buildCurrentLogEntry = (): FoodLogEntry | null => {
    if (!selectedFood || parsedAmount <= 0) return null;
    const scaled = scaleFoodByOption(
      selectedFood,
      parsedAmount,
      activeServingOption
    );
    const normalizedUnit = formatPortionUnit(
      parsedAmount,
      unit.trim() || activeServingOption?.unit || 'g'
    );

    return {
      id: generateId(),
      date: effectiveDate,
      mealSlot: resolveNewMealSlot(selectedMealSlot),
      foodId: selectedRecipe ? `recipe:${selectedRecipe.id}` : selectedFood.id,
      name: selectedRecipe ? selectedRecipe.name : selectedFood.name,
      source: selectedRecipe ? 'recipe' : selectedFood.source,
      amount: parsedAmount,
      unit: normalizedUnit,
      nutritionSnapshot: {
        calories: scaled.macros.calories,
        protein: scaled.macros.protein,
        carbs: scaled.macros.carbs,
        fat: scaled.macros.fat,
        fiber: scaled.macros.fiber,
        micros: scaled.micros,
      },
      createdAt: Date.now(),
    };
  };

  const handleLogFood = async () => {
    if (!selectedFood || isLogging) return;
    const entry = buildCurrentLogEntry();
    if (!entry) return;
    setIsLogging(true);

    try {
      await Promise.all([
        db.foodLogs.add(entry),
        !selectedRecipe ? db.foodsCache.put(selectedFood) : Promise.resolve(),
      ]);

      showUndoToast({
        message: `Logged ${entry.name}`,
        onUndo: async () => {
          await db.foodLogs.delete(entry.id);
        },
      });

      triggerHaptic(10);
      if (searchInitialQuery) {
        setSearchInitialQuery('');
      }
      onClose();
    } catch (err) {
      console.error('Failed to log food:', err);
    } finally {
      setIsLogging(false);
    }
  };

  const handleStageAndAddAnother = async () => {
    if (!selectedFood || parsedAmount <= 0) return;
    const entry = buildCurrentLogEntry();
    if (!entry) return;

    if (!selectedRecipe) {
      void db.foodsCache.put(selectedFood);
    }

    setStagedEntries((prev) => [...prev, entry]);
    triggerHaptic(8);
    runDrawerTransition(() => {
      setSelectedFood(null);
      setSelectedRecipe(null);
    }, 'backward');
  };

  const handleQuickLogEntry = useCallback(
    async (e: React.MouseEvent, entry: SearchableEntry) => {
      e.stopPropagation();
      try {
        const targetFood =
          entry.kind === 'recipe' ? recipeToFoodItem(entry.recipe) : entry.food;
        const { option, amount: quickAmount, unit: quickUnit } =
          resolveDefaultFoodSelection(targetFood, entry.lastAmount, entry.lastUnit);
        const scaled = scaleFoodByOption(targetFood, quickAmount, option);

        const logEntry: FoodLogEntry = {
          id: generateId(),
          date: effectiveDate,
          mealSlot: resolveNewMealSlot(selectedMealSlot),
          foodId:
            entry.kind === 'recipe' ? `recipe:${entry.recipe.id}` : entry.food.id,
          name: entry.kind === 'recipe' ? entry.recipe.name : entry.food.name,
          source: entry.kind === 'recipe' ? 'recipe' : entry.food.source,
          amount: quickAmount,
          unit: quickUnit,
          nutritionSnapshot: {
            calories: scaled.macros.calories,
            protein: scaled.macros.protein,
            carbs: scaled.macros.carbs,
            fat: scaled.macros.fat,
            fiber: scaled.macros.fiber,
            micros: scaled.micros,
          },
          createdAt: Date.now(),
        };

        await Promise.all([
          db.foodLogs.add(logEntry),
          entry.kind === 'food'
            ? db.foodsCache.put(entry.food)
            : Promise.resolve(),
        ]);

        if (isMountedRef.current) {
          setHistoryLogs((prev) => [logEntry, ...prev].slice(0, MAX_HISTORY_LOGS));
          if (entry.kind === 'food') {
            setCachedFoods((prev) => {
              const existingIdx = prev.findIndex((f) => f.id === entry.food.id);
              if (existingIdx === -1) return [entry.food, ...prev];
              const next = [...prev];
              next[existingIdx] = entry.food;
              return next;
            });
          }
        }

        showUndoToast({
          message: `Logged ${logEntry.name} (${quickAmount} ${quickUnit})`,
          onUndo: async () => {
            await db.foodLogs.delete(logEntry.id);
            if (isMountedRef.current) {
              setHistoryLogs((prev) =>
                prev.filter((item) => item.id !== logEntry.id)
              );
            }
          },
        });

        triggerHaptic(10);
      } catch (err) {
        console.error('Failed to quick log food:', err);
      }
    },
    [effectiveDate, selectedMealSlot, showUndoToast]
  );

  const handleTogglePin = useCallback(
    async (e: React.MouseEvent, entry: SearchableEntry) => {
      e.stopPropagation();
      const refId = entry.kind === 'recipe' ? entry.recipe.id : entry.food.id;
      const pinKey = `${entry.kind}:${refId}`;
      const wasPinned = pinnedIdSet.has(pinKey);

      if (wasPinned && entry.kind === 'food') {
        const aliasPinIds = pinnedFoods
          .filter(
            (p) =>
              p.kind === 'food' &&
              (p.refId === refId || legacyAliasMap.get(p.refId) === refId)
          )
          .map((p) => p.id);
        if (aliasPinIds.length > 0) {
          await db.pinnedFoods.bulkDelete(aliasPinIds);
        } else {
          await togglePinEntry(entry.kind, refId);
        }
      } else {
        await togglePinEntry(entry.kind, refId);
      }

      triggerHaptic(6);
      const pins = await db.pinnedFoods.toArray();
      setPinnedFoods(pins);
    },
    [pinnedIdSet, pinnedFoods, legacyAliasMap]
  );

  const handleRemoveStagedItem = useCallback((id: string) => {
    setStagedEntries((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleClearStaged = useCallback(() => {
    setStagedEntries([]);
  }, []);

  const handleSelectPreset = useCallback((nextAmount: string, nextUnit: string) => {
    setAmount(nextAmount);
    setUnit(nextUnit);
  }, []);

  const handleLogAllStaged = async () => {
    if (stagedEntries.length === 0 || isLogging) return;
    setIsLogging(true);
    try {
      const now = Date.now();
      const entriesToCommit = stagedEntries.map((item, idx) => ({
        ...item,
        createdAt: now + idx,
      }));
      const stagedIds = entriesToCommit.map((item) => item.id);

      await db.foodLogs.bulkAdd(entriesToCommit);

      showUndoToast({
        message: `Logged ${entriesToCommit.length} ${
          entriesToCommit.length === 1 ? 'item' : 'items'
        }`,
        onUndo: async () => {
          await db.foodLogs.bulkDelete(stagedIds);
        },
      });

      triggerHaptic(12);
      setStagedEntries([]);
      if (searchInitialQuery) {
        setSearchInitialQuery('');
      }
      onClose();
    } catch (err) {
      console.error('Failed to commit staged items:', err);
    } finally {
      setIsLogging(false);
    }
  };

  const totalStagedCalories = React.useMemo(
    () =>
      Math.round(
        stagedEntries.reduce(
          (sum, item) => sum + (Number(item.nutritionSnapshot.calories) || 0),
          0
        )
      ),
    [stagedEntries]
  );

  const effectiveHighlightedIndex =
    displayedEntries.length === 0
      ? -1
      : highlightedIndex >= displayedEntries.length
        ? displayedEntries.length - 1
        : highlightedIndex;

  useEffect(() => {
    if (effectiveHighlightedIndex < 0 || !resultsContainerRef.current) return;
    const highlightedEl = resultsContainerRef.current.querySelector<HTMLElement>(
      '[data-highlighted="true"]'
    );
    highlightedEl?.scrollIntoView?.({ block: 'nearest' });
  }, [effectiveHighlightedIndex]);

  const keydownStateRef = useRef({
    selectedFood,
    displayedEntries,
    highlightedIndex: effectiveHighlightedIndex,
    parsedAmount,
    isLogging,
    handleBackToResults,
    onClose,
    handleSelectEntry,
    handleLogFood,
  });

  useLayoutEffect(() => {
    keydownStateRef.current = {
      selectedFood,
      displayedEntries,
      highlightedIndex: effectiveHighlightedIndex,
      parsedAmount,
      isLogging,
      handleBackToResults,
      onClose,
      handleSelectEntry,
      handleLogFood,
    };
  });

  // Single-mount global keydown listener backed by ref so typing never tears down/re-attaches listeners
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const state = keydownStateRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (state.selectedFood) {
          state.handleBackToResults();
        } else {
          state.onClose();
        }
        return;
      }

      if (!state.selectedFood && state.displayedEntries.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          const len = state.displayedEntries.length;
          setHighlightedIndex((prev) => {
            const current = prev >= len ? len - 1 : prev;
            return current < len - 1 ? current + 1 : 0;
          });
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          const len = state.displayedEntries.length;
          setHighlightedIndex((prev) => {
            const current = prev >= len ? len - 1 : prev;
            return current > 0 ? current - 1 : len - 1;
          });
          return;
        }
        if (
          e.key === 'Enter' &&
          state.highlightedIndex >= 0 &&
          state.displayedEntries[state.highlightedIndex]
        ) {
          e.preventDefault();
          state.handleSelectEntry(state.displayedEntries[state.highlightedIndex]);
          return;
        }
      }

      if (
        state.selectedFood &&
        e.key === 'Enter' &&
        (e.target as HTMLElement | null)?.tagName !== 'BUTTON' &&
        state.parsedAmount > 0 &&
        !state.isLogging
      ) {
        e.preventDefault();
        void state.handleLogFood();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const isCatalogPending = Boolean(trimmedQuery) && catalogSettledQuery !== normalizedQuery;

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Food Search"
      data-testid="food-search-drawer"
      initial={isTestEnvironment() ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={isTestEnvironment() ? undefined : { opacity: 0 }}
      transition={{ duration: 0.24, ease: EASE_EXPRESSIVE }}
      className="modal-viewport-overlay z-50 flex flex-col justify-end sm:items-center sm:justify-center sm:p-6 bg-black/72"
      onClick={onClose}
    >
      <motion.div
        ref={sheetRef}
        initial={isTestEnvironment() ? false : { opacity: 0, y: 48, scale: 0.94 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={isTestEnvironment() ? undefined : { opacity: 0, y: 36, scale: 0.95 }}
        transition={SPRING_SHEET}
        className="modal-viewport-sheet w-full max-w-lg lg:max-w-2xl mx-auto surface-elevated-sheet rounded-t-3xl sm:rounded-3xl px-4 sm:px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="w-9 h-1 rounded-full bg-border mx-auto mb-3 shrink-0 sm:hidden"
          aria-hidden="true"
        />
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between pb-3 border-b border-border">
          <div className="flex items-center gap-2.5">
            {selectedFood ? (
              <button
                type="button"
                onClick={handleBackToResults}
                aria-label="Back to search results"
                className="touch-target tactile-press p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-sub mr-0.5"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              </button>
            ) : (
              <div className="w-8 h-8 rounded-xl bg-[var(--macro-carbs)]/15 flex items-center justify-center text-[var(--macro-carbs)]">
                <Search className="w-4 h-4" aria-hidden="true" />
              </div>
            )}
            <div>
              <h2
                style={{ viewTransitionName: 'selected-food-header' }}
                className="text-sm font-semibold text-foreground line-clamp-1"
              >
                {selectedFood ? selectedFood.name : 'Search Foods'}
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Logging for {effectiveDate}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <MealCategorySelect
              value={selectedMealSlot}
              onChange={setSelectedMealSlot}
              auto
              compact
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close food search"
              className="touch-target tactile-press p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-sub"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Portion Selector View */}
        {selectedFood ? (
          <FoodPortionPanel
            selectedFood={selectedFood}
            servingOptions={servingOptions}
            activeServingOption={activeServingOption}
            amount={amount}
            unit={unit}
            parsedAmount={parsedAmount}
            scaledNutrition={scaledNutrition}
            isLogging={isLogging}
            onSelectServingOption={handleSelectServingOption}
            onAmountChange={handleAmountChange}
            onUnitChange={setUnit}
            onSelectPreset={handleSelectPreset}
            onStageAndAddAnother={handleStageAndAddAnother}
            onLogFood={handleLogFood}
          />
        ) : (
          /* Search View */
          <div className="pt-3 flex-1 flex flex-col min-h-0 space-y-2.5">
            {/* Search Input */}
            <div className="relative shrink-0">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Search foods"
                placeholder="Search foods, brands, or staples..."
                value={query}
                onChange={(e) => handleQueryChange(e.target.value)}
                autoFocus
                className="w-full pl-9 pr-8 py-2 text-base sm:text-sm rounded-xl bg-surface-sub border border-border focus:outline-none focus:ring-2 focus:ring-ring text-foreground placeholder:text-muted-foreground/50 transition-shadow"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => handleQueryChange('')}
                  aria-label="Clear search query"
                  className="touch-target absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Segmented Recents | Frequent | Pinned Tabs on Empty Query */}
            {!query.trim() && (
              <div
                role="tablist"
                aria-label="Food history tabs"
                className="shrink-0 grid grid-cols-3 gap-1 p-1 rounded-xl bg-surface-sub border border-border"
              >
                {(
                  [
                    { id: 'recents', label: 'Recents' },
                    { id: 'frequent', label: 'Frequent' },
                    { id: 'pinned', label: 'Pinned' },
                  ] as const
                ).map((tab) => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => {
                        setActiveTab(tab.id);
                        setHighlightedIndex(-1);
                        savedScrollTopRef.current = 0;
                        if (resultsContainerRef.current) {
                          resultsContainerRef.current.scrollTop = 0;
                        }
                      }}
                      className={`tactile-press py-1.5 px-2.5 rounded-lg text-xs font-semibold transition-colors ${
                        isActive
                          ? 'bg-foreground text-background shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Non-Blocking Online Status Indicator */}
            {onlineSearchEnabled && query.trim() && (isOnlineLoading || onlineError) && (
              <div className="flex items-center gap-1.5 px-1 text-[11px]">
                {isOnlineLoading ? (
                  <>
                    <Loader2
                      className="w-3 h-3 animate-spin text-[var(--macro-calories)] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-muted-foreground">
                      Searching online food databases...
                    </span>
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span className="text-[var(--neutral-over)]">
                      {onlineError}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const trimmed = query.trim();
                        const normKey = trimmed.toLowerCase();
                        if (normKey) onlineQueryCache.delete(normKey);
                        void runOnlineSearch(trimmed, normKey);
                      }}
                      className="tactile-press shrink-0 px-2 py-0.5 rounded-full bg-surface-sub border border-border text-[11px] font-semibold text-foreground hover:bg-surface-elevated"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Results */}
            <div
              ref={resultsContainerRef}
              data-testid="food-search-results"
              className="flex-1 overflow-y-auto overscroll-contain space-y-1.5 min-h-0 sm:min-h-[280px] sm:max-h-[420px] pr-0.5"
            >
              {displayedEntries.length > 0 ? (
                <>
                  {displayedEntries.map((entry, idx) => {
                    const itemId =
                      entry.kind === 'recipe' ? entry.recipe.id : entry.food.id;
                    const pinKey = `${entry.kind}:${itemId}`;
                    return (
                      <FoodSearchRow
                        key={pinKey}
                        entry={entry}
                        index={idx}
                        isHighlighted={effectiveHighlightedIndex === idx}
                        isPinned={pinnedIdSet.has(pinKey)}
                        animateEntry={!trimmedQuery}
                        onSelect={handleSelectEntry}
                        onTogglePin={handleTogglePin}
                        onQuickLog={handleQuickLogEntry}
                      />
                    );
                  })}
                  {onlineSearchEnabled &&
                    trimmedQuery &&
                    !isOnlineLoading &&
                    !onlineQueryCache.has(normalizedQuery) && (
                      <div className="pt-1.5 pb-1">
                        <button
                          type="button"
                          onClick={() =>
                            void runOnlineSearch(trimmedQuery, normalizedQuery)
                          }
                          className="tactile-press w-full py-2 px-3 rounded-xl bg-surface-sub border border-border hover:bg-accent hover:border-border-focus text-xs font-semibold text-foreground flex items-center justify-center gap-1.5 transition-colors"
                        >
                          <Globe
                            className="w-3.5 h-3.5 text-[var(--macro-calories)]"
                            aria-hidden="true"
                          />
                          <span>Search online</span>
                        </button>
                      </div>
                    )}
                </>
              ) : isOnlineLoading || isCatalogPending ? (
                <FoodRowSkeleton count={4} />
              ) : (
                <div className="py-10 text-center text-muted-foreground text-xs flex flex-col items-center gap-2.5">
                  <svg
                    width="36"
                    height="36"
                    viewBox="0 0 36 36"
                    fill="none"
                    aria-hidden="true"
                    className="text-muted-foreground/45"
                  >
                    <circle
                      cx="16"
                      cy="16"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                    <path
                      d="M23.5 23.5L31 31"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  <p>
                    {query.trim()
                      ? onlineSearchEnabled
                        ? 'No matching foods found.'
                        : 'No matching offline foods found. Online food search is paused in Local-Only Mode (you can enable it anytime in Settings).'
                      : activeTab === 'pinned'
                        ? 'No pinned foods or recipes yet. Tap the pin button on any item to save it here.'
                        : activeTab === 'frequent'
                          ? 'No frequent logs in the last 60 days yet.'
                          : onlineSearchEnabled
                            ? 'Search offline catalog, regional foods, or online databases above.'
                            : 'Search your offline catalog and custom foods above.'}
                  </p>
                  {onlineSearchEnabled &&
                    query.trim() &&
                    !onlineQueryCache.has(query.trim().toLowerCase()) && (
                      <button
                        type="button"
                        onClick={() =>
                          void runOnlineSearch(
                            query.trim(),
                            query.trim().toLowerCase()
                          )
                        }
                        className="tactile-press mt-1 py-1.5 px-3.5 rounded-full bg-surface-sub border border-border hover:bg-accent text-xs font-semibold text-foreground inline-flex items-center gap-1.5"
                      >
                        <Globe
                          className="w-3.5 h-3.5 text-[var(--macro-calories)]"
                          aria-hidden="true"
                        />
                        <span>Search online</span>
                      </button>
                    )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Sticky Multi-Add Staging Tray */}
        <FoodStagedTray
          stagedEntries={stagedEntries}
          totalStagedCalories={totalStagedCalories}
          isLogging={isLogging}
          onRemoveItem={handleRemoveStagedItem}
          onClearAll={handleClearStaged}
          onLogAll={() => void handleLogAllStaged()}
        />
      </motion.div>
    </motion.div>
  );
}

export function FoodSearchDrawer({
  open,
  date,
  mealSlot,
  onClose,
  searchDebounceMs,
}: FoodSearchDrawerProps) {
  return (
    <AnimatePresence>
      {open && (
        <FoodSearchContent
          key={`${date}-${mealSlot}`}
          date={date}
          mealSlot={mealSlot}
          onClose={onClose}
          searchDebounceMs={searchDebounceMs}
        />
      )}
    </AnimatePresence>
  );
}
