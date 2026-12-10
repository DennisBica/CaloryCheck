import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import {
  DEFAULT_UI_PREFERENCES,
  UI_PREFS_STORAGE_KEY,
  getUiPreferences,
  resetUiPreferences,
  setUiPreference,
  setUiPreferences,
} from '@/lib/config/ui-preferences';
import { setUserLocalOnly } from '@/lib/config/local-only';
import { UiPreferencesCard } from '../ui-preferences-card';
import { QuickActionDock } from '@/components/shell/quick-action-dock';
import { BottomNav } from '@/components/shell/bottom-nav';

describe('UI visibility preferences store', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetUiPreferences();
    setUserLocalOnly(false);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    resetUiPreferences();
    setUserLocalOnly(false);
  });

  it('defaults all visibility flags to true when localStorage is empty', () => {
    expect(getUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
    expect(getUiPreferences()).toEqual({
      showMicronutrients: true,
      showHabitsHeatmap: true,
      showAiActions: true,
    });
  });

  it('persists individual and partial updates to calorycheck_ui_prefs', () => {
    setUiPreference('showMicronutrients', false);
    expect(getUiPreferences()).toEqual({
      showMicronutrients: false,
      showHabitsHeatmap: true,
      showAiActions: true,
    });

    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({
      showMicronutrients: false,
      showHabitsHeatmap: true,
      showAiActions: true,
    });

    setUiPreferences({ showHabitsHeatmap: false, showAiActions: false });
    expect(getUiPreferences()).toEqual({
      showMicronutrients: false,
      showHabitsHeatmap: false,
      showAiActions: false,
    });
  });

  it('falls back to defaults for malformed or partial JSON in localStorage', () => {
    window.localStorage.setItem(UI_PREFS_STORAGE_KEY, '{invalid-json');
    expect(getUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);

    window.localStorage.setItem(
      UI_PREFS_STORAGE_KEY,
      JSON.stringify({ showAiActions: false, showMicronutrients: 'yes' })
    );
    expect(getUiPreferences()).toEqual({
      showMicronutrients: true,
      showHabitsHeatmap: true,
      showAiActions: false,
    });
  });
});

describe('UiPreferencesCard', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetUiPreferences();
    setUserLocalOnly(false);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    resetUiPreferences();
    setUserLocalOnly(false);
  });

  it('renders all three switches enabled by default and toggles them with persistence', () => {
    render(<UiPreferencesCard />);

    const microsSwitch = screen.getByRole('switch', { name: /micronutrients panel/i });
    const habitsSwitch = screen.getByRole('switch', { name: /habits & 30-day heatmap/i });
    const aiSwitch = screen.getByRole('switch', { name: /ai meal scan & ideas/i });

    expect(microsSwitch).toHaveAttribute('aria-checked', 'true');
    expect(habitsSwitch).toHaveAttribute('aria-checked', 'true');
    expect(aiSwitch).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(microsSwitch);
    expect(microsSwitch).toHaveAttribute('aria-checked', 'false');
    expect(getUiPreferences().showMicronutrients).toBe(false);

    fireEvent.click(habitsSwitch);
    expect(habitsSwitch).toHaveAttribute('aria-checked', 'false');
    expect(getUiPreferences().showHabitsHeatmap).toBe(false);

    fireEvent.click(aiSwitch);
    expect(aiSwitch).toHaveAttribute('aria-checked', 'false');
    expect(getUiPreferences().showAiActions).toBe(false);
  });

  it('hides AI Scan in QuickActionDock and BottomNav immediately when showAiActions is off', () => {
    const onAction = vi.fn();
    const onOpenQuickActions = vi.fn();

    render(
      <>
        <UiPreferencesCard />
        <QuickActionDock open={true} onAction={onAction} />
        <BottomNav onOpenQuickActions={onOpenQuickActions} onDirectAction={onAction} />
      </>
    );

    expect(screen.getByRole('button', { name: 'AI Meal Scan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open photo scanner' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: /ai meal scan & ideas/i }));

    expect(screen.queryByRole('button', { name: 'AI Meal Scan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open photo scanner' })).not.toBeInTheDocument();
    // Non-AI actions remain available
    expect(screen.getByRole('button', { name: 'Barcode Scan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quick Search' })).toBeInTheDocument();
  });
});
