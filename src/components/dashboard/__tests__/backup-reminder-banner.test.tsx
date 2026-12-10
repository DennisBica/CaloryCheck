import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import * as backupModule from '@/lib/db/backup';
import {
  BACKUP_REMINDER_INTERVAL_MS,
  BACKUP_REMINDER_SNOOZE_KEY,
  BACKUP_REMINDER_SNOOZE_MS,
  LAST_BACKUP_STORAGE_KEY,
  evaluateBackupReminder,
  getBackupReminderSnoozeUntil,
  getLastBackupAt,
  recordBackupExportTimestamp,
  snoozeBackupReminder,
} from '@/lib/db/backup';
import { BackupReminderBanner } from '../backup-reminder-banner';
import { BackupPanel } from '@/components/settings/backup-panel';

describe('evaluateBackupReminder', () => {
  const NOW = 1_750_000_000_000;

  it('stays hidden when there is no logged data', () => {
    expect(
      evaluateBackupReminder({
        hasLoggedData: false,
        lastBackupAt: null,
        snoozeUntil: null,
        now: NOW,
      })
    ).toEqual({ visible: false, daysSinceLastBackup: null });
  });

  it('shows when user has logged data and has never exported a backup', () => {
    expect(
      evaluateBackupReminder({
        hasLoggedData: true,
        lastBackupAt: null,
        snoozeUntil: null,
        now: NOW,
      })
    ).toEqual({ visible: true, daysSinceLastBackup: null });
  });

  it('stays hidden under 7 days and shows once 7+ days have elapsed', () => {
    const sixDaysAgo = NOW - (BACKUP_REMINDER_INTERVAL_MS - 60_000);
    expect(
      evaluateBackupReminder({
        hasLoggedData: true,
        lastBackupAt: sixDaysAgo,
        snoozeUntil: null,
        now: NOW,
      })
    ).toEqual({ visible: false, daysSinceLastBackup: 6 });

    const nineDaysAgo = NOW - 9 * 24 * 60 * 60 * 1000;
    expect(
      evaluateBackupReminder({
        hasLoggedData: true,
        lastBackupAt: nineDaysAgo,
        snoozeUntil: null,
        now: NOW,
      })
    ).toEqual({ visible: true, daysSinceLastBackup: 9 });
  });

  it('respects 24h snooze without resetting lastBackupAt', () => {
    const tenDaysAgo = NOW - 10 * 24 * 60 * 60 * 1000;
    const snoozeUntil = NOW + BACKUP_REMINDER_SNOOZE_MS;

    expect(
      evaluateBackupReminder({
        hasLoggedData: true,
        lastBackupAt: tenDaysAgo,
        snoozeUntil,
        now: NOW + 60_000,
      })
    ).toEqual({ visible: false, daysSinceLastBackup: 10 });

    expect(
      evaluateBackupReminder({
        hasLoggedData: true,
        lastBackupAt: tenDaysAgo,
        snoozeUntil,
        now: snoozeUntil + 1,
      })
    ).toEqual({ visible: true, daysSinceLastBackup: 11 });
  });
});

describe('BackupReminderBanner', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('does not render when hasLoggedData is false or backup is recent', () => {
    const { rerender } = render(<BackupReminderBanner hasLoggedData={false} />);
    expect(screen.queryByTestId('backup-reminder-banner')).not.toBeInTheDocument();

    act(() => {
      recordBackupExportTimestamp(Date.now() - 2 * 24 * 60 * 60 * 1000);
    });
    rerender(<BackupReminderBanner hasLoggedData={true} />);
    expect(screen.queryByTestId('backup-reminder-banner')).not.toBeInTheDocument();
  });

  it('renders days since last backup when >= 7 days old and snoozes for 24h without clearing lastBackupAt', () => {
    const tenDaysAgo = Date.now() - 10 * 24 * 60 * 60 * 1000;
    recordBackupExportTimestamp(tenDaysAgo);

    render(<BackupReminderBanner hasLoggedData={true} />);

    expect(screen.getByTestId('backup-reminder-banner')).toBeInTheDocument();
    expect(screen.getByText(/last json backup was 10 days ago/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /remind later/i }));

    expect(screen.queryByTestId('backup-reminder-banner')).not.toBeInTheDocument();
    expect(getLastBackupAt()).toBe(Math.floor(tenDaysAgo));
    const snoozeUntil = getBackupReminderSnoozeUntil();
    expect(snoozeUntil).not.toBeNull();
    expect(snoozeUntil!).toBeGreaterThan(Date.now());
  });

  it('exports JSON directly from the banner, saves calorycheck_last_backup_at, and hides immediately', async () => {
    const mockJson = JSON.stringify({ version: 2, exportedAt: 1000, tables: {} });
    const exportSpy = vi.spyOn(backupModule, 'exportBackupJson').mockResolvedValue(mockJson);
    const createObjectURLSpy = vi.fn().mockReturnValue('blob:mock-backup');
    const revokeObjectURLSpy = vi.fn();
    window.URL.createObjectURL = createObjectURLSpy;
    window.URL.revokeObjectURL = revokeObjectURLSpy;

    render(<BackupReminderBanner hasLoggedData={true} />);

    expect(screen.getByTestId('backup-reminder-banner')).toBeInTheDocument();
    expect(screen.getByText(/back up your local data/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /export json/i }));

    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledTimes(1);
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('backup-reminder-banner')).not.toBeInTheDocument();
    });

    expect(window.localStorage.getItem(LAST_BACKUP_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(BACKUP_REMINDER_SNOOZE_KEY)).toBeNull();
  });

  it('hides the dashboard banner immediately when exporting from Settings BackupPanel', async () => {
    const mockJson = JSON.stringify({ version: 2, exportedAt: 1000, tables: {} });
    vi.spyOn(backupModule, 'exportBackupJson').mockResolvedValue(mockJson);
    window.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-backup');
    window.URL.revokeObjectURL = vi.fn();

    snoozeBackupReminder(Date.now() - BACKUP_REMINDER_SNOOZE_MS - 1000);

    render(
      <>
        <BackupReminderBanner hasLoggedData={true} />
        <BackupPanel />
      </>
    );

    expect(screen.getByTestId('backup-reminder-banner')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /export backup/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('backup-reminder-banner')).not.toBeInTheDocument();
    });
    expect(getLastBackupAt()).not.toBeNull();
  });
});
