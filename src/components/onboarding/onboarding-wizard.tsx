'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Armchair,
  ArrowRight,
  Bike,
  Check,
  CheckCircle2,
  ChevronLeft,
  Droplets,
  Dumbbell,
  Flame,
  Footprints,
  Globe,
  Leaf,
  Ruler,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TrendingDown,
  Wheat,
} from 'lucide-react';
import { db } from '@/lib/db/opencalory-db';
import { isCloudSyncEnabled, syncWithCentralDb } from '@/lib/db/cloud-sync';
import { useLocalOnlyConfig } from '@/lib/config/local-only';
import {
  cmToFeetInches,
  feetInchesToCm,
  kgToLb,
  lbToKg,
  type UnitSystem,
} from '@/lib/nutrition/unit-conversion';
import {
  ONBOARDING_ACTIVITY_PRESETS,
  ONBOARDING_ALLERGY_PRESETS,
  ONBOARDING_DIETARY_PRESETS,
  ONBOARDING_GOALS,
  buildDraftFromExistingGoals,
  buildGoalsFromOnboardingDraft,
  buildSkippedGoalsRecord,
  clearOnboardingDismissedLocally,
  clearOnboardingDraft,
  createDefaultOnboardingDraft,
  loadOnboardingDraft,
  markOnboardingDismissedLocally,
  previewTargetsFromDraft,
  saveOnboardingDraft,
  type OnboardingDraft,
  type OnboardingGoalType,
} from '@/lib/nutrition/onboarding';
import { AnimatedNumber } from '@/components/motion/motion-primitives';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import {
  EASE_EXPRESSIVE,
  SPRING_EXPRESSIVE,
  SPRING_PILL,
  SPRING_SNAPPY,
  isTestEnvironment,
  triggerHaptic,
} from '@/lib/motion';
import type { UserGoals } from '@/types/nutrition';

const TOTAL_STEPS = 5;

const GOAL_ICON_MAP = {
  lose: TrendingDown,
  maintain: Scale,
  gain: Dumbbell,
} as const;

const ACTIVITY_ICON_LIST = [Armchair, Footprints, Bike, Flame] as const;

export interface OnboardingWizardProps {
  open: boolean;
  onClose: () => void;
  initialGoals?: UserGoals | null;
}

function formatWeightForInput(weightKg: number, unitSystem: UnitSystem): string {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return '';
  const val = unitSystem === 'imperial' ? kgToLb(weightKg) : weightKg;
  return String(Number(val.toFixed(1)));
}

function formatCmForInput(heightCm: number): string {
  if (!Number.isFinite(heightCm) || heightCm <= 0) return '';
  return String(Number(heightCm.toFixed(1)));
}

function resolveInitialDraft(initialGoals?: UserGoals | null): OnboardingDraft {
  if (initialGoals && (initialGoals.profile || initialGoals.onboardingCompletedAt)) {
    return buildDraftFromExistingGoals(initialGoals);
  }
  return loadOnboardingDraft() ?? createDefaultOnboardingDraft();
}

