import { createHash } from 'crypto';
import { logDiagnostic, outcomeFromHttpStatus } from '@/lib/server-diagnostics';
import { AiServiceError } from './ai-service-error';
import { readCompletionStream } from './completion-stream';
import type { AiProgressPhase } from './meal-scan-progress';

export { AiServiceError };

export interface AiCandidate {
  apiKey: string;
  model: string;
  keyIndex: number;
  modelIndex: number;
}

export interface ServerAiConfig {
  isConfigured: boolean;
  baseUrl: string;
  apiKey: string;
  apiKeys: string[];
  model: string;
  models: string[];
  candidates: AiCandidate[];
  customHeaders: Record<string, string>;
}

const AI_CACHE_MAX_ENTRIES = 64;
const AI_CACHE_TTL_MS = 5 * 60 * 1000;
const PING_CACHE_TTL_MS = 60 * 1000;
const DEFAULT_PING_TIMEOUT_MS = 4500;

const unsupportedJsonFormatModels = new Set<string>();
const unsupportedReasoningEffortModels = new Set<string>();
const unsupportedStreamModels = new Set<string>();
const inFlightRequests = new Map<string, Promise<string>>();
const responseCache = new Map<string, { value: string; expiresAt: number }>();
const candidateHealthCache = new Map<string, { healthy: boolean; expiresAt: number }>();

let cachedCustomHeadersRaw: string | undefined;
let cachedCustomHeadersParsed: Record<string, string> = {};

/**
 * Clears runtime AI caches (unsupported feature registries, in-flight map, LRU cache, and ping health cache).
 * Primarily intended for deterministic unit testing.
 */
export function clearAiRuntimeCaches(): void {
  unsupportedJsonFormatModels.clear();
  unsupportedReasoningEffortModels.clear();
  unsupportedStreamModels.clear();
  inFlightRequests.clear();
  responseCache.clear();
  candidateHealthCache.clear();
}

/**
 * Strips secret API keys and sensitive custom headers from error messages or logs
 * to prevent credential leakage.
 */
export function sanitizeError(
  message: string,
  apiKeyOrKeys?: string | string[],
  customHeaders?: Record<string, string>
): string {
  if (!message) return '';
  let sanitized = message;

  const keys = Array.isArray(apiKeyOrKeys)
    ? apiKeyOrKeys
    : apiKeyOrKeys
      ? [apiKeyOrKeys]
      : [];

  for (const key of keys) {
    if (typeof key === 'string' && key.trim()) {
      sanitized = sanitized.replaceAll(key.trim(), '[REDACTED]');
    }
  }

  if (customHeaders) {
    for (const val of Object.values(customHeaders)) {
      if (typeof val === 'string' && val.trim().length >= 6) {
        sanitized = sanitized.replaceAll(val.trim(), '[REDACTED]');
      }
    }
  }

  return sanitized;
}

/**
 * Normalizes OpenAI-compatible chat completions URL.
 * Handles trailing slashes and ensures /chat/completions is not duplicated.
 */
export function normalizeChatEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

function parseCsvEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Reads server-side AI configuration strictly from environment variables.
 * Supports primary + fallback API keys (`AI_API_KEY`, `AI_FALLBACK_API_KEYS`)
 * and primary + fallback models (`AI_MODEL`, `AI_FALLBACK_MODELS`).
 * Never exposes these variables to client code.
 */
export function getServerAiConfig(): ServerAiConfig {
  const baseUrl = process.env.AI_BASE_URL?.trim() || '';
  const primaryApiKey = process.env.AI_API_KEY?.trim() || '';
  const primaryModel = process.env.AI_MODEL?.trim() || '';

  const apiKeys = Array.from(
    new Set([primaryApiKey, ...parseCsvEnv(process.env.AI_FALLBACK_API_KEYS)].filter(Boolean))
  );
  const models = Array.from(
    new Set([primaryModel, ...parseCsvEnv(process.env.AI_FALLBACK_MODELS)].filter(Boolean))
  );

  const candidates: AiCandidate[] = [];
  for (let keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
    for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
      candidates.push({
        apiKey: apiKeys[keyIndex],
        model: models[modelIndex],
        keyIndex,
        modelIndex,
      });
    }
  }

  const rawCustomHeaders = process.env.AI_CUSTOM_HEADERS;
  if (rawCustomHeaders !== cachedCustomHeadersRaw) {
    cachedCustomHeadersRaw = rawCustomHeaders;
    let parsedHeaders: Record<string, string> = {};
    if (rawCustomHeaders) {
      try {
        const parsed = JSON.parse(rawCustomHeaders);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedHeaders = parsed as Record<string, string>;
        }
      } catch {
        // Gracefully ignore malformed custom headers JSON
      }
    }
    cachedCustomHeadersParsed = parsedHeaders;
  }

  const isConfigured = Boolean(baseUrl && candidates.length > 0);
  return {
    isConfigured,
    baseUrl,
    apiKey: apiKeys[0] || '',
    apiKeys,
    model: models[0] || '',
    models,
    candidates,
    customHeaders: { ...cachedCustomHeadersParsed },
  };
}

