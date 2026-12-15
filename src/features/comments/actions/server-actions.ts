'use server';

import { headers } from 'next/headers';

import { CreateCommentInputSchema, ToggleResolveCommentInputSchema } from '@/app/api/comments/dto';
import { commentsService } from '@/app/api/comments/service';
import type { CommentOutput, CreateCommentParams, ToggleResolveOutput } from '@/app/api/comments/types';
import { parseDto, withActionBoundary } from '@/lib/api/boundary';
import type { ApiResponse } from '@/lib/api/types';
import { auth } from '@/lib/auth';

async function resolveAuthorId(): Promise<string> {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    return session?.user?.id ?? 'anon';
  } catch {
    return 'anon';
  }
}

export async function createCommentAction(data: CreateCommentParams): Promise<ApiResponse<CommentOutput>> {
  return withActionBoundary('app::ServerAction::Comments::Create::Error', async () => {
    const input = parseDto(CreateCommentInputSchema, data);
    const authorId = await resolveAuthorId();
    const created = await commentsService.createCommentCached({ ...input, authorId });
    return { success: true, data: created };
  });
}

export async function toggleResolveCommentAction(
  commentId: string,
  resolved: boolean,
): Promise<ApiResponse<ToggleResolveOutput>> {
  return withActionBoundary('app::ServerAction::Comments::ToggleResolve::Error', async () => {
    const input = parseDto(ToggleResolveCommentInputSchema, { commentId, resolved });
    const updated = await commentsService.updateCommentResolutionCached(input.commentId, input.resolved);
    return { success: true, data: updated };
  });
}
