# Feature layer contracts

Consult this file when designing or implementing per-feature backend modules under `api/[feature]/` (`types.ts`, `dto.ts`, `dal.ts`, `service.ts`) and feature entry boundaries under `features/[feature]/actions/` (`server-actions.ts`, `client-actions.ts`). Shared `src/lib/*` utilities live in [shared-infrastructure.md](./shared-infrastructure.md), and symbol naming rules live in [naming-convention.md](./naming-convention.md).

---

## 1. Types (`types.ts`) versus DTOs (`dto.ts`)

| Scenario | Use `types.ts` | Use `dto.ts` |
| --- | --- | --- |
| Feature defines raw DAL and UI view shapes | Always | Not required |
| Entry boundary accepts user or webhook input | Yes | Yes, Zod schema validates input at boundary |
| Upstream API is third-party or unstable | Yes | Yes, Zod schema validates response inside service |
| Trusted internal DB read needing pure field projection | Yes | Yes, plain TypeScript mapper function (no Zod overhead) |
| Aggregation or domain-rule view composition | Yes, view interface | No, compose inside `service.ts` |

- **`types.ts`.** Holds only pure TypeScript interfaces separating raw DAL records (`EntityRecord`) from client-safe outputs (`EntityOutput`). Zero runtime code or imports from DAL, service, cache, database schemas, or entry files.
- **`dto.ts`.** Holds Zod validation schemas for untrusted inputs (`*InputSchema`, `*QuerySchema` parsed via `parseDto` -> `400 VALIDATION_ERROR`), optional `*OutputSchema` for untrusted third-party responses (parsed via `parseUpstreamDto` -> `500 INTERNAL_FATAL`), and plain TypeScript response mapper functions (`toEntityOutput`) for trusted internal database rows. See [naming-convention.md](./naming-convention.md).

```typescript
import { z } from 'zod';

import type { EntityOutput, EntityRecord } from './types';

export const CreateEntityInputSchema = z.object({
  itemId: z.string().min(1, 'itemId is required'),
  notes: z.string().max(500).optional(),
});

export type CreateEntityInput = z.infer<typeof CreateEntityInputSchema>;

export const ListEntitiesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
  search: z.string().max(200).optional(),
});

export type ListEntitiesQuery = z.infer<typeof ListEntitiesQuerySchema>;

export function toEntityOutput(record: EntityRecord): EntityOutput {
  return {
    id: record.id,
    title: record.title,
    createdAtIso: new Date(record.createdAt).toISOString(),
  };
}
```

---

## 2. Data Access Layer (`dal.ts`)

The DAL stays strictly stateless and uncached. Every DAL composes `HttpClient` or `runDbQuery` from [shared-infrastructure.md](./shared-infrastructure.md) via plain constructor parameters with production defaults, keeping each method focused on paths, encoding, and queries.

### HTTP DAL example

```typescript
import { defaultHttpClient, type HttpClient } from '@/lib/http/client';
import type { EntityRecord } from './types';

export interface EntityDal {
  findByUser(userId: string, limit: number): Promise<EntityRecord[]>;
  deleteOwned(userId: string, id: string): Promise<boolean>;
}

export class FeatureHttpDal implements EntityDal {
  constructor(private readonly http: HttpClient = defaultHttpClient) {}

  findByUser(userId: string, limit: number): Promise<EntityRecord[]> {
    return this.http.get<EntityRecord[]>(
      `/entities?userId=${encodeURIComponent(userId)}&limit=${limit}`,
      { maxRetries: 1 },
    );
  }

  async deleteOwned(userId: string, id: string): Promise<boolean> {
    const result = await this.http.delete<{ deleted: boolean } | undefined>(
      `/entities/${encodeURIComponent(id)}?userId=${encodeURIComponent(userId)}`,
    );
    return result?.deleted ?? true;
  }
}

export const featureDal = new FeatureHttpDal();
```

### Direct database DAL example

```typescript
import { runDbQuery } from '@/lib/db/query';
import type { EntityRecord } from './types';

export class FeatureDbDal implements EntityDal {
  constructor(private readonly dbClient: DbClient = defaultDbClient) {}

  findByUser(userId: string, limit: number): Promise<EntityRecord[]> {
    return runDbQuery('Feature::FindByUser', () =>
      this.dbClient.findEntitiesByUser(userId, limit),
    );
  }

  deleteOwned(userId: string, id: string): Promise<boolean> {
    return runDbQuery('Feature::DeleteOwned', () =>
      this.dbClient.deleteEntityWhereOwned(userId, id),
    );
  }
}
```

### Atomic multi-step database writes

Never leak ORM transaction clients into `service.ts`. Keep multi-step database mutations atomic with one of two patterns:
- **Single-repository write (default).** Wrap related inserts and updates inside one coarse-grained DAL method backed by a database transaction, such as `dal.archiveAndAudit(userId, id)`.
- **Cross-repository write.** Inject `tx?: TransactionRunner<EntityDal>` from [shared-infrastructure.md](./shared-infrastructure.md) into the `FeatureService` constructor so the service runs multiple DAL calls inside `tx.run(async (txDal) => ...)` while ORM transaction types remain inside `dal.ts`.

---

## 3. Service (`service.ts`)

Each feature exports one `FeatureService` class and one production singleton (`export const featureService = new FeatureService()`). Constructor parameter properties provide default singletons for production and clean positional DI for tests without wrapper classes or extra `Deps` interfaces.

