import { describe, it, expect, vi } from 'vitest';
import { readCompletionStream, MAX_COMPLETION_STREAM_BYTES } from '../completion-stream';
import {
  formatProgressPhaseLabel,
  consumeProgressStream,
  type AiProgressPhase,
} from '../meal-scan-progress';
import { createProgressStreamResponse } from '../progress-response';
import { AiServiceError } from '../openai-compat';

function makeSseResponse(chunks: string[], delayMs = 0): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

describe('Task 6: readCompletionStream', () => {
  it('assembles multi-chunk SSE choices[0].delta.content, stops on data: [DONE], and invokes onChunk with incrementing counts and byte totals', async () => {
    const frames = [
      ': keepalive\n\n',
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"items\\":["}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"name\\":\\"Chicken\\"}"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"]}"}}]}\n\n',
      'data: [DONE]\n\n',
      // Anything after [DONE] must be ignored
      'data: {"choices":[{"delta":{"content":"SHOULD_NOT_APPEND"}}]}\n\n',
    ];

    const chunkEvents: Array<{ chunks: number; bytes: number }> = [];
    const result = await readCompletionStream(makeSseResponse(frames), {
      onChunk: (info) => chunkEvents.push(info),
    });

    expect(result).toBe('{"items":[{"name":"Chicken"}]}');
    expect(chunkEvents).toHaveLength(3);
    expect(chunkEvents.map((e) => e.chunks)).toEqual([1, 2, 3]);
    expect(chunkEvents[0].bytes).toBeGreaterThan(0);
    expect(chunkEvents[1].bytes).toBeGreaterThan(chunkEvents[0].bytes);
    expect(chunkEvents[2].bytes).toBe(new TextEncoder().encode(result).byteLength);
  });

  it('handles SSE frames split across arbitrary chunk boundaries', async () => {
    const splitFrames = [
      'data: {"choices":[{"del',
      'ta":{"content":"Hello "}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"café"}}]}\n\n',
      'data: [DONE]\n',
    ];

    const result = await readCompletionStream(makeSseResponse(splitFrames));
    expect(result).toBe('Hello café');
  });

  it('Review Focus #1: throws AiServiceError when streamed bytes exceed custom maxBytes', async () => {
    const payload = 'a'.repeat(60);
    const response = makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);

    await expect(readCompletionStream(response, { maxBytes: 100 })).rejects.toThrow(AiServiceError);
  });

  it('Review Focus #1: throws AiServiceError when streamed bytes exceed default 1 MiB (1_048_576 bytes) cap', async () => {
    expect(MAX_COMPLETION_STREAM_BYTES).toBe(1_048_576);
    const chunkText = 'x'.repeat(262_144); // 256 KiB
    const frames = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: chunkText } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: chunkText } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: chunkText } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: chunkText } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'overflow' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ];

    await expect(readCompletionStream(makeSseResponse(frames))).rejects.toThrow(AiServiceError);
  });

  it('Review Focus #1: throws AiServiceError when an SSE frame contains malformed JSON', async () => {
    const response = makeSseResponse([
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
      'data: {"choices":[{"delta":BROKEN_JSON\n\n',
      'data: [DONE]\n\n',
    ]);

    await expect(readCompletionStream(response)).rejects.toThrow(AiServiceError);
  });

  it('aborts cleanly with AiServiceError when AbortSignal fires mid-stream', async () => {
    const controller = new AbortController();
    const stalledStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
        );
        // Never closes
      },
    });
    const response = new Response(stalledStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });

    setTimeout(() => controller.abort(new AiServiceError('Stream stalled', 504)), 25);

    await expect(
      readCompletionStream(response, { signal: controller.signal })
    ).rejects.toThrow(AiServiceError);
  });
});

describe('Task 6: Progress stream helpers (meal-scan-progress & progress-response)', () => {
  it('formats labels for every AiProgressPhase including chunk count', () => {
    const phases: AiProgressPhase[] = [
      'connecting',
      'provider_connected',
      'receiving_output',
      'buffered_response',
      'finalizing',
    ];
    for (const phase of phases) {
      const label = formatProgressPhaseLabel(phase);
      expect(typeof label).toBe('string');
      expect(label.trim().length).toBeGreaterThan(0);
    }
    expect(formatProgressPhaseLabel('receiving_output', 4)).toMatch(/4/);
  });

  it('streams progress events and resolves final result via createProgressStreamResponse + consumeProgressStream', async () => {
    const response = createProgressStreamResponse(async (emit) => {
      emit('connecting');
      emit('provider_connected');
      emit('receiving_output', 1);
      emit('receiving_output', 2, 'Streaming items');
      emit('finalizing');
      return { items: [{ name: 'Salmon', grams: 150 }] };
    });

    const seen: Array<{ phase: AiProgressPhase; chunks?: number; message?: string }> = [];
    const data = await consumeProgressStream<{ items: Array<{ name: string; grams: number }> }>(
      response,
      {
        onProgress: (phase, chunks, message) => seen.push({ phase, chunks, message }),
      }
    );

    expect(data.items).toEqual([{ name: 'Salmon', grams: 150 }]);
    expect(seen).toEqual([
      { phase: 'connecting', chunks: undefined, message: undefined },
      { phase: 'provider_connected', chunks: undefined, message: undefined },
      { phase: 'receiving_output', chunks: 1, message: undefined },
      { phase: 'receiving_output', chunks: 2, message: 'Streaming items' },
      { phase: 'finalizing', chunks: undefined, message: undefined },
    ]);
  });

  it('propagates error events with status from createProgressStreamResponse to consumeProgressStream', async () => {
    const response = createProgressStreamResponse(async (emit) => {
      emit('connecting');
      throw new AiServiceError('Provider timed out', 504);
    });

    const onProgress = vi.fn();
    await expect(consumeProgressStream(response, { onProgress })).rejects.toMatchObject({
      message: 'Provider timed out',
      status: 504,
    });
    expect(onProgress).toHaveBeenCalledWith('connecting', undefined, undefined);
  });

  it('falls back cleanly when consumeProgressStream receives a standard JSON response', async () => {
    const okJson = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const parsed = await consumeProgressStream<{ ok: boolean }>(okJson, {});
    expect(parsed).toEqual({ ok: true });

    const errJson = new Response(JSON.stringify({ error: 'Bad request' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(consumeProgressStream(errJson, {})).rejects.toMatchObject({
      message: 'Bad request',
      status: 400,
    });
  });

  it('preserves plain-text gateway error message without double-reading body when Content-Type is application/json but body is invalid JSON', async () => {
    const gatewayErr = new Response('504 Gateway Timeout: upstream proxy hung', {
      status: 504,
      headers: { 'Content-Type': 'application/json' },
    });

    await expect(consumeProgressStream(gatewayErr, {})).rejects.toMatchObject({
      message: '504 Gateway Timeout: upstream proxy hung',
      status: 504,
    });
  });
});
