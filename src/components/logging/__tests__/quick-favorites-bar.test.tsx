import React from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import {
  QUICK_FAVORITES_STORAGE_KEY,
  addQuickFavorite,
  getQuickFavorites,
  removeQuickFavorite,
  resetQuickFavorites,
} from '@/lib/config/quick-favorites';
import { QuickFavoritesBar } from '../quick-favorites-bar';
import { db } from '@/lib/db/opencalory-db';
import { useLoggerStore } from '@/stores/logger-store';

describe('quick-favorites localStorage store', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetQuickFavorites();
  });

  afterEach(() => {
    window.localStorage.clear();
    resetQuickFavorites();
  });

  it('adds, persists, and removes favorites under calorycheck_quick_favorites', () => {
    expect(getQuickFavorites()).toEqual([]);

    const created = addQuickFavorite({
      name: 'Whey Shake',
      calories: 120,
      protein: 24,
      carbs: 3,
      fat: 1.5,
      mealSlot: 'snack',
    });

    expect(created.id).toBeTruthy();
    expect(getQuickFavorites()).toHaveLength(1);

    const raw = window.localStorage.getItem(QUICK_FAVORITES_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual([created]);

    removeQuickFavorite(created.id);
    expect(getQuickFavorites()).toEqual([]);
    expect(window.localStorage.getItem(QUICK_FAVORITES_STORAGE_KEY)).toBeNull();
  });

  it('safely ignores malformed JSON or invalid items in localStorage', () => {
    window.localStorage.setItem(QUICK_FAVORITES_STORAGE_KEY, '{broken');
    expect(getQuickFavorites()).toEqual([]);

    window.localStorage.setItem(
      QUICK_FAVORITES_STORAGE_KEY,
      JSON.stringify([
        null,
        { id: '', name: 'No ID' },
        { id: 'fav-1', name: 'Creatine', calories: -5, protein: 0, carbs: 0, fat: 0, mealSlot: 'breakfast' },
      ])
    );

    expect(getQuickFavorites()).toEqual([
      {
        id: 'fav-1',
        name: 'Creatine',
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
        mealSlot: 'breakfast',
      },
    ]);
  });
});

describe('QuickFavoritesBar', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    resetQuickFavorites();
    useLoggerStore.setState({
      activeDate: '2026-12-10',
      undoToast: null,
    });
    await db.delete();
    await db.open();
  });

  afterEach(async () => {
    cleanup();
    window.localStorage.clear();
    resetQuickFavorites();
    useLoggerStore.setState({ undoToast: null });
    await db.delete();
  });

  it('creates a new Quick Favorite from the modal with auto-calculated calories', () => {
    render(<QuickFavoritesBar />);

    fireEvent.click(screen.getByRole('button', { name: /add quick favorite/i }));
    expect(screen.getByTestId('quick-favorite-modal')).toBeInTheDocument();

    // Validation when name is empty
    fireEvent.click(screen.getByRole('button', { name: /save favorite/i }));
    expect(screen.getByText(/please enter a name/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^name$/i), {
      target: { value: 'Morning Oats & Whey' },
    });
    fireEvent.change(screen.getByLabelText(/protein \(g\)/i), {
      target: { value: '35' },
    });
    fireEvent.change(screen.getByLabelText(/carbs \(g\)/i), {
      target: { value: '50' },
    });
    fireEvent.change(screen.getByLabelText(/fat \(g\)/i), {
      target: { value: '8' },
    });

    // 35*4 + 50*4 + 8*9 = 140 + 200 + 72 = 412 kcal
    expect(screen.getByLabelText(/calories \(kcal\)/i)).toHaveValue(412);

    fireEvent.click(screen.getByRole('button', { name: /save favorite/i }));

    expect(screen.queryByTestId('quick-favorite-modal')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /log morning oats & whey \(412 kcal\)/i })
    ).toBeInTheDocument();
    expect(getQuickFavorites()).toHaveLength(1);
  });

  it('logs a favorite in 1 tap to IndexedDB for activeDate and supports undo via undoToast', async () => {
    addQuickFavorite({
      name: 'Post-Workout Shake',
      calories: 250,
      protein: 40,
      carbs: 15,
      fat: 3,
      mealSlot: 'lunch',
    });

    render(<QuickFavoritesBar />);

    fireEvent.click(
      screen.getByRole('button', { name: /log post-workout shake \(250 kcal\)/i })
    );

    await waitFor(async () => {
      const entries = await db.foodLogs.where('date').equals('2026-12-10').toArray();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        name: 'Post-Workout Shake',
        date: '2026-12-10',
        mealSlot: 'lunch',
        source: 'quick_add',
        nutritionSnapshot: {
          calories: 250,
          protein: 40,
          carbs: 15,
          fat: 3,
          fiber: 0,
          micros: {},
        },
      });
    });

    const toast = useLoggerStore.getState().undoToast;
    expect(toast).not.toBeNull();
    expect(toast?.message).toBe('Logged Post-Workout Shake');

    // Triggering undo removes the logged entry
    await toast!.onUndo();
    const remaining = await db.foodLogs.where('date').equals('2026-12-10').toArray();
    expect(remaining).toHaveLength(0);
  });

  it('removes a favorite in Edit mode and updates localStorage', () => {
    addQuickFavorite({
      name: 'Creatine 5g',
      calories: 0,
      protein: 0,
      carbs: 0,
      fat: 0,
      mealSlot: 'breakfast',
    });

    render(<QuickFavoritesBar />);

    expect(screen.getByText('Creatine 5g')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove creatine 5g/i }));

    expect(screen.queryByText('Creatine 5g')).not.toBeInTheDocument();
    expect(getQuickFavorites()).toEqual([]);
  });
});
