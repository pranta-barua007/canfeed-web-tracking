import { describe, it, expect, vi, beforeEach } from 'bun:test';

import { commentCacheTags } from '@/app/api/comments/cache';
import { type CommentsDal, CommentsDbDal } from '@/app/api/comments/dal';
import { toCommentOutput } from '@/app/api/comments/dto';
import { CommentsService } from '@/app/api/comments/service';
import type { CommentWithAuthorRecord } from '@/app/api/comments/types';
import { dashboardCacheTags } from '@/app/api/dashboard/cache';
import { BffError } from '@/lib/api/errors';
import { type CachePort, noopCachePort } from '@/lib/cache/port';

import { createDbQueryMock } from '../../mocks/dbMock';

const SAMPLE_RECORD: CommentWithAuthorRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  content: 'Check button alignment',
  url: 'https://example.com/pricing',
  x: 0.4,
  y: 0.6,
  selector: '#cta',
  selectorFallback: { relativeX: 0.5, relativeY: 0.5 },
  resolved: false,
  createdAt: new Date('2026-02-01T10:00:00.000Z'),
  updatedAt: new Date('2026-02-01T10:00:00.000Z'),
  authorId: 'user-1',
  parentId: null,
  deviceContext: { width: 1440, height: 900 },
  author: {
    id: 'user-1',
    name: 'Alice',
    image: 'https://example.com/avatar.png',
  },
};

describe('toCommentOutput DTO mapper', () => {
  it('maps raw comment record to ISO 8601 UTC CommentOutput', () => {
    expect(toCommentOutput(SAMPLE_RECORD)).toEqual({
      id: SAMPLE_RECORD.id,
      content: SAMPLE_RECORD.content,
      url: SAMPLE_RECORD.url,
      x: 0.4,
      y: 0.6,
      selector: '#cta',
      selectorFallback: { relativeX: 0.5, relativeY: 0.5 },
      deviceContext: { width: 1440, height: 900 },
      resolved: false,
      authorId: 'user-1',
      parentId: null,
      createdAt: '2026-02-01T10:00:00.000Z',
      updatedAt: '2026-02-01T10:00:00.000Z',
      author: {
        name: 'Alice',
        avatar: 'https://example.com/avatar.png',
      },
    });
  });
});

describe('CommentsDbDal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('queries comments and maps DB failures into BffError', async () => {
    const { mockSelect, mockOffset, setupDbMock } = createDbQueryMock();
    setupDbMock();
    mockOffset.mockResolvedValue([SAMPLE_RECORD]);

    const stubDb = {
      select: vi.fn().mockReturnValue(mockSelect()),
      insert: vi.fn(),
      update: vi.fn(),
      transaction: vi.fn(),
    };
    const dal = new CommentsDbDal(stubDb as never);

    const rows = await dal.findMany({
      url: 'https://example.com/pricing',
      limit: 20,
      offset: 0,
      devices: ['desktop'],
      search: '100%_match',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(SAMPLE_RECORD.id);

    mockOffset.mockRejectedValueOnce(new Error('timeout'));
    await expect(
      dal.findMany({ url: 'https://example.com/pricing', limit: 20, offset: 0, devices: [] }),
    ).rejects.toMatchObject({ status: 503, code: 'UPSTREAM_FAILURE' });
  });

  it('returns null from updateResolution when no row matches', async () => {
    const returning = vi.fn().mockResolvedValue([]);
    const where = vi.fn().mockReturnValue({ returning });
    const set = vi.fn().mockReturnValue({ where });
    const update = vi.fn().mockReturnValue({ set });

    const dal = new CommentsDbDal({
      select: vi.fn(),
      insert: vi.fn(),
      update,
      transaction: vi.fn(),
    } as never);

    const updated = await dal.updateResolution(SAMPLE_RECORD.id, true);
    expect(updated).toBeNull();
  });
});

