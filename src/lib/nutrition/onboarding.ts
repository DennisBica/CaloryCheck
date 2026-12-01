import type { OpenCaloryDB } from '@/lib/db/opencalory-db';
import {
  calculateMifflinStJeorTargets,
  DEFAULT_RDA_MICROS,
} from '@/lib/nutrition/goals';
import {
  resolveUnitSystem,
  type UnitSystem,
} from '@/lib/nutrition/unit-conversion';
import type { UserGoals, UserProfile } from '@/types/nutrition';

export const ONBOARDING_DISMISSED_STORAGE_KEY = 'opencalory:onboarding-dismissed';
export const ONBOARDING_DRAFT_STORAGE_KEY = 'opencalory:onboarding-draft:v1';

export type OnboardingGoalType = 'lose' | 'maintain' | 'gain';

export interface OnboardingPaceOption {
  id: string;
  deltaKcal: number;
  label: string;
  badge: string;
  description: string;
}

export interface OnboardingGoalOption {
  id: OnboardingGoalType;
  title: string;
  subtitle: string;
  defaultDeltaKcal: number;
  paces: readonly OnboardingPaceOption[];
}

export const ONBOARDING_GOALS: readonly OnboardingGoalOption[] = [
  {
    id: 'lose',
    title: 'Lose weight',
    subtitle: 'Steady progress without feeling deprived',
    defaultDeltaKcal: -250,
    paces: [
      {
        id: 'easy-cut',
        deltaKcal: -250,
        label: 'Easy & gentle',
        badge: '−250 kcal/day',
        description: 'Barely notice the change — about 0.25 kg (0.5 lb) per week',
      },
      {
        id: 'steady-cut',
        deltaKcal: -500,
        label: 'Steady progress',
        badge: '−500 kcal/day',
        description: 'A classic sustainable pace — about 0.5 kg (1 lb) per week',
      },
    ],
  },
  {
    id: 'maintain',
    title: 'Maintain & feel great',
    subtitle: 'Stay energized and keep your weight steady',
    defaultDeltaKcal: 0,
    paces: [
      {
        id: 'maintain',
        deltaKcal: 0,
        label: 'Stay balanced',
        badge: '0 kcal/day',
        description: 'Matched to your everyday energy needs',
      },
    ],
  },
  {
    id: 'gain',
    title: 'Build muscle',
    subtitle: 'Fuel strength, recovery, and gradual gains',
    defaultDeltaKcal: 200,
    paces: [
      {
        id: 'lean-gain',
        deltaKcal: 200,
        label: 'Gradual build',
        badge: '+200 kcal/day',
        description: 'Gentle extra fuel for strength and energy',
      },
      {
        id: 'steady-gain',
        deltaKcal: 350,
        label: 'Steady build',
        badge: '+350 kcal/day',
        description: 'Extra daily fuel for regular workouts or a fast metabolism',
      },
    ],
  },
] as const;

export interface OnboardingActivityPreset {
  value: number;
  title: string;
  subtitle: string;
}

export const ONBOARDING_ACTIVITY_PRESETS: readonly OnboardingActivityPreset[] = [
  {
    value: 1.2,
    title: 'Mostly desk-based',
    subtitle: 'Sitting most of the day, light walking around home or office',
  },
  {
    value: 1.375,
    title: 'Lightly active',
    subtitle: 'Daily walks, light chores, or 1–2 casual workouts a week',
  },
  {
    value: 1.55,
    title: 'Active',
    subtitle: 'On your feet often or 3–5 workouts a week',
  },
  {
    value: 1.725,
    title: 'Very active',
    subtitle: 'Physical job, daily sports, or intense regular training',
  },
] as const;

export const ONBOARDING_DIETARY_PRESETS = [
  { id: 'balanced', label: 'Balanced' },
  { id: 'high_protein', label: 'High protein' },
  { id: 'vegetarian', label: 'Vegetarian' },
  { id: 'vegan', label: 'Vegan' },
  { id: 'pescatarian', label: 'Pescatarian' },
  { id: 'low_carb', label: 'Lower carb' },
  { id: 'halal', label: 'Halal' },
  { id: 'gluten_free', label: 'Gluten-free' },
] as const;

export const ONBOARDING_ALLERGY_PRESETS = [
  { id: 'dairy', label: 'Dairy' },
  { id: 'eggs', label: 'Eggs' },
  { id: 'peanuts', label: 'Peanuts' },
  { id: 'tree_nuts', label: 'Tree nuts' },
  { id: 'soy', label: 'Soy' },
  { id: 'shellfish', label: 'Shellfish' },
  { id: 'wheat_gluten', label: 'Wheat / Gluten' },
] as const;

