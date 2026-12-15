import 'server-only';

import { desc, sql } from 'drizzle-orm';

import { db } from '@/db';
import { comment } from '@/db/schema';
import { runDbQuery } from '@/lib/db/query';

import type { WorkspaceUrlStatRecord } from './types';

export interface DashboardDal {
  findUrlCommentStats(): Promise<WorkspaceUrlStatRecord[]>;
}

type DashboardDbClient = Pick<typeof db, 'select'>;

export class DashboardDbDal implements DashboardDal {
  constructor(private readonly dbClient: DashboardDbClient = db) {}

  findUrlCommentStats(): Promise<WorkspaceUrlStatRecord[]> {
    return runDbQuery('Dashboard::FindUrlCommentStats', async () => {
      const rows = await this.dbClient
        .select({
          url: comment.url,
          lastActive: sql<Date>`MAX(${comment.createdAt})`,
          count: sql<number>`COUNT(*)`,
        })
        .from(comment)
        .groupBy(comment.url)
        .orderBy(desc(sql`MAX(${comment.createdAt})`));

      return rows.map((row) => ({
        url: row.url,
        lastActive: new Date(row.lastActive),
        count: Number(row.count),
      }));
    });
  }
}

export const dashboardDal = new DashboardDbDal();
