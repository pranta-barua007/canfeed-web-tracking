import { NextRequest } from 'next/server';

import { parseDto } from '@/lib/api/boundary';
import { withRouteBoundary } from '@/lib/api/nextjs-route';

import { ListCommentsQuerySchema } from './dto';
import { commentsService } from './service';

export function GET(req: NextRequest) {
  return withRouteBoundary('app::API::Comments::GET::Error', req, async () => {
    const rawParams = Object.fromEntries(req.nextUrl.searchParams.entries());
    const query = parseDto(ListCommentsQuerySchema, rawParams);
    const data = await commentsService.listCommentsCached(query);
    return {
      data,
      headers: { 'Cache-Control': 'private, no-store' },
    };
  });
}
