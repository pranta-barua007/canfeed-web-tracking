# Shared BFF infrastructure

Consult this file once when setting up or updating shared `src/lib/*` modules (`api/types.ts`, `api/errors.ts`, `api/boundary.ts`, `api/client-fetch.ts`, `http/client.ts`, and `db/query.ts`). Day-to-day feature work composes these helpers through the contracts in [layers.md](./layers.md).

---

## 1. Response and pagination contracts (`src/lib/api/types.ts`)

```typescript
export interface SafeErrorDetail {
  field?: string;
  message: string;
}

export interface ApiError {
  code: string;
  message: string;
  details?: SafeErrorDetail[];
}

export interface PaginationMeta {
  limit: number;
  offset?: number;
  nextCursor?: string | null;
  total?: number;
}

export interface PaginatedData<T> {
  items: T[];
  pagination: PaginationMeta;
}

export type ApiResponse<T> =
  | { success: true; data: T }
  | { success: false; error: ApiError };
```

---

## 2. Typed error contract (`src/lib/api/errors.ts`)

Preserve the underlying fetch, parse, or database exception on `cause` for server diagnostics while `toClientSafePayload()` strips `cause` and scrubs all 5xx details before any response leaves the server:

```typescript
import type { ApiError, SafeErrorDetail } from './types';

export type ErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_FAILURE'
  | 'INTERNAL_FATAL';

export const GENERIC_INTERNAL_ERROR = 'An unexpected server error occurred';

export interface BffErrorOptions {
  details?: SafeErrorDetail[];
  cause?: unknown;
}

export class BffError extends Error {
  public readonly details?: SafeErrorDetail[];

  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    options?: BffErrorOptions,
  ) {
    super(message, { cause: options?.cause });
    this.name = 'BffError';
    this.details = options?.details;
  }

  toClientSafePayload(): ApiError {
    if (this.status >= 500) {
      return {
        code: 'INTERNAL_FATAL',
        message: GENERIC_INTERNAL_ERROR,
      };
    }
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    };
  }
}
```

---

## 3. Shared entry boundary helpers (`src/lib/api/boundary.ts`)

Centralize session guards, DTO parsing, request correlation IDs, and terminal 5xx scrubbing so Server Functions and optional HTTP routes share one code path:

```typescript
import { logger } from '@/lib/logger';
import { BffError, GENERIC_INTERNAL_ERROR } from './errors';
import type { ApiResponse } from './types';

export interface SessionUser {
  id: string;
  role?: string;
}

export async function requireSession(
  getSession: () => Promise<{ user?: SessionUser | null } | null>,
): Promise<SessionUser> {
  const session = await getSession();
  if (!session?.user?.id) {
    throw new BffError(401, 'UNAUTHORIZED', 'Unauthorized');
  }
  return session.user;
}

export function parseDto<T>(
  schema: {
    safeParse(input: unknown):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  input: unknown,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.map(String).join('.') || undefined,
      message: issue.message,
    }));
    throw new BffError(400, 'VALIDATION_ERROR', 'Invalid request input', { details });
  }
  return parsed.data;
}

export function parseUpstreamDto<T>(
  schema: {
    safeParse(input: unknown):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  input: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    logger.error(`app::DTO::${label}::ContractViolation`, {
      issues: parsed.error.issues,
    });
    throw new BffError(500, 'INTERNAL_FATAL', 'Upstream payload violated DTO contract');
  }
  return parsed.data;
}

export function toActionError(
  error: unknown,
  logKey: string,
  meta?: { requestId?: string },
): ApiResponse<never> {
  logger.error(logKey, { requestId: meta?.requestId, error });
  if (error instanceof BffError) {
    return { success: false, error: error.toClientSafePayload() };
  }
  return {
    success: false,
    error: { code: 'INTERNAL_FATAL', message: GENERIC_INTERNAL_ERROR },
  };
}

export async function withActionBoundary<T>(
  logKey: string,
  fn: (ctx: { requestId: string }) => Promise<ApiResponse<T>>,
  options?: { requestId?: string },
): Promise<ApiResponse<T>> {
  const requestId = options?.requestId ?? crypto.randomUUID();
  try {
    return await fn({ requestId });
  } catch (error) {
    return toActionError(error, logKey, { requestId });
  }
}
```

---

## 4. Shared browser BFF fetch helper (`src/lib/api/client-fetch.ts`)

