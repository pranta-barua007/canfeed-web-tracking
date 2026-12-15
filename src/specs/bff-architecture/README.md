# BFF architecture specification

A framework-independent Backend-For-Frontend data layer specification for full-stack TypeScript web applications. Code snippets in this folder are illustrative TypeScript examples; bind them to your target framework through thin adapters.

## Document map

Read only the file that matches the decision in front of you:

- [shared-infrastructure.md](./shared-infrastructure.md) when setting up or editing shared `src/lib/*` utilities (`ApiResponse<T>`, `BffError`, `boundary.ts`, `client-fetch.ts`, `HttpClient`, `runDbQuery`, or `TransactionRunner`).
- [layers.md](./layers.md) when designing or editing per-feature `types.ts`, `dto.ts`, `dal.ts`, `service.ts`, or entry boundaries.
- [naming-convention.md](./naming-convention.md) when naming files, Input/Output DTOs, DAL CRUD methods, Service `*Cached` methods, and `*Action` entry points.
- [caching.md](./caching.md) when adding cached reads, cache tags, hierarchical invalidation, `CachePort`, or HTTP `Cache-Control` headers.
- [security-and-ops.md](./security-and-ops.md) when wiring auth tiers, webhook signatures, streams or uploads, retries, request correlation, timeouts, logging, layer tests, or ESLint boundary enforcement.
- [adapters/nextjs.md](./adapters/nextjs.md) when binding these contracts to Next.js App Router and React 19.

---

## 1. Core invariants

1. **Use native `async/await` with `BffError`.** Throw typed `BffError` exceptions for operational failures instead of monadic wrapper types.
2. **Create HTTP endpoints only when HTTP semantics are required.** Call `Service` directly from server-side read loaders and internal Server Functions (RPC mutations) by default. Expose a REST or HTTP route handler only when Section 2 requires one.
3. **Keep `Service` and `DAL` framework-agnostic.** Neither layer imports framework HTTP types, request headers, cookies, or framework cache APIs. Pass explicit primitives such as `userId`, `tenantId`, `cursor`, and injected ports (`CachePort`, `Dal`) from the entry boundary.
4. **Enforce one error translation boundary with root-cause preservation.** The DAL normalizes upstream HTTP or database errors into `BffError` with `{ cause }` attached for server logs. The service lets DAL errors propagate and throws `BffError` only for domain rules. Terminal entry boundaries strip `cause`, scrub 5xx errors, and return client-safe payloads.
5. **Centralize and type-brand cache tags.** Never write inline cache-tag string literals. `src/lib/cache/tags.ts` is the only module that produces branded `CacheTag` values, so inline strings fail TypeScript compilation.
6. **Derive identity only at the server boundary.** Extract `userId`, `tenantId`, and roles from verified server sessions or signed webhooks. Pass them as explicit service arguments.
7. **Bound and correlate all external I/O.** Apply `AbortSignal.timeout()`, `x-request-id` propagation, and idempotent-only retries inside `src/lib/http/client.ts`, clamp pagination limits in `dto.ts`, and enforce byte and MIME caps on uploads and streams.
8. **Prefer composition over inheritance and enforce boundaries mechanically.** Inject shared helpers (`HttpClient`, `runDbQuery`, `TransactionRunner`, `CachePort`, `requireSession`, `parseDto`, and terminal error helpers) as plain optional arguments. Cross-feature calls go through another feature's `service.ts`, `cache.ts`, `types.ts`, or `dto.ts`, never its `dal.ts`. Entry boundaries never import `dal.ts` or `cache.ts` directly. Enforce these boundaries with built-in ESLint rules in [security-and-ops.md](./security-and-ops.md).

---

## 2. Standard BFF flows

```text
                       ┌── 1. Server Read ───────> Server Loader ────────────────────────┐
                       ├── 2. Internal Mutation ─> Server Function / RPC (default) ──────┤
                       ├── 3. Client GET / Poll ─> Client Transport -> HTTP Endpoint ────┼──> Service ──> DAL(s)
  Caller / Browser ────┼── 4. Aggregation ───────> Any entry above ──────────────────────┤    (rules,     (HTTP or DB)
                       ├── 5. Cached Read ───────> Service + Cache Tag Registry ─────────┤     fan-out,
                       ├── 6. External Webhook ──> HTTP Endpoint (signature auth) ───────┤     invalidate)
                       └── 7. Stream / Binary ───> HTTP Endpoint (stream / multipart) ───┘
```

