import 'server-only';

import { dashboardCache } from '@/app/api/dashboard/cache';
import { BffError } from '@/lib/api/errors';
import { defaultCachePort } from '@/lib/cache/default';
import type { CachePort } from '@/lib/cache/port';
import { logger } from '@/lib/logger';

import { commentCache } from './cache';
import { type CommentsDal, commentsDal } from './dal';
import { toCommentOutput } from './dto';
import type {
  CommentOutput,
  CreateCommentDalInput,
  FindCommentsQuery,
  ToggleResolveOutput,
} from './types';

export class CommentsService {
  constructor(
    private readonly dal: CommentsDal = commentsDal,
    private readonly cache: CachePort = defaultCachePort,
  ) {}

  private async listComments(query: FindCommentsQuery): Promise<CommentOutput[]> {
    logger.info('app::Service::Comments::List::Start', {
      url: query.url,
      limit: query.limit,
      offset: query.offset,
    });

    const rows = await this.dal.findMany(query);
    return rows.map(toCommentOutput);
  }

  listCommentsCached(query: FindCommentsQuery): Promise<CommentOutput[]> {
    return commentCache.readList(this.cache, query, () => this.listComments(query));
  }

  private async createComment(input: CreateCommentDalInput): Promise<CommentOutput> {
    logger.info('app::Service::Comments::Create::Start', {
      url: input.url,
      authorId: input.authorId,
    });

    const created = await this.dal.create(input);
    return toCommentOutput(created);
  }

  async createCommentCached(input: CreateCommentDalInput): Promise<CommentOutput> {
    const output = await this.createComment(input);
    await Promise.all([
      commentCache.invalidate(this.cache, { url: output.url, id: output.id }, 'immediate'),
      dashboardCache.invalidate(this.cache, 'immediate'),
    ]);
    return output;
  }

  private async updateCommentResolution(
    commentId: string,
    resolved: boolean,
  ): Promise<{ id: string; url: string; resolved: boolean }> {
    logger.info('app::Service::Comments::UpdateResolution::Start', {
      commentId,
      resolved,
    });

    const updated = await this.dal.updateResolution(commentId, resolved);
    if (!updated) {
      throw new BffError(404, 'NOT_FOUND', 'Comment not found');
    }

    return {
      id: updated.id,
      url: updated.url,
      resolved: Boolean(updated.resolved),
    };
  }

  async updateCommentResolutionCached(
    commentId: string,
    resolved: boolean,
  ): Promise<ToggleResolveOutput> {
    const updated = await this.updateCommentResolution(commentId, resolved);
    await Promise.all([
      commentCache.invalidate(this.cache, { url: updated.url, id: updated.id }, 'immediate'),
      dashboardCache.invalidate(this.cache, 'immediate'),
    ]);
    return { id: updated.id, resolved: updated.resolved };
  }
}

export const commentsService = new CommentsService();
