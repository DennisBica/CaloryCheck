"use client";

import React from "react";
import { Activity, Eye, Pill, Sparkles } from "lucide-react";
import {
  useUiPreferences,
  type UiPreferences,
} from "@/lib/config/ui-preferences";
import { useLocalOnlyConfig } from "@/lib/config/local-only";
import { triggerHaptic } from "@/lib/motion";

interface VisibilityToggleItem {
  key: keyof UiPreferences;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const VISIBILITY_TOGGLES: VisibilityToggleItem[] = [
  {
    key: "showMicronutrients",
    label: "Micronutrients panel",
    description: "Vitamins, minerals, net carbs & potassium/sodium balance",
    icon: Pill,
  },
  {
    key: "showHabitsHeatmap",
    label: "Habits & 30-day heatmap",
    description: "Weekly adherence strip and 30-day logging consistency grid",
    icon: Activity,
  },
  {
    key: "showAiActions",
    label: "AI meal scan & ideas",
    description: "AI Meal Ideas card and AI Scan shortcuts in quick menus",
    icon: Sparkles,
  },
];

export function UiPreferencesCard() {
  const {
    showMicronutrients,
    showHabitsHeatmap,
    showAiActions,
    setPreference,
  } = useUiPreferences();
  const { isLocalOnly } = useLocalOnlyConfig();

  const values: UiPreferences = {
    showMicronutrients,
    showHabitsHeatmap,
    showAiActions,
  };

  const handleToggle = (key: keyof UiPreferences) => {
    triggerHaptic(8);
    setPreference(key, !values[key]);
  };

  return (
    <section
      data-testid="ui-preferences-card"
      className="bg-card border border-border/50 rounded-2xl p-4 sm:p-5 space-y-3.5"
    >
      {/* Header */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-9 h-9 rounded-full liquid-pill-glass flex items-center justify-center text-foreground shrink-0">
          <Eye className="w-4 h-4" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h2 className="text-base font-bold text-foreground tracking-tight">
            Dashboard &amp; Menu Visibility
          </h2>
          <p className="text-xs text-muted-foreground">
            Hide unused sections for a cleaner one-hand view
          </p>
        </div>
      </div>

      {/* Toggle Rows */}
      <div className="space-y-2.5">
        {VISIBILITY_TOGGLES.map((item) => {
          const Icon = item.icon;
          const checked = values[item.key];
          const showLocalOnlyHint = item.key === "showAiActions" && isLocalOnly;

          return (
            <div
              key={item.key}
              className="bg-surface-sub/80 border border-border/50 rounded-xl p-3 flex items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <Icon
                  className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-semibold text-foreground">
                    {item.label}
                  </div>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {item.description}
                  </p>
                  {showLocalOnlyHint && (
                    <p className="text-[11px] leading-snug text-muted-foreground/80">
                      Hidden automatically while Local-Only Mode is active.
                    </p>
                  )}
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={item.label}
                onClick={() => handleToggle(item.key)}
                className="touch-target relative inline-flex items-center justify-center px-1.5 py-2 -my-1.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background shrink-0"
              >
                <span
                  className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors duration-200 ${
                    checked
                      ? "bg-[var(--macro-calories)] border-[var(--macro-calories)]/80"
                      : "bg-card border-border"
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-background shadow-sm transition-transform duration-200 ${
                      checked ? "translate-x-[21px]" : "translate-x-[2px]"
                    }`}
                  />
                </span>
              </button>
            </div>
          );
        })}
      </div>

      {/* Reversibility Note */}
      <p className="text-[11px] text-muted-foreground">
        Changes apply immediately and only hide views—your logged data is never removed.
      </p>
    </section>
  );
}
