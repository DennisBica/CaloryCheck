'use client';

import React, { useCallback, useId, useMemo, useSyncExternalStore } from 'react';
import { AnimatePresence } from 'motion/react';
import { ChevronDown, Plus, Utensils } from 'lucide-react';
import {
  MEAL_CATEGORIES,
  getMealCategoryLabel,
  normalizeMealCategory,
  type MealCategory,
} from '@/lib/nutrition/meal-category';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { triggerHaptic } from '@/lib/motion';
import type { FoodLogEntry } from '@/types/nutrition';

export type DiaryViewMode = 'timeline' | 'meals';

export const DIARY_VIEW_MODE_STORAGE_KEY = 'opencalory:diary-view-mode';
const DIARY_VIEW_MODE_EVENT = 'opencalory:diary-view-mode-change';

const DIARY_VIEW_OPTIONS: readonly SegmentedOption<DiaryViewMode>[] = [
  { value: 'timeline', label: 'Timeline' },
  { value: 'meals', label: 'Meals' },
] as const;

let fallbackDiaryViewMode: DiaryViewMode = 'timeline';

function parseDiaryViewMode(raw: string | null): DiaryViewMode {
  return raw === 'meals' ? 'meals' : 'timeline';
}

function readStoredDiaryViewMode(): DiaryViewMode {
  if (typeof window === 'undefined') return 'timeline';
  try {
    return parseDiaryViewMode(window.localStorage.getItem(DIARY_VIEW_MODE_STORAGE_KEY));
  } catch {
    return fallbackDiaryViewMode;
  }
}

function getServerDiaryViewMode(): DiaryViewMode {
  return 'timeline';
}

function subscribeDiaryViewMode(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleStorageSync = (event: StorageEvent) => {
    if (event.key === null || event.key === DIARY_VIEW_MODE_STORAGE_KEY) {
      callback();
    }
  };

  window.addEventListener(DIARY_VIEW_MODE_EVENT, callback);
  window.addEventListener('storage', handleStorageSync);
  return () => {
    window.removeEventListener(DIARY_VIEW_MODE_EVENT, callback);
    window.removeEventListener('storage', handleStorageSync);
  };
}

/**
 * Persisted diary layout preference (`'timeline'` default for chronological flat view,
 * `'meals'` for grouped Breakfast/Lunch/Dinner/Snack sections).
 * Synced across Home (`/`) and `/log` via custom event + `storage` event.
 */
