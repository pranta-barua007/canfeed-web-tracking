# Next.js App Router adapter examples

Illustratively binds the framework-independent contracts from [README.md](../README.md), [shared-infrastructure.md](../shared-infrastructure.md), [layers.md](../layers.md), [naming-convention.md](../naming-convention.md), and [caching.md](../caching.md) to Next.js App Router and React 19. Other frameworks (Remix, SvelteKit, Nuxt, Hono, Fastify) swap only these thin adapters while keeping `types.ts`, `dto.ts`, `cache.ts`, `dal.ts`, and `service.ts` unchanged.

---

## 1. Concept-to-Next.js mapping

| BFF concept | Next.js App Router binding |
| --- | --- |
| Backend BFF folder (`api/[feature]/`) | `src/app/api/[feature]/{types,dto,cache,dal,service}.ts` plus optional `route.ts` |
| Feature entry folder (`features/[feature]/actions/`) | Strictly two files: `server-actions.ts` and optional `client-actions.ts` |
| Server-only guard (`dal.ts`, `service.ts`, `cache.ts`, SSR-only `server-actions.ts`) | `import 'server-only';` at line 1 |
| Flow 1: SSR Server Loader (`actions/server-actions.ts`) | Async function wrapped in React `cache()`, called unawaited in a Server Component and consumed via React 19 `use()` inside `<Suspense>` |
| Flow 2: Internal Server Function (`actions/server-actions.ts`) | `'use server'` module (omit `import 'server-only'` so Client Components can import RPC stubs; mark every exported function `async`) |
| Flow 3, 6, 7: Optional HTTP Endpoint | `src/app/api/[feature]/route.ts` wrapped in `withRouteBoundary` (calls `await connection()`) calling `featureService` directly |
| `CachePort.read()` | Store-backed cache (Redis or KV) or Next.js `unstable_cache` inside `nextjsCachePort.read`, so `service.ts` stays the single cache owner across Flow 1 and Flow 3 |
| `CachePort.invalidateTags(tags, 'immediate')` | `revalidateTag(tag, { expire: 0 })` (immediate expiration plus client refresh in Server Functions, and immediate server expiration in Route Handlers without throwing) |
| `CachePort.invalidateTags(tags, 'stale-while-revalidate')` | `revalidateTag(tag, 'max')` |
| `CachePort.invalidatePath(path)` | `revalidatePath(path)` |

---

## 2. `CachePort` Next.js adapter (`src/lib/cache/nextjs-adapter.ts`)

Both Flow 1 (`actions/server-actions.ts`) and Flow 3 (`route.ts`) call the same `featureService` singleton, which delegates to `entityCache.readDashboard(this.cache, ...)`. Keeping cache execution inside `nextjsCachePort.read` eliminates separate `cached-reads.ts` wrappers and ensures Flow 1 and Flow 3 share one cache entry and one tag list.

Using `revalidateTag(tag, { expire: 0 })` for `'immediate'` mode gives immediate read-your-own-writes expiration and client refresh inside Server Functions while remaining safe inside Route Handlers and webhooks, removing any need for separate action and route cache ports:

```typescript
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
```

Bind the production default in one line inside `src/lib/cache/default.ts` (`export { nextjsCachePort as defaultCachePort } from './nextjs-adapter';`) so `service.ts` imports zero `next/*` modules.

Note on Next.js `'use cache'`: `unstable_cache` and Redis work natively inside `FeatureService` class methods because keys come from `keyParts` and `this` is never serialized, and thrown `BffError` instances keep their class identity. If you opt into `'use cache'` instead, place `'use cache'`, `cacheLife()`, and `cacheTag(...tags)` only on standalone plain async helpers inside `src/app/api/[feature]/cache.ts` (never on class methods) and return serializable result objects for expected errors because `'use cache'` strips custom error classes across its serialization boundary.

---

## 3. Flow 1: Server Loader with React 19 `use()` streaming

### `src/features/[feature]/actions/server-actions.ts` (SSR loader)

```typescript
import 'server-only';

import { cache } from 'react';
import { redirect } from 'next/navigation';

import { featureService } from '@/app/api/[feature]/service';
import type { EntityDashboardOutput } from '@/app/api/[feature]/types';
import { getSession } from '@/lib/auth';

export const loadEntityDashboardAction = cache(async (): Promise<EntityDashboardOutput> => {
  const session = await getSession();
  if (!session?.user?.id) {
    redirect('/sign-in');
  }
  return featureService.getDashboardCached(session.user.id);
});
```

### `src/app/[feature]/page.tsx` and client view

