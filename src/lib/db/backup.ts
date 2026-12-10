import { z } from 'zod';
import { db } from './opencalory-db';
import { isCloudSyncEnabled, syncWithCentralDb } from './cloud-sync';
import type { CustomRecipe, FoodItem, FoodLogEntry, PinnedFood, UserGoals, WeightLogEntry } from '@/types/nutrition';

export const MacroNutrientsSchema = z.object({
  calories: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), fiber: z.number(),
});
export const MicronutrientsSchema = z.record(z.string(), z.number().optional()).default({});

const FOOD_ITEM_SOURCES = ['staple', 'usda', 'off', 'catalog', 'fatsecret', 'edamam', 'nutritionix', 'custom_barcode', 'custom_food'] as const;
export const FoodSourceSchema = z.enum([...FOOD_ITEM_SOURCES, 'ai_scan', 'quick_add', 'recipe']);

export const FoodLogEntrySchema = z.object({
  id: z.string(), date: z.string(), mealSlot: z.string().optional(), foodId: z.string(),
  name: z.string(), source: FoodSourceSchema, amount: z.number(), unit: z.string(),
  nutritionSnapshot: MacroNutrientsSchema.extend({ micros: MicronutrientsSchema }),
  note: z.string().optional(), createdAt: z.number(),
});

export const FoodServingOptionSchema = z.object({
  id: z.string(), label: z.string(), unit: z.string(), grams: z.number(), defaultAmount: z.number().optional(),
});

export const FoodItemSchema = z.object({
  id: z.string(), barcode: z.string().nullable().optional(), source: z.enum(FOOD_ITEM_SOURCES),
  accuracyTier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  category: z.string().optional(), aliases: z.array(z.string()).optional(),
  name: z.string(), brand: z.string().optional(), region: z.string().optional(),
  basis: z.enum(['per100g', 'per100ml', 'perServing']), servingSize: z.number(), servingUnit: z.string(),
  servingWeightGrams: z.number().optional(), servingOptions: z.array(FoodServingOptionSchema).optional(),
  nutrientsPerBasis: MacroNutrientsSchema, micronutrientsPerBasis: MicronutrientsSchema, updatedAt: z.number(),
});

export const CustomRecipeIngredientSchema = z.object({
  foodId: z.string(), name: z.string(), amount: z.number(), unit: z.string(),
  nutritionSnapshot: MacroNutrientsSchema.extend({ micros: MicronutrientsSchema }),
  gramWeight: z.number().optional(), gramsPerUnit: z.number().optional(), servingSize: z.number().optional(),
  baseBasis: z.enum(['per100g', 'per100ml', 'perServing']).optional(),
  baseNutrients: MacroNutrientsSchema.optional(), baseMicros: MicronutrientsSchema.optional(),
});

export const CustomRecipeSchema = z.object({
  id: z.string(), name: z.string(), ingredients: z.array(CustomRecipeIngredientSchema),
  basis: z.enum(['per100g', 'perServing']), totalGrams: z.number(),
  cookedWeightGrams: z.number().nullable().optional(),
  nutrientsPerBasis: MacroNutrientsSchema, micronutrientsPerBasis: MicronutrientsSchema,
  defaultServings: z.number(), createdAt: z.number(),
});

