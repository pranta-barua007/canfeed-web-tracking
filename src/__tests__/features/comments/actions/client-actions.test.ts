import { describe, it, expect, vi, beforeEach } from 'bun:test';

import { fetchCommentsAction } from '@/features/comments/actions/client-actions';

describe('fetchCommentsAction client-action', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('sends GET with serialized query params and AbortSignal', async () => {
    const sampleComment = {
      id: '11111111-1111-4111-8111-111111111111',
      content: 'Hi',
      url: 'https://example.com',
      x: 0.5,
      y: 0.5,
      resolved: false,
      createdAt: '2026-02-01T10:00:00.000Z',
    };

    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [sampleComment] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const controller = new AbortController();
    const result = await fetchCommentsAction(
      { url: 'https://example.com', search: 'hi', limit: 20, offset: 0 },
      controller.signal,
    );

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/comments?url=https%3A%2F%2Fexample.com&search=hi&limit=20&offset=0',
      { method: 'GET', headers: undefined, body: undefined, signal: controller.signal },
    );
    expect(result).toEqual({ success: true, data: [sampleComment] });
  });

  it('returns structured ApiResponse error on non-OK HTTP status without throwing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid request input' },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );

    const result = await fetchCommentsAction({ url: 'bad' });
    expect(result).toEqual({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request input' },
    });
  });

  it('returns ABORTED on AbortError and UPSTREAM_FAILURE on network throw', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
    const aborted = await fetchCommentsAction({ url: 'https://example.com' });
    expect(aborted).toEqual({
      success: false,
      error: { code: 'ABORTED', message: 'Request cancelled' },
    });

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    const failed = await fetchCommentsAction({ url: 'https://example.com' });
    expect(failed).toEqual({
      success: false,
      error: { code: 'UPSTREAM_FAILURE', message: 'Network request failed' },
    });
  });
});
