import type { CacheTag } from './tags';

export type CacheInvalidationMode = 'immediate' | 'stale-while-revalidate';

export interface CacheReadOptions {
  tags: readonly CacheTag[];
  ttlSeconds: number;
  keyParts: readonly (string | number | boolean | null | undefined)[];
}

export interface CachePort {
  read<T>(options: CacheReadOptions, loader: () => Promise<T>): Promise<T>;
  invalidateTags(tags: readonly CacheTag[], mode?: CacheInvalidationMode): Promise<void>;
  invalidatePath?(path: string): Promise<void>;
}

export const noopCachePort: CachePort = {
  read: (_options, loader) => loader(),
  invalidateTags: async () => undefined,
};