export interface OnboardingDraft {
  step: number;
  unitSystem: UnitSystem;
  goalType: OnboardingGoalType;
  goalDeltaKcal: number;
  sex: 'male' | 'female';
  age: number;
  weightKg: number;
  heightCm: number;
  activityMultiplier: number;
  proteinPerKg: number;
  dietaryPreferences: string[];
  allergies: string[];
  dietaryNote: string;
  customCalories?: number | null;
  customProteinG?: number | null;
}

export function createDefaultOnboardingDraft(): OnboardingDraft {
  return {
    step: 1,
    unitSystem: 'metric',
    goalType: 'maintain',
    goalDeltaKcal: 0,
    sex: 'female',
    age: 30,
    weightKg: 70,
    heightCm: 170,
    activityMultiplier: 1.375,
    proteinPerKg: 1.8,
    dietaryPreferences: [],
    allergies: [],
    dietaryNote: '',
    customCalories: null,
    customProteinG: null,
  };
}

function inferGoalTypeFromDelta(delta: number): OnboardingGoalType {
  if (delta < 0) return 'lose';
  if (delta > 0) return 'gain';
  return 'maintain';
}

function snapActivityMultiplier(multiplier: number): number {
  let closest = ONBOARDING_ACTIVITY_PRESETS[0].value;
  let minDiff = Math.abs(multiplier - closest);
  for (const preset of ONBOARDING_ACTIVITY_PRESETS) {
    const diff = Math.abs(multiplier - preset.value);
    if (diff < minDiff) {
      minDiff = diff;
      closest = preset.value;
    }
  }
  return closest;
}

function snapGoalDeltaForType(
  goalType: OnboardingGoalType,
  deltaKcal: number
): number {
  const goalOption =
    ONBOARDING_GOALS.find((g) => g.id === goalType) ?? ONBOARDING_GOALS[1];
  let closest = goalOption.paces[0]?.deltaKcal ?? goalOption.defaultDeltaKcal;
  let minDiff = Math.abs(deltaKcal - closest);
  for (const pace of goalOption.paces) {
    const diff = Math.abs(deltaKcal - pace.deltaKcal);
    if (diff < minDiff) {
      minDiff = diff;
      closest = pace.deltaKcal;
    }
  }
  return closest;
}

export function buildDraftFromExistingGoals(
  goals?: UserGoals | null
): OnboardingDraft {
  const base = createDefaultOnboardingDraft();
  if (!goals) return base;

  const profile = goals.profile;
  const resolvedDelta = goals.goalDeltaKcal ?? profile?.goalDeltaKcal ?? 0;
  const goalType = inferGoalTypeFromDelta(resolvedDelta);
  const snappedDelta = snapGoalDeltaForType(goalType, resolvedDelta);

  return {
    ...base,
    step: 1,
    unitSystem: resolveUnitSystem(goals),
    goalType,
    goalDeltaKcal: snappedDelta,
    sex: profile?.sex === 'male' ? 'male' : profile?.sex === 'female' ? 'female' : base.sex,
    age:
      typeof profile?.age === 'number' && Number.isFinite(profile.age) && profile.age > 0
        ? profile.age
        : base.age,
    weightKg:
      typeof profile?.weightKg === 'number' &&
      Number.isFinite(profile.weightKg) &&
      profile.weightKg > 0
        ? profile.weightKg
        : base.weightKg,
    heightCm:
      typeof profile?.heightCm === 'number' &&
      Number.isFinite(profile.heightCm) &&
      profile.heightCm > 0
        ? profile.heightCm
        : base.heightCm,
    activityMultiplier:
      typeof profile?.activityMultiplier === 'number' &&
      Number.isFinite(profile.activityMultiplier) &&
      profile.activityMultiplier > 0
        ? snapActivityMultiplier(profile.activityMultiplier)
        : base.activityMultiplier,
    proteinPerKg:
      typeof profile?.proteinPerKg === 'number' &&
      Number.isFinite(profile.proteinPerKg) &&
      profile.proteinPerKg > 0
        ? profile.proteinPerKg
        : base.proteinPerKg,
    dietaryPreferences: Array.isArray(profile?.dietaryPreferences)
      ? [...profile.dietaryPreferences]
      : [],
    allergies: Array.isArray(profile?.allergies) ? [...profile.allergies] : [],
    dietaryNote: typeof profile?.dietaryNote === 'string' ? profile.dietaryNote : '',
    customCalories: null,
    customProteinG: null,
  };
}

function sanitizeStringList(list: string[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of list) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  return cleaned;
}

