import { describe, it, expect, vi, mock, beforeEach, afterEach } from 'bun:test';
import * as nextServer from 'next/server';

import { commentsService } from '@/app/api/comments/service';
import { BffError, GENERIC_INTERNAL_ERROR } from '@/lib/api/errors';

mock.module('next/server', () => ({
  ...nextServer,
  connection: vi.fn().mockResolvedValue(undefined),
}));

const { GET } = await import('@/app/api/comments/route');
const { NextRequest } = nextServer;

describe('GET /api/comments route', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 200 ApiResponse with Cache-Control and x-request-id on valid query', async () => {
    const items = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        content: 'Looks sharp',
        url: 'https://example.com',
        x: 0.5,
        y: 0.5,
        resolved: false,
        createdAt: '2026-02-01T10:00:00.000Z',
      },
    ];
    const listSpy = vi.spyOn(commentsService, 'listCommentsCached').mockResolvedValue(items);

    const req = new NextRequest(
      'http://localhost:3000/api/comments?url=https%3A%2F%2Fexample.com&limit=10&offset=0&device=mobile,desktop',
      { headers: { 'x-request-id': 'req-abc' } },
    );

    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-request-id')).toBe('req-abc');
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://example.com',
        limit: 10,
        offset: 0,
        devices: ['mobile', 'desktop'],
      }),
    );
    expect(body).toEqual({ success: true, data: items });
  });

  it('returns 400 VALIDATION_ERROR on missing or non-http URL', async () => {
    const listSpy = vi.spyOn(commentsService, 'listCommentsCached');
    const req = new NextRequest('http://localhost:3000/api/comments?url=javascript:alert(1)');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('scrubs 5xx service errors into INTERNAL_FATAL', async () => {
    vi.spyOn(commentsService, 'listCommentsCached').mockRejectedValue(
      new BffError(503, 'UPSTREAM_FAILURE', 'raw internal error', {
        cause: new Error('secret db string'),
      }),
    );

    const req = new NextRequest('http://localhost:3000/api/comments?url=https%3A%2F%2Fexample.com');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toEqual({
      success: false,
      error: { code: 'INTERNAL_FATAL', message: GENERIC_INTERNAL_ERROR },
    });
  });
});
