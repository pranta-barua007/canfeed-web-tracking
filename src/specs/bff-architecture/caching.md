# Caching and invalidation architecture

Consult this file whenever a feature reads from a cache, registers cache tags, invalidates caches on mutation, or configures HTTP cache headers. Follow [naming-convention.md](./naming-convention.md) for `<entity>CacheTags`, `<entity>Cache`, and `<fnName>Cached` naming.

---

## 1. Where cache control belongs

Each cache concern has strictly one owner. Do not split data caching between `dal.ts` and `service.ts`:

| Concern | Single owner | Why it lives here |
| --- | --- | --- |
| All data-cache reads (single-source and aggregated views) | `service.ts` via `cache.ts` + `this.cache` | Keeps cached reads and write invalidation in one class, caches display-ready view models, and handles multi-DAL aggregation uniformly |
| All data-cache tag invalidation on writes | `service.ts` via `cache.ts` + `this.cache` | Runs automatically for every entry path (Server Function, HTTP route, webhook, or background job) without coupling `service.ts` to any framework |
| Raw upstream I/O without caching | `dal.ts` | Stays a stateless transport or DB adapter with zero `CachePort` or `cache.ts` imports |
| Per-request render deduplication | `actions/server-actions.ts` | Collapses duplicate reads within one SSR render pass |
| HTTP cache headers (`Cache-Control`, `ETag`, `Vary`) and URL/segment path refresh | Entry boundary (`route.ts` or `actions/server-actions.ts`) | HTTP headers and framework route paths are transport concerns, never domain logic |

Inside `FeatureService` in `service.ts`, keep pure domain logic in a `private` method (`private async getDashboard(...)`, `private async deleteOwnedEntity(...)`) and expose a public `<fnName>Cached(...)` wrapper right below it whenever caching or post-write invalidation is needed. Leave uncached methods as normal public methods. Do not split caching into a separate `CachedFeatureService` decorator or wrapper file. Keeping the pure method `private` prevents callers from bypassing cache reads or write invalidation while keeping every write adjacent to its invalidation and keeping constructor DI simple.

---

## 2. Centralized hierarchical cache tag registry

Inline string literals such as `` `entities:${userId}` `` drift between readers and writers and fail silently when renamed. Standardize tags, key prefixes, TTL defaults, and invalidation across two files:

1. **Central tag factory (`src/lib/cache/tags.ts`).** Declares the exhaustive union of cacheable resource names and the canonical string format for every tier.
2. **Feature cache module (`src/api/[feature]/cache.ts`).** Exports typed tag getters, named cached-read helpers (`readDashboard`, `readById`), and one `invalidate` helper. Only `service.ts` imports from `cache.ts`; `dal.ts` stays uncached.

### Three-tier hierarchy

```text
Tier 1 (Global):  global:<resource>               -> public catalogs, admin counts, cross-user lists
Tier 2 (Scope):   scope:<scopeId>:<resource>      -> user-scoped or tenant-scoped lists and dashboards
Tier 3 (Record):  id:<recordId>:<resource>        -> single-record detail reads
```

### Central factory (`src/lib/cache/tags.ts`)

Brand `CacheTag` so only these builders can create valid tags, and hash long or delimiter-containing scope IDs (such as URLs) so tags never exceed cache-store length limits (for example 256 characters):

```typescript
import { createHash } from 'node:crypto';

export type CacheTag = string & { readonly __brand: 'CacheTag' };

export const CACHE_RESOURCES = [
  'entities',
  'recommendations',
  'users',
] as const;

export type CacheResource = (typeof CACHE_RESOURCES)[number];

export type CacheScopeKind = 'user' | 'org' | 'url';

const MAX_RAW_SCOPE_LENGTH = 96;

function asCacheTag(value: string): CacheTag {
  return value as CacheTag;
}

function normalizeScopeId(scopeKind: CacheScopeKind, scopeId: string): string {
  if (scopeKind === 'url' || scopeId.length > MAX_RAW_SCOPE_LENGTH || scopeId.includes(':')) {
    return createHash('sha256').update(scopeId).digest('hex').slice(0, 24);
  }
  return scopeId;
}

export function globalTag(resource: CacheResource): CacheTag {
  return asCacheTag(`global:${resource}`);
}

export function scopeTag(
  resource: CacheResource,
  scopeKind: CacheScopeKind,
  scopeId: string,
): CacheTag {
  return asCacheTag(`${scopeKind}:${normalizeScopeId(scopeKind, scopeId)}:${resource}`);
}

export function recordTag(resource: CacheResource, id: string): CacheTag {
  const safeId = id.length > MAX_RAW_SCOPE_LENGTH || id.includes(':')
    ? createHash('sha256').update(id).digest('hex').slice(0, 24)
    : id;
  return asCacheTag(`id:${safeId}:${resource}`);
}
```

