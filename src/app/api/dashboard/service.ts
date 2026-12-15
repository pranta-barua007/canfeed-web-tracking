import 'server-only';

import { defaultCachePort } from '@/lib/cache/default';
import type { CachePort } from '@/lib/cache/port';
import { logger } from '@/lib/logger';

import { dashboardCache } from './cache';
import { type DashboardDal, dashboardDal } from './dal';
import type { GroupedWorkspace } from './types';

export class DashboardService {
  constructor(
    private readonly dal: DashboardDal = dashboardDal,
    private readonly cache: CachePort = defaultCachePort,
  ) {}

  private async getGroupedWorkspaces(): Promise<GroupedWorkspace[]> {
    logger.info('app::Service::Dashboard::GetGroupedWorkspaces::Start');

    const stats = await this.dal.findUrlCommentStats();
    const groups = new Map<string, { workspace: GroupedWorkspace; lastActiveMs: number }>();

    for (const stat of stats) {
      let urlObj: URL;
      try {
        urlObj = new URL(stat.url);
      } catch {
        logger.warn('app::Service::Dashboard::GetGroupedWorkspaces::InvalidUrl', { url: stat.url });
        continue;
      }

      if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
        logger.warn('app::Service::Dashboard::GetGroupedWorkspaces::UnsupportedProtocol', { url: stat.url });
        continue;
      }

      const domain = urlObj.hostname;
      const path = `${urlObj.pathname}${urlObj.search}` || '/';
      const lastActiveMs = stat.lastActive.getTime();
      const lastActiveIso = Number.isFinite(lastActiveMs)
        ? stat.lastActive.toISOString()
        : new Date(0).toISOString();

      let entry = groups.get(domain);
      if (!entry) {
        entry = {
          lastActiveMs: -Infinity,
          workspace: {
            domain,
            favicon: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`,
            lastActiveIso: new Date(0).toISOString(),
            totalComments: 0,
            pages: [],
          },
        };
        groups.set(domain, entry);
      }

      if (lastActiveMs > entry.lastActiveMs) {
        entry.lastActiveMs = lastActiveMs;
        entry.workspace.lastActiveIso = lastActiveIso;
      }

      entry.workspace.totalComments += stat.count;
      entry.workspace.pages.push({
        url: stat.url,
        path,
        commentCount: stat.count,
        lastActiveIso,
      });
    }

    return Array.from(groups.values())
      .sort((a, b) => b.lastActiveMs - a.lastActiveMs)
      .map((entry) => entry.workspace);
  }

  getGroupedWorkspacesCached(): Promise<GroupedWorkspace[]> {
    return dashboardCache.readGroupedWorkspaces(this.cache, () => this.getGroupedWorkspaces());
  }
}

export const dashboardService = new DashboardService();