export function OnboardingWizard({
  open,
  onClose,
  initialGoals = null,
}: OnboardingWizardProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prefersReduced = useReducedMotion();
  const isTest = isTestEnvironment();
  const noMotion = Boolean(prefersReduced) || isTest;

  const {
    isLocalOnly,
    isLockedByServer,
    allowOnlineFoodSearch,
    setLocalOnly,
    setAllowOnlineFoodSearch,
  } = useLocalOnlyConfig();

  const [draft, setDraft] = useState<OnboardingDraft>(() =>
    resolveInitialDraft(initialGoals)
  );
  const [direction, setDirection] = useState<1 | -1>(1);
  const [ageInput, setAgeInput] = useState<string>(() => String(draft.age));
  const [weightInput, setWeightInput] = useState<string>(() =>
    formatWeightForInput(draft.weightKg, draft.unitSystem)
  );
  const [heightCmInput, setHeightCmInput] = useState<string>(() =>
    formatCmForInput(draft.heightCm)
  );
  const [heightFtInput, setHeightFtInput] = useState<string>(() =>
    String(cmToFeetInches(draft.heightCm).feet)
  );
  const [heightInInput, setHeightInInput] = useState<string>(() =>
    String(cmToFeetInches(draft.heightCm).inches)
  );
  const [tweakCaloriesInput, setTweakCaloriesInput] = useState<string>(() => {
    const initialPreview = previewTargetsFromDraft(draft);
    return String(draft.customCalories ?? initialPreview.dailyCalories);
  });
  const [tweakProteinInput, setTweakProteinInput] = useState<string>(() => {
    const initialPreview = previewTargetsFromDraft(draft);
    return String(draft.customProteinG ?? initialPreview.proteinG);
  });
  const [showQuickTweak, setShowQuickTweak] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const hasNativeShowModal =
    typeof HTMLDialogElement !== 'undefined' &&
    typeof HTMLDialogElement.prototype.showModal === 'function';

  // Use manual focus trap ONLY when native showModal() isn't supported (e.g., jsdom)
  useFocusTrap(panelRef, open && !hasNativeShowModal);

  // Re-hydrate draft each time the wizard opens
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const next = resolveInitialDraft(initialGoals);
      const nextPreview = previewTargetsFromDraft(next);
      setDraft(next);
      setDirection(1);
      setShowQuickTweak(false);
      setAgeInput(String(next.age));
      setWeightInput(formatWeightForInput(next.weightKg, next.unitSystem));
      setHeightCmInput(formatCmForInput(next.heightCm));
      const { feet, inches } = cmToFeetInches(next.heightCm);
      setHeightFtInput(String(feet));
      setHeightInInput(String(inches));
      setTweakCaloriesInput(
        String(next.customCalories ?? nextPreview.dailyCalories)
      );
      setTweakProteinInput(
        String(next.customProteinG ?? nextPreview.proteinG)
      );
    }
    wasOpenRef.current = open;
  }, [open, initialGoals]);

  // Open/close native <dialog> top-layer modal cleanly
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (open) {
      if (hasNativeShowModal) {
        if (!el.open) {
          try {
            el.showModal();
          } catch {
            el.setAttribute('open', '');
          }
        }
      } else {
        el.setAttribute('open', '');
      }
    } else if (el.open) {
      if (typeof el.close === 'function') {
        el.close();
      } else {
        el.removeAttribute('open');
      }
    }
  }, [open, hasNativeShowModal]);

  // Fallback Escape handler ONLY when native showModal() isn't available
  useEffect(() => {
    if (!open || hasNativeShowModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, hasNativeShowModal, onClose]);

  // Persist draft automatically while open so accidental refreshes keep progress
  useEffect(() => {
    if (!open) return;
    saveOnboardingDraft(draft);
  }, [open, draft]);

  const activeGoalOption = useMemo(
    () =>
      ONBOARDING_GOALS.find((g) => g.id === draft.goalType) ??
      ONBOARDING_GOALS[1],
    [draft.goalType]
  );

  const previewTargets = useMemo(() => previewTargetsFromDraft(draft), [draft]);

  const activeActivityPreset = useMemo(
    () =>
      ONBOARDING_ACTIVITY_PRESETS.find(
        (a) => a.value === draft.activityMultiplier
      ) ?? ONBOARDING_ACTIVITY_PRESETS[1],
    [draft.activityMultiplier]
  );

  const planSummarySentence = useMemo(() => {
    const routineLabel = activeActivityPreset.title.toLowerCase();
    if (draft.goalDeltaKcal < 0) {
      return `Estimated from your snapshot and ${routineLabel} routine with a comfortable ${Math.abs(draft.goalDeltaKcal)} kcal/day pace.`;
    }
    if (draft.goalDeltaKcal > 0) {
      return `Estimated from your snapshot and ${routineLabel} routine with +${draft.goalDeltaKcal} kcal/day of extra fuel.`;
    }
    return `Estimated from your snapshot and ${routineLabel} routine to keep your energy steady day to day.`;
  }, [activeActivityPreset.title, draft.goalDeltaKcal]);

  const handleSelectUnitSystem = (nextUnit: UnitSystem) => {
    triggerHaptic(6);
    setDraft((prev) => ({ ...prev, unitSystem: nextUnit }));
    setWeightInput(formatWeightForInput(draft.weightKg, nextUnit));
    if (nextUnit === 'imperial') {
      const { feet, inches } = cmToFeetInches(draft.heightCm);
      setHeightFtInput(String(feet));
      setHeightInInput(String(inches));
    } else {
      setHeightCmInput(formatCmForInput(draft.heightCm));
    }
  };

  const handleSelectGoal = (goalId: OnboardingGoalType) => {
    triggerHaptic(8);
    const goalConfig =
      ONBOARDING_GOALS.find((g) => g.id === goalId) ?? ONBOARDING_GOALS[1];
    setDraft((prev) => ({
      ...prev,
      goalType: goalId,
      goalDeltaKcal: goalConfig.defaultDeltaKcal,
      customCalories: null,
      customProteinG: null,
    }));
  };

  const handleSelectPace = (deltaKcal: number) => {
    triggerHaptic(6);
    setDraft((prev) => ({
      ...prev,
      goalDeltaKcal: deltaKcal,
      customCalories: null,
      customProteinG: null,
    }));
  };

  const handleAgeChange = (raw: string) => {
    setAgeInput(raw);
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 12 || parsed > 120) return;
    setDraft((prev) => ({
      ...prev,
      age: parsed,
      customCalories: null,
      customProteinG: null,
    }));
  };

  const handleAgeBlur = () => {
    const parsed = parseInt(ageInput, 10);
    if (!Number.isFinite(parsed) || parsed < 12 || parsed > 120) {
      setAgeInput(String(draft.age));
    }
  };

  const handleWeightChange = (raw: string) => {
    setWeightInput(raw);
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const nextKg =
      draft.unitSystem === 'imperial'
        ? Number(lbToKg(parsed).toFixed(2))
        : Number(parsed.toFixed(2));
    setDraft((prev) => ({
      ...prev,
      weightKg: nextKg,
      customCalories: null,
      customProteinG: null,
    }));
  };

  const handleHeightCmChange = (raw: string) => {
    setHeightCmInput(raw);
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 90 || parsed > 250) return;
    setDraft((prev) => ({
      ...prev,
      heightCm: Number(parsed.toFixed(1)),
      customCalories: null,
      customProteinG: null,
    }));
  };

  const handleImperialHeightChange = (rawFt: string, rawIn: string) => {
    setHeightFtInput(rawFt);
    setHeightInInput(rawIn);
    const ft = parseInt(rawFt, 10);
    if (!Number.isFinite(ft) || ft <= 0) return;
    const inc = parseFloat(rawIn);
    const safeInc = Number.isFinite(inc) ? Math.max(0, inc) : 0;
    const nextCm = Number(feetInchesToCm(ft, safeInc).toFixed(1));
    if (nextCm >= 90 && nextCm <= 250) {
      setDraft((prev) => ({
        ...prev,
        heightCm: nextCm,
        customCalories: null,
        customProteinG: null,
      }));
    }
  };

  const handleImperialHeightBlur = () => {
    const ft = parseInt(heightFtInput, 10);
    const inc = parseFloat(heightInInput);
    const safeInc = Number.isFinite(inc) ? Math.max(0, inc) : 0;
    const candidateCm =
      Number.isFinite(ft) && ft > 0 ? feetInchesToCm(ft, safeInc) : 0;
    if (candidateCm < 90 || candidateCm > 250) {
      const normalized = cmToFeetInches(draft.heightCm);
      setHeightFtInput(String(normalized.feet));
      setHeightInInput(String(normalized.inches));
      return;
    }
    if (safeInc >= 12) {
      const normalized = cmToFeetInches(candidateCm);
      setHeightFtInput(String(normalized.feet));
      setHeightInInput(String(normalized.inches));
    }
  };

  const handleTweakCaloriesChange = (raw: string) => {
    setTweakCaloriesInput(raw);
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 500 || parsed > 10000) return;
    setDraft((prev) => ({
      ...prev,
      customCalories: parsed,
    }));
  };

  const handleTweakCaloriesBlur = () => {
    const trimmed = tweakCaloriesInput.trim();
    if (trimmed === '') {
      const nextDraft = { ...draft, customCalories: null };
      const nextPreview = previewTargetsFromDraft(nextDraft);
      setDraft(nextDraft);
      setTweakCaloriesInput(String(nextPreview.dailyCalories));
      return;
    }
    const parsed = parseInt(trimmed, 10);
    if (!Number.isFinite(parsed) || parsed < 500 || parsed > 10000) {
      setTweakCaloriesInput(
        String(draft.customCalories ?? previewTargets.dailyCalories)
      );
    }
  };

  const handleTweakProteinChange = (raw: string) => {
    setTweakProteinInput(raw);
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 20 || parsed > 500) return;
    setDraft((prev) => ({
      ...prev,
      customProteinG: parsed,
    }));
  };

  const handleTweakProteinBlur = () => {
    const trimmed = tweakProteinInput.trim();
    if (trimmed === '') {
      const nextDraft = { ...draft, customProteinG: null };
      const nextPreview = previewTargetsFromDraft(nextDraft);
      setDraft(nextDraft);
      setTweakProteinInput(String(nextPreview.proteinG));
      return;
    }
    const parsed = parseInt(trimmed, 10);
    if (!Number.isFinite(parsed) || parsed < 20 || parsed > 500) {
      setTweakProteinInput(
        String(draft.customProteinG ?? previewTargets.proteinG)
      );
    }
  };

  const toggleChip = (
    field: 'dietaryPreferences' | 'allergies',
    value: string
  ) => {
    triggerHaptic(6);
    setDraft((prev) => {
      const current = prev[field];
      const exists = current.includes(value);
      return {
        ...prev,
        [field]: exists
          ? current.filter((item) => item !== value)
          : [...current, value],
      };
    });
  };

  const goNext = () => {
    triggerHaptic(8);
    setDirection(1);
    setDraft((prev) => ({
      ...prev,
      step: Math.min(TOTAL_STEPS, prev.step + 1),
    }));
  };

  const goBack = () => {
    triggerHaptic(6);
    setDirection(-1);
    setDraft((prev) => ({
      ...prev,
      step: Math.max(1, prev.step - 1),
    }));
  };

  const handleSkip = async () => {
    if (isSaving) return;
    setIsSaving(true);
    triggerHaptic(6);
    try {
      const existing = await db.userGoals.get('active');
      const skipped = buildSkippedGoalsRecord(existing);
      await db.userGoals.put(skipped);
      markOnboardingDismissedLocally();
      clearOnboardingDraft();
      if (isCloudSyncEnabled()) {
        void syncWithCentralDb(db).catch(() => {});
      }
      onClose();
    } catch (err) {
      console.error('Failed to persist onboarding dismissal:', err);
      markOnboardingDismissedLocally();
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleComplete = async () => {
    if (isSaving) return;
    setIsSaving(true);
    triggerHaptic(12);
    try {
      const existing = await db.userGoals.get('active');
      const nextGoals = buildGoalsFromOnboardingDraft(draft, existing);
      await db.userGoals.put(nextGoals);
      clearOnboardingDraft();
      clearOnboardingDismissedLocally();
      if (isCloudSyncEnabled()) {
        void syncWithCentralDb(db).catch(() => {});
      }
      onClose();
    } catch (err) {
      console.error('Failed to save onboarding plan:', err);
    } finally {
      setIsSaving(false);
    }
  };

  if (!open) {
    return null;
  }

  const stepVariants = {
    enter: (dir: number) =>
      noMotion
        ? { opacity: 1, x: 0 }
        : { opacity: 0, x: dir > 0 ? 32 : -32, scale: 0.99 },
    center: { opacity: 1, x: 0, scale: 1 },
    exit: (dir: number) =>
      noMotion
        ? { opacity: 0 }
        : { opacity: 0, x: dir > 0 ? -28 : 28, scale: 0.99 },
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      data-testid="onboarding-wizard"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="onboarding-dialog fixed inset-0 z-50 m-0 max-w-none max-h-none w-full h-full bg-transparent p-3 sm:p-6 border-0 open:flex items-end sm:items-center justify-center"
    >
      <motion.div
        ref={panelRef}
        initial={noMotion ? false : { opacity: 0, y: 28, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={noMotion ? { duration: 0.14 } : SPRING_EXPRESSIVE}
        className="w-full max-w-xl max-h-[92dvh] surface-elevated-sheet rounded-3xl flex flex-col overflow-hidden text-foreground"
      >
        {/* Top Progress Chrome & Zero-Guilt Skip */}
        <div className="px-5 sm:px-6 pt-5 pb-3 border-b border-border/50 flex items-center justify-between gap-4 shrink-0">
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span
                aria-live="polite"
                className="text-xs font-semibold text-muted-foreground tabular-nums"
              >
                Step {draft.step} of {TOTAL_STEPS}
              </span>
            </div>
            <div
              className="grid grid-cols-5 gap-1.5"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={1}
              aria-valuemax={TOTAL_STEPS}
              aria-valuenow={draft.step}
            >
              {Array.from({ length: TOTAL_STEPS }, (_, idx) => {
                const stepNum = idx + 1;
                const isCompleted = stepNum < draft.step;
                const isCurrent = stepNum === draft.step;
                return (
                  <div
                    key={stepNum}
                    className="h-1.5 rounded-full bg-surface-sub overflow-hidden"
                  >
                    <motion.div
                      initial={false}
                      animate={{
                        scaleX: isCompleted || isCurrent ? 1 : 0,
                        opacity: isCompleted ? 0.65 : isCurrent ? 1 : 0,
                      }}
                      transition={noMotion ? { duration: 0.12 } : SPRING_PILL}
                      style={{ transformOrigin: 'left center' }}
                      className="h-full w-full rounded-full bg-[var(--macro-calories)]"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleSkip()}
            disabled={isSaving}
            className="touch-target tactile-press px-3 py-1.5 rounded-full text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-sub transition-colors shrink-0"
          >
            Skip for now
          </button>
        </div>

        {/* Animated Step Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5">
          <AnimatePresence
            mode={isTest ? "sync" : "wait"}
            custom={direction}
            initial={false}
          >
            <motion.div
              key={draft.step}
              custom={direction}
              variants={isTest ? undefined : stepVariants}
              initial={isTest ? false : "enter"}
              animate={isTest ? undefined : "center"}
              exit={isTest ? undefined : "exit"}
              transition={
                noMotion
                  ? { duration: 0.12 }
                  : { duration: 0.24, ease: EASE_EXPRESSIVE }
              }
              className="space-y-5"
            >
              {draft.step === 1 ? (
                /* STEP 1: Welcome, Units & Privacy Mode */
                <>
                  <div className="space-y-1.5">
                    <h1
                      id={titleId}
                      className="text-xl sm:text-2xl font-bold tracking-tight text-foreground"
                    >
                      Let&apos;s personalize your daily plan
                    </h1>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      Takes about 30 seconds — no guesswork, and nothing is locked in.
                    </p>
                  </div>

                  {/* Units Selection */}
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Ruler className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                      <span>How do you prefer to measure?</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      {(
                        [
                          {
                            id: 'metric' as const,
                            title: 'Metric',
                            detail: 'kg · cm',
                            note: 'Kilograms & centimeters',
                          },
                          {
                            id: 'imperial' as const,
                            title: 'Imperial',
                            detail: 'lb · ft·in',
                            note: 'Pounds, feet & inches',
                          },
                        ] as const
                      ).map((unit) => {
                        const selected = draft.unitSystem === unit.id;
                        return (
                          <motion.button
                            key={unit.id}
                            type="button"
                            whileTap={noMotion ? undefined : { scale: 0.98 }}
                            transition={SPRING_SNAPPY}
                            aria-pressed={selected}
                            onClick={() => handleSelectUnitSystem(unit.id)}
                            className={`touch-target text-left rounded-2xl p-3.5 border transition-colors ${
                              selected
                                ? 'bg-surface-card border-foreground/45 ring-1 ring-foreground/25'
                                : 'bg-surface-sub/60 border-border/60 hover:border-border-focus'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-bold text-foreground">
                                {unit.title}
                              </span>
                              <span
                                className={`w-5 h-5 rounded-full flex items-center justify-center border ${
                                  selected
                                    ? 'bg-foreground text-background border-foreground'
                                    : 'border-border-hairline text-transparent'
                                }`}
                              >
                                <Check className="w-3 h-3" aria-hidden="true" />
                              </span>
                            </div>
                            <div className="text-xs font-semibold text-[var(--macro-calories)] mt-1 tabular-nums">
                              {unit.detail}
                            </div>
                            <div className="text-[11px] text-muted-foreground mt-0.5">
                              {unit.note}
                            </div>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Privacy & Sync Mode */}
                  {isLockedByServer ? (
                    <div className="rounded-2xl bg-surface-sub/60 border border-border/60 p-3.5 flex items-start gap-2.5">
                      <ShieldCheck
                        className="w-4 h-4 text-[var(--macro-carbs)] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div className="text-xs text-muted-foreground leading-relaxed">
                        <span className="font-semibold text-foreground">
                          Local-Only Mode is active
                        </span>{' '}
                        on this server — your nutrition data stays privately on this device.
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <ShieldCheck
                          className="w-3.5 h-3.5 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Choose how openCalory connects</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <motion.button
                          type="button"
                          whileTap={noMotion ? undefined : { scale: 0.98 }}
                          transition={SPRING_SNAPPY}
                          aria-pressed={!isLocalOnly}
                          onClick={() => {
                            triggerHaptic(6);
                            setLocalOnly(false);
                          }}
                          className={`touch-target text-left rounded-2xl p-3.5 border transition-colors ${
                            !isLocalOnly
                              ? 'bg-surface-card border-foreground/45 ring-1 ring-foreground/25'
                              : 'bg-surface-sub/60 border-border/60 hover:border-border-focus'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-foreground">
                              <Sparkles className="w-3.5 h-3.5 text-[var(--macro-calories)]" aria-hidden="true" />
                              <span>Standard Mode</span>
                            </span>
                            <span
                              className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                                !isLocalOnly
                                  ? 'bg-foreground text-background border-foreground'
                                  : 'border-border-hairline text-transparent'
                              }`}
                            >
                              <Check className="w-3 h-3" aria-hidden="true" />
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-1 leading-snug">
                            Cloud sync &amp; optional AI meal tools when configured on your server.
                          </p>
                        </motion.button>

                        <motion.button
                          type="button"
                          whileTap={noMotion ? undefined : { scale: 0.98 }}
                          transition={SPRING_SNAPPY}
                          aria-pressed={isLocalOnly}
                          onClick={() => {
                            triggerHaptic(6);
                            setLocalOnly(true);
                          }}
                          className={`touch-target text-left rounded-2xl p-3.5 border transition-colors ${
                            isLocalOnly
                              ? 'bg-surface-card border-foreground/45 ring-1 ring-foreground/25'
                              : 'bg-surface-sub/60 border-border/60 hover:border-border-focus'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-foreground">
                              <ShieldCheck className="w-3.5 h-3.5 text-[var(--macro-carbs)]" aria-hidden="true" />
                              <span>Local-Only Mode</span>
                            </span>
                            <span
                              className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                                isLocalOnly
                                  ? 'bg-foreground text-background border-foreground'
                                  : 'border-border-hairline text-transparent'
                              }`}
                            >
                              <Check className="w-3 h-3" aria-hidden="true" />
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-1 leading-snug">
                            Everything stays on this device. Hides cloud sync and AI features.
                          </p>
                        </motion.button>
                      </div>

                      {isLocalOnly ? (
                        <motion.label
                          initial={noMotion ? false : { opacity: 0, y: -6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={SPRING_SNAPPY}
                          className="flex items-start gap-3 rounded-2xl bg-surface-sub/70 border border-border/60 p-3 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={allowOnlineFoodSearch}
                            onChange={(e) => {
                              triggerHaptic(6);
                              setAllowOnlineFoodSearch(e.target.checked);
                            }}
                            className="mt-0.5 h-4 w-4 rounded border-border accent-foreground shrink-0"
                          />
                          <div className="min-w-0">
                            <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                              <Globe className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                              <span>Allow online food search (Open Food Facts / USDA)</span>
                            </span>
                            <span className="block text-[11px] text-muted-foreground mt-0.5">
                              Off by default — searches only your built-in offline food catalog.
                            </span>
                          </div>
                        </motion.label>
                      ) : null}
                    </div>
                  )}

                  <p className="text-xs text-muted-foreground">
                    You can change these anytime in Settings.
                  </p>
                </>
              ) : draft.step === 2 ? (
                /* STEP 2: Your Goal & Gentle Pace */
                <>
                  <div className="space-y-1.5">
                    <h1
                      id={titleId}
                      className="text-xl sm:text-2xl font-bold tracking-tight text-foreground"
                    >
                      What are you aiming for?
                    </h1>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      Pick what feels right today — we&apos;ll keep your pace comfortable and sustainable.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    {ONBOARDING_GOALS.map((goal) => {
                      const Icon = GOAL_ICON_MAP[goal.id];
                      const selected = draft.goalType === goal.id;
                      return (
                        <motion.button
                          key={goal.id}
                          type="button"
                          whileTap={noMotion ? undefined : { scale: 0.985 }}
                          transition={SPRING_SNAPPY}
                          aria-pressed={selected}
                          onClick={() => handleSelectGoal(goal.id)}
                          className={`touch-target w-full text-left rounded-2xl p-4 border flex items-center gap-3.5 transition-colors ${
                            selected
                              ? 'bg-surface-card border-foreground/45 ring-1 ring-foreground/25'
                              : 'bg-surface-sub/60 border-border/60 hover:border-border-focus'
                          }`}
                        >
                          <div
                            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                              selected
                                ? 'bg-foreground text-background'
                                : 'liquid-pill-glass text-foreground'
                            }`}
                          >
                            <Icon className="w-4.5 h-4.5" aria-hidden="true" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-bold text-foreground">
                              {goal.title}
                            </div>
                            <div className="text-xs text-muted-foreground mt-0.5">
                              {goal.subtitle}
                            </div>
                          </div>
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center border shrink-0 ${
                              selected
                                ? 'bg-foreground text-background border-foreground'
                                : 'border-border-hairline text-transparent'
                            }`}
                          >
                            <Check className="w-3 h-3" aria-hidden="true" />
                          </span>
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Pace Selection */}
                  <div className="space-y-2 pt-1">
                    <span className="block text-xs font-semibold text-foreground">
                      Choose a comfortable pace
                    </span>
                    <div
                      className={`grid gap-2.5 ${
                        activeGoalOption.paces.length > 1
                          ? 'grid-cols-1 sm:grid-cols-2'
                          : 'grid-cols-1'
                      }`}
                    >
                      {activeGoalOption.paces.map((pace) => {
                        const selected = draft.goalDeltaKcal === pace.deltaKcal;
                        return (
                          <motion.button
                            key={pace.id}
                            type="button"
                            whileTap={noMotion ? undefined : { scale: 0.98 }}
                            transition={SPRING_SNAPPY}
                            aria-pressed={selected}
                            onClick={() => handleSelectPace(pace.deltaKcal)}
                            className={`touch-target text-left rounded-2xl p-3.5 border transition-colors ${
                              selected
                                ? 'bg-surface-card border-foreground/45 ring-1 ring-foreground/25'
                                : 'bg-surface-sub/50 border-border/60 hover:border-border-focus'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-foreground">
                                {pace.label}
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-surface-sub text-[var(--macro-calories)] tabular-nums">
                                {pace.badge}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-1 leading-snug">
                              {pace.description}
                            </p>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : draft.step === 3 ? (
                /* STEP 3: About You & Daily Movement */
                <>
                  <div className="space-y-1.5">
                    <h1
                      id={titleId}
                      className="text-xl sm:text-2xl font-bold tracking-tight text-foreground"
                    >
                      A quick snapshot of you
                    </h1>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      Used only to estimate your everyday energy needs.
                    </p>
                  </div>

                  {/* Biological Sex (with transparent formula note) */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-1">
                      <span className="text-xs font-semibold text-foreground">
                        Biological sex
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        Only used for the Mifflin-St Jeor calorie formula
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      {(['female', 'male'] as const).map((sexValue) => {
                        const selected = draft.sex === sexValue;
                        return (
                          <button
                            key={sexValue}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              triggerHaptic(6);
                              setDraft((prev) => ({
                                ...prev,
                                sex: sexValue,
                                customCalories: null,
                                customProteinG: null,
                              }));
                            }}
                            className={`touch-target tactile-press h-10 rounded-xl text-sm font-semibold border transition-colors ${
                              selected
                                ? 'bg-foreground text-background border-foreground'
                                : 'bg-surface-sub/60 text-foreground border-border/60 hover:border-border-focus'
                            }`}
                          >
                            {sexValue === 'female' ? 'Female' : 'Male'}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Age, Height, Weight */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label
                        htmlFor="onboarding-age"
                        className="block text-xs font-medium text-muted-foreground mb-1.5"
                      >
                        Age (years)
                      </label>
                      <input
                        id="onboarding-age"
                        type="number"
                        inputMode="numeric"
                        min={12}
                        max={120}
                        value={ageInput}
                        onChange={(e) => handleAgeChange(e.target.value)}
                        onBlur={handleAgeBlur}
                        className="w-full h-10 px-3.5 text-sm tabular-nums rounded-xl bg-surface-sub border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </div>

                    {draft.unitSystem === 'imperial' ? (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label
                            htmlFor="onboarding-height-ft"
                            className="block text-xs font-medium text-muted-foreground mb-1.5"
                          >
                            Height (ft)
                          </label>
                          <input
                            id="onboarding-height-ft"
                            type="number"
                            inputMode="numeric"
                            min={3}
                            max={8}
                            value={heightFtInput}
                            onChange={(e) =>
                              handleImperialHeightChange(
                                e.target.value,
                                heightInInput
                              )
                            }
                            onBlur={handleImperialHeightBlur}
                            className="w-full h-10 px-3 text-sm tabular-nums rounded-xl bg-surface-sub border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="onboarding-height-in"
                            className="block text-xs font-medium text-muted-foreground mb-1.5"
                          >
                            Height (in)
                          </label>
                          <input
                            id="onboarding-height-in"
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={11}
                            value={heightInInput}
                            onChange={(e) =>
                              handleImperialHeightChange(
                                heightFtInput,
                                e.target.value
                              )
                            }
                            onBlur={handleImperialHeightBlur}
                            className="w-full h-10 px-3 text-sm tabular-nums rounded-xl bg-surface-sub border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label
                          htmlFor="onboarding-height-cm"
                          className="block text-xs font-medium text-muted-foreground mb-1.5"
                        >
                          Height (cm)
                        </label>
                        <input
                          id="onboarding-height-cm"
                          type="number"
                          inputMode="decimal"
                          min={100}
                          max={250}
                          value={heightCmInput}
                          onChange={(e) => handleHeightCmChange(e.target.value)}
                          className="w-full h-10 px-3.5 text-sm tabular-nums rounded-xl bg-surface-sub border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                        />
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="onboarding-weight"
                        className="block text-xs font-medium text-muted-foreground mb-1.5"
                      >
                        Weight ({draft.unitSystem === 'imperial' ? 'lb' : 'kg'})
                      </label>
                      <input
                        id="onboarding-weight"
                        type="number"
                        inputMode="decimal"
                        step="0.1"
                        min={20}
                        max={660}
                        value={weightInput}
                        onChange={(e) => handleWeightChange(e.target.value)}
                        className="w-full h-10 px-3.5 text-sm tabular-nums rounded-xl bg-surface-sub border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </div>
                  </div>

                  {/* 4 Everyday Movement Cards */}
                  <div className="space-y-2">
                    <span className="block text-xs font-semibold text-foreground">
                      How active is a typical week for you?
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {ONBOARDING_ACTIVITY_PRESETS.map((preset, idx) => {
                        const Icon = ACTIVITY_ICON_LIST[idx] ?? Footprints;
                        const selected = draft.activityMultiplier === preset.value;
                        return (
                          <motion.button
                            key={preset.value}
                            type="button"
                            whileTap={noMotion ? undefined : { scale: 0.98 }}
                            transition={SPRING_SNAPPY}
                            aria-pressed={selected}
                            onClick={() => {
                              triggerHaptic(6);
                              setDraft((prev) => ({
                                ...prev,
                                activityMultiplier: preset.value,
                                customCalories: null,
                                customProteinG: null,
                              }));
                            }}
                            className={`touch-target text-left rounded-2xl p-3 border flex items-start gap-2.5 transition-colors ${
                              selected
                                ? 'bg-surface-card border-foreground/45 ring-1 ring-foreground/25'
                                : 'bg-surface-sub/60 border-border/60 hover:border-border-focus'
                            }`}
                          >
                            <span
                              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                                selected
                                  ? 'bg-foreground text-background'
                                  : 'liquid-pill-glass text-foreground'
                              }`}
                            >
                              <Icon className="w-4 h-4" aria-hidden="true" />
                            </span>
                            <span className="min-w-0">
                              <span className="block text-xs font-bold text-foreground">
                                {preset.title}
                              </span>{' '}
                              <span className="block text-[11px] text-muted-foreground mt-0.5 leading-snug">
                                {preset.subtitle}
                              </span>
                            </span>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : draft.step === 4 ? (
                /* STEP 4: Food Style & Allergies (Optional) */
                <>
                  <div className="space-y-1.5">
                    <h1
                      id={titleId}
                      className="text-xl sm:text-2xl font-bold tracking-tight text-foreground"
                    >
                      How do you like to eat?
                    </h1>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {isLocalOnly
                        ? 'Optional — saved to your profile on this device so your food preferences stay organized.'
                        : 'Optional — helps personalize AI Meal Ideas and keeps your food preferences handy.'}
                    </p>
                  </div>

                  {/* Food Style Chips */}
                  <div className="space-y-2">
                    <span className="block text-xs font-semibold text-foreground">
                      Eating style (pick any that fit)
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {ONBOARDING_DIETARY_PRESETS.map((item) => {
                        const selected = draft.dietaryPreferences.includes(item.id);
                        return (
                          <motion.button
                            key={item.id}
                            type="button"
                            whileTap={noMotion ? undefined : { scale: 0.95 }}
                            transition={SPRING_SNAPPY}
                            aria-pressed={selected}
                            onClick={() => toggleChip('dietaryPreferences', item.id)}
                            className={`touch-target inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border transition-colors ${
                              selected
                                ? 'bg-foreground text-background border-foreground'
                                : 'bg-surface-sub/70 text-foreground border-border/60 hover:border-border-focus'
                            }`}
                          >
                            {selected ? (
                              <Check className="w-3 h-3" aria-hidden="true" />
                            ) : null}
                            <span>{item.label}</span>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Allergies Chips */}
                  <div className="space-y-2">
                    <span className="block text-xs font-semibold text-foreground">
                      Allergies or ingredients to avoid
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {ONBOARDING_ALLERGY_PRESETS.map((item) => {
                        const selected = draft.allergies.includes(item.id);
                        return (
                          <motion.button
                            key={item.id}
                            type="button"
                            whileTap={noMotion ? undefined : { scale: 0.95 }}
                            transition={SPRING_SNAPPY}
                            aria-pressed={selected}
                            onClick={() => toggleChip('allergies', item.id)}
                            className={`touch-target inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border transition-colors ${
                              selected
                                ? 'bg-foreground text-background border-foreground'
                                : 'bg-surface-sub/70 text-foreground border-border/60 hover:border-border-focus'
                            }`}
                          >
                            {selected ? (
                              <Check className="w-3 h-3" aria-hidden="true" />
                            ) : null}
                            <span>{item.label}</span>
                          </motion.button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Optional Note */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="onboarding-dietary-note"
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Anything else to keep in mind? (optional)
                    </label>
                    <input
                      id="onboarding-dietary-note"
                      type="text"
                      maxLength={140}
                      placeholder="e.g. No cilantro, quick weekday lunches"
                      value={draft.dietaryNote}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          dietaryNote: e.target.value,
                        }))
                      }
                      className="w-full h-10 px-3.5 text-sm rounded-xl bg-surface-sub border border-border/60 text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                </>
              ) : (
                /* STEP 5: Celebratory Target Reveal + Quick Tweak */
                <>
                  <div className="text-center space-y-2">
                    <motion.div
                      initial={noMotion ? false : { scale: 0.72, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={noMotion ? { duration: 0.14 } : SPRING_EXPRESSIVE}
                      className="w-12 h-12 rounded-full liquid-pill-glass mx-auto flex items-center justify-center text-[var(--macro-carbs)]"
                    >
                      <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
                    </motion.div>
                    <h1
                      id={titleId}
                      className="text-xl sm:text-2xl font-bold tracking-tight text-foreground"
                    >
                      Your daily plan is ready
                    </h1>
                    <p className="text-xs sm:text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
                      {planSummarySentence}
                    </p>
                  </div>

                  {/* Hero Calorie Reveal */}
                  <motion.div
                    initial={noMotion ? false : { opacity: 0, scale: 0.94, y: 12 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    transition={noMotion ? { duration: 0.14 } : SPRING_EXPRESSIVE}
                    data-testid="onboarding-calories-reveal"
                    className="rounded-3xl surface-glass-card p-5 text-center space-y-1"
                  >
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--macro-calories)]">
                      <Flame className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Daily Energy Target</span>
                    </div>
                    <div className="text-4xl sm:text-5xl font-bold tracking-tight text-foreground tabular-nums">
                      <AnimatedNumber value={previewTargets.dailyCalories} />
                      <span className="text-base sm:text-lg font-semibold text-muted-foreground ml-1.5">
                        kcal
                      </span>
                    </div>
                  </motion.div>

                  {/* 4 Staggered Macro Tiles */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {(
                      [
                        {
                          label: 'Protein',
                          value: previewTargets.proteinG,
                          color: 'var(--macro-protein)',
                          Icon: Dumbbell,
                        },
                        {
                          label: 'Carbs',
                          value: previewTargets.carbsG,
                          color: 'var(--macro-carbs)',
                          Icon: Wheat,
                        },
                        {
                          label: 'Fat',
                          value: previewTargets.fatG,
                          color: 'var(--macro-fat)',
                          Icon: Droplets,
                        },
                        {
                          label: 'Fiber',
                          value: previewTargets.fiberG,
                          color: 'var(--macro-fiber)',
                          Icon: Leaf,
                        },
                      ] as const
                    ).map((macro, idx) => (
                      <motion.div
                        key={macro.label}
                        initial={noMotion ? false : { opacity: 0, y: 14, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={
                          noMotion
                            ? { duration: 0.12 }
                            : { ...SPRING_EXPRESSIVE, delay: 0.05 + idx * 0.05 }
                        }
                        className="rounded-2xl bg-surface-sub/80 border border-border/60 p-3 text-center"
                      >
                        <div
                          className="inline-flex items-center justify-center gap-1 text-xs font-semibold"
                          style={{ color: macro.color }}
                        >
                          <macro.Icon className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{macro.label}</span>
                        </div>
                        <div className="text-lg font-bold text-foreground tabular-nums mt-0.5">
                          <AnimatedNumber value={macro.value} />g
                        </div>
                      </motion.div>
                    ))}
                  </div>

                  {/* Optional Quick Tweak */}
                  <div className="rounded-2xl bg-surface-sub/55 border border-border/50 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        aria-expanded={showQuickTweak}
                        onClick={() => {
                          triggerHaptic(6);
                          setShowQuickTweak((prev) => {
                            const nextOpen = !prev;
                            if (nextOpen) {
                              setTweakCaloriesInput(
                                String(
                                  draft.customCalories ??
                                    previewTargets.dailyCalories
                                )
                              );
                              setTweakProteinInput(
                                String(
                                  draft.customProteinG ??
                                    previewTargets.proteinG
                                )
                              );
                            }
                            return nextOpen;
                          });
                        }}
                        className="touch-target inline-flex items-center gap-1.5 text-xs font-semibold text-foreground hover:opacity-90"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                        <span>Quick tweak</span>
                      </button>
                      {previewTargets.isCustomTweaked ? (
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic(6);
                            const resetDraft: OnboardingDraft = {
                              ...draft,
                              customCalories: null,
                              customProteinG: null,
                            };
                            const basePreview =
                              previewTargetsFromDraft(resetDraft);
                            setDraft(resetDraft);
                            setTweakCaloriesInput(
                              String(basePreview.dailyCalories)
                            );
                            setTweakProteinInput(String(basePreview.proteinG));
                          }}
                          className="text-[11px] font-semibold text-[var(--macro-calories)] hover:underline"
                        >
                          Reset to calculated
                        </button>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          Adjust anytime in Settings
                        </span>
                      )}
                    </div>

                    {showQuickTweak ? (
                      <div className="grid grid-cols-2 gap-3 pt-1">
                        <div>
                          <label
                            htmlFor="onboarding-tweak-calories"
                            className="block text-[11px] font-medium text-muted-foreground mb-1"
                          >
                            Daily Calories (kcal)
                          </label>
                          <input
                            id="onboarding-tweak-calories"
                            type="number"
                            inputMode="numeric"
                            min={500}
                            max={10000}
                            step={50}
                            value={tweakCaloriesInput}
                            onChange={(e) =>
                              handleTweakCaloriesChange(e.target.value)
                            }
                            onBlur={handleTweakCaloriesBlur}
                            className="w-full h-9 px-3 text-sm tabular-nums rounded-xl bg-card border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="onboarding-tweak-protein"
                            className="block text-[11px] font-medium text-muted-foreground mb-1"
                          >
                            Protein (g)
                          </label>
                          <input
                            id="onboarding-tweak-protein"
                            type="number"
                            inputMode="numeric"
                            min={20}
                            max={500}
                            step={5}
                            value={tweakProteinInput}
                            onChange={(e) =>
                              handleTweakProteinChange(e.target.value)
                            }
                            onBlur={handleTweakProteinBlur}
                            className="w-full h-9 px-3 text-sm tabular-nums rounded-xl bg-card border border-border/60 text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Persistent Footer Navigation */}
        <div className="px-5 sm:px-6 py-4 border-t border-border/50 flex items-center justify-between gap-3 shrink-0 bg-surface-elevated/40">
          {draft.step > 1 ? (
            <button
              type="button"
              onClick={goBack}
              className="touch-target tactile-press inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full liquid-pill-glass text-xs sm:text-sm font-semibold text-foreground"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back</span>
            </button>
          ) : (
            <span aria-hidden="true" />
          )}

          {draft.step < TOTAL_STEPS ? (
            <button
              type="button"
              onClick={goNext}
              className="touch-target inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full liquid-pill-primary text-xs sm:text-sm font-semibold"
            >
              <span>{draft.step === 4 ? 'See My Plan' : 'Continue'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleComplete()}
              className="touch-target inline-flex items-center gap-1.5 px-6 py-2.5 rounded-full liquid-pill-primary text-xs sm:text-sm font-semibold disabled:opacity-60"
            >
              <span>{isSaving ? 'Saving...' : 'Start Tracking'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </motion.div>
    </dialog>
  );
}