export const MealSlotConfigSchema = z.object({ id: z.string(), name: z.string(), weightPct: z.number() });
export const DailyMacroTargetsSchema = z.object({
  calories: z.number(), proteinG: z.number(), carbsG: z.number(), fatG: z.number(), fiberG: z.number(),
});
export const WeeklyScheduleSchema = z.object({
  mon: DailyMacroTargetsSchema, tue: DailyMacroTargetsSchema, wed: DailyMacroTargetsSchema,
  thu: DailyMacroTargetsSchema, fri: DailyMacroTargetsSchema, sat: DailyMacroTargetsSchema, sun: DailyMacroTargetsSchema,
});
export const UserProfileSchema = z.object({
  sex: z.enum(['male', 'female']), age: z.number(), weightKg: z.number(), heightCm: z.number(),
  activityMultiplier: z.number(), goalDeltaKcal: z.number(), proteinPerKg: z.number(),
  dietaryPreferences: z.array(z.string()).optional(), allergies: z.array(z.string()).optional(), dietaryNote: z.string().optional(),
});
export const UserGoalsSchema = z.object({
  id: z.string(), dailyCalories: z.number(), proteinG: z.number(), carbsG: z.number(), fatG: z.number(), fiberG: z.number(),
  micronutrientTargets: z.record(z.string(), z.number().optional()).default({}),
  mealSlots: z.array(MealSlotConfigSchema).optional(), targetMode: z.enum(['calculator', 'custom']).optional(),
  goalDeltaKcal: z.number().optional(), weeklyCyclingEnabled: z.boolean().optional(),
  weeklySchedule: WeeklyScheduleSchema.optional(), weightUnit: z.enum(['kg', 'lb']).optional(),
  unitSystem: z.enum(['metric', 'imperial']).optional(), onboardingCompletedAt: z.number().optional(),
  onboardingDismissedAt: z.number().optional(), lastCheckInAt: z.number().optional(),
  lastCheckInDismissedAt: z.number().optional(), profile: UserProfileSchema.optional(), updatedAt: z.number(),
});
export const WeightLogEntrySchema = z.object({
  id: z.string(), date: z.string(), weightKg: z.number(), note: z.string().optional(),
  source: z.enum(['manual', 'apple_health']), recordedAt: z.string(), createdAt: z.number(), updatedAt: z.number(),
});
export const PinnedFoodSchema = z.object({
  id: z.string(), kind: z.enum(['food', 'recipe']), refId: z.string(), pinnedAt: z.number(),
});
export const SyncTableNameSchema = z.enum(['foodLogs', 'foodsCache', 'customRecipes', 'userGoals', 'weightLogs', 'pinnedFoods']);
export const SyncTombstoneSchema = z.object({
  id: z.string(), tableName: SyncTableNameSchema, recordId: z.string(), deletedAt: z.number(),
});

const V1_TABLES = {
  foodLogs: z.array(FoodLogEntrySchema).default([]),
  foodsCache: z.array(FoodItemSchema).default([]),
  customRecipes: z.array(CustomRecipeSchema).default([]),
  userGoals: z.array(UserGoalsSchema).default([]),
};
const V2_TABLES = {
  ...V1_TABLES,
  weightLogs: z.array(WeightLogEntrySchema).default([]),
  pinnedFoods: z.array(PinnedFoodSchema).default([]),
};

export const CentralTablesSyncSchema = z.object({ ...V2_TABLES, tombstones: z.array(SyncTombstoneSchema).default([]) });
export const OpenCaloryBackupV1Schema = z.object({ version: z.literal(1), exportedAt: z.number(), tables: z.object(V1_TABLES) });
export const OpenCaloryBackupV2Schema = z.object({ version: z.literal(2), exportedAt: z.number(), tables: z.object(V2_TABLES) });
export const OpenCaloryBackupSchema = z.discriminatedUnion('version', [OpenCaloryBackupV1Schema, OpenCaloryBackupV2Schema]);

export type OpenCaloryBackup = z.infer<typeof OpenCaloryBackupSchema>;
export type OpenCaloryBackupV2 = z.infer<typeof OpenCaloryBackupV2Schema>;

export interface ImportBackupResult {
  importedCounts: {
    foodLogs: number; foodsCache: number; customRecipes: number;
    userGoals: number; weightLogs: number; pinnedFoods: number; [key: string]: number;
  };
  syncPending?: boolean;
}

export const LAST_BACKUP_STORAGE_KEY = 'calorycheck_last_backup_at';
export const BACKUP_REMINDER_SNOOZE_KEY = 'calorycheck_backup_reminder_snooze_until';
export const BACKUP_REMINDER_INTERVAL_DAYS = 7;
export const BACKUP_REMINDER_INTERVAL_MS = BACKUP_REMINDER_INTERVAL_DAYS * 24 * 60 * 60 * 1000;
export const BACKUP_REMINDER_SNOOZE_MS = 24 * 60 * 60 * 1000;

