import { z } from 'zod';

import type { CommentDeviceFilter, CommentOutput, CommentWithAuthorRecord } from './types';

const ALLOWED_DEVICES = new Set<CommentDeviceFilter>(['mobile', 'tablet', 'desktop']);

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, 'URL is required')
  .max(2048, 'URL is too long')
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must use http or https protocol');

export const DeviceContextSchema = z.object({
  width: z.number().finite().positive().max(10_000),
  height: z.number().finite().positive().max(10_000),
  userAgent: z.string().max(512).optional(),
});

export const CreateCommentInputSchema = z.object({
  content: z.string().trim().min(1, 'Comment content is required').max(5000, 'Comment is too long'),
  url: httpUrlSchema,
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  selector: z.string().max(1000).optional(),
  selectorFallback: z.record(z.string(), z.unknown()).nullable().optional(),
  deviceContext: DeviceContextSchema.optional(),
});

export type CreateCommentInput = z.infer<typeof CreateCommentInputSchema>;

export const ToggleResolveCommentInputSchema = z.object({
  commentId: z.string().uuid('Invalid comment identifier'),
  resolved: z.boolean(),
});

export type ToggleResolveCommentInput = z.infer<typeof ToggleResolveCommentInputSchema>;

export const ListCommentsQuerySchema = z.object({
  url: httpUrlSchema,
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
  resolved: z.preprocess(
    (value) => (value === 'true' ? true : value === 'false' ? false : value === '' ? undefined : value),
    z.boolean().optional(),
  ),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
  device: z
    .string()
    .max(64)
    .optional()
    .transform((raw): CommentDeviceFilter[] => {
      if (!raw) return [];
      return raw
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is CommentDeviceFilter =>
          ALLOWED_DEVICES.has(item as CommentDeviceFilter),
        );
    }),
  since: z.preprocess(
    (value) => {
      if (value === undefined || value === null || value === '') return undefined;
      if (value instanceof Date) return value;
      if (typeof value === 'string') {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? value : parsed;
      }
      return value;
    },
    z.date().optional(),
  ),
}).transform(({ device, ...rest }) => ({
  ...rest,
  devices: device,
}));

export type ListCommentsQuery = z.infer<typeof ListCommentsQuerySchema>;

export function toCommentOutput(record: CommentWithAuthorRecord): CommentOutput {
  return {
    id: record.id,
    content: record.content,
    url: record.url,
    x: record.x,
    y: record.y,
    selector: record.selector,
    selectorFallback: record.selectorFallback,
    deviceContext: record.deviceContext,
    resolved: Boolean(record.resolved),
    authorId: record.authorId,
    parentId: record.parentId,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    author: record.author
      ? {
          name: record.author.name || 'Anonymous',
          avatar: record.author.image || undefined,
        }
      : undefined,
  };
}
