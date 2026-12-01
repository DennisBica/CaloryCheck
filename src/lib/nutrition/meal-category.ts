export const MEAL_CATEGORIES = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'snack', label: 'Snack' },
] as const;

export type MealCategory = (typeof MEAL_CATEGORIES)[number]['id'];

const MEAL_CATEGORY_LABEL_MAP: Record<MealCategory, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
};

/**
 * Normalizes a raw mealSlot string into one of the four canonical meal categories
 * or `'log'` for empty, legacy `'log'`, or custom/unrecognized slots.
 * Legacy `'snacks'` is normalized to `'snack'`.
 */
export function normalizeMealCategory(slot?: string): MealCategory | 'log' {
  const normalized = slot?.trim().toLowerCase();
  if (!normalized || normalized === 'log') {
    return 'log';
  }
  if (normalized === 'snacks' || normalized === 'snack') {
    return 'snack';
  }
  if (
    normalized === 'breakfast' ||
    normalized === 'lunch' ||
    normalized === 'dinner'
  ) {
    return normalized;
  }
  return 'log';
}

/**
 * Resolves the mealSlot to stamp onto a newly created food log entry.
 *
 * - Explicit non-`'log'` slots are preserved (standard slots lowercased,
 *   `'snacks'` normalized to `'snack'`, custom slots preserved verbatim).
 * - Empty or `'log'` slots default by local time of day:
 *   - `05:00–08:59` -> `'breakfast'`
 *   - `11:00–13:59` -> `'lunch'`
 *   - `17:00–20:59` -> `'dinner'`
 *   - all other hours -> `'snack'`
 */
export function resolveNewMealSlot(
  explicitSlot?: string,
  timestamp: number = Date.now()
): string {
  const trimmed = explicitSlot?.trim();
  if (trimmed && trimmed.toLowerCase() !== 'log') {
    const normalized = normalizeMealCategory(trimmed);
    if (normalized !== 'log') {
      return normalized;
    }
    return trimmed;
  }

  const date = Number.isFinite(timestamp) ? new Date(timestamp) : new Date();
  const hour = date.getHours();

  if (hour >= 5 && hour < 9) return 'breakfast';
  if (hour >= 11 && hour < 14) return 'lunch';
  if (hour >= 17 && hour < 21) return 'dinner';
  return 'snack';
}

/**
 * Returns the human-readable label for a mealSlot, or `null` for empty / legacy `'log'`.
 */
export function getMealCategoryLabel(slot?: string): string | null {
  const trimmed = slot?.trim();
  if (!trimmed) return null;

  const normalized = normalizeMealCategory(trimmed);
  if (normalized !== 'log') {
    return MEAL_CATEGORY_LABEL_MAP[normalized];
  }

  if (trimmed.toLowerCase() === 'log') {
    return null;
  }

  return trimmed;
}
