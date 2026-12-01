import 'fake-indexeddb/auto';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { db } from '@/lib/db/opencalory-db';
import { useLoggerStore } from '@/stores/logger-store';
import {
  DIARY_VIEW_MODE_STORAGE_KEY,
  DiaryEntriesView,
  DiaryViewToggle,
  MealCategoryPill,
  MealCategorySelect,
  useDiaryViewMode,
} from '../diary-entries-view';
import { MealSlotsView } from '../meal-slots-view';
import { QuickAddDrawer } from '@/components/logging/quick-add-drawer';
import { EditLogEntryDrawer } from '@/components/logging/edit-log-entry-drawer';
import HomePage from '@/app/page';
import type { FoodLogEntry } from '@/types/nutrition';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
}));

function makeEntry(
  id: string,
  name: string,
  mealSlot: string,
  calories: number,
  createdAt: number,
  date = '2026-11-20'
): FoodLogEntry {
  return {
    id,
    date,
    mealSlot,
    foodId: `food:${id}`,
    name,
    source: 'staple',
    amount: 100,
    unit: 'g',
    nutritionSnapshot: {
      calories,
      protein: 20,
      carbs: 30,
      fat: 8,
      fiber: 4,
      micros: {},
    },
    createdAt,
  };
}

function Harness({
  entries,
  onAddForMeal,
}: {
  entries: FoodLogEntry[];
  onAddForMeal?: (mealId: string) => void;
}) {
  const [viewMode, setViewMode] = useDiaryViewMode();

  return (
    <div>
      <DiaryViewToggle value={viewMode} onChange={setViewMode} />
      <DiaryEntriesView
        entries={entries}
        viewMode={viewMode}
        onAddForMeal={onAddForMeal}
        renderEntry={(entry, _idx, { showMealPill }) => (
          <li key={entry.id} data-testid={`entry-row-${entry.id}`}>
            <span>{entry.name}</span>
            {showMealPill && <MealCategoryPill slot={entry.mealSlot} />}
          </li>
        )}
      />
    </div>
  );
}