export interface CallVisionOptions {
  timeoutMs?: number;
  pingTimeoutMs?: number;
  skipPing?: boolean;
  responseFormat?: boolean;
  enableCache?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  stream?: boolean;
  stallTimeoutMs?: number;
  initialTimeoutMs?: number;
  noRetry?: boolean;
  onPhase?: (phase: AiProgressPhase) => void;
  onChunk?: (info: { chunks: number; bytes: number }) => void;
  onActivity?: () => void;
}

export interface VisionCompletionResult {
  content: string;
  model: string;
  keyIndex: number;
}

export interface ServerAiTimeouts {
  overallTimeoutMs: number;
  inactivityTimeoutMs: number;
}

export const DEFAULT_AI_OVERALL_TIMEOUT_MS = 240_000;
export const DEFAULT_AI_INACTIVITY_TIMEOUT_MS = 55_000;
export const MIN_AI_TIMEOUT_MS = 5_000;

const TRANSIENT_RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
const MAX_TRANSIENT_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 350;
const MAX_SERVER_RETRY_DELAY_MS = 4000;

function parseTimeoutEnvMs(raw: string | undefined, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const trimmed = raw.trim();
  if (!trimmed) return fallbackMs;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallbackMs;
  }
  return Math.max(MIN_AI_TIMEOUT_MS, Math.round(parsed));
}

/**
 * Resolves server-side AI request timeout limits from environment variables:
 * - `AI_OVERALL_TIMEOUT_MS` (default 240,000 ms / 4 minutes)
 * - `AI_INACTIVITY_TIMEOUT_MS` (default 55,000 ms / 55 seconds)
 * Non-positive or invalid values fall back to defaults; positive values below 5,000 ms clamp to 5,000 ms.
 */
export function getServerAiTimeouts(): ServerAiTimeouts {
  return {
    overallTimeoutMs: parseTimeoutEnvMs(
      process.env.AI_OVERALL_TIMEOUT_MS,
      DEFAULT_AI_OVERALL_TIMEOUT_MS
    ),
    inactivityTimeoutMs: parseTimeoutEnvMs(
      process.env.AI_INACTIVITY_TIMEOUT_MS,
      DEFAULT_AI_INACTIVITY_TIMEOUT_MS
    ),
  };
}

function isGeminiReasoningCandidate(baseUrl: string, model: string): boolean {
  return (
    baseUrl.toLowerCase().includes('generativelanguage.googleapis.com') ||
    /gemini/i.test(model)
  );
}

function formatDiagnosticAttempt(candidate: AiCandidate, config: ServerAiConfig): string {
  const sanitizedModel = sanitizeError(candidate.model, config.apiKeys, config.customHeaders);
  const safeModel = sanitizedModel.replace(/[^a-zA-Z0-9_.:/-]/g, '_');
  return `k${candidate.keyIndex + 1}:${safeModel}`.slice(0, 32);
}

function extractTransportCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const withCode = err as { code?: unknown; cause?: { code?: unknown }; name?: unknown };
  const candidate = withCode.cause?.code ?? withCode.code ?? withCode.name;
  if (typeof candidate !== 'string') return undefined;
  const cleaned = candidate.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64);
  return cleaned || undefined;
}

interface StreamWatchdog {
  signal: AbortSignal;
  switchToStallWatchdog: () => void;
  resetStallTimer: () => void;
  dispose: () => void;
}

