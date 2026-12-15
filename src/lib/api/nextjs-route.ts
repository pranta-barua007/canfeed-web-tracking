import 'server-only';

import { connection, NextRequest, NextResponse } from 'next/server';

import { toActionError } from './boundary';
import { BffError } from './errors';
import type { ApiResponse } from './types';

export async function withRouteBoundary<T>(
  logKey: string,
  req: NextRequest,
  fn: (ctx: { requestId: string }) => Promise<{ data: T; status?: number; headers?: HeadersInit }>,
): Promise<NextResponse<ApiResponse<T>>> {
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
  try {
    await connection();
    const { data, status = 200, headers } = await fn({ requestId });
    const responseHeaders = new Headers(headers);
    responseHeaders.set('x-request-id', requestId);
    return NextResponse.json({ success: true, data }, { status, headers: responseHeaders });
  } catch (error) {
    const status = error instanceof BffError ? error.status : 500;
    return NextResponse.json(toActionError(error, logKey, { requestId }), {
      status,
      headers: { 'x-request-id': requestId },
    });
  }
}
