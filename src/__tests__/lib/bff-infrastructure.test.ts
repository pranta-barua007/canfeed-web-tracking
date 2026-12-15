import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';

const { mockRevalidateTag, mockRevalidatePath, mockUnstableCache } = vi.hoisted(() => ({
  mockRevalidateTag: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockUnstableCache: vi.fn((fn: () => Promise<unknown>) => fn),
}));

vi.mock('next/cache', () => ({
  revalidateTag: mockRevalidateTag,
  revalidatePath: mockRevalidatePath,
  unstable_cache: mockUnstableCache,
}));

import { parseDto, parseUpstreamDto, requireSession, withActionBoundary } from '@/lib/api/boundary';
import { bffFetch } from '@/lib/api/client-fetch';
import { BffError, GENERIC_INTERNAL_ERROR } from '@/lib/api/errors';
import { createNextjsCachePort } from '@/lib/cache/nextjs-adapter';
import { globalTag, recordTag, scopeTag } from '@/lib/cache/tags';
import { runDbQuery } from '@/lib/db/query';
import { createHttpClient } from '@/lib/http/client';

describe('BffError', () => {
  it('preserves cause while scrubbing 5xx payloads', () => {
    const rootCause = new Error('password authentication failed');
    const err = new BffError(503, 'UPSTREAM_FAILURE', 'DB crashed internally', { cause: rootCause });

    expect(err.cause).toBe(rootCause);
    expect(err.toClientSafePayload()).toEqual({
      code: 'INTERNAL_FATAL',
      message: GENERIC_INTERNAL_ERROR,
    });
  });

  it('exposes safe 4xx error details without cause', () => {
    const err = new BffError(400, 'VALIDATION_ERROR', 'Invalid request input', {
      details: [{ field: 'url', message: 'URL is required' }],
      cause: new Error('secret'),
    });

    expect(err.toClientSafePayload()).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      details: [{ field: 'url', message: 'URL is required' }],
    });
  });
});

describe('boundary helpers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('requireSession rejects missing sessions with 401 BffError', async () => {
    await expect(requireSession(async () => null)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });

    const user = await requireSession(async () => ({ user: { id: 'user-1', role: 'admin' } }));
    expect(user).toEqual({ id: 'user-1', role: 'admin' });
  });

  it('parseDto maps schema issues into 400 VALIDATION_ERROR', () => {
    const schema = z.object({ limit: z.number().min(1) });
    expect(parseDto(schema, { limit: 10 })).toEqual({ limit: 10 });

    try {
      parseDto(schema, { limit: 0 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BffError);
      const bff = error as BffError;
      expect(bff.status).toBe(400);
      expect(bff.code).toBe('VALIDATION_ERROR');
      expect(bff.details?.[0]?.field).toBe('limit');
    }
  });

  it('parseUpstreamDto throws scrubbed 500 INTERNAL_FATAL on upstream contract violation', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const schema = z.object({ id: z.string() });
    expect(parseUpstreamDto(schema, { id: 'ok' }, 'Test::Output')).toEqual({ id: 'ok' });

    try {
      parseUpstreamDto(schema, { id: 123 }, 'Test::Output');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BffError);
      const bff = error as BffError;
      expect(bff.status).toBe(500);
      expect(bff.code).toBe('INTERNAL_FATAL');
      expect(bff.toClientSafePayload()).toEqual({
        code: 'INTERNAL_FATAL',
        message: GENERIC_INTERNAL_ERROR,
      });
    }
  });

  it('withActionBoundary scrubs 5xx errors and preserves 4xx BffError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const scrubbed = await withActionBoundary('app::Test::Error', async () => {
      throw new Error('raw sql leak');
    });
    expect(scrubbed).toEqual({
      success: false,
      error: { code: 'INTERNAL_FATAL', message: GENERIC_INTERNAL_ERROR },
    });

    const notFound = await withActionBoundary('app::Test::NotFound', async () => {
      throw new BffError(404, 'NOT_FOUND', 'Missing item');
    });
    expect(notFound).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Missing item', details: undefined },
    });
  });
});