function createStreamWatchdog(params: {
  initialTimeoutMs?: number;
  stallTimeoutMs: number;
  hardCapMs: number;
  externalSignal?: AbortSignal;
}): StreamWatchdog {
  const controller = new AbortController();
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let hardCapTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimers = () => {
    if (initialTimer !== null) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
    if (hardCapTimer !== null) {
      clearTimeout(hardCapTimer);
      hardCapTimer = null;
    }
  };

  const onExternalAbort = () => {
    clearTimers();
    if (!controller.signal.aborted) {
      controller.abort(
        params.externalSignal?.reason ?? new AiServiceError('AI completion request aborted', 499)
      );
    }
  };

  if (params.externalSignal) {
    if (params.externalSignal.aborted) {
      onExternalAbort();
    } else {
      params.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (!controller.signal.aborted) {
    hardCapTimer = setTimeout(() => {
      clearTimers();
      if (!controller.signal.aborted) {
        controller.abort(
          new AiServiceError('AI request exceeded maximum duration', 504)
        );
      }
    }, params.hardCapMs);

    if (params.initialTimeoutMs !== undefined) {
      initialTimer = setTimeout(() => {
        if (initialTimer !== null) {
          clearTimeout(initialTimer);
          initialTimer = null;
        }
        if (!controller.signal.aborted) {
          controller.abort(
            new AiServiceError('AI provider timed out before responding', 504)
          );
        }
      }, params.initialTimeoutMs);
    }
  }

  const resetStallTimer = () => {
    if (disposed || controller.signal.aborted) return;
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
    }
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (!controller.signal.aborted) {
        controller.abort(
          new AiServiceError('AI stream stalled without receiving new data', 504)
        );
      }
    }, params.stallTimeoutMs);
  };

  const switchToStallWatchdog = () => {
    if (initialTimer !== null) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    resetStallTimer();
  };

  const dispose = () => {
    disposed = true;
    clearTimers();
    if (params.externalSignal) {
      params.externalSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  return {
    signal: controller.signal,
    switchToStallWatchdog,
    resetStallTimer,
    dispose,
  };
}

function parseRetryAfterMs(
  headers: Headers | undefined,
  fallbackMs: number,
  maxMs: number
): number {
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : null;
  if (raw) {
    const seconds = Number(raw.trim());
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(maxMs, Math.max(250, Math.round(seconds * 1000)));
    }
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) {
      const delta = dateMs - Date.now();
      if (delta > 0) {
        return Math.min(maxMs, Math.max(250, delta));
      }
    }
  }
  return Math.min(maxMs, fallbackMs);
}

function isRetryableFetchError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) {
    return false;
  }
  if (err instanceof AiServiceError && err.status === 504) {
    return true;
  }
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return true;
  }
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError' || err.name === 'TypeError') {
      return true;
    }
    if (/timeout|timed out|network|fetch failed|econnreset|etimedout/i.test(err.message)) {
      return true;
    }
  }
  return false;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (externalSignal.aborted || timeoutSignal.aborted) {
    controller.abort();
    return controller.signal;
  }
  externalSignal.addEventListener('abort', forwardAbort, { once: true });
  timeoutSignal.addEventListener('abort', forwardAbort, { once: true });
  return controller.signal;
}

function buildCacheKey(
  endpoint: string,
  models: string[],
  messages: unknown[],
  responseFormat: boolean | undefined,
  temperature: number | undefined,
  maxTokens: number | undefined
): string {
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify({
      endpoint,
      models,
      messages,
      responseFormat: responseFormat !== false,
      temperature,
      maxTokens,
    })
  );
  return hash.digest('hex');
}

function getCachedCompletion(key: string): string | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  // Refresh LRU order
  responseCache.delete(key);
  responseCache.set(key, entry);
  return entry.value;
}

function setCachedCompletion(key: string, value: string): void {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= AI_CACHE_MAX_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) {
      responseCache.delete(oldestKey);
    }
  }
  responseCache.set(key, {
    value,
    expiresAt: Date.now() + AI_CACHE_TTL_MS,
  });
}

function getCandidateHealthKey(endpoint: string, candidate: AiCandidate): string {
  return `${endpoint}|${candidate.keyIndex}|${candidate.model}`;
}

function setCandidateHealth(endpoint: string, candidate: AiCandidate, healthy: boolean): void {
  candidateHealthCache.set(getCandidateHealthKey(endpoint, candidate), {
    healthy,
    expiresAt: Date.now() + PING_CACHE_TTL_MS,
  });
}

function getCachedHealthyCandidates(endpoint: string, candidates: AiCandidate[]): AiCandidate[] | null {
  const now = Date.now();
  const healthy: AiCandidate[] = [];
  let allKnown = true;

  for (const candidate of candidates) {
    const entry = candidateHealthCache.get(getCandidateHealthKey(endpoint, candidate));
    if (!entry || now > entry.expiresAt) {
      allKnown = false;
      break;
    }
    if (entry.healthy) {
      healthy.push(candidate);
    }
  }

  if (allKnown && healthy.length > 0) {
    return healthy;
  }
  return null;
}

