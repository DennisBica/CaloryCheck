import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type DiagnosticOperation =
  | 'ai_health'
  | 'ai_meal_scan'
  | 'ai_refine'
  | 'ai_label_ocr'
  | 'ai_meal_ideas'
  | 'sync_read'
  | 'sync_write'
  | 'auth_session'
  | 'food_lookup'
  | 'weight_export'
  | 'weight_import';

export type DiagnosticFailure =
  | 'timeout'
  | 'cancelled'
  | 'connection'
  | 'credentials'
  | 'rate_limit'
  | 'upstream_error'
  | 'invalid_response'
  | 'unexpected';

export type DiagnosticComponent = 'server' | 'api' | 'ai_provider';

export interface DiagnosticFields {
  operation?: DiagnosticOperation;
  requestId?: string;
  attempt?: string;
  stage?: string;
  phase?: 'ping' | 'completion' | 'model_output';
  event?: string;
  outcome?: 'ok' | DiagnosticFailure;
  elapsedMs?: number;
  status?: number;
  upstreamStatus?: number;
  transportCode?: string;
  chunks?: number;
  dropped?: number;
}

interface DiagnosticScopeContext {
  operation: DiagnosticOperation;
  requestId: string;
}

const MAX_BUFFER_BYTES = 65536; // 64 KiB
const RESERVED_IMPORTANT_BYTES = 16384; // 16 KiB
const NON_IMPORTANT_LIMIT_BYTES = MAX_BUFFER_BYTES - RESERVED_IMPORTANT_BYTES; // 48 KiB
const FLUSH_INTERVAL_MS = 30_000;
const MAX_FILE_BYTES = 1048576; // 1 MiB
const MAX_ROTATED_FILES = 3;
const FILE_MODE = 0o600;

const VALID_COMPONENTS = new Set<DiagnosticComponent>(['server', 'api', 'ai_provider']);

const VALID_OPERATIONS = new Set<DiagnosticOperation>([
  'ai_health',
  'ai_meal_scan',
  'ai_refine',
  'ai_label_ocr',
  'ai_meal_ideas',
  'sync_read',
  'sync_write',
  'auth_session',
  'food_lookup',
  'weight_export',
  'weight_import',
]);

const VALID_PHASES = new Set<'ping' | 'completion' | 'model_output'>([
  'ping',
  'completion',
  'model_output',
]);

const VALID_OUTCOMES = new Set<'ok' | DiagnosticFailure>([
  'ok',
  'timeout',
  'cancelled',
  'connection',
  'credentials',
  'rate_limit',
  'upstream_error',
  'invalid_response',
  'unexpected',
]);

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_TOKEN_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const SAFE_ATTEMPT_RE = /^[a-zA-Z0-9_.:/-]{1,32}$/;

const diagnosticStorage = new AsyncLocalStorage<DiagnosticScopeContext>();

let bufferedLines: string[] = [];
let bufferedBytes = 0;
let droppedCount = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let exitHookRegistered = false;

function getLogFilePath(): string | null {
  const raw = process.env.OPENCALORY_LOG_FILE;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function ensureExitHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', flushDiagnostics);
}

function generateRequestId(): string {
  return crypto.randomBytes(6).toString('hex');
}

function sanitizeSafeToken(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.includes('://')) return undefined;
  return pattern.test(value) ? value : undefined;
}

function sanitizeHttpStatus(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value >= 100 && value <= 599 ? value : undefined;
}

function sanitizeNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

function sanitizeElapsedMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function serializeEntry(
  component: DiagnosticComponent,
  fields: DiagnosticFields,
  scope?: DiagnosticScopeContext
): string | null {
  if (!VALID_COMPONENTS.has(component)) return null;

  const entry: Record<string, string | number> = {
    ts: new Date().toISOString(),
    component,
  };

  const operation = fields.operation ?? scope?.operation;
  if (operation && VALID_OPERATIONS.has(operation)) {
    entry.operation = operation;
  }

  const requestId = sanitizeSafeToken(fields.requestId ?? scope?.requestId, SAFE_ID_RE);
  if (requestId !== undefined) {
    entry.requestId = requestId;
  }

  const attempt = sanitizeSafeToken(fields.attempt, SAFE_ATTEMPT_RE);
  if (attempt !== undefined) {
    entry.attempt = attempt;
  }

  const stage = sanitizeSafeToken(fields.stage, SAFE_TOKEN_RE);
  if (stage !== undefined) {
    entry.stage = stage;
  }

  if (fields.phase && VALID_PHASES.has(fields.phase)) {
    entry.phase = fields.phase;
  }

  const event = sanitizeSafeToken(fields.event, SAFE_TOKEN_RE);
  if (event !== undefined) {
    entry.event = event;
  }

  if (fields.outcome && VALID_OUTCOMES.has(fields.outcome)) {
    entry.outcome = fields.outcome;
  }

  const elapsedMs = sanitizeElapsedMs(fields.elapsedMs);
  if (elapsedMs !== undefined) {
    entry.elapsedMs = elapsedMs;
  }

  const status = sanitizeHttpStatus(fields.status);
  if (status !== undefined) {
    entry.status = status;
  }

  const upstreamStatus = sanitizeHttpStatus(fields.upstreamStatus);
  if (upstreamStatus !== undefined) {
    entry.upstreamStatus = upstreamStatus;
  }

  const transportCode = sanitizeSafeToken(fields.transportCode, SAFE_TOKEN_RE);
  if (transportCode !== undefined) {
    entry.transportCode = transportCode;
  }

  const chunks = sanitizeNonNegativeInt(fields.chunks);
  if (chunks !== undefined) {
    entry.chunks = chunks;
  }

  const dropped = sanitizeNonNegativeInt(fields.dropped);
  if (dropped !== undefined) {
    entry.dropped = dropped;
  }

  return `${JSON.stringify(entry)}\n`;
}

function scheduleFlushTimer(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushDiagnostics();
  }, FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
}