```tsx
// page.tsx (Server Component)
import { Suspense } from 'react';

import { loadEntityDashboardAction } from '@/features/[feature]/actions/server-actions';
import { EntityContent } from '@/features/[feature]/components/entity-content';

export default function EntityPage() {
  const dashboardPromise = loadEntityDashboardAction();

  return (
    <Suspense fallback={<EntitySkeleton />}>
      <EntityContent dashboardPromise={dashboardPromise} />
    </Suspense>
  );
}
```

```tsx
// entity-content.tsx (Client Component)
'use client';

import { use } from 'react';

import type { EntityDashboardOutput } from '@/app/api/[feature]/types';

export function EntityContent({
  dashboardPromise,
}: {
  dashboardPromise: Promise<EntityDashboardOutput>;
}) {
  const dashboard = use(dashboardPromise);
  return <div>{dashboard.items.length} items</div>;
}
```

Create the streamed promise inside the Server Component and pass it as a prop. Creating it inside a Client Component causes repeated fetches when Suspense unmounts and loses the promise reference.

---

## 4. Flow 2: `'use server'` Server Function (`src/features/[feature]/actions/server-actions.ts`)

Composing `parseDto`, `requireSession`, and `withActionBoundary` removes duplicated 400, 401, and 500 response literals while keeping validation and auth explicit at the top of the action. Next.js requires every exported function in a `'use server'` module to be declared `async`:

```typescript
'use server';

import { CreateEntityInputSchema } from '@/app/api/[feature]/dto';
import { featureService } from '@/app/api/[feature]/service';
import { parseDto, requireSession, withActionBoundary } from '@/lib/api/boundary';
import type { ApiResponse } from '@/lib/api/types';
import { getSession } from '@/lib/auth';

const DeleteEntityInputSchema = CreateEntityInputSchema.pick({ itemId: true });

export async function deleteEntityAction(itemId: string): Promise<ApiResponse<null>> {
  return withActionBoundary('app::ServerAction::Feature::Delete::Error', async () => {
    const user = await requireSession(getSession);
    const input = parseDto(DeleteEntityInputSchema, { itemId });

    await featureService.deleteOwnedEntityCached(user.id, input.itemId);
    return { success: true, data: null };
  });
}
```

---

## 5. Flow 3 and 6: `withRouteBoundary` and optional HTTP Route Handler

Create a Route Handler only when Flow 3, 6, or 7 applies. Centralize `await connection()`, `x-request-id` correlation, `BffError` status mapping, and 5xx scrubbing once in `src/lib/api/nextjs-route.ts` so HTTP routes never repeat `try/catch` blocks:

### `src/lib/api/nextjs-route.ts`

```typescript
import 'server-only';

import { connection, NextRequest, NextResponse } from 'next/server';

import { toActionError } from './boundary';
import { BffError } from './errors';
import type { ApiResponse } from './types';

export async function withRouteBoundary<T>(
  logKey: string,
  req: NextRequest,
  fn: (ctx: { requestId: string }) => Promise<{ data: T; status?: number; headers?: HeadersInit }>,
): Promise<NextResponse<ApiResponse<T>>> {
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
  try {
    await connection();
    const { data, status = 200, headers } = await fn({ requestId });
    const responseHeaders = new Headers(headers);
    responseHeaders.set('x-request-id', requestId);
    return NextResponse.json({ success: true, data }, { status, headers: responseHeaders });
  } catch (error) {
    const status = error instanceof BffError ? error.status : 500;
    return NextResponse.json(toActionError(error, logKey, { requestId }), {
      status,
      headers: { 'x-request-id': requestId },
    });
  }
}
```

### `src/app/api/[feature]/route.ts`

Import the `featureService` singleton directly because `nextjsCachePort` uses `revalidateTag(tag, { expire: 0 })` safely in both Server Functions and Route Handlers:

```typescript
import { NextRequest } from 'next/server';

import { parseDto, requireSession } from '@/lib/api/boundary';
import { withRouteBoundary } from '@/lib/api/nextjs-route';
import { getSession } from '@/lib/auth';

import { ListEntitiesQuerySchema } from './dto';
import { featureService } from './service';

export function GET(req: NextRequest) {
  return withRouteBoundary('app::API::Feature::GET::Error', req, async () => {
    const user = await requireSession(getSession);
    const query = parseDto(ListEntitiesQuerySchema, Object.fromEntries(req.nextUrl.searchParams));
    const data = await featureService.getDashboardCached(user.id, query.limit);
    return { data, headers: { 'Cache-Control': 'private, no-store' } };
  });
}
```