/**
 * Pings all configured (API key, model) candidates in parallel with a minimal text prompt.
 * Resolves as soon as the highest-priority candidate is confirmed healthy (all higher-priority
 * candidates have settled), avoiding waiting on slower fallback models when primary is healthy.
 */
async function pingAndSelectCandidates(
  endpoint: string,
  config: ServerAiConfig,
  pingTimeoutMs: number,
  externalSignal?: AbortSignal
): Promise<AiCandidate[]> {
  const { candidates, apiKeys, customHeaders } = config;
  const cached = getCachedHealthyCandidates(endpoint, candidates);
  if (cached) {
    return cached;
  }

  return new Promise<AiCandidate[]>((resolve, reject) => {
    const settled = new Array<boolean>(candidates.length).fill(false);
    const ok = new Array<boolean>(candidates.length).fill(false);
    const errors = new Array<string>(candidates.length).fill('');
    let done = false;

    const tryResolveEarly = () => {
      if (done) return;

      // Scan in strict priority order: stop at first unsettled higher-priority candidate
      for (let i = 0; i < candidates.length; i++) {
        if (!settled[i]) {
          return;
        }
        if (ok[i]) {
          done = true;
          const passing = candidates.filter((_, idx) => ok[idx]);
          resolve(passing);
          return;
        }
      }

      // All candidates settled and none succeeded
      if (settled.every(Boolean)) {
        done = true;
        const firstErr = errors.find(Boolean) || 'All AI candidates failed health ping';
        reject(
          new AiServiceError(
            `All AI fallback candidates unavailable: ${firstErr}`,
            503
          )
        );
      }
    };

    candidates.forEach((candidate, index) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${candidate.apiKey}`,
        ...customHeaders,
      };
      const payload = {
        model: candidate.model,
        messages: [{ role: 'user', content: 'OK' }],
        max_tokens: 1,
      };

      fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: buildAbortSignal(pingTimeoutMs, externalSignal),
      })
        .then(async (res) => {
          if (res.ok) {
            setCandidateHealth(endpoint, candidate, true);
            ok[index] = true;
          } else {
            const rawErr = await res.text().catch(() => res.statusText);
            setCandidateHealth(endpoint, candidate, false);
            errors[index] = `(${res.status}) ${sanitizeError(rawErr, apiKeys, customHeaders)}`;
          }
        })
        .catch((err: unknown) => {
          const rawMsg = err instanceof Error ? err.message : String(err);
          setCandidateHealth(endpoint, candidate, false);
          errors[index] = sanitizeError(rawMsg, apiKeys, customHeaders);
        })
        .finally(() => {
          settled[index] = true;
          tryResolveEarly();
        });
    });
  });
}

async function parseBufferedJsonContent(res: Response): Promise<string> {
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;

  let textResult: string | null = null;
  if (typeof content === 'string') {
    textResult = content;
  } else if (Array.isArray(content)) {
    textResult = content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('\n');
  }

  if (textResult !== null && textResult.trim().length > 0) {
    return textResult;
  }

  throw new AiServiceError('AI returned empty message content', 502);
}

interface CandidateRequestFlags {
  useJsonFormat: boolean;
  useReasoningEffort: boolean;
  useStream: boolean;
}

type OptionalFlagName = 'stream' | 'reasoning_effort' | 'response_format';

async function executeCandidateCompletion(
  endpoint: string,
  candidate: AiCandidate,
  config: ServerAiConfig,
  messages: unknown[],
  options?: CallVisionOptions,
  allowTransientRetry: boolean = config.candidates.length === 1,
  requestDeadlineAt?: number
): Promise<string> {
  const startedAt = Date.now();
  const isStreamMode = options?.stream === true;
  const effectiveAllowRetry = !options?.noRetry && allowTransientRetry;
  const { overallTimeoutMs: envOverallMs, inactivityTimeoutMs: envInactivityMs } =
    getServerAiTimeouts();
  const overallTimeoutMs = options?.timeoutMs ?? envOverallMs;
  const inactivityTimeoutMs = options?.stallTimeoutMs ?? envInactivityMs;
  const explicitInitialTimeoutMs = options?.initialTimeoutMs;
  const attemptLabel = formatDiagnosticAttempt(candidate, config);
  const effectiveDeadlineAt = requestDeadlineAt ?? startedAt + overallTimeoutMs;
  const getRemainingBudgetMs = (): number => effectiveDeadlineAt - Date.now();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${candidate.apiKey}`,
    ...config.customHeaders,
  };

  const modelFormatKey = `${endpoint}|${candidate.model}`;
  let chunkCount = 0;
  let stageLabel = options?.stream ? 'stream' : 'buffered';

  const executeFetch = async (
    flags: CandidateRequestFlags
  ): Promise<{ response: Response; watchdog: StreamWatchdog | null }> => {
    const payload: Record<string, unknown> = {
      model: candidate.model,
      messages,
    };
    if (options?.temperature !== undefined) {
      payload.temperature = options.temperature;
    }
    if (options?.maxTokens !== undefined) {
      payload.max_tokens = options.maxTokens;
    }
    if (flags.useJsonFormat) {
      payload.response_format = { type: 'json_object' };
    }
    if (flags.useReasoningEffort) {
      payload.reasoning_effort = 'low';
    }
    if (flags.useStream) {
      payload.stream = true;
    }

    const remainingBudgetMs = getRemainingBudgetMs();
    if (remainingBudgetMs <= 0) {
      throw new AiServiceError('AI request exceeded maximum duration', 504);
    }

    const watchdog = createStreamWatchdog({
      ...(isStreamMode && flags.useStream && explicitInitialTimeoutMs !== undefined
        ? { initialTimeoutMs: Math.min(explicitInitialTimeoutMs, remainingBudgetMs) }
        : {}),
      stallTimeoutMs: Math.min(inactivityTimeoutMs, remainingBudgetMs),
      hardCapMs: remainingBudgetMs,
      externalSignal: options?.signal,
    });
    const requestSignal = watchdog.signal;

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: requestSignal,
      });
      return { response, watchdog };
    } catch (err) {
      watchdog?.dispose();
      throw err;
    }
  };

  const fetchWithRetry = async (
    flags: CandidateRequestFlags
  ): Promise<{ response: Response; watchdog: StreamWatchdog | null }> => {
    let attempt = 0;
    while (true) {
      try {
        const result = await executeFetch(flags);
        const { response, watchdog } = result;
        // Retry inline on single-candidate setups or on the last remaining fallback candidate
        if (
          effectiveAllowRetry &&
          !response.ok &&
          TRANSIENT_RETRY_STATUSES.has(response.status) &&
          attempt < MAX_TRANSIENT_RETRIES &&
          !options?.signal?.aborted
        ) {
          const fallbackDelayMs = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt);
          const delayMs = parseRetryAfterMs(
            response.headers,
            fallbackDelayMs,
            MAX_SERVER_RETRY_DELAY_MS
          );
          if (getRemainingBudgetMs() <= delayMs) {
            return result;
          }
          watchdog?.dispose();
          attempt += 1;
          await sleepWithSignal(delayMs, options?.signal);
          continue;
        }
        return result;
      } catch (err: unknown) {
        const isHardCapExceeded =
          err instanceof AiServiceError &&
          err.status === 504 &&
          err.message.includes('maximum duration');
        if (
          !isHardCapExceeded &&
          effectiveAllowRetry &&
          attempt < MAX_TRANSIENT_RETRIES &&
          isRetryableFetchError(err, options?.signal)
        ) {
          const delayMs = Math.min(
            MAX_SERVER_RETRY_DELAY_MS,
            INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt)
          );
          if (getRemainingBudgetMs() <= delayMs) {
            throw err;
          }
          attempt += 1;
          await sleepWithSignal(delayMs, options?.signal);
          continue;
        }
        throw err;
      }
    }
  };

  let flags: CandidateRequestFlags = {
    useJsonFormat:
      options?.responseFormat !== false && !unsupportedJsonFormatModels.has(modelFormatKey),
    useReasoningEffort:
      isGeminiReasoningCandidate(config.baseUrl, candidate.model) &&
      !unsupportedReasoningEffortModels.has(modelFormatKey),
    useStream: options?.stream === true && !unsupportedStreamModels.has(modelFormatKey),
  };

  let activeWatchdog: StreamWatchdog | null = null;

  try {
    options?.onPhase?.('connecting');

    const fetched = await fetchWithRetry(flags);
    let res = fetched.response;
    activeWatchdog = fetched.watchdog;
    let consumedErrorText: string | null = null;

    // Handle HTTP 400 compatibility fallbacks for optional features
    // (stream, Gemini reasoning_effort, and response_format).
    if (!res.ok && res.status === 400) {
      consumedErrorText = await res.text().catch(() => res.statusText);
      const triedDrops = new Set<OptionalFlagName>();
      const explicitlyRejected = new Set<OptionalFlagName>();
      let currentFlags: CandidateRequestFlags = { ...flags };
      let last400Text = consumedErrorText;

      while (!res.ok && res.status === 400) {
        let dropFlag: OptionalFlagName | null = null;
        if (
          currentFlags.useReasoningEffort &&
          !triedDrops.has('reasoning_effort') &&
          /(?<![\w-])reasoning(?:_effort)?(?![\w-])/i.test(last400Text)
        ) {
          dropFlag = 'reasoning_effort';
          explicitlyRejected.add('reasoning_effort');
        } else if (
          currentFlags.useJsonFormat &&
          !triedDrops.has('response_format') &&
          /(?<![\w-])(?:response_format|json_object)(?![\w-])/i.test(last400Text)
        ) {
          dropFlag = 'response_format';
          explicitlyRejected.add('response_format');
        } else if (
          currentFlags.useStream &&
          !triedDrops.has('stream') &&
          /(?<![\w-])stream(?:ing)?(?![\w-])/i.test(last400Text)
        ) {
          dropFlag = 'stream';
          explicitlyRejected.add('stream');
        } else if (currentFlags.useReasoningEffort && !triedDrops.has('reasoning_effort')) {
          dropFlag = 'reasoning_effort';
        } else if (currentFlags.useStream && !triedDrops.has('stream')) {
          dropFlag = 'stream';
        } else if (currentFlags.useJsonFormat && !triedDrops.has('response_format')) {
          dropFlag = 'response_format';
        } else {
          break;
        }

        triedDrops.add(dropFlag);
        const nextFlags: CandidateRequestFlags = {
          ...currentFlags,
          useStream: dropFlag === 'stream' ? false : currentFlags.useStream,
          useReasoningEffort:
            dropFlag === 'reasoning_effort' ? false : currentFlags.useReasoningEffort,
          useJsonFormat: dropFlag === 'response_format' ? false : currentFlags.useJsonFormat,
        };

        activeWatchdog?.dispose();
        activeWatchdog = null;

        const retryFetched = await fetchWithRetry(nextFlags);
        if (retryFetched.response.ok) {
          res = retryFetched.response;
          activeWatchdog = retryFetched.watchdog;
          flags = nextFlags;
          consumedErrorText = null;

          const toMemoize = new Set<OptionalFlagName>([dropFlag, ...explicitlyRejected]);
          if (toMemoize.has('reasoning_effort')) {
            unsupportedReasoningEffortModels.add(modelFormatKey);
            logDiagnostic('ai_provider', {
              phase: 'completion',
              attempt: attemptLabel,
              event: 'reasoning_effort_fallback',
            });
          }
          if (toMemoize.has('stream')) {
            unsupportedStreamModels.add(modelFormatKey);
          }
          if (toMemoize.has('response_format')) {
            unsupportedJsonFormatModels.add(modelFormatKey);
          }
          break;
        }

        currentFlags = nextFlags;
        if (retryFetched.response.status === 400) {
          retryFetched.watchdog?.dispose();
          last400Text = await retryFetched.response
            .text()
            .catch(() => retryFetched.response.statusText);
          consumedErrorText = last400Text;
          res = retryFetched.response;
        } else {
          res = retryFetched.response;
          activeWatchdog = retryFetched.watchdog;
          consumedErrorText = null;
          break;
        }
      }
    }

    if (!res.ok) {
      const errorText = consumedErrorText ?? (await res.text().catch(() => res.statusText));
      const safeMsg = sanitizeError(errorText, config.apiKeys, config.customHeaders);
      const mappedStatus = res.status >= 500 ? 502 : res.status;
      logDiagnostic(
        'ai_provider',
        {
          phase: 'completion',
          attempt: attemptLabel,
          stage: stageLabel,
          event: 'completion_error',
          outcome: outcomeFromHttpStatus(mappedStatus, options?.signal?.aborted),
          status: mappedStatus,
          upstreamStatus: res.status,
          elapsedMs: Math.max(0, Date.now() - startedAt),
        },
        true
      );
      throw new AiServiceError(`Upstream AI service error (${res.status}): ${safeMsg}`, mappedStatus);
    }

    const contentType =
      typeof res.headers?.get === 'function'
        ? (res.headers.get('content-type') || '').toLowerCase()
        : '';
    const isSseResponse = flags.useStream && contentType.includes('text/event-stream');

    if (isSseResponse) {
      stageLabel = 'stream';
      options?.onPhase?.('provider_connected');
      activeWatchdog?.switchToStallWatchdog();

      let receivedFirstChunk = false;
      const streamedContent = await readCompletionStream(res, {
        signal: activeWatchdog?.signal ?? options?.signal,
        onActivity: () => {
          activeWatchdog?.resetStallTimer();
          options?.onActivity?.();
        },
        onChunk: (info) => {
          activeWatchdog?.resetStallTimer();
          chunkCount = info.chunks;
          if (!receivedFirstChunk) {
            receivedFirstChunk = true;
            options?.onPhase?.('receiving_output');
          }
          options?.onChunk?.(info);
        },
      });

      if (streamedContent.trim().length === 0) {
        throw new AiServiceError('AI returned empty message content', 502);
      }

      options?.onPhase?.('finalizing');
      logDiagnostic('ai_provider', {
        phase: 'completion',
        attempt: attemptLabel,
        stage: stageLabel,
        event: 'completion_ok',
        outcome: 'ok',
        status: 200,
        upstreamStatus: res.status,
        elapsedMs: Math.max(0, Date.now() - startedAt),
        chunks: chunkCount,
      });
      return streamedContent;
    }

    if (options?.stream === true) {
      stageLabel = 'buffered_fallback';
      options?.onPhase?.('buffered_response');
      logDiagnostic('ai_provider', {
        phase: 'completion',
        attempt: attemptLabel,
        stage: stageLabel,
        event: 'stream_fallback_buffered',
      });
    }

    const bufferedContent = await parseBufferedJsonContent(res);
    if (options?.stream === true) {
      options?.onPhase?.('finalizing');
    }
    logDiagnostic('ai_provider', {
      phase: 'completion',
      attempt: attemptLabel,
      stage: stageLabel,
      event: 'completion_ok',
      outcome: 'ok',
      status: 200,
      upstreamStatus: res.status,
      elapsedMs: Math.max(0, Date.now() - startedAt),
    });
    return bufferedContent;
  } catch (err: unknown) {
    const isAlreadyLoggedHttpError =
      err instanceof AiServiceError && err.message.startsWith('Upstream AI service error (');
    if (!isAlreadyLoggedHttpError) {
      const status = err instanceof AiServiceError ? err.status : 502;
      const outcome = options?.signal?.aborted
        ? 'cancelled'
        : err instanceof AiServiceError
          ? outcomeFromHttpStatus(err.status, false)
          : isRetryableFetchError(err, options?.signal)
            ? 'timeout'
            : 'connection';
      logDiagnostic(
        'ai_provider',
        {
          phase: 'completion',
          attempt: attemptLabel,
          stage: stageLabel,
          event: 'completion_error',
          outcome: outcome === 'ok' ? 'upstream_error' : outcome,
          status,
          elapsedMs: Math.max(0, Date.now() - startedAt),
          transportCode: extractTransportCode(err),
          ...(chunkCount > 0 ? { chunks: chunkCount } : {}),
        },
        true
      );
    }
    throw err;
  } finally {
    activeWatchdog?.dispose();
  }
}

