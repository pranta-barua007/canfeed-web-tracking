import type { CommentOutput, GetCommentsParams } from '@/app/api/comments/types';
import { bffFetch } from '@/lib/api/client-fetch';
import type { ApiResponse } from '@/lib/api/types';

export function fetchCommentsAction(
  params: GetCommentsParams,
  signal?: AbortSignal,
): Promise<ApiResponse<CommentOutput[]>> {
  return bffFetch<CommentOutput[]>('/api/comments', {
    query: {
      url: params.url,
      search: params.search,
      resolved: params.resolved,
      limit: params.limit,
      offset: params.offset,
      device: params.device,
      since: params.since,
    },
    signal,
    fallbackMessage: 'Failed to load comments',
  });
}
