import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

import { BffError, GENERIC_INTERNAL_ERROR } from '@/lib/api/errors';

const { mockListComments } = vi.hoisted(() => ({
  mockListComments: vi.fn(),
}));

vi.mock('next/server', async () => {
  const actual = await vi.importActual<typeof import('next/server')>('next/server');
  return {
    ...actual,
    connection: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('@/app/api/comments/service', () => ({
  commentsService: {
    listCommentsCached: mockListComments,
  },
}));

import { GET } from '@/app/api/comments/route';

describe('GET /api/comments route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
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
    mockListComments.mockResolvedValue(items);

    const req = new NextRequest(
      'http://localhost:3000/api/comments?url=https%3A%2F%2Fexample.com&limit=10&offset=0&device=mobile,desktop',
      { headers: { 'x-request-id': 'req-abc' } },
    );

    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-request-id')).toBe('req-abc');
    expect(mockListComments).toHaveBeenCalledWith(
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
    const req = new NextRequest('http://localhost:3000/api/comments?url=javascript:alert(1)');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(mockListComments).not.toHaveBeenCalled();
  });

  it('scrubs 5xx service errors into INTERNAL_FATAL', async () => {
    mockListComments.mockRejectedValue(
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
