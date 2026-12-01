import { describe, it, expect } from 'vitest';
import {
  KG_TO_LB,
  CM_PER_INCH,
  kgToLb,
  lbToKg,
  cmToFeetInches,
  feetInchesToCm,
  formatWeight,
  formatHeight,
  resolveUnitSystem,
} from '../unit-conversion';
import { UserGoalsSchema, UserProfileSchema } from '@/lib/db/backup';

describe('unit-conversion', () => {
  it('exports canonical conversion constants', () => {
    expect(KG_TO_LB).toBe(2.2046226218);
    expect(CM_PER_INCH).toBe(2.54);
  });

  it('converts between kilograms and pounds accurately', () => {
    expect(kgToLb(70)).toBeCloseTo(154.32, 2);
    expect(lbToKg(154.32)).toBeCloseTo(70, 2);
    expect(lbToKg(kgToLb(82.5))).toBeCloseTo(82.5, 6);
    expect(kgToLb(0)).toBe(0);
    expect(lbToKg(0)).toBe(0);
    expect(kgToLb(Number.NaN)).toBe(0);
    expect(lbToKg(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('converts cm to feet/inches without 12-inch rollover bug (Review Focus #5)', () => {
    // 182.85 / 2.54 = 71.988... -> rounds to 72 inches = 6 ft 0 in, never 5 ft 12 in
    expect(cmToFeetInches(182.85)).toEqual({ feet: 6, inches: 0 });
    expect(cmToFeetInches(182.88)).toEqual({ feet: 6, inches: 0 });
    expect(cmToFeetInches(152.35)).toEqual({ feet: 5, inches: 0 });
    expect(cmToFeetInches(100)).toEqual({ feet: 3, inches: 3 });
    expect(cmToFeetInches(250)).toEqual({ feet: 8, inches: 2 });
    expect(cmToFeetInches(0)).toEqual({ feet: 0, inches: 0 });
    expect(cmToFeetInches(-10)).toEqual({ feet: 0, inches: 0 });
  });

  it('round-trips feet and inches through centimeters accurately', () => {
    expect(feetInchesToCm(5, 10)).toBeCloseTo(177.8, 4);
    expect(cmToFeetInches(feetInchesToCm(5, 10))).toEqual({ feet: 5, inches: 10 });

    for (let feet = 4; feet <= 7; feet++) {
      for (let inches = 0; inches <= 11; inches++) {
        const result = cmToFeetInches(feetInchesToCm(feet, inches));
        expect(result.inches).toBeGreaterThanOrEqual(0);
        expect(result.inches).toBeLessThanOrEqual(11);
        expect(result).toEqual({ feet, inches });
      }
    }
  });

  it('formats weight and height strings cleanly', () => {
    expect(formatWeight(70, 'kg')).toBe('70.0 kg');
    expect(formatWeight(70, 'lb')).toBe('154.3 lb');
    expect(formatWeight(70, 'lb', 2)).toBe('154.32 lb');
    expect(formatHeight(175, 'metric')).toBe('175 cm');
    expect(formatHeight(177.8, 'imperial')).toBe('5 ft 10 in');
    expect(formatHeight(182.85, 'imperial')).toBe('6 ft 0 in');
  });

  it('resolves unitSystem with legacy v0.2.x weightUnit fallback', () => {
    expect(resolveUnitSystem({ weightUnit: 'lb' })).toBe('imperial');
    expect(resolveUnitSystem({ weightUnit: 'kg' })).toBe('metric');
    expect(resolveUnitSystem({ unitSystem: 'imperial', weightUnit: 'kg' })).toBe('imperial');
    expect(resolveUnitSystem({ unitSystem: 'metric', weightUnit: 'lb' })).toBe('metric');
    expect(resolveUnitSystem({})).toBe('metric');
    expect(resolveUnitSystem(null)).toBe('metric');
    expect(resolveUnitSystem(undefined)).toBe('metric');
  });

  it('validates extended UserProfileSchema and UserGoalsSchema while preserving v0.2.x compatibility', () => {
    const legacyProfile = UserProfileSchema.parse({
      sex: 'male',
      age: 30,
      weightKg: 75,
      heightCm: 175,
      activityMultiplier: 1.55,
      goalDeltaKcal: -300,
      proteinPerKg: 2.0,
    });
    expect(legacyProfile.dietaryPreferences).toBeUndefined();

    const extendedProfile = UserProfileSchema.parse({
      sex: 'female',
      age: 29,
      weightKg: 62,
      heightCm: 165,
      activityMultiplier: 1.55,
      goalDeltaKcal: 0,
      proteinPerKg: 1.8,
      dietaryPreferences: ['high-protein', 'mediterranean'],
      allergies: ['peanuts', 'shellfish'],
      dietaryNote: 'Prefer quick weekday lunches',
    });
    expect(extendedProfile.dietaryPreferences).toEqual(['high-protein', 'mediterranean']);
    expect(extendedProfile.allergies).toEqual(['peanuts', 'shellfish']);
    expect(extendedProfile.dietaryNote).toBe('Prefer quick weekday lunches');

    const extendedGoals = UserGoalsSchema.parse({
      id: 'active',
      dailyCalories: 2100,
      proteinG: 160,
      carbsG: 210,
      fatG: 68,
      fiberG: 30,
      micronutrientTargets: {},
      unitSystem: 'imperial',
      weightUnit: 'lb',
      onboardingCompletedAt: 1700000000000,
      onboardingDismissedAt: 1699999999000,
      profile: extendedProfile,
      updatedAt: 1700000000000,
    });
    expect(extendedGoals.unitSystem).toBe('imperial');
    expect(extendedGoals.onboardingCompletedAt).toBe(1700000000000);
    expect(extendedGoals.onboardingDismissedAt).toBe(1699999999000);
    expect(extendedGoals.profile?.allergies).toEqual(['peanuts', 'shellfish']);
  });
});
