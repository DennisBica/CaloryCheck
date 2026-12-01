import type { UnitSystem, UserGoals } from '@/types/nutrition';

export type { UnitSystem };

export const KG_TO_LB = 2.2046226218;
export const CM_PER_INCH = 2.54;

export function kgToLb(kg: number): number {
  if (!Number.isFinite(kg)) return 0;
  return kg * KG_TO_LB;
}

export function lbToKg(lb: number): number {
  if (!Number.isFinite(lb)) return 0;
  return lb / KG_TO_LB;
}

export function cmToFeetInches(cm: number): { feet: number; inches: number } {
  if (!Number.isFinite(cm) || cm <= 0) {
    return { feet: 0, inches: 0 };
  }
  const totalInches = Math.max(0, Math.round(cm / CM_PER_INCH));
  return {
    feet: Math.floor(totalInches / 12),
    inches: totalInches % 12,
  };
}

export function feetInchesToCm(feet: number, inches: number): number {
  const safeFeet = Number.isFinite(feet) ? feet : 0;
  const safeInches = Number.isFinite(inches) ? inches : 0;
  return Math.max(0, (safeFeet * 12 + safeInches) * CM_PER_INCH);
}

export function formatWeight(
  weightKg: number,
  unit: 'kg' | 'lb',
  decimals = 1
): string {
  const safeKg = Number.isFinite(weightKg) ? weightKg : 0;
  const value = unit === 'lb' ? kgToLb(safeKg) : safeKg;
  return `${value.toFixed(decimals)} ${unit}`;
}

export function formatHeight(heightCm: number, unitSystem: UnitSystem): string {
  const safeCm = Number.isFinite(heightCm) && heightCm > 0 ? heightCm : 0;
  if (unitSystem === 'imperial') {
    const { feet, inches } = cmToFeetInches(safeCm);
    return `${feet} ft ${inches} in`;
  }
  return `${Math.round(safeCm)} cm`;
}

export function resolveUnitSystem(
  goals?: Pick<UserGoals, 'unitSystem' | 'weightUnit'> | null
): UnitSystem {
  if (goals?.unitSystem === 'imperial' || goals?.unitSystem === 'metric') {
    return goals.unitSystem;
  }
  if (goals?.weightUnit === 'lb') {
    return 'imperial';
  }
  return 'metric';
}
