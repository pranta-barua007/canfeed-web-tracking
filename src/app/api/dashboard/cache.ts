import 'server-only';

import type { CacheInvalidationMode, CachePort } from '@/lib/cache/port';
import { globalTag } from '@/lib/cache/tags';

const DASHBOARD_TTL_SEC = 120;

export const dashboardCacheTags = {
  global: () => globalTag('dashboard'),
} as const;

export const dashboardCache = {
  tags: dashboardCacheTags,

  readGroupedWorkspaces<T>(
    cache: CachePort,
    loader: () => Promise<T>,
  ): Promise<T> {
    return cache.read(
      {
        keyParts: ['dashboard', 'grouped-workspaces'],
        tags: [dashboardCacheTags.global()],
        ttlSeconds: DASHBOARD_TTL_SEC,
      },
      loader,
    );
  },

  async invalidate(
    cache: CachePort,
    mode: CacheInvalidationMode = 'immediate',
  ): Promise<void> {
    await cache.invalidateTags([dashboardCacheTags.global()], mode);
  },
} as const;