describe('DiaryEntriesView, DiaryViewToggle, MealCategoryPill & MealCategorySelect', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await db.delete();
    await db.open();
    useLoggerStore.setState({
      activeDate: '2026-11-20',
      dateDirection: null,
      activeMealSlot: 'log',
      activeSheet: null,
      searchInitialQuery: '',
      aiDraft: null,
      editingEntry: null,
      recipeSeedIngredients: null,
      undoToast: null,
      isCommandPaletteOpen: false,
      syncAuthLocked: false,
    });
  });

  it('defaults to Timeline view with compact meal pills and no meal group headers', () => {
    const entries = [
      makeEntry('e-1', 'Oatmeal', 'breakfast', 320, 1000),
      makeEntry('e-2', 'Chicken Rice', 'lunch', 520, 2000),
      makeEntry('e-3', 'Greek Yogurt', 'snacks', 150, 3000),
      makeEntry('e-4', 'Legacy Toast', 'log', 180, 4000),
    ];

    render(<Harness entries={entries} />);

    expect(screen.getByRole('button', { name: /^timeline$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^meals$/i })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('diary-timeline-list')).toBeInTheDocument();
    expect(screen.queryByTestId('diary-meals-view')).not.toBeInTheDocument();

    expect(within(screen.getByTestId('entry-row-e-1')).getByText('Breakfast')).toBeInTheDocument();
    expect(within(screen.getByTestId('entry-row-e-2')).getByText('Lunch')).toBeInTheDocument();
    expect(within(screen.getByTestId('entry-row-e-3')).getByText('Snack')).toBeInTheDocument();
    // Legacy 'log' row renders no meal pill
    expect(within(screen.getByTestId('entry-row-e-4')).queryByText(/log|unassigned/i)).not.toBeInTheDocument();
  });

  it('switches to Meals view with per-meal calorie subtotals, Unassigned legacy section, + quick-add callback, and persists to localStorage', () => {
    const onAddForMeal = vi.fn();
    const entries = [
      makeEntry('e-1', 'Oatmeal', 'breakfast', 320, 1000),
      makeEntry('e-2', 'Boiled Eggs', 'breakfast', 150, 1100),
      makeEntry('e-3', 'Chicken Rice', 'lunch', 520, 2000),
      makeEntry('e-4', 'Almonds', 'snacks', 160, 3000),
      makeEntry('e-5', 'Legacy Apple', 'log', 95, 4000),
    ];

    const { unmount } = render(<Harness entries={entries} onAddForMeal={onAddForMeal} />);

    fireEvent.click(screen.getByRole('button', { name: /^meals$/i }));

    expect(window.localStorage.getItem(DIARY_VIEW_MODE_STORAGE_KEY)).toBe('meals');
    expect(screen.getByTestId('diary-meals-view')).toBeInTheDocument();

    // Breakfast group subtotal: 320 + 150 = 470 kcal
    const breakfastGroup = screen.getByTestId('meal-group-breakfast');
    expect(within(breakfastGroup).getByRole('heading', { name: 'Breakfast' })).toBeInTheDocument();
    expect(within(breakfastGroup).getByText('470 kcal')).toBeInTheDocument();
    expect(within(breakfastGroup).getByText('Oatmeal')).toBeInTheDocument();
    expect(within(breakfastGroup).getByText('Boiled Eggs')).toBeInTheDocument();
    // Redundant pill hidden inside its own meal group
    expect(within(screen.getByTestId('entry-row-e-1')).queryByText('Breakfast')).not.toBeInTheDocument();

    // Lunch group subtotal: 520 kcal
    const lunchGroup = screen.getByTestId('meal-group-lunch');
    expect(within(lunchGroup).getByText('520 kcal')).toBeInTheDocument();
    expect(within(lunchGroup).getByText('Chicken Rice')).toBeInTheDocument();

    // Dinner group is empty -> 0 kcal + quick-add trigger
    const dinnerGroup = screen.getByTestId('meal-group-dinner');
    expect(within(dinnerGroup).getByRole('heading', { name: 'Dinner' })).toBeInTheDocument();
    expect(within(dinnerGroup).getByText('0 kcal')).toBeInTheDocument();

    // Snack group includes normalized 'snacks'
    const snackGroup = screen.getByTestId('meal-group-snack');
    expect(within(snackGroup).getByText('160 kcal')).toBeInTheDocument();
    expect(within(snackGroup).getByText('Almonds')).toBeInTheDocument();

    // Unassigned group renders legacy 'log' row
    const unassignedGroup = screen.getByTestId('meal-group-unassigned');
    expect(within(unassignedGroup).getByRole('heading', { name: 'Unassigned' })).toBeInTheDocument();
    expect(within(unassignedGroup).getByText('95 kcal')).toBeInTheDocument();
    expect(within(unassignedGroup).getByText('Legacy Apple')).toBeInTheDocument();

    // Clicking + on Dinner calls onAddForMeal('dinner')
    fireEvent.click(within(dinnerGroup).getByRole('button', { name: /add food to dinner/i }));
    expect(onAddForMeal).toHaveBeenCalledWith('dinner');

    // Persists across remount
    unmount();
    render(<Harness entries={entries.slice(0, 3)} onAddForMeal={onAddForMeal} />);
    expect(screen.getByRole('button', { name: /^meals$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('diary-meals-view')).toBeInTheDocument();
    // No legacy 'log' rows -> Unassigned section omitted
    expect(screen.queryByTestId('meal-group-unassigned')).not.toBeInTheDocument();
  });

  it('syncs view mode across mounted components via custom event', () => {
    function DualMount() {
      const [modeA, setModeA] = useDiaryViewMode();
      const [modeB, setModeB] = useDiaryViewMode();
      return (
        <div>
          <div data-testid="pane-a">
            <span data-testid="mode-a">{modeA}</span>
            <DiaryViewToggle value={modeA} onChange={setModeA} />
          </div>
          <div data-testid="pane-b">
            <span data-testid="mode-b">{modeB}</span>
            <DiaryViewToggle value={modeB} onChange={setModeB} />
          </div>
        </div>
      );
    }

    render(<DualMount />);
    expect(screen.getByTestId('mode-a')).toHaveTextContent('timeline');
    expect(screen.getByTestId('mode-b')).toHaveTextContent('timeline');

    fireEvent.click(within(screen.getByTestId('pane-a')).getByRole('button', { name: /^meals$/i }));

    expect(screen.getByTestId('mode-a')).toHaveTextContent('meals');
    expect(screen.getByTestId('mode-b')).toHaveTextContent('meals');
  });

  it('renders MealCategorySelect with Auto (by time) option when auto=true and Unassigned when auto=false', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MealCategorySelect value="log" onChange={onChange} auto />
    );

    const select = screen.getByLabelText(/meal/i) as HTMLSelectElement;
    expect(select.value).toBe('log');
    expect(within(select).getByRole('option', { name: /auto \(by time\)/i })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'dinner' } });
    expect(onChange).toHaveBeenCalledWith('dinner');

    rerender(<MealCategorySelect value="log" onChange={onChange} />);
    const editSelect = screen.getByLabelText(/meal/i) as HTMLSelectElement;
    expect(within(editSelect).getByRole('option', { name: /unassigned/i })).toBeInTheDocument();
  });

  it('integrates Timeline | Meals toggle on both Home (/) and /log with shared persistence and multi-select support', async () => {
    await db.foodLogs.bulkPut([
      makeEntry('h-1', 'Eggs Benedict', 'breakfast', 410, 1000),
      makeEntry('h-2', 'Salmon Bowl', 'dinner', 560, 2000),
    ]);

    const { unmount } = render(<HomePage />);
    const homeSection = screen.getByRole('region', { name: 'Logged Entries' });
    await within(homeSection).findByText('Eggs Benedict');

    // Home defaults to Timeline with compact meal pills
    expect(within(homeSection).getByTestId('diary-timeline-list')).toBeInTheDocument();
    expect(within(homeSection).getByText('Breakfast')).toBeInTheDocument();

    // Toggle Home to Meals
    fireEvent.click(within(homeSection).getByRole('button', { name: /^meals$/i }));
    const homeDinner = within(homeSection).getByTestId('meal-group-dinner');
    expect(within(homeDinner).getByTestId('meal-group-calories-dinner')).toHaveTextContent(
      '560 kcal'
    );
    fireEvent.click(within(homeDinner).getByRole('button', { name: /add food to dinner/i }));
    expect(useLoggerStore.getState().activeSheet).toBe('search');
    expect(useLoggerStore.getState().activeMealSlot).toBe('dinner');
    unmount();

    // /log opens already synced to Meals mode from localStorage and supports multi-select
    render(<MealSlotsView />);
    const logSection = screen.getByRole('region', { name: 'Logged Entries' });
    await within(logSection).findByText('Eggs Benedict');
    expect(within(logSection).getByTestId('diary-meals-view')).toBeInTheDocument();

    fireEvent.click(within(logSection).getByRole('button', { name: /^select$/i }));
    fireEvent.click(within(logSection).getByLabelText(/select eggs benedict/i));
    fireEvent.click(within(logSection).getByLabelText(/select salmon bowl/i));
    expect(screen.getByTestId('multi-select-action-bar')).toHaveTextContent('2 selected');
  });

  it('resolves time-of-day meal slot in QuickAddDrawer when Auto and allows editing mealSlot in EditLogEntryDrawer', async () => {
    const onCloseQuickAdd = vi.fn();
    const { unmount } = render(
      <QuickAddDrawer open date="2026-11-20" mealSlot="log" onClose={onCloseQuickAdd} />
    );

    const mealSelect = screen.getByLabelText(/^meal$/i) as HTMLSelectElement;
    expect(mealSelect.value).toBe('log');

    fireEvent.change(screen.getByLabelText(/description/i), { target: { value: 'Auto Slot Whey' } });
    fireEvent.change(screen.getByLabelText(/protein/i), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /log quick add/i }));

    await waitFor(async () => {
      const all = await db.foodLogs.toArray();
      expect(all).toHaveLength(1);
      expect(['breakfast', 'lunch', 'dinner', 'snack']).toContain(all[0].mealSlot);
    });
    unmount();

    const [logged] = await db.foodLogs.toArray();
    const targetCategory = logged.mealSlot === 'dinner' ? 'breakfast' : 'dinner';
    const onCloseEdit = vi.fn();
    render(<EditLogEntryDrawer entry={logged} onClose={onCloseEdit} />);

    fireEvent.change(screen.getByLabelText(/^meal$/i), { target: { value: targetCategory } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(async () => {
      const updated = await db.foodLogs.get(logged.id);
      expect(updated?.mealSlot).toBe(targetCategory);
    });
  });
});