/**
 * Calls an OpenAI-compatible vision/chat completion endpoint and returns both text and metadata.
 * When multiple (API key, model) candidates are configured, runs a fast parallel ping first
 * to pick the highest-priority healthy candidate and falls back automatically on errors.
 */
export async function callVisionChatCompletionWithMeta(
  messages: unknown[],
  options?: CallVisionOptions
): Promise<VisionCompletionResult> {
  const config = getServerAiConfig();
  if (!config.isConfigured) {
    throw new AiServiceError(
      'AI service is not configured. Missing AI_BASE_URL, AI_API_KEY, or AI_MODEL in server environment.',
      503
    );
  }

  const requestStartedAt = Date.now();
  const overallTimeoutMs = options?.timeoutMs ?? getServerAiTimeouts().overallTimeoutMs;
  const requestDeadlineAt = requestStartedAt + overallTimeoutMs;

  const endpoint = normalizeChatEndpoint(config.baseUrl);
  const pingTimeoutMs = options?.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
  const shouldPing = !options?.skipPing && config.candidates.length > 1;

  const selectedCandidates = shouldPing
    ? await pingAndSelectCandidates(endpoint, config, pingTimeoutMs, options?.signal)
    : config.candidates;

  // Build ordered list: selected healthy candidates first, then any remaining candidates not yet tried
  const triedKeys = new Set<string>();
  const orderedToTry: AiCandidate[] = [...selectedCandidates];
  if (shouldPing) {
    const selectedSet = new Set(selectedCandidates.map((c) => getCandidateHealthKey(endpoint, c)));
    for (const c of config.candidates) {
      if (!selectedSet.has(getCandidateHealthKey(endpoint, c))) {
        // Only append candidates that weren't explicitly marked unhealthy in this cycle
        const cached = candidateHealthCache.get(getCandidateHealthKey(endpoint, c));
        if (!cached || cached.healthy || Date.now() > cached.expiresAt) {
          orderedToTry.push(c);
        }
      }
    }
  }

  const uniqueOrdered: AiCandidate[] = [];
  for (const candidate of orderedToTry) {
    const cKey = getCandidateHealthKey(endpoint, candidate);
    if (triedKeys.has(cKey)) continue;
    triedKeys.add(cKey);
    uniqueOrdered.push(candidate);
  }

  let lastError: AiServiceError | null = null;
  for (let i = 0; i < uniqueOrdered.length; i++) {
    if (Date.now() >= requestDeadlineAt) {
      lastError ??= new AiServiceError('AI request exceeded maximum duration', 504);
      break;
    }
    const candidate = uniqueOrdered[i];
    const isLastCandidate = i === uniqueOrdered.length - 1;

    try {
      const content = await executeCandidateCompletion(
        endpoint,
        candidate,
        config,
        messages,
        options,
        isLastCandidate,
        requestDeadlineAt
      );
      setCandidateHealth(endpoint, candidate, true);
      return {
        content,
        model: candidate.model,
        keyIndex: candidate.keyIndex,
      };
    } catch (err: unknown) {
      if (options?.signal?.aborted) {
        throw err instanceof AiServiceError
          ? err
          : new AiServiceError('AI completion request aborted', 499);
      }

      setCandidateHealth(endpoint, candidate, false);
      if (err instanceof AiServiceError) {
        lastError = err;
      } else {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = sanitizeError(rawMsg, config.apiKeys, config.customHeaders);
        lastError = new AiServiceError(`AI completion request failed: ${safeMsg}`, 502);
      }

      const isOverallBudgetExhausted =
        Date.now() >= requestDeadlineAt ||
        (lastError.status === 504 && lastError.message.includes('maximum duration'));
      if (isOverallBudgetExhausted) {
        throw lastError;
      }
    }
  }

  throw lastError ?? new AiServiceError('AI completion request failed', 502);
}

