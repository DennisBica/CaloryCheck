/**
 * Leaf error class shared by OpenAI-compatible client, SSE stream reader,
 * and NDJSON progress stream responder without introducing circular imports.
 */
export class AiServiceError extends Error {
  public readonly status: number;

  constructor(message: string, status: number = 500) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
  }
}
