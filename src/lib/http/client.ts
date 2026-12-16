import { BffError } from '@/lib/api/errors';
import { logger } from '@/lib/logger';

export interface HttpRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  requestId?: string;
  idempotencyKey?: string;
  maxRetries?: number;
}

export interface HttpClient {
  request<T>(path: string, options?: HttpRequestOptions): Promise<T>;
  get<T>(path: string, options?: Omit<HttpRequestOptions, 'method' | 'body'>): Promise<T>;
  post<T>(path: string, body: unknown, options?: Omit<HttpRequestOptions, 'method' | 'body'>): Promise<T>;
  delete<T = void>(path: string, options?: Omit<HttpRequestOptions, 'method' | 'body'>): Promise<T>;
}

const RETRYABLE_STATUSES = new Set([502, 503, 504]);

function backoffMs(attempt: number): number {
  const base = 150 * 2 ** attempt;
  return base + Math.floor(Math.random() * 100);
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export function createHttpClient(config: {
  baseUrl: string;
  defaultTimeoutMs?: number;
  getRequestId?: () => string | undefined;
  fetchImpl?: FetchLike;
  delayImpl?: (ms: number) => Promise<void>;
}): HttpClient {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const defaultTimeoutMs = config.defaultTimeoutMs ?? 10_000;
  const fetchFn = config.fetchImpl ?? fetch;
  const delayFn = config.delayImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  async function request<T>(path: string, options: HttpRequestOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const requestId = options.requestId ?? config.getRequestId?.();
    const headers: Record<string, string> = { ...options.headers };

    if (requestId) headers['x-request-id'] = requestId;
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      serializedBody = JSON.stringify(options.body);
    }

    const canRetry = method === 'GET' || Boolean(options.idempotencyKey);
    const maxRetries = canRetry ? Math.min(options.maxRetries ?? 0, 2) : 0;

    let res!: Response;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        res = await fetchFn(url, {
          method,
          headers,
          body: serializedBody,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const errorName =
          typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
        const isTimeout = errorName === 'TimeoutError' || errorName === 'AbortError';
        if (attempt < maxRetries) {
          await delayFn(backoffMs(attempt));
          continue;
        }
        logger.error('app::HTTP::TransportError', { method, url, requestId, isTimeout });
        throw isTimeout
          ? new BffError(504, 'UPSTREAM_TIMEOUT', 'Upstream service timed out', { cause: error })
          : new BffError(503, 'UPSTREAM_FAILURE', 'Connection to upstream service failed', { cause: error });
      }

      if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
        await delayFn(backoffMs(attempt));
        continue;
      }
      break;
    }

    if (res.status === 204 || res.status === 205) {
      return undefined as T;
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch (error) {
      logger.error('app::HTTP::ParseError', { method, url, requestId, status: res.status, error });
      throw new BffError(
        res.ok ? 500 : res.status,
        res.ok ? 'INTERNAL_FATAL' : 'UPSTREAM_FAILURE',
        res.ok ? 'Failed to parse upstream response' : 'Upstream request failed',
        { cause: error },
      );
    }

    if (!res.ok) {
      const body = data as Record<string, unknown>;
      const message =
        (typeof body.error === 'string' && body.error) ||
        (typeof body.message === 'string' && body.message) ||
        'Upstream request failed';
      throw new BffError(res.status, 'UPSTREAM_FAILURE', message);
    }

    return data as T;
  }

  return {
    request,
    get: (path, options) => request(path, { ...options, method: 'GET' }),
    post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
    delete: (path, options) => request(path, { ...options, method: 'DELETE' }),
  };
}
