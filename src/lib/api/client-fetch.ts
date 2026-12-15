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
      if (payload && payload.success === false) {
        return payload;
      }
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
        error: {
          code: 'INTERNAL_FATAL',
          message: 'Invalid response payload',
        },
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