### Feature cache module (`src/api/[feature]/cache.ts`)

Keep tag formatting, key prefixes, TTLs, and invalidation fan-out in one composed helper object. Import cross-feature tags from the owning feature's `cache.ts` instead of re-declaring them locally:

```typescript
import { recommendationCache } from '@/api/recommendations/cache';
import { globalTag, recordTag, scopeTag, type CacheTag } from '@/lib/cache/tags';
import type { CacheInvalidationMode, CachePort } from '@/lib/cache/port';

const DEFAULT_LIST_TTL_SEC = 300;
const DEFAULT_DETAIL_TTL_SEC = 600;

export const entityCacheTags = {
  global: () => globalTag('entities'),
  byUser: (userId: string) => scopeTag('entities', 'user', userId),
  byId: (id: string) => recordTag('entities', id),
} as const;

export const entityCache = {
  tags: entityCacheTags,

  readDashboard<T>(
    cache: CachePort,
    userId: string,
    limit: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    return cache.read(
      {
        keyParts: ['entities', 'dashboard', userId, limit],
        tags: [entityCacheTags.byUser(userId), recommendationCache.tags.byUser(userId)],
        ttlSeconds: DEFAULT_LIST_TTL_SEC,
      },
      loader,
    );
  },

  readById<T>(
    cache: CachePort,
    userId: string,
    id: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    return cache.read(
      {
        keyParts: ['entities', 'byId', userId, id],
        tags: [entityCacheTags.byUser(userId), entityCacheTags.byId(id)],
        ttlSeconds: DEFAULT_DETAIL_TTL_SEC,
      },
      loader,
    );
  },

  async invalidate(
    cache: CachePort,
    target: { id?: string; userId?: string; includeGlobal?: boolean },
    mode: CacheInvalidationMode = 'immediate',
  ): Promise<void> {
    const tags: CacheTag[] = [];

    if (target.includeGlobal) tags.push(entityCacheTags.global());
    if (target.userId) tags.push(entityCacheTags.byUser(target.userId));
    if (target.id) tags.push(entityCacheTags.byId(target.id));

    if (tags.length > 0) {
      await cache.invalidateTags(tags, mode);
    }
  },
} as const;
```

---

## 3. Framework-independent `CachePort`

Isolate framework or cache-store APIs (Next.js cache tags, Redis, Cloudflare KV, or an in-memory test spy) behind one port in `src/lib/cache/port.ts`:

```typescript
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
```

### Mode selection

- **`immediate`.** Use after interactive user writes when the caller must read their own write right away.
- **`stale-while-revalidate`.** Use for background refreshes, webhook updates, or high-traffic public catalogs where serving slightly stale data during regeneration protects upstream services.

---

## 4. Tagging and invalidation rules

1. **Tag at the narrowest valid tier.** Tag user-scoped reads with `byUser(userId)` and detail reads with `byId(id)`. Reserve `global()` strictly for genuinely public or cross-user summaries so one user's mutation does not flush other users' caches.
2. **Attach every constituent tag on aggregated views.** When `entityCache.readDashboard` caches a view combining `entities` and `recommendations`, attach both constituent tags inside `cache.ts`.
3. **Handle cross-feature invalidation in `service.ts`.** When mutating Feature B changes data rendered inside Feature A, call both `featureBCache.invalidate(...)` and `featureACache.invalidate(...)` inside Feature B's service method after the write commits.
4. **Invalidate after persistence succeeds.** Call `entityCache.invalidate(...)` after the DAL write resolves so a failed write never clears a valid cache. Rejected `loader()` calls inside `cache.read()` must propagate `BffError` without caching the failure.
5. **Pass explicit keys into cached reads.** Never read request cookies, sessions, or headers inside a cached read. Verify auth at the entry boundary and pass `userId` or `tenantId` explicitly so cache entries stay isolated across users.
6. **Keep cached views locale-neutral or key by locale.** Return ISO 8601 UTC timestamps and raw minor currency units for UI formatting. If a cached read must format strings server-side, pass `locale` and `timeZone` explicitly and include both in `keyParts`.
7. **Never cache secrets or PII in shared HTTP caches.** On authenticated HTTP endpoints (`route.ts`), emit `Cache-Control: private, no-store` unless intentionally serving user-isolated private browser caching.
