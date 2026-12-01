import { describe, expect, it } from 'vitest';
import {
  MEAL_CATEGORIES,
  getMealCategoryLabel,
  normalizeMealCategory,
  resolveNewMealSlot,
} from '../meal-category';

function localTimestamp(hour: number, minute: number): number {
  return new Date(2026, 10, 20, hour, minute, 0, 0).getTime();
}

describe('meal-category utilities', () => {
  it('exports the four canonical meal categories in chronological order', () => {
    expect(MEAL_CATEGORIES).toEqual([
      { id: 'breakfast', label: 'Breakfast' },
      { id: 'lunch', label: 'Lunch' },
      { id: 'dinner', label: 'Dinner' },
      { id: 'snack', label: 'Snack' },
    ]);
  });

  it.each([
    [4, 59, 'snack'],
    [5, 0, 'breakfast'],
    [8, 59, 'breakfast'],
    [9, 0, 'snack'],
    [10, 59, 'snack'],
    [11, 0, 'lunch'],
    [13, 59, 'lunch'],
    [14, 0, 'snack'],
    [16, 59, 'snack'],
    [17, 0, 'dinner'],
    [20, 59, 'dinner'],
    [21, 0, 'snack'],
  ] as const)(
    'resolves %02d:%02d to %s when explicit slot is omitted or "log"',
    (hour, minute, expected) => {
      const ts = localTimestamp(hour, minute);
      expect(resolveNewMealSlot(undefined, ts)).toBe(expected);
      expect(resolveNewMealSlot('', ts)).toBe(expected);
      expect(resolveNewMealSlot('   ', ts)).toBe(expected);
      expect(resolveNewMealSlot('log', ts)).toBe(expected);
      expect(resolveNewMealSlot('LOG', ts)).toBe(expected);
    }
  );

  it('preserves explicit standard slots, normalizes "snacks" to "snack", and preserves custom slots regardless of hour', () => {
    const breakfastHourTs = localTimestamp(7, 30);
    const midnightTs = localTimestamp(0, 15);

    expect(resolveNewMealSlot('breakfast', midnightTs)).toBe('breakfast');
    expect(resolveNewMealSlot('Lunch', midnightTs)).toBe('lunch');
    expect(resolveNewMealSlot('DINNER', breakfastHourTs)).toBe('dinner');
    expect(resolveNewMealSlot('snack', breakfastHourTs)).toBe('snack');
    expect(resolveNewMealSlot('snacks', breakfastHourTs)).toBe('snack');
    expect(resolveNewMealSlot('Snacks', midnightTs)).toBe('snack');
    expect(resolveNewMealSlot('pre-workout', breakfastHourTs)).toBe('pre-workout');
    expect(resolveNewMealSlot('Post-Workout', midnightTs)).toBe('Post-Workout');
  });

  it('normalizes known meal categories and maps empty/log/unknown slots to "log"', () => {
    expect(normalizeMealCategory('breakfast')).toBe('breakfast');
    expect(normalizeMealCategory('  LUNCH ')).toBe('lunch');
    expect(normalizeMealCategory('Dinner')).toBe('dinner');
    expect(normalizeMealCategory('snack')).toBe('snack');
    expect(normalizeMealCategory('snacks')).toBe('snack');
    expect(normalizeMealCategory('log')).toBe('log');
    expect(normalizeMealCategory('')).toBe('log');
    expect(normalizeMealCategory(undefined)).toBe('log');
    expect(normalizeMealCategory('pre-workout')).toBe('log');
  });

  it('returns display labels for standard and custom slots, and null for log/empty', () => {
    expect(getMealCategoryLabel('breakfast')).toBe('Breakfast');
    expect(getMealCategoryLabel('lunch')).toBe('Lunch');
    expect(getMealCategoryLabel('dinner')).toBe('Dinner');
    expect(getMealCategoryLabel('snack')).toBe('Snack');
    expect(getMealCategoryLabel('snacks')).toBe('Snack');
    expect(getMealCategoryLabel('log')).toBeNull();
    expect(getMealCategoryLabel('')).toBeNull();
    expect(getMealCategoryLabel(undefined)).toBeNull();
    expect(getMealCategoryLabel('Pre-Workout')).toBe('Pre-Workout');
  });
});