export interface BackupReminderSnapshot {
  hydrated: boolean;
  lastBackupAt: number | null;
  snoozeUntil: number | null;
}

const SERVER_BACKUP_REMINDER_SNAPSHOT: BackupReminderSnapshot = {
  hydrated: false,
  lastBackupAt: null,
  snoozeUntil: null,
};

type BackupReminderListener = () => void;
const backupReminderListeners = new Set<BackupReminderListener>();
let backupStorageListenerAttached = false;
let cachedBackupReminderSnapshot: BackupReminderSnapshot = {
  hydrated: true,
  lastBackupAt: null,
  snoozeUntil: null,
};

function readStoredTimestamp(key: string): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredTimestamp(key: string, value: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, String(Math.floor(value)));
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

function removeStoredKey(key: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function notifyBackupReminderListeners(): void {
  for (const listener of backupReminderListeners) {
    listener();
  }
}

function handleBackupStorageEvent(event: StorageEvent): void {
  if (
    event.key === null ||
    event.key === LAST_BACKUP_STORAGE_KEY ||
    event.key === BACKUP_REMINDER_SNOOZE_KEY
  ) {
    notifyBackupReminderListeners();
  }
}

export function subscribeBackupReminderState(listener: BackupReminderListener): () => void {
  backupReminderListeners.add(listener);
  if (
    typeof window !== 'undefined' &&
    !backupStorageListenerAttached &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', handleBackupStorageEvent);
    backupStorageListenerAttached = true;
  }
  return () => {
    backupReminderListeners.delete(listener);
    if (
      backupReminderListeners.size === 0 &&
      backupStorageListenerAttached &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('storage', handleBackupStorageEvent);
      backupStorageListenerAttached = false;
    }
  };
}

export function getLastBackupAt(): number | null {
  return readStoredTimestamp(LAST_BACKUP_STORAGE_KEY);
}

export function getBackupReminderSnoozeUntil(): number | null {
  return readStoredTimestamp(BACKUP_REMINDER_SNOOZE_KEY);
}

export function recordBackupExportTimestamp(timestamp: number = Date.now()): void {
  writeStoredTimestamp(LAST_BACKUP_STORAGE_KEY, timestamp);
  removeStoredKey(BACKUP_REMINDER_SNOOZE_KEY);
  notifyBackupReminderListeners();
}

export function snoozeBackupReminder(now: number = Date.now()): void {
  writeStoredTimestamp(BACKUP_REMINDER_SNOOZE_KEY, now + BACKUP_REMINDER_SNOOZE_MS);
  notifyBackupReminderListeners();
}

export function getBackupReminderSnapshot(): BackupReminderSnapshot {
  const lastBackupAt = getLastBackupAt();
  const snoozeUntil = getBackupReminderSnoozeUntil();
  if (
    cachedBackupReminderSnapshot.hydrated &&
    cachedBackupReminderSnapshot.lastBackupAt === lastBackupAt &&
    cachedBackupReminderSnapshot.snoozeUntil === snoozeUntil
  ) {
    return cachedBackupReminderSnapshot;
  }
  cachedBackupReminderSnapshot = {
    hydrated: true,
    lastBackupAt,
    snoozeUntil,
  };
  return cachedBackupReminderSnapshot;
}

export function getBackupReminderServerSnapshot(): BackupReminderSnapshot {
  return SERVER_BACKUP_REMINDER_SNAPSHOT;
}

export function evaluateBackupReminder(params: {
  hasLoggedData: boolean;
  lastBackupAt: number | null;
  snoozeUntil: number | null;
  now?: number;
}): { visible: boolean; daysSinceLastBackup: number | null } {
  const now = params.now ?? Date.now();
  const daysSinceLastBackup =
    params.lastBackupAt !== null
      ? Math.max(0, Math.floor((now - params.lastBackupAt) / (24 * 60 * 60 * 1000)))
      : null;

  if (!params.hasLoggedData) {
    return { visible: false, daysSinceLastBackup };
  }

  if (params.snoozeUntil !== null && now < params.snoozeUntil) {
    return { visible: false, daysSinceLastBackup };
  }

  if (params.lastBackupAt === null) {
    return { visible: true, daysSinceLastBackup: null };
  }

  return {
    visible: now - params.lastBackupAt >= BACKUP_REMINDER_INTERVAL_MS,
    daysSinceLastBackup,
  };
}

export async function exportBackupJson(): Promise<string> {
  const [foodLogs, foodsCache, customRecipes, userGoals, weightLogs, pinnedFoods] = await Promise.all([
    db.foodLogs.toArray(), db.foodsCache.toArray(), db.customRecipes.toArray(),
    db.userGoals.toArray(), db.weightLogs.toArray(), db.pinnedFoods.toArray(),
  ]);
  const exportedAt = Date.now();
  const json = JSON.stringify({
    version: 2, exportedAt,
    tables: { foodLogs, foodsCache, customRecipes, userGoals, weightLogs, pinnedFoods },
  } satisfies OpenCaloryBackupV2, null, 2);
  recordBackupExportTimestamp(exportedAt);
  return json;
}

export async function importBackupJson(rawJson: string, mode: 'replace' | 'merge'): Promise<ImportBackupResult> {
  let parsed: unknown;
  try { parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson; }
  catch (err) { throw new Error(`Failed to parse backup JSON: ${err instanceof Error ? err.message : String(err)}`); }

  const validated = OpenCaloryBackupSchema.parse(parsed);
  const { foodLogs, foodsCache, customRecipes, userGoals } = validated.tables;
  const weightLogs = validated.version === 2 ? validated.tables.weightLogs : [];
  const pinnedFoods = validated.version === 2 ? validated.tables.pinnedFoods : [];
  const importedCounts = { foodLogs: foodLogs.length, foodsCache: foodsCache.length, customRecipes: customRecipes.length, userGoals: 0, weightLogs: 0, pinnedFoods: pinnedFoods.length };

  const allTables = [db.foodLogs, db.foodsCache, db.customRecipes, db.userGoals, db.weightLogs, db.pinnedFoods, db.tombstones];
  await db.transaction('rw', allTables, async () => {
    if (mode === 'replace') {
      await Promise.all(allTables.map((t) => t.clear()));
      if (foodLogs.length) await db.foodLogs.bulkPut(foodLogs as FoodLogEntry[]);
      if (foodsCache.length) await db.foodsCache.bulkPut(foodsCache as FoodItem[]);
      if (customRecipes.length) await db.customRecipes.bulkPut(customRecipes as CustomRecipe[]);
      if (userGoals.length) await db.userGoals.bulkPut(userGoals as UserGoals[]);
      if (weightLogs.length) await db.weightLogs.bulkPut(weightLogs as WeightLogEntry[]);
      if (pinnedFoods.length) await db.pinnedFoods.bulkPut(pinnedFoods as PinnedFood[]);
      importedCounts.userGoals = userGoals.length;
      importedCounts.weightLogs = weightLogs.length;
    } else {
      if (foodLogs.length) await db.foodLogs.bulkPut(foodLogs as FoodLogEntry[]);
      if (foodsCache.length) await db.foodsCache.bulkPut(foodsCache as FoodItem[]);
      if (customRecipes.length) await db.customRecipes.bulkPut(customRecipes as CustomRecipe[]);
      if (pinnedFoods.length) await db.pinnedFoods.bulkPut(pinnedFoods as PinnedFood[]);
      for (const g of userGoals) {
        const existing = await db.userGoals.get(g.id);
        if (!existing || g.updatedAt > existing.updatedAt) { await db.userGoals.put(g as UserGoals); importedCounts.userGoals++; }
      }
      for (const w of weightLogs) {
        const existing = await db.weightLogs.get(w.id);
        if (!existing || w.updatedAt > existing.updatedAt) { await db.weightLogs.put(w as WeightLogEntry); importedCounts.weightLogs++; }
      }
    }
  });

  let syncPending = false;
  if (isCloudSyncEnabled()) {
    try { await syncWithCentralDb(db, { forcePushMode: mode }); }
    catch { syncPending = true; }
  }
  return syncPending ? { importedCounts, syncPending } : { importedCounts };
}
