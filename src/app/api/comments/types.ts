export type CommentDeviceFilter = 'mobile' | 'tablet' | 'desktop';

export interface DeviceContext {
  width: number;
  height: number;
  userAgent?: string;
}

export interface CommentAuthorRecord {
  id: string | null;
  name: string | null;
  image: string | null;
}

export interface CommentRecord {
  id: string;
  content: string;
  url: string;
  x: number;
  y: number;
  selector: string | null;
  selectorFallback: Record<string, unknown> | null;
  resolved: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  authorId: string | null;
  parentId?: string | null;
  deviceContext: DeviceContext | null;
}

export interface CommentWithAuthorRecord extends CommentRecord {
  author: CommentAuthorRecord | null;
}

export interface CommentAuthorOutput {
  name: string;
  avatar?: string;
}

export interface CommentOutput {
  id: string;
  content: string;
  url: string;
  x: number;
  y: number;
  selector?: string | null;
  selectorFallback?: Record<string, unknown> | null;
  deviceContext?: DeviceContext | null;
  resolved: boolean;
  authorId?: string | null;
  parentId?: string | null;
  createdAt: string;
  updatedAt?: string;
  author?: CommentAuthorOutput;
}

export type CommentType = CommentOutput;

export interface GetCommentsParams {
  url: string;
  search?: string;
  resolved?: boolean;
  limit?: number;
  offset?: number;
  device?: string;
  since?: Date | string;
}

export interface FindCommentsQuery {
  url: string;
  search?: string;
  resolved?: boolean;
  limit: number;
  offset: number;
  devices: CommentDeviceFilter[];
  since?: Date;
}

export interface CreateCommentParams {
  content: string;
  url: string;
  x: number;
  y: number;
  selector?: string;
  selectorFallback?: Record<string, unknown> | null;
  deviceContext?: DeviceContext;
}

export interface CreateCommentDalInput extends CreateCommentParams {
  authorId: string;
}

export interface ToggleResolveOutput {
  id: string;
  resolved: boolean;
}
