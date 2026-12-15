export interface SafeErrorDetail {
  field?: string;
  message: string;
}

export interface ApiError {
  code: string;
  message: string;
  details?: SafeErrorDetail[];
}

export interface PaginationMeta {
  limit: number;
  offset?: number;
  nextCursor?: string | null;
  total?: number;
}

export interface PaginatedData<T> {
  items: T[];
  pagination: PaginationMeta;
}

export type ApiResponse<T> =
  | { success: true; data: T }
  | { success: false; error: ApiError };
