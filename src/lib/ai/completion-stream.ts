import { AiServiceError } from './ai-service-error';

export const MAX_COMPLETION_STREAM_BYTES = 1_048_576; // 1 MiB

export interface ReadCompletionStreamOptions {
  maxBytes?: number;
  signal?: AbortSignal;
  onChunk?: (info: { chunks: number; bytes: number }) => void;
  onActivity?: () => void;
}

function toAbortError(signal: AbortSignal): AiServiceError {
  const reason = signal.reason;
  if (reason instanceof AiServiceError) {
    return reason;
  }
  if (reason instanceof DOMException && reason.name === 'TimeoutError') {
    return new AiServiceError('AI streaming request timed out', 504);
  }
  if (reason instanceof Error && reason.name === 'TimeoutError') {
    return new AiServiceError('AI streaming request timed out', 504);
  }
  return new AiServiceError('AI streaming request aborted', 499);
}

function extractDeltaText(deltaContent: unknown): string {
  if (typeof deltaContent === 'string') {
    return deltaContent;
  }
  if (Array.isArray(deltaContent)) {
    return deltaContent
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          return part.text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * Reads an OpenAI-compatible Server-Sent Events (SSE) chat completion stream,
 * assembling `choices[0].delta.content` chunks until `data: [DONE]` or EOF.
 * Enforces a strict byte ceiling (default 1 MiB) and throws `AiServiceError`
 * on overflow, malformed SSE JSON frames, or abort/stall signals.
 */
export async function readCompletionStream(
  response: Response,
  options?: ReadCompletionStreamOptions
): Promise<string> {
  const maxBytes = options?.maxBytes ?? MAX_COMPLETION_STREAM_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new AiServiceError('Invalid stream byte limit configuration', 500);
  }

  const signal = options?.signal;
  if (signal?.aborted) {
    throw toAbortError(signal);
  }

  if (!response.body) {
    throw new AiServiceError('AI streaming response body is empty', 502);
  }

  const maxRawBytes = Math.max(maxBytes * 16, 16 * MAX_COMPLETION_STREAM_BYTES);
  const maxPendingLineChars = Math.max(maxBytes * 2, 2 * MAX_COMPLETION_STREAM_BYTES);

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const encoder = new TextEncoder();

  const assembledParts: string[] = [];
  let pending = '';
  let rawBytes = 0;
  let contentBytes = 0;
  let chunks = 0;
  let streamDone = false;

  let rejectAbort: ((err: AiServiceError) => void) | null = null;
  const abortPromise: Promise<never> | null = signal
    ? new Promise<never>((_, reject) => {
        rejectAbort = reject;
      })
    : null;
  // Prevent unhandled rejection if abort fires between awaits
  abortPromise?.catch(() => {});

  const onAbort = () => {
    void reader.cancel().catch(() => {});
    if (signal && rejectAbort) {
      rejectAbort(toAbortError(signal));
    }
  };

  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    }
  }

  const processLine = (rawLine: string): boolean => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(':')) {
      return false;
    }
    if (!line.startsWith('data:')) {
      return false;
    }

    const payload = (line.startsWith('data: ') ? line.slice(6) : line.slice(5)).trim();
    if (!payload) {
      return false;
    }
    if (payload === '[DONE]') {
      return true;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new AiServiceError('Malformed SSE JSON frame from AI provider', 502);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AiServiceError('Malformed SSE JSON frame from AI provider', 502);
    }

    const frame = parsed as {
      choices?: Array<{ delta?: { content?: unknown } }>;
      error?: { message?: unknown } | string;
    };

    if (frame.error && !frame.choices) {
      throw new AiServiceError('AI provider returned an error frame mid-stream', 502);
    }

    const deltaText = extractDeltaText(frame.choices?.[0]?.delta?.content);
    if (deltaText.length > 0) {
      contentBytes += encoder.encode(deltaText).byteLength;
      if (contentBytes > maxBytes) {
        throw new AiServiceError(
          `AI streaming response exceeded maximum size of ${maxBytes} bytes`,
          502
        );
      }
      assembledParts.push(deltaText);
      chunks += 1;
      options?.onChunk?.({ chunks, bytes: contentBytes });
    }

    return false;
  };

  try {
    while (!streamDone) {
      if (signal?.aborted) {
        throw toAbortError(signal);
      }

      const readResult = abortPromise
        ? await Promise.race([reader.read(), abortPromise])
        : await reader.read();

      if (signal?.aborted) {
        throw toAbortError(signal);
      }

      if (readResult.done) {
        break;
      }

      const value = readResult.value;
      if (!value || value.byteLength === 0) {
        continue;
      }

      options?.onActivity?.();

      rawBytes += value.byteLength;
      if (rawBytes > maxRawBytes) {
        throw new AiServiceError('AI streaming response exceeded maximum wire size', 502);
      }

      pending += decoder.decode(value, { stream: true });

      let newlineIdx = pending.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = pending.slice(0, newlineIdx);
        pending = pending.slice(newlineIdx + 1);
        if (processLine(line)) {
          streamDone = true;
          break;
        }
        newlineIdx = pending.indexOf('\n');
      }

      if (!streamDone && pending.length > maxPendingLineChars) {
        throw new AiServiceError('AI streaming response exceeded maximum line buffer size', 502);
      }
    }

    if (!streamDone) {
      pending += decoder.decode();
      if (pending.length > 0) {
        processLine(pending);
      }
    } else {
      await reader.cancel().catch(() => {});
    }

    return assembledParts.join('');
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (signal?.aborted) {
      throw toAbortError(signal);
    }
    throw err;
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    reader.releaseLock();
  }
}
