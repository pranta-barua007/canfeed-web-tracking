import { logger } from '@/lib/logger';
import { BffError, GENERIC_INTERNAL_ERROR } from './errors';
import type { ApiResponse } from './types';

export interface SessionUser {
  id: string;
  role?: string;
}

export async function requireSession(
  getSession: () => Promise<{ user?: SessionUser | null } | null>,
): Promise<SessionUser> {
  const session = await getSession();
  if (!session?.user?.id) {
    throw new BffError(401, 'UNAUTHORIZED', 'Unauthorized');
  }
  return session.user;
}

export function parseDto<T>(
  schema: {
    safeParse(input: unknown):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  input: unknown,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.map(String).join('.') || undefined,
      message: issue.message,
    }));
    throw new BffError(400, 'VALIDATION_ERROR', 'Invalid request input', { details });
  }
  return parsed.data;
}

export function parseUpstreamDto<T>(
  schema: {
    safeParse(input: unknown):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  input: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    logger.error(`app::DTO::${label}::ContractViolation`, {
      issues: parsed.error.issues,
    });
    throw new BffError(500, 'INTERNAL_FATAL', 'Upstream payload violated DTO contract');
  }
  return parsed.data;
}

export function toActionError(
  error: unknown,
  logKey: string,
  meta?: { requestId?: string },
): ApiResponse<never> {
  logger.error(logKey, { requestId: meta?.requestId, error });
  if (error instanceof BffError) {
    return { success: false, error: error.toClientSafePayload() };
  }
  return {
    success: false,
    error: { code: 'INTERNAL_FATAL', message: GENERIC_INTERNAL_ERROR },
  };
}

export async function withActionBoundary<T>(
  logKey: string,
  fn: (ctx: { requestId: string }) => Promise<ApiResponse<T>>,
  options?: { requestId?: string },
): Promise<ApiResponse<T>> {
  const requestId = options?.requestId ?? crypto.randomUUID();
  try {
    return await fn({ requestId });
  } catch (error) {
    return toActionError(error, logKey, { requestId });
  }
}