/**
 * Calls an OpenAI-compatible vision/chat completion endpoint.
 * Handles Bearer auth, custom headers, parallel ping & fallback across keys/models,
 * timeout, response_format with cached fallback, in-flight deduplication, and bounded LRU caching.
 */
export async function callVisionChatCompletion(
  messages: unknown[],
  options?: CallVisionOptions
): Promise<string> {
  const config = getServerAiConfig();
  if (!config.isConfigured) {
    throw new AiServiceError(
      'AI service is not configured. Missing AI_BASE_URL, AI_API_KEY, or AI_MODEL in server environment.',
      503
    );
  }

  const endpoint = normalizeChatEndpoint(config.baseUrl);
  const useCache = options?.enableCache ?? process.env.NODE_ENV !== 'test';
  const cacheKey = useCache
    ? buildCacheKey(
        endpoint,
        config.models,
        messages,
        options?.responseFormat,
        options?.temperature,
        options?.maxTokens
      )
    : null;

  if (cacheKey) {
    const cached = getCachedCompletion(cacheKey);
    if (cached !== null) {
      return cached;
    }
    const existingInFlight = inFlightRequests.get(cacheKey);
    if (existingInFlight) {
      return existingInFlight;
    }
  }

  const runCompletion = async (): Promise<string> => {
    const result = await callVisionChatCompletionWithMeta(messages, options);
    if (cacheKey) {
      setCachedCompletion(cacheKey, result.content);
    }
    return result.content;
  };

  if (!cacheKey) {
    return runCompletion();
  }

  const promise = runCompletion().finally(() => {
    inFlightRequests.delete(cacheKey);
  });
  inFlightRequests.set(cacheKey, promise);
  return promise;
}
