import { type ErrorCode, EventSchemaError, errorMessage } from '@eventschema/core';

export interface HttpOptions {
  /** Address of the registry, for example `https://schemas.example.com`. */
  baseUrl: string;
  apiKey: string;
  /** How long one attempt may take. Defaults to 10 seconds. */
  timeoutMs?: number;
  /** How often a failed request is repeated if that is safe. Defaults to 2. */
  retries?: number;
  /** Replaces the global `fetch`, for proxies and tests. */
  fetch?: typeof globalThis.fetch;
}

export type Query = Record<string, string | number | boolean | undefined>;
export interface HttpRequest {
  query?: Query;
  body?: unknown;
  /** Set for writes that may be repeated without a different result. */
  isRepeatable?: boolean;
}

/** Sends requests, repeats them where that is safe, and turns error responses into `EventSchemaError`. */
export class HttpClient {
  readonly #base: string;
  readonly #options: Required<Omit<HttpOptions, 'baseUrl'>>;

  constructor({ baseUrl, apiKey, timeoutMs = 10_000, retries = 2, fetch = globalThis.fetch }: HttpOptions) {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new EventSchemaError('INVALID_INPUT', `"${baseUrl}" is not a valid address for the registry`);
    }
    if (!apiKey) throw new EventSchemaError('INVALID_INPUT', 'An API key is required');
    this.#base = url.href.replace(/\/+$/, '');
    this.#options = { apiKey, timeoutMs, retries, fetch };
  }

  async request<T>(method: string, path: string, request: HttpRequest = {}): Promise<T> {
    return (await this.send<T>(method, path, request)).body;
  }

  async send<T>(
    method: string,
    path: string,
    request: HttpRequest = {},
  ): Promise<{ status: number; body: T }> {
    const url = new URL(`${this.#base}/v1${path}`);
    for (const [name, value] of Object.entries(request.query ?? {}))
      if (value !== undefined) url.searchParams.set(name, String(value));
    const isRepeatable = request.isRepeatable ?? ['GET', 'PUT', 'DELETE'].includes(method);
    for (let attempt = 0; ; attempt++) {
      const isLast = attempt >= this.#options.retries;
      let response: Response;
      let text: string;
      try {
        response = await this.#options.fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${this.#options.apiKey}`,
            accept: 'application/json',
            ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
          signal: AbortSignal.timeout(this.#options.timeoutMs),
          redirect: 'error',
        });
        text = await response.text();
      } catch (error) {
        // The request may have been processed, so only repeatable requests are sent again.
        if (isRepeatable && !isLast) {
          await pause(attempt);
          continue;
        }
        throw unreachable(this.#base, error);
      }
      if (response.ok)
        return { status: response.status, body: (text === '' ? undefined : JSON.parse(text)) as T };
      // 429 and 503 mean that the request was not processed.
      const isTemporary =
        response.status === 429 ||
        response.status === 503 ||
        (isRepeatable && [502, 504].includes(response.status));
      const wait = Number(response.headers.get('retry-after') ?? 0) * 1000;
      if (isTemporary && !isLast && wait <= 5000) {
        await pause(attempt, wait);
        continue;
      }
      throw toError(response.status, text);
    }
  }
}

function pause(attempt: number, atLeastMs = 0): Promise<void> {
  const backoff = 200 * 2 ** attempt * (0.5 + Math.random() / 2);
  return new Promise((resolve) => setTimeout(resolve, Math.max(backoff, atLeastMs)));
}

function unreachable(base: string, error: unknown): EventSchemaError {
  const isTimeout = error instanceof Error && error.name === 'TimeoutError';
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return new EventSchemaError(
    'UNAVAILABLE',
    isTimeout
      ? `The registry at ${base} did not answer in time`
      : `The registry at ${base} cannot be reached: ${errorMessage(cause)}`,
    {
      cause: error,
      hint: 'Check the address and your network.',
    },
  );
}

function toError(status: number, text: string): EventSchemaError {
  let error:
    | { code?: ErrorCode; message?: string; details?: unknown; hint?: string | null; requestId?: string }
    | undefined;
  try {
    ({ error } = JSON.parse(text));
  } catch {
    // Not from the registry, but from something in front of it.
  }
  if (error?.code && error.message) {
    return new EventSchemaError(error.code, error.message, {
      details: error.details ?? undefined,
      ...(error.hint ? { hint: error.hint } : {}),
    });
  }
  if (status >= 500)
    return new EventSchemaError('UNAVAILABLE', `The registry answered with status ${status}`);
  return new EventSchemaError(
    'INVALID_INPUT',
    `The server answered with status ${status}, but not in the way a registry does`,
    { hint: 'Check the address of the registry.' },
  );
}
