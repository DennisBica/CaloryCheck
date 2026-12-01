export type AiProgressPhase =
  | 'connecting'
  | 'provider_connected'
  | 'receiving_output'
  | 'buffered_response'
  | 'finalizing';

export type AiProgressEvent<T> =
  | { type: 'progress'; phase: AiProgressPhase; chunks?: number; message?: string }
  | { type: 'result'; data: T }
  | { type: 'error'; error: string; status: number };

export function formatProgressPhaseLabel(phase: AiProgressPhase, chunks?: number): string {
  switch (phase) {
    case 'connecting':
      return 'Connecting to AI provider...';
    case 'provider_connected':
      return 'Connected — waiting for model output...';
    case 'receiving_output':
      if (typeof chunks === 'number' && chunks > 0) {
        return `Receiving analysis (${chunks} ${chunks === 1 ? 'chunk' : 'chunks'})...`;
      }
      return 'Receiving analysis...';
    case 'buffered_response':
      return 'Receiving complete response...';
    case 'finalizing':
      return 'Finalizing nutrition details...';
  }
}

function createStatusError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function parseEventLine<T>(rawLine: string): AiProgressEvent<T> | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith(':')) {
    return null;
  }

  const payload = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
  if (!payload || payload === '[DONE]') {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw createStatusError('Malformed progress event from server', 502);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw createStatusError('Malformed progress event from server', 502);
  }

  return parsed as AiProgressEvent<T>;
}

export async function consumeProgressStream<T>(
  response: Response,
  handlers: {
    onProgress?: (phase: AiProgressPhase, chunks?: number, message?: string) => void;
  } = {}
): Promise<T> {
  const contentType =
    typeof response.headers?.get === 'function'
      ? (response.headers.get('content-type') || '').toLowerCase()
      : '';

  if (contentType.includes('application/json') || !response.body) {
    const rawText = await response.text().catch(() => '');
    let jsonBody: unknown;
    try {
      jsonBody = rawText ? JSON.parse(rawText) : null;
    } catch {
      throw createStatusError(
        rawText.trim() || response.statusText || 'AI request failed',
        response.status || 502
      );
    }

    if (!response.ok) {
      const errorMessage =
        jsonBody &&
        typeof jsonBody === 'object' &&
        'error' in jsonBody &&
        typeof (jsonBody as { error?: unknown }).error === 'string' &&
        (jsonBody as { error: string }).error.trim()
          ? (jsonBody as { error: string }).error
          : rawText.trim() || response.statusText || 'AI request failed';
      throw createStatusError(errorMessage, response.status || 500);
    }

    if (jsonBody === null && rawText.trim().length === 0) {
      throw createStatusError('AI server returned an empty JSON response', 502);
    }

    return jsonBody as T;
  }

  if (!response.ok) {
    const text = await response.text().catch(() => response.statusText);
    throw createStatusError(text || response.statusText || 'AI request failed', response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let hasResult = false;
  let resultData: T | undefined;

  const handleLine = (line: string): void => {
    const event = parseEventLine<T>(line);
    if (!event) return;

    if (event.type === 'progress') {
      handlers?.onProgress?.(event.phase, event.chunks, event.message);
      return;
    }

    if (event.type === 'result') {
      resultData = event.data;
      hasResult = true;
      return;
    }

    if (event.type === 'error') {
      const status = typeof event.status === 'number' && Number.isFinite(event.status) ? event.status : 500;
      throw createStatusError(event.error || 'AI request failed', status);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          handleLine(line);
          newlineIdx = buffer.indexOf('\n');
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      handleLine(buffer);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally {
    reader.releaseLock();
  }

  if (!hasResult) {
    throw createStatusError('Progress stream ended without a result', 502);
  }

  return resultData as T;
}