| Flow | Trigger and use case | Entry point | Needs HTTP endpoint | Cache ownership |
| --- | --- | --- | --- | --- |
| 1. Server read | Initial page render, search-indexed pages, server-streamed data | `actions/server-actions.ts` | No | Per-request dedup in server action; data cache in `service.ts` |
| 2. Internal mutation | Create, update, toggle, delete, form submit inside the app | `actions/server-actions.ts` | No | Tag invalidation in `service.ts` via `CachePort`; optional route refresh in boundary |
| 3. Client concurrent read | Post-load search, filters, polling, HTTP-cached client `GET` | `actions/client-actions.ts` + HTTP route | Yes | HTTP `Cache-Control` in HTTP route; data cache in `service.ts` |
| 4. Multi-source aggregation | Combining two or more sources into one view with partial degradation | `service.ts` via Flows 1 to 3 | Only if Flow 3 | Composed cache in `service.ts` tagged with every constituent feature tag |
| 5. Cached read | Shared public catalog or user-keyed read reused across requests | `service.ts` | Only if Flow 3 | Read and invalidation strictly inside `service.ts` via `cache.ts` |
| 6. External webhook or API | Webhooks, OAuth callbacks, mobile apps, partner REST callers | HTTP route | Yes | Service invalidates tags via `CachePort` on state change |
| 7. Stream, binary, or upload | SSE, reverse proxies, file downloads, multipart uploads | HTTP route | Yes | Stream passthrough; explicit `Cache-Control` and byte caps |

### When an HTTP endpoint is justified

Create an HTTP route handler only when at least one condition holds:
- An external caller, webhook sender, OAuth provider, or non-browser client needs a public URL.
- Browser clients need concurrent `GET` reads, polling, or HTTP/CDN cache semantics that `POST`-based Server Functions do not provide.
- The exchange requires `ReadableStream`, Server-Sent Events, custom HTTP status codes or headers, or large multipart uploads.

For standard in-app mutations, call `featureService` from `service.ts` directly inside `actions/server-actions.ts` instead of creating a route handler and a browser `fetch()` wrapper.

---

## 3. Directory layout and layer contract

```text
src/
├── api/                                # BFF backend modules per feature (in Next.js: src/app/api/)
│   └── [feature]/
│       ├── types.ts                    # Pure TypeScript interfaces (raw DAL + UI view models)
│       ├── dto.ts                      # Optional: Zod input schemas and plain response DTO mappers
│       ├── cache.ts                    # Feature tag getters, cached read helpers, and invalidation
│       ├── dal.ts                      # Server-only: thin HTTP or DB calls composed with HttpClient / runDbQuery
│       ├── service.ts                  # Server-only: FeatureService class + singleton export (rules, cache, invalidation)
│       └── route.ts                    # Optional: HTTP endpoint (Flows 3, 6, 7 only)
├── features/
│   └── [feature]/
│       ├── actions/
│       │   ├── server-actions.ts       # Flow 1 SSR loaders + Flow 2 internal Server Functions -> ApiResponse<T>
│       │   └── client-actions.ts       # Optional: Flow 3 browser fetch wrapper -> ApiResponse<T>
│       ├── components/                 # UI components rendering display-ready view models
│       └── hooks/                      # Optional: client-side UI hooks
└── lib/
    ├── api/
    │   ├── types.ts                    # ApiResponse<T>, PaginatedData<T>, ApiError
    │   ├── errors.ts                   # BffError, ErrorCode, GENERIC_INTERNAL_ERROR
    │   ├── boundary.ts                 # requireSession, parseDto, withActionBoundary, toActionError
    │   └── client-fetch.ts             # Shared browser bffFetch helper (never throws -> ApiResponse<T>)
    ├── http/
    │   └── client.ts                   # Shared server HttpClient for DALs (timeout, retries, requestId, throws BffError)
    ├── db/
    │   └── query.ts                    # Shared runDbQuery wrapper + TransactionRunner port
    └── cache/
        ├── tags.ts                     # Central resource-name union and tag-key builders
        └── port.ts                     # Framework-agnostic CachePort interface + adapter
```

### Single layer contract table

