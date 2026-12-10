"use client";

import React, { useEffect, useRef, useState } from "react";
import { Plus, Star, Trash2, X } from "lucide-react";
import { db, generateId } from "@/lib/db/opencalory-db";
import {
  useQuickFavorites,
  type QuickFavorite,
} from "@/lib/config/quick-favorites";
import { computeMacroCalories } from "@/lib/nutrition/scaling";
import {
  getMealCategoryLabel,
  resolveNewMealSlot,
} from "@/lib/nutrition/meal-category";
import { MealCategorySelect } from "@/components/log/diary-entries-view";
import { MotionModalOverlay } from "@/components/motion/motion-primitives";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useLoggerStore } from "@/stores/logger-store";
import { triggerHaptic } from "@/lib/motion";
import type { FoodLogEntry } from "@/types/nutrition";

const nowMs = () => Date.now();

const parseNonNegative = (val: string): number => {
  const num = parseFloat(val);
  return Number.isFinite(num) && num > 0 ? num : 0;
};

export interface QuickFavoritesBarProps {
  className?: string;
}

export function QuickFavoritesBar({ className }: QuickFavoritesBarProps) {
  const activeDate = useLoggerStore((s) => s.activeDate);
  const showUndoToast = useLoggerStore((s) => s.showUndoToast);
  const { favorites, addFavorite, removeFavorite } = useQuickFavorites();

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [loggingId, setLoggingId] = useState<string | null>(null);

  // Add Favorite modal form state
  const [name, setName] = useState("");
  const [protein, setProtein] = useState("");
  const [carbs, setCarbs] = useState("");
  const [fat, setFat] = useState("");
  const [calories, setCalories] = useState("");
  const [isCalorieOverridden, setIsCalorieOverridden] = useState(false);
  const [mealSlot, setMealSlot] = useState("log");
  const [formError, setFormError] = useState<string | null>(null);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  useFocusTrap(modalRef, isAddOpen);

  useEffect(() => {
    if (!isAddOpen) return;
    const id = setTimeout(() => nameInputRef.current?.focus(), 20);
    return () => clearTimeout(id);
  }, [isAddOpen]);

  const resetForm = () => {
    setName("");
    setProtein("");
    setCarbs("");
    setFat("");
    setCalories("");
    setIsCalorieOverridden(false);
    setMealSlot("log");
    setFormError(null);
  };

  const handleOpenAdd = () => {
    triggerHaptic(8);
    resetForm();
    setIsAddOpen(true);
  };

  const handleCloseAdd = () => {
    setIsAddOpen(false);
    setFormError(null);
  };

  const handleMacroChange = (
    field: "protein" | "carbs" | "fat",
    value: string
  ) => {
    const nextProtein = field === "protein" ? value : protein;
    const nextCarbs = field === "carbs" ? value : carbs;
    const nextFat = field === "fat" ? value : fat;
    if (field === "protein") setProtein(value);
    if (field === "carbs") setCarbs(value);
    if (field === "fat") setFat(value);

    if (!isCalorieOverridden) {
      const computed = computeMacroCalories(
        parseNonNegative(nextProtein),
        parseNonNegative(nextCarbs),
        parseNonNegative(nextFat)
      );
      setCalories(computed > 0 ? String(computed) : "");
    }
  };

  const handleSaveFavorite = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("Please enter a name for this favorite.");
      return;
    }

    const p = parseNonNegative(protein);
    const c = parseNonNegative(carbs);
    const f = parseNonNegative(fat);
    const kcal =
      calories.trim() !== ""
        ? parseNonNegative(calories)
        : computeMacroCalories(p, c, f);

    addFavorite({
      name: trimmedName,
      calories: kcal,
      protein: p,
      carbs: c,
      fat: f,
      mealSlot,
    });
    triggerHaptic(10);
    setIsAddOpen(false);
    resetForm();
  };

  const handleLogFavorite = async (fav: QuickFavorite) => {
    if (loggingId) return;
    setLoggingId(fav.id);
    try {
      const entry: FoodLogEntry = {
        id: generateId(),
        date: activeDate,
        mealSlot: resolveNewMealSlot(fav.mealSlot),
        foodId: `quick-favorite-${fav.id}`,
        name: fav.name,
        source: "quick_add",
        amount: 1,
        unit: "serving",
        nutritionSnapshot: {
          calories: fav.calories,
          protein: fav.protein,
          carbs: fav.carbs,
          fat: fav.fat,
          fiber: 0,
          micros: {},
        },
        createdAt: nowMs(),
      };
      await db.foodLogs.add(entry);
      triggerHaptic(10);
      showUndoToast({
        message: `Logged ${fav.name}`,
        onUndo: async () => {
          await db.foodLogs.delete(entry.id);
        },
      });
    } catch (err) {
      console.error("Failed to log quick favorite:", err);
    } finally {
      setLoggingId(null);
    }
  };

  const handleRemoveFavorite = (fav: QuickFavorite) => {
    triggerHaptic(8);
    removeFavorite(fav.id);
    if (favorites.length <= 1) {
      setIsEditing(false);
    }
  };

  return (
    <section
      aria-label="Quick Favorites"
      data-testid="quick-favorites-bar"
      className={`space-y-2 ${className ?? ""}`}
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Star
            className="w-3.5 h-3.5 text-[var(--macro-calories)] shrink-0"
            aria-hidden="true"
          />
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground truncate">
            Quick Favorites
          </h2>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {favorites.length > 0 && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic(6);
                setIsEditing((prev) => !prev);
              }}
              className="touch-target px-2.5 py-1 rounded-full text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-surface-sub transition-colors"
            >
              {isEditing ? "Done" : "Edit"}
            </button>
          )}
          <button
            type="button"
            onClick={handleOpenAdd}
            aria-label="Add quick favorite"
            className="touch-target inline-flex items-center gap-1 px-2.5 py-1 rounded-full liquid-pill-glass text-[11px] font-semibold text-foreground"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
            <span>Add</span>
          </button>
        </div>
      </div>

      {favorites.length === 0 ? (
        <button
          type="button"
          onClick={handleOpenAdd}
          className="touch-target tactile-press w-full rounded-2xl bg-card/70 hover:bg-card border border-dashed border-border/70 px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors"
        >
          <span className="text-xs text-muted-foreground">
            Pin recurring meals or supplements for 1-tap logging
          </span>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full liquid-pill-glass text-[11px] font-semibold text-foreground shrink-0">
            <Plus className="w-3 h-3" aria-hidden="true" />
            <span>New</span>
          </span>
        </button>
      ) : (
        <div
          role="list"
          aria-label="Pinned quick favorites"
          className="flex items-stretch gap-2 overflow-x-auto pb-1 -mx-1 px-1 snap-x snap-mandatory"
        >
          {favorites.map((fav) => {
            const mealLabel = getMealCategoryLabel(fav.mealSlot);
            const isLogging = loggingId === fav.id;

            return (
              <div
                key={fav.id}
                role="listitem"
                className="relative shrink-0 snap-start flex items-stretch"
              >
                <button
                  type="button"
                  disabled={isLogging || isEditing}
                  onClick={() => void handleLogFavorite(fav)}
                  aria-label={`Log ${fav.name} (${Math.round(fav.calories)} kcal)`}
                  className={`touch-target tactile-press min-h-[48px] max-w-[210px] rounded-2xl bg-card border border-border px-3.5 py-2 text-left flex flex-col justify-center gap-0.5 transition-colors hover:border-border-focus disabled:opacity-75 ${
                    isEditing ? "pr-9" : ""
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-semibold text-foreground truncate">
                      {fav.name}
                    </span>
                    {mealLabel && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-surface-sub text-muted-foreground shrink-0">
                        {mealLabel}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">
                    <span className="font-semibold text-foreground/90">
                      {Math.round(fav.calories)} kcal
                    </span>
                    <span>·</span>
                    <span>{Math.round(fav.protein)}P</span>
                    <span>{Math.round(fav.carbs)}C</span>
                    <span>{Math.round(fav.fat)}F</span>
                  </div>
                </button>

                {isEditing && (
                  <button
                    type="button"
                    onClick={() => handleRemoveFavorite(fav)}
                    aria-label={`Remove ${fav.name}`}
                    className="touch-target tactile-press absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-surface-sub hover:bg-accent border border-border flex items-center justify-center text-muted-foreground hover:text-foreground"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add Quick Favorite Modal */}
      <MotionModalOverlay
        open={isAddOpen}
        onClose={handleCloseAdd}
        ariaLabel="Add Quick Favorite"
        dataTestId="quick-favorite-modal"
        align="sheet"
        panelRef={modalRef}
        panelClassName="w-full max-w-md mx-auto bg-surface-elevated border-t border-x sm:border border-border surface-elevated-sheet border-b-0 sm:border-b rounded-t-3xl sm:rounded-3xl px-4 sm:px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5"
      >
        <div
          className="w-9 h-1 rounded-full bg-border mx-auto mb-3 sm:hidden"
          aria-hidden="true"
        />

        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div className="flex items-center gap-2">
            <Star
              className="w-4 h-4 text-[var(--macro-calories)]"
              aria-hidden="true"
            />
            <h3 className="text-sm font-bold text-foreground tracking-tight">
              New Quick Favorite
            </h3>
          </div>
          <button
            type="button"
            onClick={handleCloseAdd}
            aria-label="Close add favorite modal"
            className="touch-target tactile-press p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-sub"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSaveFavorite} className="pt-4 space-y-3.5">
          <div className="space-y-1">
            <label
              htmlFor="quick-fav-name"
              className="block text-xs font-semibold text-foreground"
            >
              Name
            </label>
            <input
              ref={nameInputRef}
              id="quick-fav-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="e.g. Whey Shake, Creatine + Oats"
              className="w-full h-11 px-3.5 rounded-xl bg-surface-sub border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label
                htmlFor="quick-fav-protein"
                className="block text-[11px] font-semibold text-[var(--macro-protein)]"
              >
                Protein (g)
              </label>
              <input
                id="quick-fav-protein"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                value={protein}
                onChange={(e) => handleMacroChange("protein", e.target.value)}
                placeholder="0"
                className="w-full h-10 px-3 rounded-xl bg-surface-sub border border-border text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quick-fav-carbs"
                className="block text-[11px] font-semibold text-[var(--macro-carbs)]"
              >
                Carbs (g)
              </label>
              <input
                id="quick-fav-carbs"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                value={carbs}
                onChange={(e) => handleMacroChange("carbs", e.target.value)}
                placeholder="0"
                className="w-full h-10 px-3 rounded-xl bg-surface-sub border border-border text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quick-fav-fat"
                className="block text-[11px] font-semibold text-[var(--macro-fat)]"
              >
                Fat (g)
              </label>
              <input
                id="quick-fav-fat"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                value={fat}
                onChange={(e) => handleMacroChange("fat", e.target.value)}
                placeholder="0"
                className="w-full h-10 px-3 rounded-xl bg-surface-sub border border-border text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 items-end">
            <div className="space-y-1">
              <label
                htmlFor="quick-fav-calories"
                className="block text-xs font-semibold text-foreground"
              >
                Calories (kcal)
              </label>
              <input
                id="quick-fav-calories"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                value={calories}
                onChange={(e) => {
                  setCalories(e.target.value);
                  setIsCalorieOverridden(e.target.value.trim() !== "");
                }}
                placeholder="0"
                className="w-full h-10 px-3 rounded-xl bg-surface-sub border border-border text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-xs font-semibold text-foreground">
                Meal Slot
              </span>
              <MealCategorySelect value={mealSlot} onChange={setMealSlot} />
            </div>
          </div>

          {formError && (
            <p className="text-xs text-muted-foreground bg-surface-sub rounded-xl px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleCloseAdd}
              className="touch-target tactile-press px-4 py-2 rounded-full bg-surface-sub border border-border text-xs font-semibold text-foreground hover:bg-accent"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="touch-target tactile-press px-4 py-2 rounded-full liquid-pill-primary text-xs font-semibold"
            >
              Save Favorite
            </button>
          </div>
        </form>
      </MotionModalOverlay>
    </section>
  );
}
