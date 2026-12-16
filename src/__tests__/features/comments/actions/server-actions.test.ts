import { describe, it, expect, vi, mock, beforeEach, afterEach } from 'bun:test';

import { commentsService } from '@/app/api/comments/service';
import type { CommentOutput } from '@/app/api/comments/types';
import { BffError, GENERIC_INTERNAL_ERROR } from '@/lib/api/errors';
import { auth } from '@/lib/auth';

mock.module('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

const { createCommentAction, toggleResolveCommentAction } = await import(
  '@/features/comments/actions/server-actions'
);

const VALID_ID = '11111111-1111-4111-8111-111111111111';

describe('Comments Server Actions', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('createCommentAction', () => {
    it('validates input, derives authorId from server session, and returns ApiResponse', async () => {
      const mockComment: CommentOutput = {
        id: VALID_ID,
        content: 'Fix padding',
        url: 'https://example.com',
        x: 0.25,
        y: 0.5,
        resolved: false,
        authorId: 'user-42',
        createdAt: '2026-02-01T10:00:00.000Z',
        author: { name: 'Jane' },
      };

      vi.spyOn(auth.api, 'getSession').mockResolvedValue({ user: { id: 'user-42' } } as never);
      const createSpy = vi
        .spyOn(commentsService, 'createCommentCached')
        .mockResolvedValue(mockComment);

      const spoofedPayload = {
        content: 'Fix padding',
        url: 'https://example.com',
        x: 0.25,
        y: 0.5,
        authorId: 'attacker-spoofed-id',
      };

      const result = await createCommentAction(spoofedPayload);

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          content: 'Fix padding',
          url: 'https://example.com',
          authorId: 'user-42',
        }),
      );
      expect(result).toEqual({ success: true, data: mockComment });
    });

    it('falls back to anon server-side when session is absent', async () => {
      const mockComment: CommentOutput = {
        id: VALID_ID,
        content: 'Anon note',
        url: 'https://example.com',
        x: 0.1,
        y: 0.2,
        resolved: false,
        authorId: 'anon',
        createdAt: '2026-02-01T10:00:00.000Z',
      };

      vi.spyOn(auth.api, 'getSession').mockResolvedValue(null);
      const createSpy = vi
        .spyOn(commentsService, 'createCommentCached')
        .mockResolvedValue(mockComment);

      const result = await createCommentAction({
        content: 'Anon note',
        url: 'https://example.com',
        x: 0.1,
        y: 0.2,
      });

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({ authorId: 'anon' }),
      );
      expect(result).toEqual({ success: true, data: mockComment });
    });

    it('rejects invalid URLs and empty content with VALIDATION_ERROR without calling service', async () => {
      const createSpy = vi.spyOn(commentsService, 'createCommentCached');
      const result = await createCommentAction({
        content: '   ',
        url: 'javascript:alert(1)',
        x: 0.5,
        y: 0.5,
      });

      expect(createSpy).not.toHaveBeenCalled();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('scrubs unexpected 5xx failures into INTERNAL_FATAL', async () => {
      vi.spyOn(auth.api, 'getSession').mockResolvedValue(null);
      vi.spyOn(commentsService, 'createCommentCached').mockRejectedValue(
        new BffError(503, 'UPSTREAM_FAILURE', 'internal postgres error', {
          cause: new Error('secret db string'),
        }),
      );

      const result = await createCommentAction({
        content: 'Hello',
        url: 'https://example.com',
        x: 0.1,
        y: 0.1,
      });

      expect(result).toEqual({
        success: false,
        error: { code: 'INTERNAL_FATAL', message: GENERIC_INTERNAL_ERROR },
      });
    });
  });

  describe('toggleResolveCommentAction', () => {
    it('returns success payload on valid UUID', async () => {
      const updateSpy = vi
        .spyOn(commentsService, 'updateCommentResolutionCached')
        .mockResolvedValue({
          id: VALID_ID,
          resolved: true,
        });

      const result = await toggleResolveCommentAction(VALID_ID, true);

      expect(updateSpy).toHaveBeenCalledWith(VALID_ID, true);
      expect(result).toEqual({ success: true, data: { id: VALID_ID, resolved: true } });
    });

    it('rejects malformed comment IDs before reaching service', async () => {
      const updateSpy = vi.spyOn(commentsService, 'updateCommentResolutionCached');
      const result = await toggleResolveCommentAction('not-a-uuid', true);

      expect(updateSpy).not.toHaveBeenCalled();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('returns safe 404 payload when comment does not exist', async () => {
      vi.spyOn(commentsService, 'updateCommentResolutionCached').mockRejectedValue(
        new BffError(404, 'NOT_FOUND', 'Comment not found'),
      );

      const result = await toggleResolveCommentAction(VALID_ID, true);
      expect(result).toEqual({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Comment not found', details: undefined },
      });
    });
  });
});
