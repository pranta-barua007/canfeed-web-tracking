import 'server-only';

import { and, desc, eq, gt, ilike, or, sql } from 'drizzle-orm';

import { db } from '@/db';
import { comment, user } from '@/db/schema';
import { runDbQuery } from '@/lib/db/query';

import type {
  CommentRecord,
  CommentWithAuthorRecord,
  CreateCommentDalInput,
  DeviceContext,
  FindCommentsQuery,
} from './types';

export interface CommentsDal {
  findMany(query: FindCommentsQuery): Promise<CommentWithAuthorRecord[]>;
  create(input: CreateCommentDalInput): Promise<CommentWithAuthorRecord>;
  updateResolution(commentId: string, resolved: boolean): Promise<CommentRecord | null>;
}

type CommentsDbClient = Pick<typeof db, 'select' | 'insert' | 'update' | 'transaction'>;

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export class CommentsDbDal implements CommentsDal {
  constructor(private readonly dbClient: CommentsDbClient = db) {}

  findMany(query: FindCommentsQuery): Promise<CommentWithAuthorRecord[]> {
    return runDbQuery('Comments::FindMany', async () => {
      const whereConditions = [eq(comment.url, query.url)];

      if (query.resolved !== undefined) {
        whereConditions.push(eq(comment.resolved, query.resolved));
      }

      if (query.since) {
        whereConditions.push(gt(comment.createdAt, query.since));
      }

      if (query.search) {
        whereConditions.push(ilike(comment.content, `%${escapeLikePattern(query.search)}%`));
      }

      if (query.devices.length > 0) {
        const deviceConditions = query.devices.map((device) => {
          if (device === 'mobile') {
            return sql`cast(${comment.deviceContext}->>'width' as integer) < 500`;
          }
          if (device === 'tablet') {
            return sql`cast(${comment.deviceContext}->>'width' as integer) >= 500 AND cast(${comment.deviceContext}->>'width' as integer) < 1000`;
          }
          return sql`cast(${comment.deviceContext}->>'width' as integer) >= 1000`;
        });

        const deviceFilterSql = or(...deviceConditions);
        if (deviceFilterSql) {
          whereConditions.push(deviceFilterSql);
        }
      }

      const rows = await this.dbClient
        .select({
          id: comment.id,
          content: comment.content,
          url: comment.url,
          x: comment.x,
          y: comment.y,
          selector: comment.selector,
          selectorFallback: comment.selectorFallback,
          resolved: comment.resolved,
          createdAt: comment.createdAt,
          updatedAt: comment.updatedAt,
          authorId: comment.authorId,
          parentId: comment.parentId,
          deviceContext: comment.deviceContext,
          author: {
            id: user.id,
            name: user.name,
            image: user.image,
          },
        })
        .from(comment)
        .leftJoin(user, eq(comment.authorId, user.id))
        .where(and(...whereConditions))
        .orderBy(desc(comment.createdAt))
        .limit(query.limit)
        .offset(query.offset);

      return rows.map((row) => ({
        ...row,
        selectorFallback: (row.selectorFallback as Record<string, unknown> | null) ?? null,
        deviceContext: (row.deviceContext as DeviceContext | null) ?? null,
      }));
    });
  }

  create(input: CreateCommentDalInput): Promise<CommentWithAuthorRecord> {
    return runDbQuery('Comments::Create', async () => {
      return this.dbClient.transaction(async (tx) => {
        if (input.authorId === 'anon') {
          await tx
            .insert(user)
            .values({
              id: 'anon',
              name: 'Anonymous',
              email: 'anon@example.com',
              emailVerified: false,
              createdAt: new Date(),
              updatedAt: new Date(),
            })
            .onConflictDoNothing()
            .execute();
        }

        const [created] = await tx
          .insert(comment)
          .values({
            content: input.content,
            url: input.url,
            x: input.x,
            y: input.y,
            selector: input.selector,
            selectorFallback: input.selectorFallback,
            authorId: input.authorId,
            deviceContext: input.deviceContext,
          })
          .returning();

        const [authorRow] = await tx
          .select({
            id: user.id,
            name: user.name,
            image: user.image,
          })
          .from(user)
          .where(eq(user.id, input.authorId))
          .limit(1);

        return {
          id: created.id,
          content: created.content,
          url: created.url,
          x: created.x,
          y: created.y,
          selector: created.selector,
          selectorFallback: (created.selectorFallback as Record<string, unknown> | null) ?? null,
          resolved: created.resolved,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
          authorId: created.authorId,
          parentId: created.parentId,
          deviceContext: (created.deviceContext as DeviceContext | null) ?? null,
          author: authorRow ?? null,
        };
      });
    });
  }

  updateResolution(commentId: string, resolved: boolean): Promise<CommentRecord | null> {
    return runDbQuery('Comments::UpdateResolution', async () => {
      const [updated] = await this.dbClient
        .update(comment)
        .set({ resolved, updatedAt: new Date() })
        .where(eq(comment.id, commentId))
        .returning();

      if (!updated) return null;

      return {
        id: updated.id,
        content: updated.content,
        url: updated.url,
        x: updated.x,
        y: updated.y,
        selector: updated.selector,
        selectorFallback: (updated.selectorFallback as Record<string, unknown> | null) ?? null,
        resolved: updated.resolved,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
        authorId: updated.authorId,
        parentId: updated.parentId,
        deviceContext: (updated.deviceContext as DeviceContext | null) ?? null,
      };
    });
  }
}

export const commentsDal = new CommentsDbDal();
