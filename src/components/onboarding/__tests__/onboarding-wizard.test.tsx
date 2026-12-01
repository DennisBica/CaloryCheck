import 'fake-indexeddb/auto';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { db } from '@/lib/db/opencalory-db';
import { useLoggerStore } from '@/stores/logger-store';
import {
  setServerLocalOnlyFlag,
  setUserLocalOnly,
  setAllowOnlineFoodSearchInLocalOnly,
  isLocalOnlyMode,
  isOnlineFoodSearchAllowed,
} from '@/lib/config/local-only';
import {
  ONBOARDING_DISMISSED_STORAGE_KEY,
  ONBOARDING_DRAFT_STORAGE_KEY,
  buildSkippedGoalsRecord,
} from '@/lib/nutrition/onboarding';
import { OnboardingWizard } from '../onboarding-wizard';
import { OnboardingWizardGate } from '../onboarding-wizard-gate';
import { GoalsCalculatorForm } from '@/components/settings/goals-calculator-form';
import HomePage from '@/app/page';

const { mockUsePathname } = vi.hoisted(() => ({
  mockUsePathname: vi.fn<() => string>(() => '/'),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
}));

describe('OnboardingWizard & Gate', () => {
  beforeEach(async () => {
    mockUsePathname.mockReturnValue('/');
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
    setServerLocalOnlyFlag(false, { silent: true });
    setUserLocalOnly(false);
    setAllowOnlineFoodSearchInLocalOnly(false);
    useLoggerStore.setState({
      activeDate: '2026-11-14',
      dateDirection: null,
      activeMealSlot: 'breakfast',
      activeSheet: null,
      isOnboardingOpen: false,
      syncAuthLocked: false,
    });
  });

  afterEach(() => {
    setServerLocalOnlyFlag(false, { silent: true });
    setUserLocalOnly(false);
    setAllowOnlineFoodSearchInLocalOnly(false);
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('walks all 5 steps (Imperial + Local-Only + online search sub-toggle + quick tweak), persists userGoals, and clears draft', async () => {
    const onClose = vi.fn();
    render(<OnboardingWizard open onClose={onClose} />);

    // Step 1: Welcome, Units & Privacy Mode
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/you can change these anytime in settings\./i)).toBeInTheDocument();

    // Select Imperial units
    fireEvent.click(screen.getByRole('button', { name: /imperial/i }));

    // Select Local-Only Mode -> reveals online food search sub-toggle
    fireEvent.click(screen.getByRole('button', { name: /local-only mode/i }));
    expect(isLocalOnlyMode()).toBe(true);
    expect(isOnlineFoodSearchAllowed()).toBe(false);

    const onlineSearchToggle = screen.getByRole('checkbox', {
      name: /allow online food search/i,
    });
    expect(onlineSearchToggle).not.toBeChecked();
    fireEvent.click(onlineSearchToggle);
    expect(onlineSearchToggle).toBeChecked();
    expect(isOnlineFoodSearchAllowed()).toBe(true);

    // Advance to Step 2
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    // Step 2: Your Goal & Pace
    expect(screen.getByRole('heading', { name: /what are you aiming for/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /lose weight/i }));
    fireEvent.click(screen.getByRole('button', { name: /easy & gentle/i }));

    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    // Step 3: About You & Daily Movement (Imperial inputs!)
    expect(screen.getByRole('heading', { name: /quick snapshot/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^female$/i }));
    fireEvent.change(screen.getByLabelText(/age/i), { target: { value: '29' } });
    fireEvent.change(screen.getByLabelText(/height \(ft\)/i), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/height \(in\)/i), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText(/weight \(lb\)/i), { target: { value: '143.3' } });

    // 4 everyday movement cards
    expect(screen.getByRole('button', { name: /mostly desk-based/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /lightly active/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^active\b/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /very active/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^active\b/i }));

    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    // Step 4: Food Style & Allergies (Local-Only -> MUST NOT mention AI)
    expect(screen.getByRole('heading', { name: /how do you like to eat/i })).toBeInTheDocument();
    const dialogEl = screen.getByRole('dialog');
    expect(dialogEl.textContent).not.toMatch(/\bAI\b/);

    fireEvent.click(screen.getByRole('button', { name: /vegetarian/i }));
    fireEvent.click(screen.getByRole('button', { name: /peanuts/i }));
    fireEvent.change(screen.getByLabelText(/anything else/i), {
      target: { value: 'No cilantro' },
    });

    fireEvent.click(screen.getByRole('button', { name: /see my plan/i }));

    // Step 5: Animated Target Reveal + Quick Tweak + Start Tracking
    expect(screen.getByRole('heading', { name: /your daily plan is ready/i })).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-calories-reveal')).toBeInTheDocument();

    // Open Quick Tweak and tweak calories slightly
    fireEvent.click(screen.getByRole('button', { name: /quick tweak/i }));
    const tweakCalInput = screen.getByLabelText(/daily calories/i);
    fireEvent.change(tweakCalInput, { target: { value: '1950' } });

    // Complete onboarding
    fireEvent.click(screen.getByRole('button', { name: /start tracking/i }));

    await waitFor(async () => {
      const saved = await db.userGoals.get('active');
      expect(saved).toBeDefined();
      expect(saved?.dailyCalories).toBe(1950);
      expect(saved?.unitSystem).toBe('imperial');
      expect(saved?.weightUnit).toBe('lb');
      expect(saved?.profile?.sex).toBe('female');
      expect(saved?.profile?.age).toBe(29);
      expect(saved?.profile?.weightKg).toBeCloseTo(65, 0);
      expect(saved?.profile?.heightCm).toBeCloseTo(167.6, 0);
      expect(saved?.profile?.dietaryPreferences).toEqual(['vegetarian']);
      expect(saved?.profile?.allergies).toEqual(['peanuts']);
      expect(saved?.profile?.dietaryNote).toBe('No cilantro');
      expect(saved?.onboardingCompletedAt).toBeGreaterThan(0);
      expect(window.localStorage.getItem(ONBOARDING_DRAFT_STORAGE_KEY)).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('hides the privacy mode selector when Local-Only is locked by server config', () => {
    setServerLocalOnlyFlag(true, { silent: true });
    render(<OnboardingWizard open onClose={vi.fn()} />);

    expect(screen.queryByRole('button', { name: /standard mode/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /local-only mode/i })).not.toBeInTheDocument();
    expect(screen.getByText(/local-only mode is active/i)).toBeInTheDocument();
  });

  it('mentions AI Meal Ideas in Step 4 when Standard Mode is active', () => {
    render(<OnboardingWizard open onClose={vi.fn()} />);

    // Step 1 -> Step 2 -> Step 3 -> Step 4
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    expect(screen.getByText(/AI Meal Ideas/i)).toBeInTheDocument();
  });

  it('persists onboardingDismissedAt and localStorage marker when clicking Skip for now', async () => {
    const onClose = vi.fn();
    render(<OnboardingWizard open onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));

    await waitFor(async () => {
      const saved = await db.userGoals.get('active');
      expect(saved).toBeDefined();
      expect(saved?.onboardingDismissedAt).toBeGreaterThan(0);
      expect(saved?.onboardingCompletedAt).toBeUndefined();
      expect(saved?.updatedAt).toBeGreaterThan(0);
      expect(window.localStorage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY)).toBe('1');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('auto-opens via OnboardingWizardGate on empty DB when forceAutoOpen is true, and stays closed for v0.2.x upgraders', async () => {
    const { unmount } = render(
      <OnboardingWizardGate initialSyncDone forceAutoOpen />
    );

    await waitFor(() => {
      expect(useLoggerStore.getState().isOnboardingOpen).toBe(true);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    unmount();
    useLoggerStore.setState({ isOnboardingOpen: false });

    // Seed a legacy v0.2.x food log -> gate MUST NOT auto-open
    await db.foodLogs.add({
      id: 'existing-log',
      date: '2026-11-10',
      mealSlot: 'lunch',
      foodId: 'staple:eggs',
      name: 'Eggs',
      source: 'staple',
      amount: 100,
      unit: 'g',
      nutritionSnapshot: {
        calories: 155,
        protein: 13,
        carbs: 1,
        fat: 11,
        fiber: 0,
        micros: {},
      },
      createdAt: 1000,
    });

    render(<OnboardingWizardGate initialSyncDone forceAutoOpen />);

    await new Promise((r) => setTimeout(r, 40));
    expect(useLoggerStore.getState().isOnboardingOpen).toBe(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows Home first-run-targets-banner ONLY after onboarding is skipped and opens wizard on CTA click', async () => {
    // 1. Fresh empty DB (not skipped) -> banner should NOT appear
    const { unmount } = render(<HomePage />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('first-run-targets-banner')).not.toBeInTheDocument();
    unmount();

    // 2. Skipped onboarding -> banner appears & CTA calls openOnboarding()
    await db.userGoals.put(buildSkippedGoalsRecord());
    render(<HomePage />);

    const banner = await screen.findByTestId('first-run-targets-banner');
    expect(banner).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /set my targets/i }));
    expect(useLoggerStore.getState().isOnboardingOpen).toBe(true);
  });

  it('re-opens guided onboarding when clicking Redo Guided Setup in Settings GoalsCalculatorForm', () => {
    render(<GoalsCalculatorForm />);

    const redoButton = screen.getByRole('button', { name: /redo guided setup/i });
    expect(redoButton).toBeInTheDocument();

    fireEvent.click(redoButton);
    expect(useLoggerStore.getState().isOnboardingOpen).toBe(true);
  });

  it('preserves intermediate keyboard edits on Age, Imperial Height ft, and Step 5 Quick Tweak inputs without snapping or corrupting heightCm', async () => {
    const onClose = vi.fn();
    render(<OnboardingWizard open onClose={onClose} />);

    // Step 1: pick Imperial -> Step 2 -> Step 3
    fireEvent.click(screen.getByRole('button', { name: /imperial/i }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));

    // Step 3: Age input allows clearing and intermediate typing without snapping back
    const ageInput = screen.getByLabelText(/age/i) as HTMLInputElement;
    fireEvent.change(ageInput, { target: { value: '' } });
    expect(ageInput.value).toBe('');
    fireEvent.change(ageInput, { target: { value: '2' } });
    expect(ageInput.value).toBe('2');
    fireEvent.change(ageInput, { target: { value: '28' } });
    expect(ageInput.value).toBe('28');

    // Step 3: Set Imperial height to 5 ft 6 in (167.6 cm), then clear ft -> heightCm MUST NOT become 15.2 cm
    const heightFtInput = screen.getByLabelText(/height \(ft\)/i) as HTMLInputElement;
    const heightInInput = screen.getByLabelText(/height \(in\)/i) as HTMLInputElement;
    fireEvent.change(heightFtInput, { target: { value: '5' } });
    fireEvent.change(heightInInput, { target: { value: '6' } });

    const beforeClearDraft = JSON.parse(
      window.localStorage.getItem(ONBOARDING_DRAFT_STORAGE_KEY) || '{}'
    );
    expect(beforeClearDraft.heightCm).toBeCloseTo(167.6, 1);

    fireEvent.change(heightFtInput, { target: { value: '' } });
    expect(heightFtInput.value).toBe('');

    const afterClearDraft = JSON.parse(
      window.localStorage.getItem(ONBOARDING_DRAFT_STORAGE_KEY) || '{}'
    );
    expect(afterClearDraft.heightCm).toBeCloseTo(167.6, 1);

    // Blur reconciles empty ft back to last valid height (5 ft 6 in)
    fireEvent.blur(heightFtInput);
    expect(heightFtInput.value).toBe('5');
    expect(heightInInput.value).toBe('6');

    // Advance Step 3 -> Step 4 -> Step 5
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    fireEvent.click(screen.getByRole('button', { name: /see my plan/i }));

    // Open Quick Tweak
    fireEvent.click(screen.getByRole('button', { name: /quick tweak/i }));

    const calInput = screen.getByLabelText(/daily calories/i) as HTMLInputElement;
    const proInput = screen.getByLabelText(/protein \(g\)/i) as HTMLInputElement;

    // Simulate Backspace / intermediate typing: "200" -> "1" -> "1850"
    fireEvent.change(calInput, { target: { value: '200' } });
    expect(calInput.value).toBe('200');
    fireEvent.change(calInput, { target: { value: '' } });
    expect(calInput.value).toBe('');
    fireEvent.change(calInput, { target: { value: '1' } });
    expect(calInput.value).toBe('1');
    fireEvent.change(calInput, { target: { value: '1850' } });
    expect(calInput.value).toBe('1850');

    // Simulate clearing Protein completely without immediate snap-back, then typing "140"
    fireEvent.change(proInput, { target: { value: '' } });
    expect(proInput.value).toBe('');
    fireEvent.change(proInput, { target: { value: '14' } });
    expect(proInput.value).toBe('14');
    fireEvent.change(proInput, { target: { value: '140' } });
    expect(proInput.value).toBe('140');

    // Save and verify committed values
    fireEvent.click(screen.getByRole('button', { name: /start tracking/i }));

    await waitFor(async () => {
      const saved = await db.userGoals.get('active');
      expect(saved?.dailyCalories).toBe(1850);
      expect(saved?.proteinG).toBe(140);
      expect(saved?.profile?.age).toBe(28);
      expect(saved?.profile?.heightCm).toBeCloseTo(167.6, 1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
