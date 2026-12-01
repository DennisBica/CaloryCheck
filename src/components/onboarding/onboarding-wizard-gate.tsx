'use client';

import React, { useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db/opencalory-db';
import { shouldAutoOpenOnboarding } from '@/lib/nutrition/onboarding';
import { useLoggerStore } from '@/stores/logger-store';
import { isTestEnvironment } from '@/lib/motion';
import { OnboardingWizard } from './onboarding-wizard';

export interface OnboardingWizardGateProps {
  initialSyncDone: boolean;
  /** Testing hook to allow automatic first-run opening inside jsdom unit tests. */
  forceAutoOpen?: boolean;
}

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

/**
 * Evaluates first-run onboarding eligibility once initial sync settles
 * (or immediately in Local-Only mode) and mounts the animated OnboardingWizard.
 * Never auto-opens in jsdom tests unless `forceAutoOpen` is passed so existing
 * page tests remain unblocked while explicit `openOnboarding()` works everywhere.
 */
export function OnboardingWizardGate({
  initialSyncDone,
  forceAutoOpen = false,
}: OnboardingWizardGateProps) {
  const isOnboardingOpen = useLoggerStore((s) => s.isOnboardingOpen);
  const openOnboarding = useLoggerStore((s) => s.openOnboarding);
  const closeOnboarding = useLoggerStore((s) => s.closeOnboarding);
  const userGoals = useLiveQuery(() => db.userGoals.get('active'), []);
  const evaluatedRef = useRef(false);

  useEffect(() => {
    if (!initialSyncDone || evaluatedRef.current) return;
    evaluatedRef.current = true;

    if (!forceAutoOpen && (isTestEnvironment() || isJsdomEnvironment())) {
      return;
    }

    let cancelled = false;
    void shouldAutoOpenOnboarding(db)
      .then((shouldOpen) => {
        if (!cancelled && shouldOpen) {
          openOnboarding();
        }
      })
      .catch(() => {
        // Ignore IndexedDB unavailability during early teardown
      });

    return () => {
      cancelled = true;
    };
  }, [initialSyncDone, forceAutoOpen, openOnboarding]);

  return (
    <OnboardingWizard
      open={isOnboardingOpen}
      onClose={closeOnboarding}
      initialGoals={userGoals ?? null}
    />
  );
}
