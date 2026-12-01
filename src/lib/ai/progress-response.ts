import { AiServiceError } from './ai-service-error';
import type { AiProgressEvent, AiProgressPhase } from './meal-scan-progress';

const PROGRESS_STREAM_HEADERS = {
  'Content-Type': 'application/x-ndjson; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, no-transform, must-revalidate, proxy-revalidate, max-age=0',
  'X-Accel-Buffering': 'no',
};

/**
 * Wraps an async server task in a streaming NDJSON `Response` emitting
 * typed `AiProgressEvent<T>` frames (`progress`, `result`, `error`).
 */
export function createProgressStreamResponse<T>(
  run: (emit: (phase: AiProgressPhase, chunks?: number, message?: string) => void) => Promise<T>
): Response {
  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueueEvent = (event: AiProgressEvent<T>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Stream was already closed or cancelled by client
        }
      };

      const emit = (phase: AiProgressPhase, chunks?: number, message?: string) => {
        const event: AiProgressEvent<T> = {
          type: 'progress',
          phase,
          ...(chunks !== undefined ? { chunks } : {}),
          ...(message !== undefined ? { message } : {}),
        };
        enqueueEvent(event);
      };

      try {
        const data = await run(emit);
        enqueueEvent({ type: 'result', data });
      } catch (err: unknown) {
        const status =
          err instanceof AiServiceError
            ? err.status
            : typeof (err as { status?: unknown })?.status === 'number'
              ? (err as { status: number }).status
              : 500;
        const message =
          err instanceof Error && err.message ? err.message : 'Unexpected AI service error';
        enqueueEvent({
          type: 'error',
          error: message,
          status,
        });
      } finally {
        closeStream();
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: PROGRESS_STREAM_HEADERS,
  });
}
