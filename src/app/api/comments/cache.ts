import 'server-only';

import type { CacheInvalidationMode, CachePort } from '@/lib/cache/port';
import { type CacheTag, globalTag, recordTag, scopeTag } from '@/lib/cache/tags';

import type { FindCommentsQuery } from './types';

const COMMENTS_LIST_TTL_SEC = 60;

export const commentCacheTags = {
  global: () => globalTag('comments'),
  byUrl: (url: string) => scopeTag('comments', 'url', url),
  byId: (id: string) => recordTag('comments', id),
} as const;

export const commentCache = {
  tags: commentCacheTags,

  readList<T>(
    cache: CachePort,
    query: FindCommentsQuery,
    loader: () => Promise<T>,
  ): Promise<T> {
    const deviceKey = [...query.devices].sort().join(',');
    const sinceKey = query.since ? query.since.toISOString() : '';

    return cache.read(
      {
        keyParts: [
          'comments',
          'list',
          query.url,
          query.search ?? '',
          query.resolved ?? 'all',
          deviceKey,
          sinceKey,
          query.limit,
          query.offset,
        ],
        tags: [commentCacheTags.byUrl(query.url)],
        ttlSeconds: COMMENTS_LIST_TTL_SEC,
      },
      loader,
    );
  },

  async invalidate(
    cache: CachePort,
    target: { url?: string; id?: string; includeGlobal?: boolean },
    mode: CacheInvalidationMode = 'immediate',
  ): Promise<void> {
    const tags: CacheTag[] = [];

    if (target.includeGlobal) tags.push(commentCacheTags.global());
    if (target.url) tags.push(commentCacheTags.byUrl(target.url));
    if (target.id) tags.push(commentCacheTags.byId(target.id));

    if (tags.length > 0) {
      await cache.invalidateTags(tags, mode);
    }
  },
} as const;
