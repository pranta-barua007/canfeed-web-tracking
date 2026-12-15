import { BffError } from '@/lib/api/errors';
import { logger } from '@/lib/logger';

function extractPgCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  if ('code' in error && typeof error.code === 'string') return error.code;
  if ('cause' in error && typeof error.cause === 'object' && error.cause !== null && 'code' in error.cause) {
    return String(error.cause.code);
  }
  return '';
}

export async function runDbQuery<T>(label: string, query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (error instanceof BffError) throw error;
    const code = extractPgCode(error);
    logger.error(`app::DAL::${label}::DbError`, { code });

    if (code === '23505') throw new BffError(409, 'CONFLICT', 'Record already exists', { cause: error });
    if (code === '23503') throw new BffError(400, 'VALIDATION_ERROR', 'Referenced record does not exist', { cause: error });
    if (code === '22P02') throw new BffError(400, 'VALIDATION_ERROR', 'Invalid identifier format', { cause: error });
    throw new BffError(503, 'UPSTREAM_FAILURE', 'Database operation failed', { cause: error });
  }
}

export interface TransactionRunner<TDal> {
  run<T>(work: (txDal: TDal) => Promise<T>): Promise<T>;
}
