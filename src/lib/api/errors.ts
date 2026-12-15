import type { ApiError, SafeErrorDetail } from './types';

export type ErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_FAILURE'
  | 'INTERNAL_FATAL';

export const GENERIC_INTERNAL_ERROR = 'An unexpected server error occurred';

export interface BffErrorOptions {
  details?: SafeErrorDetail[];
  cause?: unknown;
}

export class BffError extends Error {
  public readonly details?: SafeErrorDetail[];

  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    options?: BffErrorOptions,
  ) {
    super(message, { cause: options?.cause });
    this.name = 'BffError';
    this.details = options?.details;
  }

  toClientSafePayload(): ApiError {
    if (this.status >= 500) {
      return {
        code: 'INTERNAL_FATAL',
        message: GENERIC_INTERNAL_ERROR,
      };
    }
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    };
  }
}
