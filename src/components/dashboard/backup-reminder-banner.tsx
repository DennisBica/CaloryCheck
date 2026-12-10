"use client";

import React, { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { Clock, Database, Download, Settings } from "lucide-react";
import {
  evaluateBackupReminder,
  exportBackupJson,
  getBackupReminderServerSnapshot,
  getBackupReminderSnapshot,
  recordBackupExportTimestamp,
  snoozeBackupReminder,
  subscribeBackupReminderState,
} from "@/lib/db/backup";
import {
  SPRING_EXPRESSIVE,
  isTestEnvironment,
  triggerHaptic,
} from "@/lib/motion";

export interface BackupReminderBannerProps {
  hasLoggedData: boolean;
}

function downloadJsonBackupFile(content: string): void {
  const url = URL.createObjectURL(
    new Blob([content], { type: "application/json" })
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `opencalory-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function BackupReminderBanner({
  hasLoggedData,
}: BackupReminderBannerProps) {
  const snapshot = useSyncExternalStore(
    subscribeBackupReminderState,
    getBackupReminderSnapshot,
    getBackupReminderServerSnapshot
  );
  const [isExporting, setIsExporting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { visible, daysSinceLastBackup } = snapshot.hydrated
    ? evaluateBackupReminder({
        hasLoggedData,
        lastBackupAt: snapshot.lastBackupAt,
        snoozeUntil: snapshot.snoozeUntil,
      })
    : { visible: false, daysSinceLastBackup: null };

  const handleExport = async () => {
    try {
      setIsExporting(true);
      setErrorMessage(null);
      triggerHaptic(8);
      const json = await exportBackupJson();
      downloadJsonBackupFile(json);
      recordBackupExportTimestamp();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to export backup"
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleSnooze = () => {
    triggerHaptic(6);
    setErrorMessage(null);
    snoozeBackupReminder();
  };

  return (
    <AnimatePresence>
      {visible && (
        <motion.section
          key="backup-reminder-banner"
          aria-label="JSON backup reminder"
          data-testid="backup-reminder-banner"
          initial={
            isTestEnvironment()
              ? false
              : { opacity: 0, y: -10, scale: 0.98 }
          }
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={
            isTestEnvironment()
              ? undefined
              : { opacity: 0, y: -8, scale: 0.97 }
          }
          transition={SPRING_EXPRESSIVE}
          className="bg-card border border-border rounded-2xl px-4 py-3.5 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
              <div className="w-9 h-9 rounded-full liquid-pill-glass flex items-center justify-center text-foreground shrink-0">
                <Database className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground">
                  {daysSinceLastBackup === null
                    ? "Back up your local data"
                    : `Last JSON backup was ${daysSinceLastBackup} ${
                        daysSinceLastBackup === 1 ? "day" : "days"
                      } ago`}
                </p>
                <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                  {daysSinceLastBackup === null
                    ? "No JSON backup saved yet. Export a copy so iOS Safari never clears your local logs."
                    : "Export a fresh JSON snapshot to keep your local IndexedDB logs safe on iOS Safari."}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={isExporting}
                className="touch-target tactile-press inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-full liquid-pill-primary text-xs font-semibold disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isExporting ? "Exporting..." : "Export JSON"}</span>
              </button>

              <button
                type="button"
                onClick={handleSnooze}
                disabled={isExporting}
                className="touch-target tactile-press inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-full liquid-pill-glass text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Remind later</span>
              </button>

              <Link
                href="/settings"
                onClick={() => triggerHaptic(6)}
                aria-label="Open backup settings"
                className="touch-target tactile-press inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-surface-sub transition-colors"
              >
                <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Settings</span>
              </Link>
            </div>
          </div>

          {errorMessage && (
            <p className="text-[11px] text-muted-foreground bg-surface-sub rounded-xl px-3 py-2">
              {errorMessage}
            </p>
          )}
        </motion.section>
      )}
    </AnimatePresence>
  );
}
