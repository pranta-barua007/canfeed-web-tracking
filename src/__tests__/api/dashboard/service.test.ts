import { describe, it, expect, vi, beforeEach } from 'bun:test';

import { dashboardCacheTags } from '@/app/api/dashboard/cache';
import { type DashboardDal, DashboardDbDal } from '@/app/api/dashboard/dal';
import { DashboardService } from '@/app/api/dashboard/service';
import { BffError } from '@/lib/api/errors';
import { type CachePort, noopCachePort } from '@/lib/cache/port';

import { createDbQueryMock } from '../../mocks/dbMock';

describe('DashboardDbDal', () => {
  it('returns normalized records from DB client and maps failures to BffError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { mockSelect, mockOrderBy, setupDbMock } = createDbQueryMock();
    setupDbMock();

    const now = new Date('2026-01-10T10:00:00.000Z');
    mockOrderBy.mockResolvedValue([{ url: 'https://example.com/a', lastActive: now, count: '4' }]);

    const stubDb = { select: vi.fn().mockReturnValue(mockSelect()) };
    const dal = new DashboardDbDal(stubDb as never);

    const rows = await dal.findUrlCommentStats();
    expect(rows).toEqual([{ url: 'https://example.com/a', lastActive: now, count: 4 }]);

    mockOrderBy.mockRejectedValueOnce(new Error('DB down'));
    await expect(dal.findUrlCommentStats()).rejects.toMatchObject({
      status: 503,
      code: 'UPSTREAM_FAILURE',
    });
  });
});

describe('DashboardService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('groups URLs by domain, formats ISO UTC timestamps, and sorts newest first', async () => {
    const newer = new Date('2026-02-01T12:00:00.000Z');
    const older = new Date('2026-01-31T12:00:00.000Z');

    const mockDal: DashboardDal = {
      findUrlCommentStats: vi.fn().mockResolvedValue([
        { url: 'https://example.com/page1', lastActive: newer, count: 5 },
        { url: 'https://example.com/page2?tab=1', lastActive: older, count: 3 },
        { url: 'https://other.com/', lastActive: older, count: 10 },
      ]),
    };

    const readSpy = vi.fn();
    const spyCache: CachePort = {
      read(opts, loader) {
        readSpy(opts);
        return loader();
      },
      invalidateTags: vi.fn(),
    };

    const service = new DashboardService(mockDal, spyCache);
    const result = await service.getGroupedWorkspacesCached();

    expect(readSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tags: [dashboardCacheTags.global()],
      }),
    );

    expect(result).toHaveLength(2);
    expect(result[0].domain).toBe('example.com');
    expect(result[0].totalComments).toBe(8);
    expect(result[0].lastActiveIso).toBe(newer.toISOString());
    expect(result[0].pages).toHaveLength(2);
    expect(result[0].pages[1].path).toBe('/page2?tab=1');
    expect(result[1].domain).toBe('other.com');
    expect(result[1].totalComments).toBe(10);
  });

  it('skips invalid URLs and non-http protocols', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockDal: DashboardDal = {
      findUrlCommentStats: vi.fn().mockResolvedValue([
        { url: 'invalid-url', lastActive: new Date(), count: 1 },
        { url: 'javascript:alert(1)', lastActive: new Date(), count: 2 },
      ]),
    };

    const service = new DashboardService(mockDal, noopCachePort);
    const result = await service.getGroupedWorkspacesCached();

    expect(result).toEqual([]);
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('propagates DAL BffError instead of swallowing failures', async () => {
    const mockDal: DashboardDal = {
      findUrlCommentStats: vi.fn().mockRejectedValue(new BffError(503, 'UPSTREAM_FAILURE', 'DB error')),
    };

    const service = new DashboardService(mockDal, noopCachePort);
    await expect(service.getGroupedWorkspacesCached()).rejects.toMatchObject({
      status: 503,
      code: 'UPSTREAM_FAILURE',
    });
  });
});
