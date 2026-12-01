import 'fake-indexeddb/auto';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { useLoggerStore, type AiDraftItem } from '@/stores/logger-store';
import { db } from '@/lib/db/opencalory-db';
import { AiMealScannerSheet, tryDeterministicRefine } from '../ai-meal-scanner-sheet';
import { POST as postMealScan, maxDuration as mealScanMaxDuration } from '@/app/api/ai/meal-scan/route';
import { maxDuration as labelOcrMaxDuration } from '@/app/api/ai/label-ocr/route';
import { maxDuration as refineMaxDuration } from '@/app/api/ai/refine/route';
import { maxDuration as healthMaxDuration } from '@/app/api/ai/health/route';
import { clearAiRuntimeCaches } from '@/lib/ai/openai-compat';
import { consumeProgressStream, type AiProgressPhase } from '@/lib/ai/meal-scan-progress';
import { AppShell } from '@/components/shell/app-shell';
import type { FoodItem } from '@/types/nutrition';

const originalCreateElement = document.createElement.bind(document);

describe('Task 10: AI Meal Scanner Sheet & HITL Review', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    useLoggerStore.setState({
      activeDate: '2026-11-14',
      activeMealSlot: 'lunch',
      activeSheet: null,
      aiDraft: null,
      syncAuthLocked: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  // 1. Exact test from task-10-brief.md
  test('updates totals instantaneously on multiplier/gram change, swaps food preserving grams, and logs on confirm', async () => {
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: 'data:image/jpeg;base64,abc',
      contextPrompt: 'chicken and rice',
      items: [
        {
          id: '1',
          name: 'AI Rice',
          grams: 100,
          per100g: { calories: 130, protein: 2.7, carbs: 28, fat: 0.3, fiber: 0.4 },
          verifiedSource: null,
        },
      ],
    });
    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    // Click 1.5x multiplier chip on the row
    fireEvent.click(screen.getByRole('button', { name: '1.5x' }));
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('195');
    expect(await db.foodLogs.count()).toBe(0); // never auto-logged

    // Click Confirm & Log
    fireEvent.click(screen.getByRole('button', { name: /confirm & log/i }));
    await waitFor(async () => expect(await db.foodLogs.count()).toBe(1));
    const entries = await db.foodLogs.toArray();
    expect(entries[0].amount).toBe(150);
    expect(entries[0].nutritionSnapshot.calories).toBe(195);
    expect(entries[0].source).toBe('ai_scan');
    expect(useLoggerStore.getState().aiDraft).toBeNull();
  });

  // 2. Multipliers and direct inputs without compounding
  test('handles quick multipliers (0.5x, 1x, 2x) and direct numeric/slider input cleanly without compounding', async () => {
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: null,
      contextPrompt: '',
      items: [
        {
          id: 'item-1',
          name: 'Grilled Chicken',
          grams: 200,
          per100g: { calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0 },
          verifiedSource: null,
        },
      ],
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="dinner" onClose={() => {}} />);

    // Baseline is 200g -> 330 kcal
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('330');

    // Click 0.5x -> 100g -> 165 kcal
    fireEvent.click(screen.getByRole('button', { name: '0.5x' }));
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('165');

    // Click 2x -> 400g (200g baseline * 2, not 100g * 2) -> 660 kcal
    fireEvent.click(screen.getByRole('button', { name: '2x' }));
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('660');

    // Click 1x -> back to 200g -> 330 kcal
    fireEvent.click(screen.getByRole('button', { name: '1x' }));
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('330');

    // Numeric input direct edit
    const numInput = screen.getByRole('spinbutton', { name: /grams for Grilled Chicken/i });
    fireEvent.change(numInput, { target: { value: '150' } });
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('248'); // 165 * 1.5 = 247.5 -> 248

    // Range slider edit
    const rangeSlider = screen.getByRole('slider', { name: /gram slider for Grilled Chicken/i });
    fireEvent.change(rangeSlider, { target: { value: '250' } });
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('413'); // 165 * 2.5 = 412.5 -> 413
  });

  // 3. Verification Swap preserves row grams and handles perServing conversion
  test('verification swap modal searches staples/cache/usda, swaps food preserving current grams, and handles perServing density', async () => {
    // Seed cached custom product with perServing basis
    const cachedItem: FoodItem = {
      id: 'custom:protein-shake',
      name: 'Custom Protein Shake',
      source: 'custom_barcode',
      basis: 'perServing',
      servingSize: 50,
      servingUnit: 'g',
      nutrientsPerBasis: { calories: 180, protein: 30, carbs: 4, fat: 2, fiber: 1 },
      micronutrientsPerBasis: { calciumMg: 200 },
      updatedAt: Date.now(),
    };
    await db.foodsCache.put(cachedItem);

    // Seed staple in mock staples or staple search
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: null,
      contextPrompt: '',
      items: [
        {
          id: 'item-swap',
          name: 'Generic White Rice',
          grams: 150,
          per100g: { calories: 130, protein: 2.7, carbs: 28, fat: 0.3, fiber: 0.4 },
          verifiedSource: null,
        },
      ],
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    // Click Verify / Swap button on the row
    fireEvent.click(screen.getByRole('button', { name: /verify \/ swap/i }));

    // Modal opens
    expect(screen.getByRole('dialog', { name: /verify or swap food/i })).toBeInTheDocument();

    // Search for cached protein shake
    const searchInput = screen.getByPlaceholderText(/search staples, usda, or saved foods/i);
    fireEvent.change(searchInput, { target: { value: 'Protein Shake' } });

    // Wait for search results
    await waitFor(() => {
      expect(screen.getByText('Custom Protein Shake')).toBeInTheDocument();
    });

    // Select the food
    fireEvent.click(screen.getByText('Custom Protein Shake'));

    // Modal closes
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /verify or swap food/i })).not.toBeInTheDocument();
    });

    // Current grams (150g) must be preserved!
    // Density converted from perServing (50g): 180 kcal / 50g = 360 kcal / 100g.
    // For 150g: 360 * 1.5 = 540 kcal!
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('540');
    expect(screen.getByText('Custom Protein Shake')).toBeInTheDocument();
    // Badge shows verified source
    expect(screen.getByText(/verified/i)).toBeInTheDocument();
  });

  // 4. Add missing ingredient and delete item
  test('allows deleting an item and adding a missing ingredient', async () => {
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: null,
      contextPrompt: '',
      items: [
        {
          id: 'item-del',
          name: 'Extra Butter',
          grams: 20,
          per100g: { calories: 717, protein: 0.9, carbs: 0.1, fat: 81, fiber: 0 },
          verifiedSource: null,
        },
        {
          id: 'item-keep',
          name: 'Steamed Broccoli',
          grams: 100,
          per100g: { calories: 35, protein: 2.4, carbs: 7.2, fat: 0.4, fiber: 2.6 },
          verifiedSource: null,
        },
      ],
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    // Initial calories: 20g butter (143.4) + 100g broccoli (35) = 178 kcal
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('178');

    // Delete butter
    const deleteButterBtn = screen.getByRole('button', { name: /delete Extra Butter/i });
    fireEvent.click(deleteButterBtn);

    // Only broccoli remains: 35 kcal
    expect(screen.queryByText('Extra Butter')).not.toBeInTheDocument();
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('35');

    // Add missing ingredient
    fireEvent.click(screen.getByRole('button', { name: /add missing ingredient/i }));
    expect(screen.getByRole('dialog', { name: /verify or swap food|add ingredient/i })).toBeInTheDocument();

    // Type manual ingredient if not searching, or select food
    const nameInput = screen.getByPlaceholderText(/ingredient name/i);
    const gramsInput = screen.getByPlaceholderText(/grams/i);
    const calInput = screen.getByPlaceholderText(/calories per 100g/i);
    fireEvent.change(nameInput, { target: { value: 'Olive Oil' } });
    fireEvent.change(gramsInput, { target: { value: '10' } });
    fireEvent.change(calInput, { target: { value: '884' } });

    fireEvent.click(screen.getByRole('button', { name: /add to meal/i }));

    // Olive oil added: 10g of 884 kcal/100g = 88.4 kcal + 35 = 123 kcal
    await waitFor(() => {
      expect(screen.getByText('Olive Oil')).toBeInTheDocument();
      expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('123');
    });
  });

  // 5. Stage 1 Image Intake -> Stage 2 Pre-Scan HITL Context -> /api/ai/meal-scan -> Stage 3 Review
  test('Stage 1 intakes photo first, transitions to pre-scan HITL context, analyzes via /api/ai/meal-scan, and transitions to review', async () => {
    // Mock createImageBitmap and canvas for compressImageToJpeg
    const mockClose = vi.fn();
    const mockBitmap = { width: 800, height: 600, close: mockClose };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(mockBitmap));

    const mockDrawImage = vi.fn();
    const mockToDataURL = vi.fn().mockReturnValue('data:image/jpeg;base64,compressed-jpeg-data');

    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: mockDrawImage }),
          toDataURL: mockToDataURL,
        } as unknown as HTMLCanvasElement;
      }
      return originalCreateElement(tagName);
    });

    // Mock fetch for /api/ai/meal-scan
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/ai/meal-scan')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                name: 'Grilled Salmon',
                grams: 180,
                per100g: { calories: 208, protein: 22, carbs: 0, fat: 13, fiber: 0 },
              },
              {
                name: 'Asparagus',
                grams: 100,
                per100g: { calories: 20, protein: 2.2, carbs: 3.9, fat: 0.1, fiber: 2.1 },
              },
            ],
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="dinner" onClose={() => {}} />);

    // Stage 1: Image Intake only (no context prompt or Analyze button yet)
    expect(screen.getByText(/ai meal scanner/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/cooking oil, sauces, prep style/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /analyze meal/i })).not.toBeInTheDocument();

    // Upload an image file
    const file = new File(['fake-image'], 'meal.jpg', { type: 'image/jpeg' });
    const fileInput = screen.getByLabelText(/upload meal photo|take photo/i, { selector: 'input' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    // Wait for Stage 2 Pre-Scan HITL transition with image preview and context prompt
    await waitFor(() => {
      expect(screen.getByAltText(/meal preview/i)).toBeInTheDocument();
      expect(screen.getByText(/what's in this meal\?/i)).toBeInTheDocument();
    });

    // Type what's in the meal (HITL before vision scan)
    const promptTextarea = screen.getByPlaceholderText(/cooking oil, sauces, prep style/i);
    fireEvent.change(promptTextarea, { target: { value: 'Cooked with 1 tbsp butter and garlic' } });

    // Vision scan has NOT fired automatically on upload
    expect(fetchSpy).not.toHaveBeenCalled();

    // Click Analyze Meal
    const analyzeBtn = screen.getByRole('button', { name: /analyze meal/i });
    expect(analyzeBtn).not.toBeDisabled();
    fireEvent.click(analyzeBtn);

    // Verify Stage 3 review transition with returned items
    await waitFor(() => {
      expect(screen.getByText('Grilled Salmon')).toBeInTheDocument();
      expect(screen.getByText('Asparagus')).toBeInTheDocument();
    });

    // Total calories: 180g salmon (374.4) + 100g asparagus (20) = 394 kcal
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('394');

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/ai/meal-scan',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          imageDataUrl: 'data:image/jpeg;base64,compressed-jpeg-data',
          contextPrompt: 'Cooked with 1 tbsp butter and garlic',
        }),
      })
    );
  });

  // 6. Pre-Scan HITL error handling retains image & context prompt
  test('Pre-Scan HITL shows inline error banner on scan failure while retaining image & context prompt', async () => {
    const mockClose = vi.fn();
    const mockBitmap = { width: 500, height: 500, close: mockClose };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(mockBitmap));

    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: vi.fn() }),
          toDataURL: () => 'data:image/jpeg;base64,retry-data',
        } as unknown as HTMLCanvasElement;
      }
      return originalCreateElement(tagName);
    });

    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: 'AI service unavailable. Please try again.' }),
    } as Response);

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="dinner" onClose={() => {}} />);

    // Intake photo first
    const file = new File(['fake-image'], 'meal.jpg', { type: 'image/jpeg' });
    const fileInput = screen.getByLabelText(/upload meal photo|take photo/i, { selector: 'input' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByAltText(/meal preview/i)).toBeInTheDocument();
    });

    const promptTextarea = screen.getByPlaceholderText(/cooking oil, sauces, prep style/i);
    fireEvent.change(promptTextarea, { target: { value: 'Keep my prompt intact' } });

    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

    // Error banner appears
    await waitFor(() => {
      expect(screen.getByText(/AI service unavailable\. Please try again\./i)).toBeInTheDocument();
    });

    // Image and prompt are preserved
    expect(screen.getByAltText(/meal preview/i)).toBeInTheDocument();
    expect(promptTextarea).toHaveValue('Keep my prompt intact');

    // Can return back to Stage 1 photo intake via back button
    fireEvent.click(screen.getByRole('button', { name: /back to photo upload/i }));
    expect(screen.queryByAltText(/meal preview/i)).not.toBeInTheDocument();
    expect(screen.getByText(/take photo or upload image/i)).toBeInTheDocument();
  });

  // 7. Conversational "Refine with AI" success and error handling
  test('Conversational "Refine with AI" updates draft items on success, and keeps draft intact on error', async () => {
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: 'data:image/jpeg;base64,initial-photo',
      contextPrompt: 'initial context',
      items: [
        {
          id: '1',
          name: 'Pork Chop',
          grams: 150,
          per100g: { calories: 242, protein: 27, carbs: 0, fat: 14, fiber: 0 },
          verifiedSource: null,
        },
      ],
    });

    let refineSuccess = true;
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/ai/refine')) {
        if (!refineSuccess) {
          return {
            ok: false,
            status: 422,
            json: async () => ({ error: 'Could not understand refinement instruction' }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                name: 'Pork Chop (Trimmed)',
                grams: 120,
                per100g: { calories: 200, protein: 28, carbs: 0, fat: 9, fiber: 0 },
              },
            ],
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="dinner" onClose={() => {}} />);

    const refineInput = screen.getByPlaceholderText(/e\.g\., remove the cheese, make the chicken 200g/i);
    const refineBtn = screen.getByRole('button', { name: /refine/i });

    // First test successful refine
    fireEvent.change(refineInput, { target: { value: 'Make it trimmed and 120 grams' } });
    fireEvent.click(refineBtn);

    await waitFor(() => {
      expect(screen.getByText('Pork Chop (Trimmed)')).toBeInTheDocument();
      // 120g * 200 kcal / 100g = 240 kcal
      expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('240');
    });

    // Second test error handling
    refineSuccess = false;
    fireEvent.change(refineInput, { target: { value: 'Invalid gibberish command' } });
    fireEvent.click(refineBtn);

    await waitFor(() => {
      expect(screen.getByText(/Could not understand refinement instruction/i)).toBeInTheDocument();
    });
    // Draft items still intact
    expect(screen.getByText('Pork Chop (Trimmed)')).toBeInTheDocument();
  });

  // 8. AppShell integration and escape key close
  test('AppShell renders AiMealScannerSheet when activeSheet is "ai-scan" and supports Escape key close', async () => {
    render(
      <AppShell>
        <div>Content</div>
      </AppShell>
    );

    // Initially sheet is closed
    expect(screen.queryByTestId('ai-meal-scanner-sheet')).not.toBeInTheDocument();

    // Open sheet via quick action dock
    fireEvent.click(screen.getByRole('button', { name: /open quick actions/i }));
    const aiScanAction = screen.getByRole('button', { name: /ai meal scan/i });
    fireEvent.click(aiScanAction);

    expect(await screen.findByTestId('ai-meal-scanner-sheet')).toBeInTheDocument();

    // Press Escape to close
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useLoggerStore.getState().activeSheet).toBeNull();
  });

  // 9. Regression: Escape key handling with open HitlVerificationSwapModal
  test('regression: opening HitlVerificationSwapModal and pressing Escape closes ONLY swap modal while keeping AiMealScannerSheet open', () => {
    const handleClose = vi.fn();
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: 'data:image/jpeg;base64,photo',
      contextPrompt: '',
      items: [
        {
          id: 'item-esc',
          name: 'Sweet Potato',
          grams: 150,
          per100g: { calories: 86, protein: 1.6, carbs: 20, fat: 0.1, fiber: 3 },
          verifiedSource: null,
        },
      ],
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={handleClose} />);

    // Open swap modal
    fireEvent.click(screen.getByRole('button', { name: /verify \/ swap/i }));
    expect(screen.getByRole('dialog', { name: /verify or swap food/i })).toBeInTheDocument();

    // Press Escape
    fireEvent.keyDown(window, { key: 'Escape' });

    // Swap modal must be closed
    expect(screen.queryByRole('dialog', { name: /verify or swap food/i })).not.toBeInTheDocument();

    // Parent sheet must still be open and handleClose NOT called
    expect(handleClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('ai-meal-scanner-sheet')).toBeInTheDocument();
  });

  // 10. Regression: Confirming & logging resets draft and local state so reopening starts clean in Stage 1
  test('regression: confirming and logging resets draft and local state so reopening starts clean in Stage 1', async () => {
    const handleClose = vi.fn();
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: 'data:image/jpeg;base64,my-test-photo',
      contextPrompt: 'cooked with olive oil',
      items: [
        {
          id: 'item-log',
          name: 'Steak',
          grams: 200,
          per100g: { calories: 250, protein: 26, carbs: 0, fat: 17, fiber: 0 },
          verifiedSource: null,
        },
      ],
    });

    const { rerender } = render(
      <AiMealScannerSheet open date="2026-11-14" mealSlot="dinner" onClose={handleClose} />
    );

    // Confirm and log
    fireEvent.click(screen.getByRole('button', { name: /confirm & log/i }));
    await waitFor(async () => expect(await db.foodLogs.count()).toBe(1));
    expect(handleClose).toHaveBeenCalled();

    // Reopen sheet (simulate close then reopen in AppShell)
    rerender(<AiMealScannerSheet open={false} date="2026-11-14" mealSlot="dinner" onClose={handleClose} />);
    rerender(<AiMealScannerSheet open={true} date="2026-11-14" mealSlot="dinner" onClose={handleClose} />);

    // Should be back to Stage 1 with clean state (no leftover image preview, back on upload screen)
    expect(screen.queryByAltText(/meal preview/i)).not.toBeInTheDocument();
    expect(screen.getByText(/take photo or upload image/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/cooking oil, sauces, prep style/i)).not.toBeInTheDocument();
  });

  // 11. Regression: Refine with AI updates baselineGrams cleanly
  test('regression: clicking 1x after Refine with AI preserves refined gram value instead of reverting to stale pre-refine grams', async () => {
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: 'data:image/jpeg;base64,test',
      contextPrompt: '',
      items: [
        {
          id: '1',
          name: 'Pork Chop',
          grams: 100,
          per100g: { calories: 200, protein: 25, carbs: 0, fat: 10, fiber: 0 },
          verifiedSource: null,
        },
      ],
    });

    vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          {
            id: '1',
            name: 'Pork Chop',
            grams: 250,
            per100g: { calories: 200, protein: 25, carbs: 0, fat: 10, fiber: 0 },
          },
        ],
      }),
    } as Response);

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="dinner" onClose={() => {}} />);

    // Initial grams: 100g -> 200 kcal
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('200');

    // Refine to 250g
    const refineInput = screen.getByPlaceholderText(/e\.g\., remove the cheese, make the chicken 200g/i);
    fireEvent.change(refineInput, { target: { value: 'Make it 250 grams' } });
    fireEvent.click(screen.getByRole('button', { name: /refine/i }));

    await waitFor(() => {
      // 250g * 2 = 500 kcal
      expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('500');
    });

    // Now click '1x' multiplier: it must preserve the 250g refined baseline, NOT snap back to 100g!
    fireEvent.click(screen.getByRole('button', { name: '1x' }));
    expect(screen.getByTestId('hitl-total-calories')).toHaveTextContent('500');
  });

  // 12. Fiber and 12 micronutrients display, live scaling, and persistence on Confirm & Log
  test('displays estimated fiber and all 12 micronutrients, updates live on scaling, and logs them to foodLogs', async () => {
    useLoggerStore.getState().setAiDraft({
      imageDataUrl: 'data:image/jpeg;base64,test',
      contextPrompt: 'spinach salmon bowl',
      items: [
        {
          id: 'item-micros',
          name: 'Spinach & Salmon',
          grams: 100,
          per100g: { calories: 150, protein: 16, carbs: 4, fat: 8, fiber: 2.5 },
          microsPer100g: {
            sodiumMg: 120,
            potassiumMg: 450,
            calciumMg: 80,
            ironMg: 2.1,
            magnesiumMg: 60,
            zincMg: 0.9,
            vitaminAMcg: 350,
            vitaminCMg: 18,
            vitaminDMcg: 5.5,
            vitaminB6Mg: 0.4,
            vitaminB12Mcg: 1.8,
            folateMcg: 95,
          },
          verifiedSource: null,
        },
      ],
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    // Fiber total is shown
    expect(screen.getByTestId('hitl-total-fiber')).toHaveTextContent('2.5g');

    // Expand Estimated Micronutrients (12)
    fireEvent.click(screen.getByRole('button', { name: /estimated micronutrients/i }));
    const microsGrid = screen.getByTestId('hitl-micronutrients-grid');
    expect(microsGrid).toHaveTextContent('Sodium');
    expect(microsGrid).toHaveTextContent('120mg');
    expect(microsGrid).toHaveTextContent('Potassium');
    expect(microsGrid).toHaveTextContent('450mg');
    expect(microsGrid).toHaveTextContent('Folate');
    expect(microsGrid).toHaveTextContent('95mcg');

    // Scale to 2x (200g) -> values double live
    fireEvent.click(screen.getByRole('button', { name: '2x' }));
    expect(screen.getByTestId('hitl-total-fiber')).toHaveTextContent('5g');
    expect(microsGrid).toHaveTextContent('240mg');
    expect(microsGrid).toHaveTextContent('900mg');
    expect(microsGrid).toHaveTextContent('190mcg');

    // Confirm & Log persists scaled fiber and all 12 micronutrients
    fireEvent.click(screen.getByRole('button', { name: /confirm & log/i }));
    await waitFor(async () => expect(await db.foodLogs.count()).toBe(1));
    const entries = await db.foodLogs.toArray();
    expect(entries[0].nutritionSnapshot.fiber).toBe(5);
    expect(entries[0].nutritionSnapshot.micros).toEqual({
      sodiumMg: 240,
      potassiumMg: 900,
      calciumMg: 160,
      ironMg: 4.2,
      magnesiumMg: 120,
      zincMg: 1.8,
      vitaminAMcg: 700,
      vitaminCMg: 36,
      vitaminDMcg: 11,
      vitaminB6Mg: 0.8,
      vitaminB12Mcg: 3.6,
      folateMcg: 190,
    });
  });

  test('tryDeterministicRefine handles local portion edits without API calls and defers qualitative edits to AI', () => {
    const sampleItems: AiDraftItem[] = [
      {
        id: 'i-chicken',
        name: 'Chicken Breast',
        grams: 150,
        per100g: { calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0 },
        microsPer100g: {},
        verifiedSource: null,
      },
      {
        id: 'i-rice',
        name: 'White Rice',
        grams: 100,
        per100g: { calories: 130, protein: 2.7, carbs: 28, fat: 0.3, fiber: 0.4 },
        microsPer100g: {},
        verifiedSource: null,
      },
      {
        id: 'i-butter',
        name: 'Butter',
        grams: 15,
        per100g: { calories: 717, protein: 0.9, carbs: 0.1, fat: 81, fiber: 0 },
        microsPer100g: {},
        verifiedSource: null,
      },
    ];

    const singleUpdated = tryDeterministicRefine([sampleItems[0]], 'Make it 250 grams');
    expect(singleUpdated).toHaveLength(1);
    expect(singleUpdated?.[0].grams).toBe(250);

    const doubledRice = tryDeterministicRefine(sampleItems, 'double the rice');
    expect(doubledRice?.find((i) => i.id === 'i-rice')?.grams).toBe(200);

    const removedButter = tryDeterministicRefine(sampleItems, 'remove the butter');
    expect(removedButter).toHaveLength(2);
    expect(removedButter?.some((i) => i.id === 'i-butter')).toBe(false);

    // Qualitative prep changes must still defer to LLM refinement
    expect(tryDeterministicRefine(sampleItems, 'Make it trimmed and 120 grams')).toBeNull();
  });

  // 14. Task 11: Text-Only Describe Meal mode, extended nutrients, and separate Save as Recipe action
  test('supports Describe Meal (Text) without uploading a photo, displays extended nutrients, and renders separate Save as Recipe action in Stage 3', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/ai/meal-scan')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                name: 'Boiled Eggs',
                grams: 100,
                per100g: { calories: 155, protein: 12.6, carbs: 1.1, fat: 10.6, fiber: 0 },
                microsPer100g: {
                  sodiumMg: 124,
                  sugarG: 1.1,
                  saturatedFatG: 3.3,
                  cholesterolMg: 373,
                },
              },
              {
                name: 'White Rice',
                grams: 150,
                per100g: { calories: 130, protein: 2.7, carbs: 28, fat: 0.3, fiber: 0.4 },
                microsPer100g: {
                  sugarG: 0.1,
                  saturatedFatG: 0.1,
                },
              },
              {
                name: 'Black Coffee',
                grams: 240,
                per100g: { calories: 2, protein: 0.2, carbs: 0, fat: 0, fiber: 0 },
                microsPer100g: {
                  caffeineMg: 40,
                },
              },
            ],
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    // Strictly NO voice or microphone UI anywhere
    expect(screen.queryByRole('button', { name: /voice|mic|microphone|speak/i })).not.toBeInTheDocument();

    // Photo mode has separate Take Photo (with capture="environment") and Upload Photo (without capture) inputs
    const cameraInput = screen.getByTestId('meal-camera-input');
    const galleryInput = screen.getByLabelText(/upload meal photo/i, { selector: 'input' });
    expect(cameraInput).toHaveAttribute('capture', 'environment');
    expect(galleryInput).not.toHaveAttribute('capture');

    // Switch to "Describe Meal" tab
    const describeTab = screen.getByRole('tab', { name: /describe meal/i });
    fireEvent.click(describeTab);
    expect(describeTab).toHaveAttribute('aria-selected', 'true');

    // Type meal description and click Analyze Meal
    const descInput = screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i);
    fireEvent.change(descInput, {
      target: { value: '2 boiled eggs, 150g white rice, and 1 cup black coffee' },
    });

    const analyzeBtn = screen.getByRole('button', { name: /analyze meal/i });
    expect(analyzeBtn).not.toBeDisabled();
    fireEvent.click(analyzeBtn);

    // Verify POST /api/ai/meal-scan was called without imageDataUrl
    await waitFor(() => {
      expect(screen.getByText('Boiled Eggs')).toBeInTheDocument();
      expect(screen.getByText('White Rice')).toBeInTheDocument();
      expect(screen.getByText('Black Coffee')).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/ai/meal-scan',
      expect.objectContaining({
        method: 'POST',
      })
    );
    const scanCallBody = JSON.parse(
      (fetchSpy.mock.calls.find((c) => String(c[0]).includes('/api/ai/meal-scan'))?.[1] as RequestInit)
        .body as string
    );
    expect(scanCallBody.imageDataUrl).toBeUndefined();
    expect(scanCallBody.contextPrompt).toBe('2 boiled eggs, 150g white rice, and 1 cup black coffee');

    // Expand collapsible nutrients breakdown and verify extended nutrients are displayed
    fireEvent.click(screen.getByRole('button', { name: /estimated micronutrients/i }));
    const microsGrid = screen.getByTestId('hitl-micronutrients-grid');
    expect(microsGrid).toHaveTextContent('Sugar');
    expect(microsGrid).toHaveTextContent('Added Sugar');
    expect(microsGrid).toHaveTextContent('Sat. Fat');
    expect(microsGrid).toHaveTextContent('Cholesterol');
    expect(microsGrid).toHaveTextContent('373mg');
    expect(microsGrid).toHaveTextContent('Caffeine');
    expect(microsGrid).toHaveTextContent('96mg'); // 240g * 40mg / 100g = 96mg
    expect(microsGrid).toHaveTextContent('Alcohol');

    // Verify separate "Save as Recipe" button exists alongside "Confirm & Log"
    const saveAsRecipeBtn = screen.getByRole('button', { name: /save as recipe/i });
    expect(saveAsRecipeBtn).toBeInTheDocument();
    fireEvent.click(saveAsRecipeBtn);

    // RecipeBuilderModal opens pre-populated with finalized HITL items
    expect(screen.getByRole('dialog', { name: /new custom recipe/i })).toBeInTheDocument();
    const recipeTitleInput = screen.getByPlaceholderText(/recipe title/i);
    fireEvent.change(recipeTitleInput, { target: { value: 'Power Breakfast Bowl' } });
    fireEvent.click(screen.getByRole('button', { name: /^save recipe$/i }));

    await waitFor(async () => {
      expect(await db.customRecipes.count()).toBe(1);
    });
    const savedRecipes = await db.customRecipes.toArray();
    expect(savedRecipes[0].name).toBe('Power Breakfast Bowl');
    expect(savedRecipes[0].ingredients).toHaveLength(3);
    expect(savedRecipes[0].totalGrams).toBe(490); // 100 + 150 + 240

    // Still not logged to foodLogs until Confirm & Log is clicked
    expect(await db.foodLogs.count()).toBe(0);

    // Confirm & Log preserves extended nutrients in nutritionSnapshot.micros
    fireEvent.click(screen.getByRole('button', { name: /confirm & log/i }));
    await waitFor(async () => {
      expect(await db.foodLogs.count()).toBe(3);
    });
    const logs = await db.foodLogs.toArray();
    const eggLog = logs.find((l) => l.name === 'Boiled Eggs');
    const coffeeLog = logs.find((l) => l.name === 'Black Coffee');
    expect(eggLog?.nutritionSnapshot.micros.saturatedFatG).toBe(3.3);
    expect(eggLog?.nutritionSnapshot.micros.cholesterolMg).toBe(373);
    expect(coffeeLog?.nutritionSnapshot.micros.caffeineMg).toBe(96);
  });

  // 15. Task 11: 401 Unauthorized handling with inline SyncUnlockCard
  test('renders inline SyncUnlockCard on 401 from /api/ai/meal-scan or /api/ai/refine without losing user input', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized', authRequired: true }),
    } as Response);

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    // Switch to Describe Meal and trigger scan that returns 401
    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    const descInput = screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i);
    fireEvent.change(descInput, { target: { value: '150g grilled chicken breast' } });
    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

    await waitFor(() => {
      expect(useLoggerStore.getState().syncAuthLocked).toBe(true);
      expect(screen.getByTestId('sync-unlock-card')).toBeInTheDocument();
    });
    // Meal description is preserved so user can retry after unlocking
    expect(descInput).toHaveValue('150g grilled chicken breast');

    // Also test 401 from /api/ai/refine in Stage 3
    cleanup();
    useLoggerStore.setState({
      syncAuthLocked: false,
      aiDraft: {
        imageDataUrl: null,
        contextPrompt: 'grilled chicken',
        items: [
          {
            id: 'item-1',
            name: 'Grilled Chicken Breast',
            grams: 150,
            per100g: { calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0 },
            verifiedSource: null,
          },
        ],
      },
    });

    vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized', authRequired: true }),
    } as Response);

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);
    const refineInput = screen.getByPlaceholderText(/e\.g\., remove the cheese, make the chicken 200g/i);
    fireEvent.change(refineInput, { target: { value: 'Swap to grilled salmon fillet' } });
    fireEvent.click(screen.getByRole('button', { name: /refine/i }));

    await waitFor(() => {
      expect(useLoggerStore.getState().syncAuthLocked).toBe(true);
      expect(screen.getByTestId('sync-unlock-card')).toBeInTheDocument();
    });
    expect(screen.getByText('Grilled Chicken Breast')).toBeInTheDocument();
    expect(refineInput).toHaveValue('Swap to grilled salmon fillet');
  });

  test('retries transient 429/timeout/503 meal scan failures up to 3 total attempts and succeeds on retry', async () => {
    let attempts = 0;
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/ai/meal-scan')) {
        attempts += 1;
        if (attempts === 1) {
          return {
            ok: false,
            status: 429,
            json: async () => ({ error: 'Rate limit exceeded' }),
          } as Response;
        }
        if (attempts === 2) {
          throw new Error('Network timeout');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                name: 'Grilled Chicken',
                grams: 150,
                per100g: { calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0 },
                microsPer100g: { sodiumMg: 74, potassiumMg: 256 },
              },
            ],
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
      target: { value: '150g grilled chicken' },
    });
    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

    await waitFor(() => {
      expect(screen.getByText('Grilled Chicken')).toBeInTheDocument();
    });
    expect(attempts).toBe(3);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  test('caps retries at 3 total attempts on persistent 429 quota errors and does not retry 400 errors', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: 'Quota exceeded' }),
    } as Response);

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
      target: { value: '150g grilled chicken' },
    });
    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

    await waitFor(() => {
      expect(screen.getByText(/Quota exceeded/i)).toBeInTheDocument();
    });
    // Bounded to initial attempt + 2 retries = 3 total calls
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    fetchSpy.mockClear();
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'Invalid input' }),
    } as Response);

    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));
    await waitFor(() => {
      expect(screen.getByText(/Invalid input/i)).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('streams live SSE progress phases and chunk count while keeping submit disabled, then transitions to review items', async () => {
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });

    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/ai/meal-scan')) {
        return new Response(sseStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      }
      return new Response(null, { status: 404 });
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
      target: { value: '180g grilled salmon and 150g jasmine rice' },
    });

    const analyzeBtn = screen.getByRole('button', { name: /analyze meal/i });
    fireEvent.click(analyzeBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    const [, init] = fetchSpy.mock.calls[0];
    const headers = init?.headers as Record<string, string> | undefined;
    expect(headers?.Accept ?? headers?.accept).toContain('text/event-stream');

    // Submit button must remain disabled during streaming
    expect(analyzeBtn).toBeDisabled();

    // Emit provider_connected phase
    streamController!.enqueue(
      encoder.encode(`data: ${JSON.stringify({ type: 'progress', phase: 'provider_connected' })}\n\n`)
    );

    await waitFor(() => {
      const statusEl = screen.getByTestId('meal-scan-progress');
      expect(statusEl).toHaveAttribute('aria-live', 'polite');
      expect(statusEl).toHaveTextContent(/connected/i);
    });
    expect(analyzeBtn).toBeDisabled();

    // Emit receiving_output phase with chunks: 4
    streamController!.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ type: 'progress', phase: 'receiving_output', chunks: 4 })}\n\n`
      )
    );

    await waitFor(() => {
      const statusEl = screen.getByTestId('meal-scan-progress');
      expect(statusEl).toHaveTextContent(/receiving analysis/i);
      expect(statusEl).toHaveTextContent(/4 chunks/i);
    });
    expect(analyzeBtn).toBeDisabled();

    // Emit final result and close stream
    streamController!.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'result',
          data: {
            items: [
              {
                name: 'Grilled Salmon',
                grams: 180,
                per100g: { calories: 208, protein: 22, carbs: 0, fat: 13, fiber: 0 },
                microsPer100g: { potassiumMg: 363 },
              },
              {
                name: 'Jasmine Rice',
                grams: 150,
                per100g: { calories: 130, protein: 2.7, carbs: 28, fat: 0.3, fiber: 0.4 },
              },
            ],
          },
        })}\n\n`
      )
    );
    streamController!.close();

    // Transitions cleanly into editable Stage 3 review items
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /review ai meal/i })).toBeInTheDocument();
      expect(screen.getByText('Grilled Salmon')).toBeInTheDocument();
      expect(screen.getByText('Jasmine Rice')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('meal-scan-progress')).not.toBeInTheDocument();
  });

  test('POST /api/ai/meal-scan streams progress events when Accept: text/event-stream or ?stream=1 is requested', async () => {
    const prevEnv = {
      AI_BASE_URL: process.env.AI_BASE_URL,
      AI_API_KEY: process.env.AI_API_KEY,
      AI_MODEL: process.env.AI_MODEL,
      SYNC_ACCESS_KEY: process.env.SYNC_ACCESS_KEY,
    };
    try {
      delete process.env.SYNC_ACCESS_KEY;
      process.env.AI_BASE_URL = 'https://api.openai.com/v1';
      process.env.AI_API_KEY = 'sk-stream-test';
      process.env.AI_MODEL = 'gpt-4o-mini';
      clearAiRuntimeCaches();

      const upstreamJson = JSON.stringify({
        items: [
          {
            name: 'Boiled Eggs',
            grams: 100,
            per100g: { calories: 155, protein: 12.6, carbs: 1.1, fat: 10.6, fiber: 0 },
            microsPer100g: { sodiumMg: 124 },
          },
        ],
      });
      const midpoint = Math.floor(upstreamJson.length / 2);
      const encoder = new TextEncoder();

      const upstreamSse = () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: upstreamJson.slice(0, midpoint) } }] })}\n\n`
                )
              );
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: upstreamJson.slice(midpoint) } }] })}\n\n`
                )
              );
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          }
        );

      vi.spyOn(global, 'fetch').mockImplementation(async () => upstreamSse());

      const req = new Request('http://localhost/api/ai/meal-scan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ contextPrompt: '2 boiled eggs' }),
      });

      const res = await postMealScan(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/x-ndjson');

      const phases: Array<{ phase: AiProgressPhase; chunks?: number }> = [];
      const payload = await consumeProgressStream<{ items: Array<{ name: string; grams: number }> }>(
        res,
        {
          onProgress: (phase, chunks) => phases.push({ phase, chunks }),
        }
      );

      expect(phases.some((p) => p.phase === 'provider_connected')).toBe(true);
      expect(phases.some((p) => p.phase === 'receiving_output' && (p.chunks ?? 0) >= 1)).toBe(true);
      expect(phases.some((p) => p.phase === 'finalizing')).toBe(true);
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0].name).toBe('Boiled Eggs');
    } finally {
      process.env.AI_BASE_URL = prevEnv.AI_BASE_URL;
      process.env.AI_API_KEY = prevEnv.AI_API_KEY;
      process.env.AI_MODEL = prevEnv.AI_MODEL;
      process.env.SYNC_ACCESS_KEY = prevEnv.SYNC_ACCESS_KEY;
    }
  });

  test('preserves active meal scan stream when a cancelled first request settles after rapid Cancel + resubmit', async () => {
    let rejectFirstFetch!: (reason?: unknown) => void;
    const firstFetchPromise = new Promise<Response>((_, reject) => {
      rejectFirstFetch = reject;
    });

    const encoder = new TextEncoder();
    let secondStreamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const secondStream = new ReadableStream<Uint8Array>({
      start(controller) {
        secondStreamController = controller;
      },
    });

    let callCount = 0;
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/ai/meal-scan')) {
        callCount += 1;
        if (callCount === 1) {
          return firstFetchPromise;
        }
        return new Response(secondStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      }
      return new Response(null, { status: 404 });
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
      target: { value: '200g grilled chicken and rice' },
    });

    const analyzeBtn = screen.getByRole('button', { name: /analyze meal/i });
    fireEvent.click(analyzeBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('meal-scan-progress')).toBeInTheDocument();
    });

    // Cancel first scan and immediately resubmit before first promise settles
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(analyzeBtn).not.toBeDisabled();

    fireEvent.click(analyzeBtn);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('meal-scan-progress')).toBeInTheDocument();
    });
    expect(analyzeBtn).toBeDisabled();

    // Settle first cancelled scan with a non-DOMException AbortError
    const delayedAbortErr = new Error('Aborted');
    delayedAbortErr.name = 'AbortError';
    rejectFirstFetch(delayedAbortErr);

    await new Promise((resolve) => setTimeout(resolve, 10));

    // Second scan must remain active and progress pill intact
    expect(analyzeBtn).toBeDisabled();
    expect(screen.getByTestId('meal-scan-progress')).toBeInTheDocument();

    secondStreamController!.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ type: 'progress', phase: 'receiving_output', chunks: 3 })}\n\n`
      )
    );
    await waitFor(() => {
      expect(screen.getByTestId('meal-scan-progress')).toHaveTextContent(/3 chunks/i);
    });
    expect(analyzeBtn).toBeDisabled();

    secondStreamController!.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'result',
          data: {
            items: [
              {
                name: 'Grilled Chicken Breast',
                grams: 200,
                per100g: { calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0 },
              },
            ],
          },
        })}\n\n`
      )
    );
    secondStreamController!.close();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /review ai meal/i })).toBeInTheDocument();
      expect(screen.getByText('Grilled Chicken Breast')).toBeInTheDocument();
    });
    expect(screen.queryByText(/aborted/i)).not.toBeInTheDocument();
  });

  test('switching to manual draft cancels any in-flight meal scan request', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/ai/meal-scan')) {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
      target: { value: '150g salmon and broccoli' },
    });
    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

    await waitFor(() => {
      expect(screen.getByTestId('meal-scan-progress')).toBeInTheDocument();
    });
    expect(capturedSignal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /skip photo & log ingredients manually/i }));

    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.queryByTestId('meal-scan-progress')).not.toBeInTheDocument();
  });

  test('AI generation routes export maxDuration = 240 while health stays at 60', () => {
    expect(mealScanMaxDuration).toBe(240);
    expect(labelOcrMaxDuration).toBe(240);
    expect(refineMaxDuration).toBe(240);
    expect(healthMaxDuration).toBe(60);
  });

  test('POST /api/ai/meal-scan sets X-AI-Timeout-Ms header and emits provider_connected keepalive during reasoning bursts', async () => {
    vi.useFakeTimers();
    const prevEnv = {
      AI_BASE_URL: process.env.AI_BASE_URL,
      AI_API_KEY: process.env.AI_API_KEY,
      AI_MODEL: process.env.AI_MODEL,
      SYNC_ACCESS_KEY: process.env.SYNC_ACCESS_KEY,
      AI_OVERALL_TIMEOUT_MS: process.env.AI_OVERALL_TIMEOUT_MS,
    };
    try {
      delete process.env.SYNC_ACCESS_KEY;
      delete process.env.AI_OVERALL_TIMEOUT_MS;
      process.env.AI_BASE_URL = 'https://api.openai.com/v1';
      process.env.AI_API_KEY = 'sk-keepalive-test';
      process.env.AI_MODEL = 'qwen-3.5-local';
      clearAiRuntimeCaches();

      const upstreamJson = JSON.stringify({
        items: [
          {
            name: 'Cheeseburger',
            grams: 120,
            per100g: { calories: 250, protein: 13, carbs: 26, fat: 11, fiber: 1.5 },
            microsPer100g: { sodiumMg: 550 },
          },
        ],
      });
      const encoder = new TextEncoder();

      vi.spyOn(global, 'fetch').mockImplementation(async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            setTimeout(() => {
              controller.enqueue(
                encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"step 1"}}]}\n\n')
              );
            }, 16_000);
            setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: upstreamJson } }] })}\n\n`
                )
              );
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            }, 20_000);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      });

      // Default X-AI-Timeout-Ms = 240000
      const req1 = new Request('http://localhost/api/ai/meal-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ contextPrompt: 'mcdonalds cheeseburger' }),
      });
      const res1 = await postMealScan(req1);
      expect(res1.headers.get('x-ai-timeout-ms')).toBe('240000');

      const seen: Array<{ phase: AiProgressPhase; chunks?: number }> = [];
      const payloadPromise = consumeProgressStream<{ items: Array<{ name: string }> }>(res1, {
        onProgress: (phase, chunks) => seen.push({ phase, chunks }),
      });

      await vi.advanceTimersByTimeAsync(20_000);
      const payload = await payloadPromise;

      const firstReceivingIdx = seen.findIndex((p) => p.phase === 'receiving_output');
      expect(firstReceivingIdx).toBeGreaterThan(-1);
      const connectedBeforeContent = seen
        .slice(0, firstReceivingIdx)
        .filter((p) => p.phase === 'provider_connected');
      expect(connectedBeforeContent.length).toBeGreaterThanOrEqual(2);
      expect(payload.items[0].name).toBe('Cheeseburger');

      // Custom AI_OVERALL_TIMEOUT_MS override reflected in header
      process.env.AI_OVERALL_TIMEOUT_MS = '300000';
      clearAiRuntimeCaches();
      const req2 = new Request('http://localhost/api/ai/meal-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ contextPrompt: 'mcdonalds cheeseburger' }),
      });
      const res2 = await postMealScan(req2);
      expect(res2.headers.get('x-ai-timeout-ms')).toBe('300000');
      const p2 = consumeProgressStream(res2);
      await vi.advanceTimersByTimeAsync(20_000);
      await p2;
    } finally {
      vi.useRealTimers();
      process.env.AI_BASE_URL = prevEnv.AI_BASE_URL;
      process.env.AI_API_KEY = prevEnv.AI_API_KEY;
      process.env.AI_MODEL = prevEnv.AI_MODEL;
      process.env.SYNC_ACCESS_KEY = prevEnv.SYNC_ACCESS_KEY;
      process.env.AI_OVERALL_TIMEOUT_MS = prevEnv.AI_OVERALL_TIMEOUT_MS;
    }
  });

  test('does not auto-retry 504 timeout errors from /api/ai/meal-scan', async () => {
    const encoder = new TextEncoder();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/ai/meal-scan')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `${JSON.stringify({
                  type: 'error',
                  error: 'AI request exceeded maximum duration',
                  status: 504,
                })}\n`
              )
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'X-AI-Timeout-Ms': '240000',
          },
        });
      }
      return new Response(null, { status: 404 });
    });

    render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
    fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
      target: { value: 'mcdonalds cheeseburger' },
    });
    fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

    await waitFor(() => {
      expect(screen.getByText(/AI request exceeded maximum duration/i)).toBeInTheDocument();
    });

    const scanCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).startsWith('/api/ai/meal-scan')
    );
    expect(scanCalls).toHaveLength(1);
  });

  test('extends client safety timeout using X-AI-Timeout-Ms header so a 260s scan completes', async () => {
    vi.useFakeTimers();
    try {
      const encoder = new TextEncoder();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/ai/meal-scan')) {
          const sig = init?.signal;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const timer = setTimeout(() => {
                controller.enqueue(
                  encoder.encode(
                    `${JSON.stringify({
                      type: 'result',
                      data: {
                        items: [
                          {
                            name: 'Slow Local Cheeseburger',
                            grams: 120,
                            per100g: { calories: 250, protein: 13, carbs: 26, fat: 11, fiber: 1.5 },
                          },
                        ],
                      },
                    })}\n`
                  )
                );
                controller.close();
              }, 260_000);
              sig?.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  controller.error(new DOMException('Aborted', 'AbortError'));
                },
                { once: true }
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'X-AI-Timeout-Ms': '360000',
            },
          });
        }
        return new Response(null, { status: 404 });
      });

      render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

      fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
      fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
        target: { value: 'mcdonalds cheeseburger' },
      });
      fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(250_000);
      });
      expect(screen.getByTestId('meal-scan-progress')).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.getByText('Slow Local Cheeseburger')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test('falls back to 250s default client timeout on invalid X-AI-Timeout-Ms and aborts without auto-retrying', async () => {
    vi.useFakeTimers();
    try {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/ai/meal-scan')) {
          const sig = init?.signal;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              sig?.addEventListener(
                'abort',
                () => {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                },
                { once: true }
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'X-AI-Timeout-Ms': 'invalid',
            },
          });
        }
        return new Response(null, { status: 404 });
      });

      render(<AiMealScannerSheet open date="2026-11-14" mealSlot="lunch" onClose={() => {}} />);

      fireEvent.click(screen.getByRole('tab', { name: /describe meal/i }));
      fireEvent.change(screen.getByPlaceholderText(/2 boiled eggs, 150g white rice/i), {
        target: { value: 'hanging scan' },
      });
      fireEvent.click(screen.getByRole('button', { name: /analyze meal/i }));

      // Still active at 249.999s (proves 65s cap is gone)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(249_999);
      });
      expect(screen.getByTestId('meal-scan-progress')).toBeInTheDocument();

      // Aborts cleanly at 250s on attempt 1 without retrying
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText(/timed out/i)).toBeInTheDocument();

      const scanCalls = fetchSpy.mock.calls.filter(([input]) =>
        String(input).startsWith('/api/ai/meal-scan')
      );
      expect(scanCalls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