describe('createHttpClient', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('maps timeout errors to 504 UPSTREAM_TIMEOUT with cause', async () => {
    const timeoutErr = new DOMException('Timed out', 'TimeoutError');
    const client = createHttpClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: vi.fn().mockRejectedValue(timeoutErr),
      delayImpl: async () => {},
    });

    await expect(client.get('/items')).rejects.toMatchObject({
      status: 504,
      code: 'UPSTREAM_TIMEOUT',
      cause: timeoutErr,
    });
  });

  it('retries transient 503 on GET when configured and forwards x-request-id', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const client = createHttpClient({
      baseUrl: 'https://api.example.com',
      getRequestId: () => 'req-123',
      fetchImpl,
      delayImpl: async () => {},
    });

    const data = await client.get<{ ok: boolean }>('/items', { maxRetries: 1 });
    expect(data).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const firstInit = fetchImpl.mock.calls[0][1];
    expect((firstInit?.headers as Record<string, string>)['x-request-id']).toBe('req-123');
  });

  it('never retries POST without an idempotencyKey', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 }));

    const client = createHttpClient({
      baseUrl: 'https://api.example.com',
      fetchImpl,
      delayImpl: async () => {},
    });

    await expect(client.post('/items', { a: 1 }, { maxRetries: 2 })).rejects.toMatchObject({
      status: 503,
      code: 'UPSTREAM_FAILURE',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns undefined on 204 and maps malformed JSON on 200 to 500 INTERNAL_FATAL', async () => {
    const noContentClient = createHttpClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
    });
    await expect(noContentClient.delete('/items/1')).resolves.toBeUndefined();

    const badJsonClient = createHttpClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: vi.fn().mockResolvedValue(new Response('not-json', { status: 200 })),
    });
    await expect(badJsonClient.get('/items')).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_FATAL',
    });
  });
});

describe('runDbQuery', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('maps Postgres error codes to BffError and preserves cause', async () => {
    const uniqueErr = Object.assign(new Error('duplicate key'), { code: '23505' });
    await expect(runDbQuery('Test::Unique', async () => { throw uniqueErr; })).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      cause: uniqueErr,
    });

    const invalidUuidErr = Object.assign(new Error('invalid uuid'), { cause: { code: '22P02' } });
    await expect(runDbQuery('Test::Uuid', async () => { throw invalidUuidErr; })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      cause: invalidUuidErr,
    });

    const genericErr = new Error('connection refused');
    await expect(runDbQuery('Test::Conn', async () => { throw genericErr; })).rejects.toMatchObject({
      status: 503,
      code: 'UPSTREAM_FAILURE',
      cause: genericErr,
    });
  });
});

describe('cache tags registry', () => {
  it('builds deterministic tags and hashes URL scopes under 256 characters', () => {
    expect(globalTag('dashboard')).toBe('global:dashboard');
    expect(recordTag('comments', 'abc-123')).toBe('id:abc-123:comments');

    const longUrl = `https://example.com/${'a'.repeat(300)}?q=1:2`;
    const tag1 = scopeTag('comments', 'url', longUrl);
    const tag2 = scopeTag('comments', 'url', longUrl);

    expect(tag1).toBe(tag2);
    expect(tag1.startsWith('url:')).toBe(true);
    expect(tag1.endsWith(':comments')).toBe(true);
    expect(tag1.length).toBeLessThan(64);
  });
});

describe('createNextjsCachePort', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses revalidateTag with expire 0 for immediate mode and max for stale-while-revalidate', async () => {
    const port = createNextjsCachePort();
    const tag = globalTag('dashboard');

    await port.invalidateTags([tag], 'immediate');
    expect(mockRevalidateTag).toHaveBeenCalledWith(tag, { expire: 0 });

    await port.invalidateTags([tag], 'stale-while-revalidate');
    expect(mockRevalidateTag).toHaveBeenCalledWith(tag, 'max');
  });
});

describe('bffFetch browser client', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes query params including Date and forwards AbortSignal', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [1, 2] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const controller = new AbortController();
    const since = new Date('2026-02-01T10:00:00.000Z');
    const result = await bffFetch<number[]>('/api/test', {
      query: { a: 'x', empty: '', skipped: undefined, since },
      signal: controller.signal,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/test?a=x&since=2026-02-01T10%3A00%3A00.000Z',
      { method: 'GET', headers: undefined, body: undefined, signal: controller.signal },
    );
    expect(result).toEqual({ success: true, data: [1, 2] });
  });

  it('handles non-JSON 502 error pages safely without throwing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>Bad Gateway</html>', { status: 502 }),
    );

    const result = await bffFetch('/api/test', { fallbackMessage: 'Load failed' });
    expect(result).toEqual({
      success: false,
      error: { code: 'UPSTREAM_FAILURE', message: 'Load failed' },
    });
  });

  it('returns ABORTED on AbortError and UPSTREAM_FAILURE on network error', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
    expect(await bffFetch('/api/test')).toEqual({
      success: false,
      error: { code: 'ABORTED', message: 'Request cancelled' },
    });

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    expect(await bffFetch('/api/test')).toEqual({
      success: false,
      error: { code: 'UPSTREAM_FAILURE', message: 'Network request failed' },
    });
  });
});