export function previewTargetsFromDraft(
  draft: OnboardingDraft
): Pick<UserGoals, 'dailyCalories' | 'proteinG' | 'carbsG' | 'fatG' | 'fiberG'> & {
  isCustomTweaked: boolean;
} {
  const baseTargets = calculateMifflinStJeorTargets({
    sex: draft.sex,
    age: draft.age,
    weightKg: draft.weightKg,
    heightCm: draft.heightCm,
    activityMultiplier: draft.activityMultiplier,
    goalDeltaKcal: draft.goalDeltaKcal,
    proteinPerKg: draft.proteinPerKg,
  });

  const hasCustomCal =
    typeof draft.customCalories === 'number' &&
    Number.isFinite(draft.customCalories) &&
    draft.customCalories >= 500;
  const hasCustomPro =
    typeof draft.customProteinG === 'number' &&
    Number.isFinite(draft.customProteinG) &&
    draft.customProteinG > 0;

  if (!hasCustomCal && !hasCustomPro) {
    return { ...baseTargets, isCustomTweaked: false };
  }

  const dailyCalories = Math.round(
    hasCustomCal ? (draft.customCalories as number) : baseTargets.dailyCalories
  );
  const proteinG = Math.round(
    hasCustomPro ? (draft.customProteinG as number) : baseTargets.proteinG
  );
  const fatG = Math.round(Math.max(0, dailyCalories * 0.25) / 9);
  const remainingKcal = Math.max(0, dailyCalories - proteinG * 4 - fatG * 9);
  const carbsG = Math.round(remainingKcal / 4);
  const fiberG = Math.max(0, Math.round((dailyCalories / 1000) * 14));

  return {
    dailyCalories,
    proteinG,
    carbsG,
    fatG,
    fiberG,
    isCustomTweaked: true,
  };
}

export function buildGoalsFromOnboardingDraft(
  draft: OnboardingDraft,
  existingGoals?: UserGoals | null
): UserGoals {
  const now = Date.now();
  const preview = previewTargetsFromDraft(draft);
  const unitSystem: UnitSystem =
    draft.unitSystem === 'imperial' ? 'imperial' : 'metric';
  const weightUnit: 'kg' | 'lb' = unitSystem === 'imperial' ? 'lb' : 'kg';

  const dietaryPreferences = sanitizeStringList(draft.dietaryPreferences);
  const allergies = sanitizeStringList(draft.allergies);
  const trimmedNote = typeof draft.dietaryNote === 'string' ? draft.dietaryNote.trim() : '';

  const profile: UserProfile = {
    ...(existingGoals?.profile ?? {}),
    sex: draft.sex,
    age: draft.age,
    weightKg: Number(draft.weightKg.toFixed(2)),
    heightCm: Number(draft.heightCm.toFixed(1)),
    activityMultiplier: draft.activityMultiplier,
    goalDeltaKcal: draft.goalDeltaKcal,
    proteinPerKg: draft.proteinPerKg,
    dietaryPreferences: dietaryPreferences.length > 0 ? dietaryPreferences : undefined,
    allergies: allergies.length > 0 ? allergies : undefined,
    dietaryNote: trimmedNote.length > 0 ? trimmedNote : undefined,
  };

  return {
    ...(existingGoals ?? {}),
    id: 'active',
    dailyCalories: preview.dailyCalories,
    proteinG: preview.proteinG,
    carbsG: preview.carbsG,
    fatG: preview.fatG,
    fiberG: preview.fiberG,
    micronutrientTargets: existingGoals?.micronutrientTargets
      ? { ...existingGoals.micronutrientTargets }
      : { ...DEFAULT_RDA_MICROS },
    mealSlots: existingGoals?.mealSlots ? [...existingGoals.mealSlots] : [],
    targetMode: preview.isCustomTweaked ? 'custom' : 'calculator',
    goalDeltaKcal: draft.goalDeltaKcal,
    weeklyCyclingEnabled: false,
    weeklySchedule: undefined,
    unitSystem,
    weightUnit,
    profile,
    onboardingCompletedAt: now,
    onboardingDismissedAt: undefined,
    updatedAt: now,
  };
}

export function buildSkippedGoalsRecord(
  existingGoals?: UserGoals | null
): UserGoals {
  const now = Date.now();
  const unitSystem = resolveUnitSystem(existingGoals);
  const weightUnit: 'kg' | 'lb' = unitSystem === 'imperial' ? 'lb' : 'kg';

  return {
    ...(existingGoals ?? {}),
    id: 'active',
    dailyCalories: existingGoals?.dailyCalories ?? 2000,
    proteinG: existingGoals?.proteinG ?? 150,
    carbsG: existingGoals?.carbsG ?? 200,
    fatG: existingGoals?.fatG ?? 65,
    fiberG: existingGoals?.fiberG ?? 30,
    micronutrientTargets: existingGoals?.micronutrientTargets
      ? { ...existingGoals.micronutrientTargets }
      : { ...DEFAULT_RDA_MICROS },
    mealSlots: existingGoals?.mealSlots ? [...existingGoals.mealSlots] : [],
    targetMode: existingGoals?.targetMode ?? 'calculator',
    goalDeltaKcal: existingGoals?.goalDeltaKcal ?? 0,
    unitSystem,
    weightUnit,
    onboardingDismissedAt: now,
    updatedAt: now,
  };
}