function clearFlushTimer(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function safeLstat(targetPath: string): fs.Stats | null | 'error' {
  try {
    return fs.lstatSync(targetPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return null;
    return 'error';
  }
}

function isRegularFileStat(stat: fs.Stats): boolean {
  return !stat.isSymbolicLink() && stat.isFile();
}

function rotateLogFiles(logFile: string): boolean {
  // Verify every existing rotated slot is a regular file before touching anything
  for (let i = 1; i <= MAX_ROTATED_FILES; i++) {
    const slotPath = `${logFile}.${i}`;
    const slotStat = safeLstat(slotPath);
    if (slotStat === 'error') return false;
    if (slotStat !== null && !isRegularFileStat(slotStat)) {
      return false;
    }
  }

  const oldestPath = `${logFile}.${MAX_ROTATED_FILES}`;
  const oldestStat = safeLstat(oldestPath);
  if (oldestStat && oldestStat !== 'error') {
    fs.unlinkSync(oldestPath);
  }

  for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
    const src = `${logFile}.${i}`;
    const dst = `${logFile}.${i + 1}`;
    const srcStat = safeLstat(src);
    if (srcStat && srcStat !== 'error') {
      fs.renameSync(src, dst);
    }
  }

  fs.renameSync(logFile, `${logFile}.1`);
  return true;
}

function writePayloadToFile(logFile: string, payload: string): void {
  const payloadBytes = Buffer.byteLength(payload, 'utf8');
  if (payloadBytes === 0) return;

  const existingStat = safeLstat(logFile);
  if (existingStat === 'error') return;

  if (existingStat !== null) {
    if (!isRegularFileStat(existingStat)) {
      return;
    }
    if (existingStat.size > 0 && existingStat.size + payloadBytes > MAX_FILE_BYTES) {
      if (!rotateLogFiles(logFile)) {
        return;
      }
    }
  } else {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
  }

  const noFollowFlag =
    typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const openFlags =
    fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | noFollowFlag;

  const fd = fs.openSync(logFile, openFlags, FILE_MODE);
  try {
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile()) {
      return;
    }
    if (process.platform !== 'win32' && (fdStat.mode & 0o777) !== FILE_MODE) {
      try {
        fs.fchmodSync(fd, FILE_MODE);
      } catch {
        // Ignore chmod errors on filesystems that do not support POSIX permissions
      }
    }
    fs.writeSync(fd, payload, null, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function withDiagnosticScope<T>(
  operation: DiagnosticOperation,
  fn: () => Promise<T>
): Promise<T>;
export function withDiagnosticScope<T>(operation: DiagnosticOperation, fn: () => T): T;
export function withDiagnosticScope<T>(
  operation: DiagnosticOperation,
  fn: () => Promise<T> | T
): Promise<T> | T;
export function withDiagnosticScope<T>(
  operation: DiagnosticOperation,
  fn: () => Promise<T> | T
): Promise<T> | T {
  const scope: DiagnosticScopeContext = {
    operation,
    requestId: generateRequestId(),
  };
  return diagnosticStorage.run(scope, fn);
}

export function logDiagnostic(
  component: DiagnosticComponent,
  fields: DiagnosticFields,
  important: boolean = false
): void {
  if (!getLogFilePath()) return;

  const scope = diagnosticStorage.getStore();
  const line = serializeEntry(component, fields, scope);
  if (!line) return;

  const lineBytes = Buffer.byteLength(line, 'utf8');
  const limit = important ? MAX_BUFFER_BYTES : NON_IMPORTANT_LIMIT_BYTES;

  if (bufferedBytes + lineBytes > limit) {
    droppedCount += 1;
    ensureExitHook();
    scheduleFlushTimer();
    return;
  }

  bufferedLines.push(line);
  bufferedBytes += lineBytes;
  ensureExitHook();
  scheduleFlushTimer();
}

export function flushDiagnostics(): void {
  clearFlushTimer();

  const logFile = getLogFilePath();
  if (!logFile) {
    bufferedLines = [];
    bufferedBytes = 0;
    droppedCount = 0;
    return;
  }

  if (bufferedLines.length === 0 && droppedCount === 0) {
    return;
  }

  const linesToWrite = bufferedLines;
  const overflowDropped = droppedCount;
  bufferedLines = [];
  bufferedBytes = 0;
  droppedCount = 0;

  if (overflowDropped > 0) {
    const overflowLine = serializeEntry('server', {
      event: 'buffer_overflow',
      dropped: overflowDropped,
    });
    if (overflowLine) {
      linesToWrite.push(overflowLine);
    }
  }

  try {
    writePayloadToFile(logFile, linesToWrite.join(''));
  } catch {
    // Server diagnostics must never crash request handling or process shutdown
  }
}

export function outcomeFromHttpStatus(
  status: number,
  aborted: boolean = false
): 'ok' | DiagnosticFailure {
  if (status >= 200 && status < 400) return 'ok';
  if (aborted || status === 499) return 'cancelled';
  if (status === 401 || status === 403) return 'credentials';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status === 400 || status === 422) return 'invalid_response';
  if (status === 502 || status === 503) return 'upstream_error';
  return 'unexpected';
}

export async function runDiagnosedRoute<T extends Response>(
  operation: DiagnosticOperation,
  handler: () => Promise<T> | T,
  options?: {
    signal?: AbortSignal;
    classifyOutcome?: (response: T) => 'ok' | DiagnosticFailure;
  }
): Promise<T> {
  return withDiagnosticScope(operation, async () => {
    const startedAt = Date.now();
    try {
      const response = await handler();
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const outcome = options?.classifyOutcome
        ? options.classifyOutcome(response)
        : outcomeFromHttpStatus(response.status, options?.signal?.aborted ?? false);
      logDiagnostic(
        'api',
        {
          event: 'request_complete',
          outcome,
          status: response.status,
          elapsedMs,
        },
        response.status >= 500
      );
      return response;
    } catch (err) {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      logDiagnostic(
        'api',
        {
          event: 'request_complete',
          outcome: options?.signal?.aborted ? 'cancelled' : 'unexpected',
          status: 500,
          elapsedMs,
        },
        true
      );
      throw err;
    }
  });
}

/**
 * Resets in-memory diagnostic buffers and timers for deterministic unit tests.
 */
export function resetDiagnosticsForTests(): void {
  clearFlushTimer();
  bufferedLines = [];
  bufferedBytes = 0;
  droppedCount = 0;
}