describe('CommentsService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('reads list through cache with byUrl tag and maps ISO timestamps and author view', async () => {
    const mockDal: CommentsDal = {
      findMany: vi.fn().mockResolvedValue([SAMPLE_RECORD]),
      create: vi.fn(),
      updateResolution: vi.fn(),
    };

    const readSpy = vi.fn();
    const spyCache: CachePort = {
      read(opts, loader) {
        readSpy(opts);
        return loader();
      },
      invalidateTags: vi.fn(),
    };

    const service = new CommentsService(mockDal, spyCache);
    const list = await service.listCommentsCached({
      url: SAMPLE_RECORD.url,
      limit: 20,
      offset: 0,
      devices: [],
    });

    expect(readSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tags: [commentCacheTags.byUrl(SAMPLE_RECORD.url)],
      }),
    );

    expect(list).toEqual([
      expect.objectContaining({
        id: SAMPLE_RECORD.id,
        createdAt: '2026-02-01T10:00:00.000Z',
        resolved: false,
        author: {
          name: 'Alice',
          avatar: 'https://example.com/avatar.png',
        },
      }),
    ]);
  });

  it('invalidates comments and dashboard tags after create succeeds', async () => {
    const mockDal: CommentsDal = {
      findMany: vi.fn(),
      create: vi.fn().mockResolvedValue(SAMPLE_RECORD),
      updateResolution: vi.fn(),
    };

    const invalidateSpy = vi.fn<CachePort['invalidateTags']>().mockResolvedValue(undefined);
    const spyCache: CachePort = {
      read: (_opts, loader) => loader(),
      invalidateTags: invalidateSpy,
    };

    const service = new CommentsService(mockDal, spyCache);
    const created = await service.createCommentCached({
      content: SAMPLE_RECORD.content,
      url: SAMPLE_RECORD.url,
      x: 0.4,
      y: 0.6,
      authorId: 'user-1',
    });

    expect(created.id).toBe(SAMPLE_RECORD.id);
    expect(invalidateSpy).toHaveBeenCalledWith(
      [commentCacheTags.byUrl(SAMPLE_RECORD.url), commentCacheTags.byId(SAMPLE_RECORD.id)],
      'immediate',
    );
    expect(invalidateSpy).toHaveBeenCalledWith([dashboardCacheTags.global()], 'immediate');
  });

  it('skips cache invalidation when create fails', async () => {
    const mockDal: CommentsDal = {
      findMany: vi.fn(),
      create: vi.fn().mockRejectedValue(new BffError(503, 'UPSTREAM_FAILURE', 'DB down')),
      updateResolution: vi.fn(),
    };

    const invalidateSpy = vi.fn<CachePort['invalidateTags']>();
    const spyCache: CachePort = {
      read: (_opts, loader) => loader(),
      invalidateTags: invalidateSpy,
    };

    const service = new CommentsService(mockDal, spyCache);
    await expect(
      service.createCommentCached({
        content: 'hello',
        url: SAMPLE_RECORD.url,
        x: 0.2,
        y: 0.2,
        authorId: 'anon',
      }),
    ).rejects.toBeInstanceOf(BffError);

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('throws 404 NOT_FOUND and skips invalidation when toggling a missing comment', async () => {
    const mockDal: CommentsDal = {
      findMany: vi.fn(),
      create: vi.fn(),
      updateResolution: vi.fn().mockResolvedValue(null),
    };

    const invalidateSpy = vi.fn<CachePort['invalidateTags']>();
    const spyCache: CachePort = {
      read: (_opts, loader) => loader(),
      invalidateTags: invalidateSpy,
    };

    const service = new CommentsService(mockDal, spyCache);
    await expect(service.updateCommentResolutionCached(SAMPLE_RECORD.id, true)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('invalidates comments and dashboard tags when toggling resolution succeeds', async () => {
    const mockDal: CommentsDal = {
      findMany: vi.fn(),
      create: vi.fn(),
      updateResolution: vi.fn().mockResolvedValue({ ...SAMPLE_RECORD, resolved: true }),
    };

    const invalidateSpy = vi.fn<CachePort['invalidateTags']>().mockResolvedValue(undefined);
    const spyCache: CachePort = {
      read: (_opts, loader) => loader(),
      invalidateTags: invalidateSpy,
    };

    const service = new CommentsService(mockDal, spyCache);
    const updated = await service.updateCommentResolutionCached(SAMPLE_RECORD.id, true);

    expect(updated).toEqual({ id: SAMPLE_RECORD.id, resolved: true });
    expect(invalidateSpy).toHaveBeenCalledWith(
      [commentCacheTags.byUrl(SAMPLE_RECORD.url), commentCacheTags.byId(SAMPLE_RECORD.id)],
      'immediate',
    );
    expect(invalidateSpy).toHaveBeenCalledWith([dashboardCacheTags.global()], 'immediate');

    const noopService = new CommentsService(mockDal, noopCachePort);
    await expect(noopService.updateCommentResolutionCached(SAMPLE_RECORD.id, true)).resolves.toEqual({
      id: SAMPLE_RECORD.id,
      resolved: true,
    });
  });
});