export function isOnboardingDismissedLocally(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingDismissedLocally(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, '1');
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

export function clearOnboardingDismissedLocally(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(ONBOARDING_DISMISSED_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Determines whether the guided onboarding wizard should auto-open on boot.
 * Guarantees v0.2.x upgraders with existing logs, weigh-ins, recipes, or
 * customized targets are never interrupted.
 */
export async function shouldAutoOpenOnboarding(
  dbInstance: OpenCaloryDB
): Promise<boolean> {
  if (isOnboardingDismissedLocally()) {
    return false;
  }

  const [goals, foodLogCount, weightLogCount, recipeCount] = await Promise.all([
    dbInstance.userGoals.get('active'),
    dbInstance.foodLogs.count(),
    dbInstance.weightLogs.count(),
    dbInstance.customRecipes.count(),
  ]);

  if (foodLogCount > 0 || weightLogCount > 0 || recipeCount > 0) {
    return false;
  }

  if (goals) {
    if (goals.onboardingCompletedAt || goals.onboardingDismissedAt) {
      return false;
    }
    if (goals.updatedAt > 0 || Boolean(goals.profile)) {
      return false;
    }
  }

  return true;
}

export function saveOnboardingDraft(draft: OnboardingDraft): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      ONBOARDING_DRAFT_STORAGE_KEY,
      JSON.stringify(draft)
    );
  } catch {
    // Ignore storage errors
  }
}

export function loadOnboardingDraft(): OnboardingDraft | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(ONBOARDING_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OnboardingDraft> | null;
    if (!parsed || typeof parsed !== 'object') return null;

    const defaults = createDefaultOnboardingDraft();
    return {
      ...defaults,
      step:
        typeof parsed.step === 'number' && parsed.step >= 1 && parsed.step <= 5
          ? Math.round(parsed.step)
          : defaults.step,
      unitSystem: parsed.unitSystem === 'imperial' ? 'imperial' : 'metric',
      goalType:
        parsed.goalType === 'lose' ||
        parsed.goalType === 'maintain' ||
        parsed.goalType === 'gain'
          ? parsed.goalType
          : defaults.goalType,
      goalDeltaKcal:
        typeof parsed.goalDeltaKcal === 'number' && Number.isFinite(parsed.goalDeltaKcal)
          ? parsed.goalDeltaKcal
          : defaults.goalDeltaKcal,
      sex: parsed.sex === 'male' ? 'male' : 'female',
      age:
        typeof parsed.age === 'number' && Number.isFinite(parsed.age) && parsed.age > 0
          ? parsed.age
          : defaults.age,
      weightKg:
        typeof parsed.weightKg === 'number' &&
        Number.isFinite(parsed.weightKg) &&
        parsed.weightKg > 0
          ? parsed.weightKg
          : defaults.weightKg,
      heightCm:
        typeof parsed.heightCm === 'number' &&
        Number.isFinite(parsed.heightCm) &&
        parsed.heightCm > 0
          ? parsed.heightCm
          : defaults.heightCm,
      activityMultiplier:
        typeof parsed.activityMultiplier === 'number' &&
        Number.isFinite(parsed.activityMultiplier) &&
        parsed.activityMultiplier > 0
          ? parsed.activityMultiplier
          : defaults.activityMultiplier,
      proteinPerKg:
        typeof parsed.proteinPerKg === 'number' &&
        Number.isFinite(parsed.proteinPerKg) &&
        parsed.proteinPerKg > 0
          ? parsed.proteinPerKg
          : defaults.proteinPerKg,
      dietaryPreferences: sanitizeStringList(parsed.dietaryPreferences),
      allergies: sanitizeStringList(parsed.allergies),
      dietaryNote: typeof parsed.dietaryNote === 'string' ? parsed.dietaryNote : '',
      customCalories:
        typeof parsed.customCalories === 'number' &&
        Number.isFinite(parsed.customCalories)
          ? parsed.customCalories
          : null,
      customProteinG:
        typeof parsed.customProteinG === 'number' &&
        Number.isFinite(parsed.customProteinG)
          ? parsed.customProteinG
          : null,
    };
  } catch {
    return null;
  }
}

export function clearOnboardingDraft(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(ONBOARDING_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