Compose `bffFetch` inside Flow 3 `actions/client-actions.ts` instead of repeating `fetch()`, query building, defensive `res.json().catch(() => null)`, `AbortError` handling, and `!res.ok` error normalization in every feature. Keep `bffFetch` strictly for browser-to-BFF calls (never throws; returns `ApiResponse<T>`) and keep `HttpClient` in Section 5 strictly for server DAL-to-upstream calls (throws `BffError`):

```typescript
import type { ApiResponse } from '@/lib/api/types';

export interface BrowserFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | Date | null | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fallbackMessage?: string;
}

export async function bffFetch<T>(
  path: string,
  options: BrowserFetchOptions = {},
): Promise<ApiResponse<T>> {
  const searchParams = new URLSearchParams();
  if (options.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value === undefined || value === null || value === '') continue;
      searchParams.set(key, value instanceof Date ? value.toISOString() : String(value));
    }
  }

  const queryString = searchParams.toString();
  const url = queryString ? `${path}?${queryString}` : path;
  const headers: Record<string, string> = { ...options.headers };

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers['content-type'] = headers['content-type'] ?? 'application/json';
    serializedBody = JSON.stringify(options.body);
  }

  try {
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: serializedBody,
      signal: options.signal,
    });

    const payload = (await res.json().catch(() => null)) as ApiResponse<T> | null;
    if (!res.ok) {
      if (payload && payload.success === false) return payload;
      return {
        success: false,
        error: {
          code: 'UPSTREAM_FAILURE',
          message: options.fallbackMessage ?? `Request failed (${res.status})`,
        },
      };
    }

    if (!payload) {
      return {
        success: false,
        error: { code: 'INTERNAL_FATAL', message: 'Invalid response payload' },
      };
    }

    return payload;
  } catch (error) {
    const errorName =
      typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
    if (errorName === 'AbortError') {
      return {
        success: false,
        error: { code: 'ABORTED', message: 'Request cancelled' },
      };
    }
    return {
      success: false,
      error: { code: 'UPSTREAM_FAILURE', message: 'Network request failed' },
    };
  }
}
```

---

## 5. Shared server HTTP transport client (`src/lib/http/client.ts`)

Compose one `HttpClient` across HTTP DALs instead of repeating `AbortSignal.timeout`, JSON parsing, `x-request-id` propagation, or status translation, and avoid `BaseHttpDal` inheritance trees.

Retry and idempotency rules:
- Never auto-retry `POST`, `PUT`, `PATCH`, or `DELETE` unless the caller supplies an explicit `idempotencyKey`.
- Allow bounded retries (`maxRetries`, default `0`, cap `2`) only on idempotent `GET` requests or keyed writes when a transient network error or `502`/`503`/`504` response occurs.

```typescript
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

export function createHttpClient(config: {
  baseUrl: string;
  defaultTimeoutMs?: number;
  getRequestId?: () => string | undefined;
  fetchImpl?: typeof fetch;
}): HttpClient {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const defaultTimeoutMs = config.defaultTimeoutMs ?? 10_000;
  const fetchFn = config.fetchImpl ?? fetch;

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
          await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
          continue;
        }
        logger.error('app::HTTP::TransportError', { method, url, requestId, isTimeout });
        throw isTimeout
          ? new BffError(504, 'UPSTREAM_TIMEOUT', 'Upstream service timed out', { cause: error })
          : new BffError(503, 'UPSTREAM_FAILURE', 'Connection to upstream service failed', { cause: error });
      }

      if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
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
```

---

## 6. Shared database query and transaction helpers (`src/lib/db/query.ts`)

Map relational database driver error codes into `BffError` once while preserving `cause`, and isolate database transactions behind a generic `TransactionRunner` port so ORM transaction objects never leak into `service.ts`:

```typescript
import { BffError } from '@/lib/api/errors';
import { logger } from '@/lib/logger';

export async function runDbQuery<T>(label: string, query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
    logger.error(`app::DAL::${label}::DbError`, { code });

    if (code === '23505') throw new BffError(409, 'CONFLICT', 'Record already exists', { cause: error });
    if (code === '23503') throw new BffError(400, 'VALIDATION_ERROR', 'Referenced record does not exist', { cause: error });
    if (code === '22P02') throw new BffError(400, 'VALIDATION_ERROR', 'Invalid identifier format', { cause: error });
    throw new BffError(503, 'UPSTREAM_FAILURE', 'Database operation failed', { cause: error });
  }
}

export interface TransactionRunner<TDal> {
  run<T>(work: (txDal: TDal) => Promise<T>): Promise<T>;
}
```