| Layer | Location | Runtime scope | Auth and validation | Cache responsibility | Error contract |
| --- | --- | --- | --- | --- | --- |
| `types.ts` | `api/[feature]/` | Isomorphic types | None | None | None |
| `dto.ts` | `api/[feature]/` | Shared schema and mapper | Defines Zod schemas for untrusted boundaries and plain mappers for trusted DB rows | None | None |
| `cache.ts` | `api/[feature]/` | Server | None | Exports typed feature tags, read helpers, and invalidation | None |
| `dal.ts` | `api/[feature]/` | Server only | Encodes URLs, binds SQL params | None, stateless uncached I/O only | Composes `HttpClient` or `runDbQuery`; always throws `BffError` |
| `service.ts` | `api/[feature]/` | Server only | Enforces domain rules, ownership, optional upstream DTO check | Single owner of all data cache reads and write tag invalidation via `this.cache` + `cache.ts` | Lets DAL `BffError` propagate; throws domain `BffError` |
| `route.ts` | `api/[feature]/` | Server HTTP | Verifies session or webhook signature and input | HTTP `Cache-Control`, `ETag`, `Vary` | Terminal `withRouteBoundary`; returns HTTP response or stream |
| `server-actions.ts` | `features/[feature]/actions/` | Server SSR / RPC | Verifies session; redirects on gated SSR reads; parses untrusted RPC input | Per-request dedup on SSR reads; optional path refresh | Bubbles `BffError` on SSR reads; terminal `withActionBoundary` on RPC mutations |
| `client-actions.ts` | `features/[feature]/actions/` | Browser | Passes `AbortSignal` | None | Composes `bffFetch`; always returns `ApiResponse<T>` without throwing |

---

## 4. Agent implementation checklist

Run these steps in order when building or reviewing a feature:

1. Pick the required flows from Section 2. Omit `route.ts` and `actions/client-actions.ts` unless Flow 3, 6, or 7 applies.
2. Define `types.ts`, add `dto.ts` if validating inputs or untrusted upstreams, and register the resource name in `src/lib/cache/tags.ts` plus `src/api/[feature]/cache.ts` if cached.
3. Implement `dal.ts` inside `src/api/[feature]/` with timeouts, parameter encoding, and `BffError` translation per [layers.md](./layers.md).
4. Implement `service.ts` inside `src/api/[feature]/` as a single `FeatureService` class plus singleton export (`featureService`) using positional constructor defaults for DALs, `CachePort`, and sibling service singletons per [layers.md](./layers.md) and [caching.md](./caching.md).
5. Wire the entry boundary (`features/[feature]/actions/server-actions.ts`, optional `features/[feature]/actions/client-actions.ts`, or optional `api/[feature]/route.ts`) per [layers.md](./layers.md) and [security-and-ops.md](./security-and-ops.md).
6. Add behavioral tests per layer as defined in [security-and-ops.md](./security-and-ops.md).

### Completion criteria

- [ ] All backend BFF modules (`types.ts`, `dto.ts`, `cache.ts`, `dal.ts`, `service.ts`, and optional `route.ts`) live under `api/[feature]/`, while `features/[feature]/actions/` contains only `server-actions.ts` and optional `client-actions.ts`.
- [ ] Every symbol follows [naming-convention.md](./naming-convention.md): Input/Output names in `dto.ts`, CRUD verbs in `dal.ts`, `private <fnName>` plus public `<fnName>Cached` in `service.ts`, and `<fnName>Action` in `actions/`.
- [ ] No HTTP route handler exists for pure internal CRUD mutations; `actions/server-actions.ts` calls `featureService` directly.
- [ ] `dal.ts` composes `HttpClient` or `runDbQuery` instead of repeating raw `fetch` or DB `try/catch` blocks, never imports `CachePort` or `cache.ts`, and is never imported by another feature or entry boundary.
- [ ] `service.ts` exports a single `FeatureService` class plus `featureService` singleton with positional constructor defaults, keeps cached/invalidating domain logic in `private <fnName>` paired with public `<fnName>Cached`, delegates pure record-to-view mapping to `dto.ts` returning ISO 8601 UTC timestamps, and owns all data cache reads and write tag invalidation via `cache.ts` and `this.cache`.
- [ ] `service.ts` and `dal.ts` import zero framework HTTP or framework cache modules, and `actions/server-actions.ts`, `actions/client-actions.ts`, and `route.ts` import zero `dal.ts` or `cache.ts` modules, enforced by ESLint boundary rules.
- [ ] Zero inline cache-tag strings exist; `CachePort` accepts only branded `CacheTag` values produced by `src/lib/cache/tags.ts`.
- [ ] Every external HTTP call runs through `HttpClient` with `AbortSignal.timeout()`, `x-request-id` propagation, idempotent-only retries, and `encodeURIComponent()` on dynamic URL segments.
- [ ] Every entry boundary composes `requireSession`, `parseDto`, and `withActionBoundary` or a framework `withRouteBoundary` helper so auth, validation, request correlation, and 5xx scrubbing follow one code path.
- [ ] Every mutation in `service.ts` invalidates all affected cache tag tiers and cross-feature tags via `CachePort`, and multi-step database writes run atomically through a DAL transaction or `TransactionRunner`.
- [ ] Unit tests cover `HttpClient` and `runDbQuery` once, DAL URL/query contracts with stubbed clients, Service rules and invalidation calls, and entry-boundary auth, validation, and 5xx scrubbing.