Rules:
- Inject own DALs, `CachePort`, and sibling feature service singletons (`RecommendationsService = recommendationsService`) via positional constructor defaults; never import another feature's `dal.ts` directly.
- Orchestrate multi-step cross-service workflows (`A.1`, `B.3`, `A.4`) inside Service A, keeping internal sub-steps `private` on Service A so they do not trigger mid-workflow cache invalidation. Extract a dedicated orchestrator feature under `api/[workflow]/service.ts` only when two features would otherwise form a circular dependency.
- Delegate pure record-to-output projection (`toEntityOutput`) to `dto.ts` and return ISO 8601 UTC timestamps (`createdAtIso`) and raw minor currency units instead of hardcoding presentation locales or server timezones.
- Scope ownership mutations through dedicated DAL methods such as `deleteOwned(userId, id)` rather than fetching a paginated list into memory.
- For methods that use caching or cache invalidation, keep the pure domain method `private` under its plain name (`private async getDashboard(...)`, `private async deleteOwnedEntity(...)`) and expose a public `<fnName>Cached(...)` wrapper right below it that performs the cache read or post-write invalidation. Methods that need no caching or invalidation stay normal public methods directly on the class.
- Let DAL `BffError` exceptions propagate untouched. Catch only when degrading an optional dependency (`Promise.allSettled`) or compensating a cross-system write.

```typescript
import { BffError } from '@/lib/api/errors';
import { defaultCachePort } from '@/lib/cache/default';
import type { CachePort } from '@/lib/cache/port';
import { logger } from '@/lib/logger';
import {
  recommendationsService,
  type RecommendationsService,
} from '@/api/recommendations/service';

import { entityCache } from './cache';
import { type EntityDal, featureDal } from './dal';
import { toEntityOutput } from './dto';
import type { EntityDashboardOutput } from './types';

export class FeatureService {
  constructor(
    private readonly dal: EntityDal = featureDal,
    private readonly cache: CachePort = defaultCachePort,
    private readonly recService: RecommendationsService = recommendationsService,
  ) {}

  private async getDashboard(userId: string, limit = 20): Promise<EntityDashboardOutput> {
    logger.info('app::Service::Feature::GetDashboard::Start', { userId, limit });

    const [entitiesResult, recsResult] = await Promise.allSettled([
      this.dal.findByUser(userId, limit),
      this.recService.listForUserCached(userId),
    ]);

    if (entitiesResult.status === 'rejected') {
      throw entitiesResult.reason;
    }

    const recommendations = recsResult.status === 'fulfilled' ? recsResult.value : [];
    if (recsResult.status === 'rejected') {
      logger.warn('app::Service::Feature::GetDashboard::Degraded', { userId });
    }

    return {
      items: entitiesResult.value.map(toEntityOutput),
      recommendations,
    };
  }

  getDashboardCached(userId: string, limit = 20): Promise<EntityDashboardOutput> {
    return entityCache.readDashboard(this.cache, userId, limit, () =>
      this.getDashboard(userId, limit),
    );
  }

  private async deleteOwnedEntity(userId: string, recordId: string): Promise<void> {
    logger.info('app::Service::Feature::Delete::Start', { userId, recordId });

    const deleted = await this.dal.deleteOwned(userId, recordId);
    if (!deleted) {
      throw new BffError(404, 'NOT_FOUND', 'Entity not found');
    }
  }

  async deleteOwnedEntityCached(userId: string, recordId: string): Promise<void> {
    await this.deleteOwnedEntity(userId, recordId);
    await entityCache.invalidate(this.cache, { id: recordId, userId }, 'immediate');
  }
}

export const featureService = new FeatureService();
```

---

## 4. Entry boundaries

All entry boundaries are thin adapters around `service.ts` and never import `dal.ts` or `cache.ts` directly. Keep feature entry files strictly inside `features/[feature]/actions/` with only two filenames (`server-actions.ts` and optional `client-actions.ts`), and compose `withActionBoundary` or the framework's `withRouteBoundary` helper instead of repeating `BffError` handling:

- **Server Actions (`features/[feature]/actions/server-actions.ts`, Flows 1 and 2).** Every exported function ends with `Action` (see [naming-convention.md](./naming-convention.md)). Holds Flow 1 SSR read loaders (`load*Action`) and Flow 2 internal Server Function mutations (`create*Action`, `delete*Action`, `toggle*Action`) inside `withActionBoundary`. Keep redirects outside `withActionBoundary`.
- **Optional HTTP Route (`api/[feature]/route.ts`, Flows 3, 6, and 7 only).** Created only when HTTP semantics are required (external callers, concurrent client `GET`, webhooks, streams, or multipart uploads). Composes a route boundary helper for JSON routes and streams `ReadableStream` directly with `X-Content-Type-Options: nosniff` for binary routes.
- **Optional Client Actions (`features/[feature]/actions/client-actions.ts`, Flow 3 only).** Every exported function ends with `Action` (`fetch*Action`) and composes `bffFetch` from `src/lib/api/client-fetch.ts` with optional `AbortSignal`, returning `Promise<ApiResponse<T>>` without throwing. Never uses raw `fetch` or server `HttpClient`.

---

## 5. Error flow summary

```text
  HttpClient / runDbQuery (BffError with cause) ──> DAL ──> Service (propagates or throws domain BffError)
                                                              ├──> Server Loader ──> Framework error boundary
                                                              ├──> Server Function (withActionBoundary) ──> ApiResponse<never>
                                                              └──> Optional HTTP Route (withRouteBoundary) ──> HTTP status + ApiResponse<never>
```