export function useDiaryViewMode(): [DiaryViewMode, (mode: DiaryViewMode) => void] {
  const viewMode = useSyncExternalStore(
    subscribeDiaryViewMode,
    readStoredDiaryViewMode,
    getServerDiaryViewMode
  );

  const setViewMode = useCallback((nextMode: DiaryViewMode) => {
    fallbackDiaryViewMode = nextMode;
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(DIARY_VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
    window.dispatchEvent(new CustomEvent<DiaryViewMode>(DIARY_VIEW_MODE_EVENT, { detail: nextMode }));
  }, []);

  return [viewMode, setViewMode];
}

export interface MealCategoryPillProps {
  slot?: string;
  className?: string;
}

export function MealCategoryPill({ slot, className = '' }: MealCategoryPillProps) {
  const label = getMealCategoryLabel(slot);
  if (!label) return null;

  const normalized = normalizeMealCategory(slot);

  return (
    <span
      data-meal-category={normalized}
      className={`inline-flex items-center px-1.5 py-0.5 rounded-full bg-surface-sub/85 border border-border/60 text-[10px] font-medium leading-none text-muted-foreground shrink-0 ${className}`.trim()}
    >
      {label}
    </span>
  );
}

export interface MealCategorySelectProps {
  value: string;
  onChange: (value: string) => void;
  auto?: boolean;
  id?: string;
  label?: string;
  compact?: boolean;
  className?: string;
}

export function MealCategorySelect({
  value,
  onChange,
  auto = false,
  id,
  label = 'Meal',
  compact = false,
  className = '',
}: MealCategorySelectProps) {
  const generatedId = useId();
  const selectId = id ?? `meal-category-select-${generatedId}`;

  const trimmed = value?.trim() || 'log';
  const normalized = normalizeMealCategory(trimmed);
  const isCustomSlot = normalized === 'log' && trimmed.toLowerCase() !== 'log';
  const resolvedValue = isCustomSlot ? trimmed : normalized;

  if (compact) {
    return (
      <div className={`relative inline-flex items-center ${className}`.trim()}>
        <label htmlFor={selectId} className="sr-only">
          {label}
        </label>
        <select
          id={selectId}
          name="mealSlot"
          value={resolvedValue}
          onChange={(e) => onChange(e.target.value)}
          className="appearance-none pl-2.5 pr-6 py-1 text-base sm:text-[11px] font-medium rounded-full bg-surface-sub border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
        >
          {auto ? (
            <option value="log">Auto (by time)</option>
          ) : (
            <option value="log">Unassigned</option>
          )}
          {MEAL_CATEGORIES.map((category) => (
            <option key={category.id} value={category.id}>
              {category.label}
            </option>
          ))}
          {isCustomSlot && <option value={trimmed}>{trimmed}</option>}
        </select>
        <ChevronDown
          className="w-3 h-3 text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
          aria-hidden="true"
        />
      </div>
    );
  }

  return (
    <div
      className={`bg-surface-sub border border-border rounded-xl p-3 flex items-center justify-between gap-3 ${className}`.trim()}
    >
      <label
        htmlFor={selectId}
        className="flex items-center gap-2 text-xs font-semibold text-foreground shrink-0"
      >
        <Utensils className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
        <span>{label}</span>
      </label>
      <div className="relative">
        <select
          id={selectId}
          name="mealSlot"
          value={resolvedValue}
          onChange={(e) => onChange(e.target.value)}
          className="appearance-none pl-3 pr-7 py-1.5 text-base sm:text-xs font-medium rounded-lg bg-card border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
        >
          {auto ? (
            <option value="log">Auto (by time)</option>
          ) : (
            <option value="log">Unassigned</option>
          )}
          {MEAL_CATEGORIES.map((category) => (
            <option key={category.id} value={category.id}>
              {category.label}
            </option>
          ))}
          {isCustomSlot && <option value={trimmed}>{trimmed}</option>}
        </select>
        <ChevronDown
          className="w-3.5 h-3.5 text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

export interface DiaryViewToggleProps {
  value: DiaryViewMode;
  onChange: (mode: DiaryViewMode) => void;
  className?: string;
}

export function DiaryViewToggle({
  value,
  onChange,
  className = '',
}: DiaryViewToggleProps) {
  const handleChange = useCallback(
    (next: DiaryViewMode) => {
      if (next === value) return;
      triggerHaptic(6);
      onChange(next);
    },
    [value, onChange]
  );

  return (
    <SegmentedControl
      options={DIARY_VIEW_OPTIONS}
      value={value}
      onChange={handleChange}
      role="group"
      ariaLabel="Diary view mode"
      dataTestId="diary-view-toggle"
      className={`p-0.5 bg-surface-sub ${className}`.trim()}
      buttonClassName="px-2.5 py-1 text-[11px] min-h-[30px] sm:min-h-0"
    />
  );
}

export interface DiaryEntryRenderContext {
  showMealPill: boolean;
}

export interface DiaryEntriesViewProps {
  entries: FoodLogEntry[];
  viewMode: DiaryViewMode;
  onViewModeChange?: (mode: DiaryViewMode) => void;
  onAddForMeal?: (mealId: MealCategory) => void;
  renderEntry: (
    entry: FoodLogEntry,
    index: number,
    context: DiaryEntryRenderContext
  ) => React.ReactNode;
  emptyState?: React.ReactNode;
  isSelectMode?: boolean;
}

interface MealBucket {
  entries: FoodLogEntry[];
  calories: number;
}

export function DiaryEntriesView({
  entries,
  viewMode,
  onAddForMeal,
  renderEntry,
  emptyState,
  isSelectMode = false,
}: DiaryEntriesViewProps) {
  const instanceId = useId();
  const grouped = useMemo(() => {
    const buckets: Record<MealCategory | 'unassigned', MealBucket> = {
      breakfast: { entries: [], calories: 0 },
      lunch: { entries: [], calories: 0 },
      dinner: { entries: [], calories: 0 },
      snack: { entries: [], calories: 0 },
      unassigned: { entries: [], calories: 0 },
    };

    for (const entry of entries) {
      const category = normalizeMealCategory(entry.mealSlot);
      const bucket = category === 'log' ? buckets.unassigned : buckets[category];
      bucket.entries.push(entry);
      bucket.calories += Number(entry.nutritionSnapshot?.calories) || 0;
    }

    return buckets;
  }, [entries]);

  if (viewMode === 'timeline') {
    if (entries.length === 0) {
      return <>{emptyState ?? null}</>;
    }

    return (
      <ul
        data-testid="diary-timeline-list"
        className="rounded-2xl bg-card border border-border/50 overflow-hidden divide-y divide-border/60"
      >
        <AnimatePresence initial={false}>
          {entries.map((entry, idx) => renderEntry(entry, idx, { showMealPill: true }))}
        </AnimatePresence>
      </ul>
    );
  }

  const unassignedBucket = grouped.unassigned;

  return (
    <div data-testid="diary-meals-view" className="space-y-3">
      {MEAL_CATEGORIES.map((category) => {
        const bucket = grouped[category.id];
        const roundedKcal = Math.round(bucket.calories);
        const headingId = `meal-group-heading-${instanceId}-${category.id}`;

        return (
          <section
            key={category.id}
            aria-labelledby={headingId}
            data-testid={`meal-group-${category.id}`}
            className="rounded-2xl bg-card border border-border/50 overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 sm:px-[18px]">
              <div className="flex items-baseline gap-2 min-w-0">
                <h3
                  id={headingId}
                  className="text-xs font-bold tracking-tight text-foreground"
                >
                  {category.label}
                </h3>
                {bucket.entries.length > 0 && (
                  <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                    {bucket.entries.length}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span
                  data-testid={`meal-group-calories-${category.id}`}
                  className={`text-xs font-semibold tabular-nums ${
                    roundedKcal > 0
                      ? 'text-[var(--macro-calories)]'
                      : 'text-muted-foreground'
                  }`}
                >
                  {roundedKcal.toLocaleString('en-US')} kcal
                </span>
                {onAddForMeal && !isSelectMode && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic(8);
                      onAddForMeal(category.id);
                    }}
                    aria-label={`Add food to ${category.label}`}
                    title={`Add to ${category.label}`}
                    className="touch-target tactile-press w-7 h-7 rounded-full liquid-pill-glass text-muted-foreground hover:text-foreground inline-flex items-center justify-center shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {bucket.entries.length > 0 && (
              <ul className="divide-y divide-border/60 border-t border-border/50">
                <AnimatePresence initial={false}>
                  {bucket.entries.map((entry, idx) =>
                    renderEntry(entry, idx, { showMealPill: false })
                  )}
                </AnimatePresence>
              </ul>
            )}
          </section>
        );
      })}

      {unassignedBucket.entries.length > 0 && (
        <section
          aria-labelledby={`meal-group-heading-${instanceId}-unassigned`}
          data-testid="meal-group-unassigned"
          className="rounded-2xl bg-card border border-border/50 overflow-hidden"
        >
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 sm:px-[18px]">
            <div className="flex items-baseline gap-2 min-w-0">
              <h3
                id={`meal-group-heading-${instanceId}-unassigned`}
                className="text-xs font-bold tracking-tight text-muted-foreground"
              >
                Unassigned
              </h3>
              <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                {unassignedBucket.entries.length}
              </span>
            </div>
            <span
              data-testid="meal-group-calories-unassigned"
              className="text-xs font-semibold tabular-nums text-[var(--macro-calories)] shrink-0"
            >
              {Math.round(unassignedBucket.calories).toLocaleString('en-US')} kcal
            </span>
          </div>

          <ul className="divide-y divide-border/60 border-t border-border/50">
            <AnimatePresence initial={false}>
              {unassignedBucket.entries.map((entry, idx) =>
                renderEntry(entry, idx, { showMealPill: true })
              )}
            </AnimatePresence>
          </ul>
        </section>
      )}
    </div>
  );
}
