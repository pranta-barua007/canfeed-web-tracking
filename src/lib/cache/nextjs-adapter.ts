import 'server-only';

import { revalidatePath, revalidateTag, unstable_cache } from 'next/cache';

import type { CacheInvalidationMode, CachePort, CacheReadOptions } from './port';
import type { CacheTag } from './tags';

export function createNextjsCachePort(): CachePort {
  return {
    read<T>(readOptions: CacheReadOptions, loader: () => Promise<T>): Promise<T> {
      const keyParts = readOptions.keyParts.map((part) => String(part ?? 'null'));
      const cached = unstable_cache(loader, keyParts, {
        tags: [...readOptions.tags],
        revalidate: readOptions.ttlSeconds,
      });
      return cached();
    },

    async invalidateTags(
      tags: readonly CacheTag[],
      mode: CacheInvalidationMode = 'immediate',
    ): Promise<void> {
      const profile = mode === 'immediate' ? { expire: 0 } : 'max';
      for (const tag of tags) {
        revalidateTag(tag, profile);
      }
    },

    async invalidatePath(path: string): Promise<void> {
      revalidatePath(path);
    },
  };
}

export const nextjsCachePort = createNextjsCachePort();
