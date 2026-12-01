// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  flushDiagnostics,
  logDiagnostic,
  resetDiagnosticsForTests,
  runDiagnosedRoute,
  withDiagnosticScope,
  type DiagnosticFields,
} from '@/lib/server-diagnostics';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'opencalory-diag-test-'));
}

function readJsonLines(filePath: string): Record<string, unknown>[] {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('server-diagnostics', () => {
  const originalLogFile = process.env.OPENCALORY_LOG_FILE;
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir();
    delete process.env.OPENCALORY_LOG_FILE;
    resetDiagnosticsForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetDiagnosticsForTests();
    if (originalLogFile === undefined) {
      delete process.env.OPENCALORY_LOG_FILE;
    } else {
      process.env.OPENCALORY_LOG_FILE = originalLogFile;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('is a complete no-op with zero file I/O when OPENCALORY_LOG_FILE is unset', async () => {
    const openSpy = vi.spyOn(fs, 'openSync');
    const writeSpy = vi.spyOn(fs, 'writeSync');
    const lstatSpy = vi.spyOn(fs, 'lstatSync');

    const result = await withDiagnosticScope('sync_read', async () => {
      logDiagnostic('api', {
        event: 'request_complete',
        outcome: 'ok',
        status: 200,
        elapsedMs: 12,
      });
      return 'done';
    });

    flushDiagnostics();

    expect(result).toBe('done');
    expect(openSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(lstatSpy).not.toHaveBeenCalled();
  });

  it('writes allowlisted metadata-only JSONL scoped via AsyncLocalStorage and strips disallowed properties', async () => {
    const logPath = path.join(tempDir, 'diagnostics.jsonl');
    process.env.OPENCALORY_LOG_FILE = logPath;

    const [idA, idB] = await Promise.all([
      withDiagnosticScope('ai_meal_scan', async () => {
        await Promise.resolve();
        const dirtyFields = {
          event: 'request_complete',
          outcome: 'ok',
          status: 200,
          upstreamStatus: 200,
          elapsedMs: 42.6,
          phase: 'completion',
          stage: 'parse_json',
          attempt: '1/2',
          transportCode: 'OK',
          chunks: 4,
          // Disallowed secret / arbitrary properties passed via cast:
          apiKey: 'sk-super-secret-key',
          passphrase: 'my-sync-passphrase',
          cookie: 'opencalory_sync_session=secret',
          headers: { authorization: 'Bearer super-secret' },
          url: 'https://provider.example.com/v1/chat?key=secret',
          error: 'Detailed upstream stack trace with secret',
          payload: { foods: ['chicken'] },
        } as unknown as DiagnosticFields;

        logDiagnostic('api', dirtyFields);
        logDiagnostic('ai_provider', {
          event: 'attempt_complete',
          phase: 'ping',
          stage: 'https://should-be-stripped.example.com/secret',
          transportCode: 'Bearer should-be-stripped',
          outcome: 'timeout',
        });
        return 'scope-a';
      }),
      withDiagnosticScope('weight_export', async () => {
        await Promise.resolve();
        logDiagnostic('api', {
          event: 'request_complete',
          outcome: 'ok',
          status: 200,
          elapsedMs: 5,
        });
        return 'scope-b';
      }),
    ]);

    expect(idA).toBe('scope-a');
    expect(idB).toBe('scope-b');

    // Buffered until flush
    expect(fs.existsSync(logPath)).toBe(false);

    flushDiagnostics();

    expect(fs.existsSync(logPath)).toBe(true);
    const raw = fs.readFileSync(logPath, 'utf8');
    expect(raw).not.toContain('sk-super-secret-key');
    expect(raw).not.toContain('my-sync-passphrase');
    expect(raw).not.toContain('opencalory_sync_session');
    expect(raw).not.toContain('super-secret');
    expect(raw).not.toContain('provider.example.com');
    expect(raw).not.toContain('Detailed upstream stack trace');
    expect(raw).not.toContain('should-be-stripped');

    const lines = readJsonLines(logPath);
    expect(lines).toHaveLength(3);

    const first = lines.find((l) => l.operation === 'ai_meal_scan' && l.event === 'request_complete');
    const second = lines.find((l) => l.operation === 'ai_meal_scan' && l.event === 'attempt_complete');
    const third = lines.find((l) => l.operation === 'weight_export');

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(third).toBeDefined();

    expect(first?.component).toBe('api');
    expect(first?.outcome).toBe('ok');
    expect(first?.status).toBe(200);
    expect(first?.upstreamStatus).toBe(200);
    expect(first?.elapsedMs).toBe(43);
    expect(first?.phase).toBe('completion');
    expect(first?.stage).toBe('parse_json');
    expect(first?.attempt).toBe('1/2');
    expect(first?.transportCode).toBe('OK');
    expect(first?.chunks).toBe(4);
    expect(typeof first?.ts).toBe('string');
    expect(typeof first?.requestId).toBe('string');
    expect((first?.requestId as string).length).toBeGreaterThan(0);

    // Same AsyncLocalStorage scope shares requestId; concurrent scope has distinct requestId
    expect(second?.requestId).toBe(first?.requestId);
    expect(third?.requestId).not.toBe(first?.requestId);

    // Disallowed keys and unsafe token values were stripped
    expect(first).not.toHaveProperty('apiKey');
    expect(first).not.toHaveProperty('passphrase');
    expect(first).not.toHaveProperty('cookie');
    expect(first).not.toHaveProperty('headers');
    expect(first).not.toHaveProperty('url');
    expect(first).not.toHaveProperty('error');
    expect(first).not.toHaveProperty('payload');
    expect(second).not.toHaveProperty('stage');
    expect(second).not.toHaveProperty('transportCode');

    if (process.platform !== 'win32') {
      const mode = fs.statSync(logPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it('flushes on the 30s timer and rotates files (file -> .1 -> .2 -> .3) when exceeding 1 MiB', () => {
    vi.useFakeTimers();
    const logPath = path.join(tempDir, 'rotating.jsonl');
    process.env.OPENCALORY_LOG_FILE = logPath;

    logDiagnostic('server', { event: 'timer_test', outcome: 'ok' });
    expect(fs.existsSync(logPath)).toBe(false);

    vi.advanceTimersByTime(30_000);
    expect(fs.existsSync(logPath)).toBe(true);
    expect(readJsonLines(logPath)).toHaveLength(1);

    vi.useRealTimers();

    // Seed file to just under 1 MiB and trigger 4 rotations to verify .1 -> .2 -> .3 cap (no .4)
    const oneMiB = 1024 * 1024;
    for (let generation = 1; generation <= 4; generation++) {
      // Pad active log file so the next write exceeds 1 MiB
      const marker = `{"gen":${generation}}\n`;
      const padSize = oneMiB - Buffer.byteLength(marker, 'utf8');
      fs.writeFileSync(logPath, marker + 'x'.repeat(padSize), { mode: 0o600 });

      logDiagnostic('server', {
        event: `after_rotate_${generation}`,
        outcome: 'ok',
        chunks: generation,
      });
      flushDiagnostics();
    }

    expect(fs.existsSync(logPath)).toBe(true);
    expect(fs.existsSync(`${logPath}.1`)).toBe(true);
    expect(fs.existsSync(`${logPath}.2`)).toBe(true);
    expect(fs.existsSync(`${logPath}.3`)).toBe(true);
    expect(fs.existsSync(`${logPath}.4`)).toBe(false);

    // Active file holds generation 4's fresh entry
    const activeLines = readJsonLines(logPath);
    expect(activeLines).toHaveLength(1);
    expect(activeLines[0].event).toBe('after_rotate_4');

    // Rotated files preserve order: .1 = gen 4 seed, .2 = gen 3 seed, .3 = gen 2 seed (gen 1 evicted)
    expect(fs.readFileSync(`${logPath}.1`, 'utf8').startsWith('{"gen":4}\n')).toBe(true);
    expect(fs.readFileSync(`${logPath}.2`, 'utf8').startsWith('{"gen":3}\n')).toBe(true);
    expect(fs.readFileSync(`${logPath}.3`, 'utf8').startsWith('{"gen":2}\n')).toBe(true);
  });

  it('drops non-important events past 64 KiB - 16 KiB, keeps important events, and emits buffer_overflow on flush', () => {
    const logPath = path.join(tempDir, 'overflow.jsonl');
    process.env.OPENCALORY_LOG_FILE = logPath;

    // Emit many non-important events well past 48 KiB (49152 bytes)
    const totalNonImportant = 700;
    for (let i = 0; i < totalNonImportant; i++) {
      logDiagnostic('api', {
        operation: 'food_lookup',
        event: 'request_complete',
        stage: `batch_${i}`,
        outcome: 'ok',
        status: 200,
        elapsedMs: i,
      });
    }

    // Even while non-important buffer is full, important events MUST still be accepted into reserved 16 KiB
    logDiagnostic(
      'server',
      {
        operation: 'sync_write',
        event: 'critical_failure',
        outcome: 'unexpected',
        status: 500,
      },
      true
    );

    flushDiagnostics();

    const lines = readJsonLines(logPath);
    const nonImportantWritten = lines.filter((l) => l.event === 'request_complete');
    const importantWritten = lines.filter((l) => l.event === 'critical_failure');
    const overflowEntries = lines.filter((l) => l.event === 'buffer_overflow');

    expect(nonImportantWritten.length).toBeGreaterThan(0);
    expect(nonImportantWritten.length).toBeLessThan(totalNonImportant);
    expect(importantWritten).toHaveLength(1);
    expect(importantWritten[0].status).toBe(500);

    expect(overflowEntries).toHaveLength(1);
    expect(overflowEntries[0].component).toBe('server');
    expect(overflowEntries[0].dropped).toBe(totalNonImportant - nonImportantWritten.length);

    // After flush, buffer is clear and accepts new non-important events cleanly
    logDiagnostic('api', {
      operation: 'auth_session',
      event: 'post_flush_ok',
      outcome: 'ok',
      status: 200,
    });
    flushDiagnostics();

    const updatedLines = readJsonLines(logPath);
    expect(updatedLines.at(-1)?.event).toBe('post_flush_ok');
  });

  it('refuses to write to non-regular targets (directory or symlink) without throwing', () => {
    const dirTarget = path.join(tempDir, 'as-directory');
    fs.mkdirSync(dirTarget);
    process.env.OPENCALORY_LOG_FILE = dirTarget;

    expect(() => {
      logDiagnostic('server', { event: 'dir_test', outcome: 'ok' });
      flushDiagnostics();
    }).not.toThrow();
    expect(fs.readdirSync(dirTarget)).toHaveLength(0);

    // Symlink check (skipped cleanly if OS denies symlink creation)
    const realTarget = path.join(tempDir, 'real-target.jsonl');
    fs.writeFileSync(realTarget, 'DO_NOT_TOUCH\n', 'utf8');
    const symlinkPath = path.join(tempDir, 'link.jsonl');

    let symlinkCreated = false;
    try {
      fs.symlinkSync(realTarget, symlinkPath);
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode/admin may disallow symlinks
    }

    if (symlinkCreated) {
      resetDiagnosticsForTests();
      process.env.OPENCALORY_LOG_FILE = symlinkPath;
      expect(() => {
        logDiagnostic('server', { event: 'symlink_test', outcome: 'ok' });
        flushDiagnostics();
      }).not.toThrow();
      expect(fs.readFileSync(realTarget, 'utf8')).toBe('DO_NOT_TOUCH\n');
    }
  });

  it('runDiagnosedRoute scopes requests and records request_complete status, outcome, and elapsedMs', async () => {
    const logPath = path.join(tempDir, 'route.jsonl');
    process.env.OPENCALORY_LOG_FILE = logPath;

    const okRes = await runDiagnosedRoute('sync_read', async () => {
      logDiagnostic('server', { stage: 'db_query', outcome: 'ok' });
      return new Response('ok', { status: 200 });
    });
    expect(okRes.status).toBe(200);

    const unauthRes = await runDiagnosedRoute('auth_session', async () => {
      return new Response('nope', { status: 401 });
    });
    expect(unauthRes.status).toBe(401);

    await expect(
      runDiagnosedRoute('sync_write', async () => {
        throw new Error('secret-boom-message');
      })
    ).rejects.toThrow('secret-boom-message');

    flushDiagnostics();

    const raw = fs.readFileSync(logPath, 'utf8');
    expect(raw).not.toContain('secret-boom-message');

    const lines = readJsonLines(logPath);
    expect(lines).toHaveLength(4);

    const dbQuery = lines[0];
    const okComplete = lines[1];
    const unauthComplete = lines[2];
    const boomComplete = lines[3];

    expect(dbQuery.operation).toBe('sync_read');
    expect(okComplete.operation).toBe('sync_read');
    expect(okComplete.requestId).toBe(dbQuery.requestId);
    expect(okComplete.component).toBe('api');
    expect(okComplete.event).toBe('request_complete');
    expect(okComplete.outcome).toBe('ok');
    expect(okComplete.status).toBe(200);
    expect(typeof okComplete.elapsedMs).toBe('number');

    expect(unauthComplete.operation).toBe('auth_session');
    expect(unauthComplete.outcome).toBe('credentials');
    expect(unauthComplete.status).toBe(401);

    expect(boomComplete.operation).toBe('sync_write');
    expect(boomComplete.outcome).toBe('unexpected');
    expect(boomComplete.status).toBe(500);
  });
});
