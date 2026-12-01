import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db } from '@/lib/db/opencalory-db';
import {
  calculateMifflinStJeorTargets,
  DEFAULT_RDA_MICROS,
} from '@/lib/nutrition/goals';
import {
  ONBOARDING_DISMISSED_STORAGE_KEY,
  ONBOARDING_DRAFT_STORAGE_KEY,
  shouldAutoOpenOnboarding,
  buildDraftFromExistingGoals,
  buildGoalsFromOnboardingDraft,
  buildSkippedGoalsRecord,
  createDefaultOnboardingDraft,
  loadOnboardingDraft,
  saveOnboardingDraft,
  clearOnboardingDraft,
  markOnboardingDismissedLocally,
  type OnboardingDraft,
} from '@/lib/nutrition/onboarding';

describe('onboarding helpers & trigger safety (Review Focus #2)', () => {
  beforeEach(async () => {
    if (!db.isOpen()) {
      await db.open();
    }
    await Promise.all([
      db.userGoals.clear(),
      db.foodLogs.clear(),
      db.weightLogs.clear(),
      db.customRecipes.clear(),
    ]);
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  describe('shouldAutoOpenOnboarding', () => {
    it('returns true for a completely empty DB with no local dismissal marker', async () => {
      expect(await shouldAutoOpenOnboarding(db)).toBe(true);
    });

    it('returns true when only an uncustomized legacy seed row (updatedAt: 0) exists with zero user data', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2000,
        proteinG: 150,
        carbsG: 200,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        updatedAt: 0,
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(true);
    });

    it('returns false for a v0.2.x upgrader with updatedAt: 0 userGoals and an existing foodLogs row', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2000,
        proteinG: 150,
        carbsG: 200,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        updatedAt: 0,
      });
      await db.foodLogs.add({
        id: 'legacy-log-1',
        date: '2026-11-10',
        mealSlot: 'lunch',
        foodId: 'staple:eggs',
        name: 'Boiled Eggs',
        source: 'staple',
        amount: 100,
        unit: 'g',
        nutritionSnapshot: {
          calories: 155,
          protein: 13,
          carbs: 1.1,
          fat: 11,
          fiber: 0,
          micros: {},
        },
        createdAt: 1000,
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });

    it('returns false for a v0.2.x upgrader with updatedAt: 0 userGoals and an existing weightLogs row', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2000,
        proteinG: 150,
        carbsG: 200,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        updatedAt: 0,
      });
      await db.weightLogs.add({
        id: 'legacy-weight-1',
        date: '2026-11-10',
        weightKg: 72.5,
        source: 'manual',
        recordedAt: '2026-11-10T08:00:00.000Z',
        createdAt: 1000,
        updatedAt: 1000,
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });

    it('returns false for a v0.2.x upgrader with updatedAt: 0 userGoals and an existing customRecipes row', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2000,
        proteinG: 150,
        carbsG: 200,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        updatedAt: 0,
      });
      await db.customRecipes.add({
        id: 'legacy-recipe-1',
        name: 'Protein Oats',
        ingredients: [],
        basis: 'perServing',
        totalGrams: 300,
        nutrientsPerBasis: {
          calories: 420,
          protein: 32,
          carbs: 52,
          fat: 9,
          fiber: 8,
        },
        micronutrientsPerBasis: {},
        defaultServings: 1,
        createdAt: 1000,
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });

    it('returns false when userGoals has updatedAt > 0', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2200,
        proteinG: 165,
        carbsG: 230,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        updatedAt: Date.now(),
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });

    it('returns false when onboardingCompletedAt is stamped', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2000,
        proteinG: 150,
        carbsG: 200,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        onboardingCompletedAt: Date.now(),
        updatedAt: 0,
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });

    it('returns false when onboardingDismissedAt is stamped', async () => {
      await db.userGoals.put({
        id: 'active',
        dailyCalories: 2000,
        proteinG: 150,
        carbsG: 200,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        onboardingDismissedAt: Date.now(),
        updatedAt: 0,
      });

      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });

    it('returns false when localStorage dismissal marker is set', async () => {
      markOnboardingDismissedLocally();
      expect(window.localStorage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY)).toBe('1');
      expect(await shouldAutoOpenOnboarding(db)).toBe(false);
    });
  });

  describe('buildGoalsFromOnboardingDraft', () => {
    it('computes exact Mifflin-St Jeor targets, stores canonical kg/cm, syncs imperial units, saves dietary fields, and stamps onboardingCompletedAt', () => {
      const draft: OnboardingDraft = {
        step: 5,
        unitSystem: 'imperial',
        goalType: 'lose',
        goalDeltaKcal: -250,
        sex: 'female',
        age: 29,
        weightKg: 64.5,
        heightCm: 167.6,
        activityMultiplier: 1.55,
        proteinPerKg: 1.8,
        dietaryPreferences: ['vegetarian', 'high_protein'],
        allergies: ['peanuts', 'dairy'],
        dietaryNote: 'No cilantro please',
      };

      const expected = calculateMifflinStJeorTargets({
        sex: draft.sex,
        age: draft.age,
        weightKg: draft.weightKg,
        heightCm: draft.heightCm,
        activityMultiplier: draft.activityMultiplier,
        goalDeltaKcal: draft.goalDeltaKcal,
        proteinPerKg: draft.proteinPerKg,
      });

      const goals = buildGoalsFromOnboardingDraft(draft);

      expect(goals.id).toBe('active');
      expect(goals.dailyCalories).toBe(expected.dailyCalories);
      expect(goals.proteinG).toBe(expected.proteinG);
      expect(goals.carbsG).toBe(expected.carbsG);
      expect(goals.fatG).toBe(expected.fatG);
      expect(goals.fiberG).toBe(expected.fiberG);
      expect(goals.unitSystem).toBe('imperial');
      expect(goals.weightUnit).toBe('lb');
      expect(goals.targetMode).toBe('calculator');
      expect(goals.goalDeltaKcal).toBe(-250);
      expect(goals.profile?.weightKg).toBe(64.5);
      expect(goals.profile?.heightCm).toBe(167.6);
      expect(goals.profile?.dietaryPreferences).toEqual(['vegetarian', 'high_protein']);
      expect(goals.profile?.allergies).toEqual(['peanuts', 'dairy']);
      expect(goals.profile?.dietaryNote).toBe('No cilantro please');
      expect(goals.onboardingCompletedAt).toBeGreaterThan(0);
      expect(goals.onboardingDismissedAt).toBeUndefined();
      expect(goals.updatedAt).toBeGreaterThan(0);
    });

    it('applies optional Step 5 quick-tweak overrides cleanly', () => {
      const draft: OnboardingDraft = {
        ...createDefaultOnboardingDraft(),
        unitSystem: 'metric',
        customCalories: 2150,
        customProteinG: 160,
      };

      const goals = buildGoalsFromOnboardingDraft(draft);
      expect(goals.dailyCalories).toBe(2150);
      expect(goals.proteinG).toBe(160);
      expect(goals.unitSystem).toBe('metric');
      expect(goals.weightUnit).toBe('kg');
      expect(goals.targetMode).toBe('custom');
    });

    it('snaps non-preset goalDeltaKcal on Redo Guided Setup and clears stale weeklySchedule', () => {
      const dayTarget = { calories: 1800, proteinG: 150, carbsG: 180, fatG: 55, fiberG: 25 };
      const existing = {
        id: 'active' as const,
        dailyCalories: 2100,
        proteinG: 150,
        carbsG: 220,
        fatG: 65,
        fiberG: 30,
        micronutrientTargets: { ...DEFAULT_RDA_MICROS },
        mealSlots: [],
        goalDeltaKcal: -340,
        weeklyCyclingEnabled: true,
        weeklySchedule: {
          mon: dayTarget,
          tue: dayTarget,
          wed: dayTarget,
          thu: dayTarget,
          fri: dayTarget,
          sat: dayTarget,
          sun: dayTarget,
        },
        profile: {
          sex: 'male' as const,
          age: 32,
          weightKg: 80,
          heightCm: 180,
          activityMultiplier: 1.55,
          goalDeltaKcal: -340,
          proteinPerKg: 2,
        },
        updatedAt: Date.now(),
      };

      const draft = buildDraftFromExistingGoals(existing);
      expect(draft.goalType).toBe('lose');
      expect(draft.goalDeltaKcal).toBe(-250);

      const rebuilt = buildGoalsFromOnboardingDraft(draft, existing);
      expect(rebuilt.weeklyCyclingEnabled).toBe(false);
      expect(rebuilt.weeklySchedule).toBeUndefined();
    });
  });

  describe('buildSkippedGoalsRecord & draft persistence', () => {
    it('builds a skipped default record with onboardingDismissedAt and updatedAt > 0', () => {
      const skipped = buildSkippedGoalsRecord();
      expect(skipped.id).toBe('active');
      expect(skipped.dailyCalories).toBe(2000);
      expect(skipped.onboardingDismissedAt).toBeGreaterThan(0);
      expect(skipped.onboardingCompletedAt).toBeUndefined();
      expect(skipped.updatedAt).toBeGreaterThan(0);
    });

    it('saves, loads, and clears onboarding drafts in localStorage safely', () => {
      const draft: OnboardingDraft = {
        ...createDefaultOnboardingDraft(),
        step: 3,
        unitSystem: 'imperial',
        goalType: 'gain',
        goalDeltaKcal: 200,
      };

      saveOnboardingDraft(draft);
      expect(window.localStorage.getItem(ONBOARDING_DRAFT_STORAGE_KEY)).toBeTruthy();

      const loaded = loadOnboardingDraft();
      expect(loaded?.step).toBe(3);
      expect(loaded?.unitSystem).toBe('imperial');
      expect(loaded?.goalType).toBe('gain');
      expect(loaded?.goalDeltaKcal).toBe(200);

      clearOnboardingDraft();
      expect(loadOnboardingDraft()).toBeNull();

      // Handles corrupted JSON gracefully
      window.localStorage.setItem(ONBOARDING_DRAFT_STORAGE_KEY, '{bad-json');
      expect(loadOnboardingDraft()).toBeNull();
    });
  });
});
