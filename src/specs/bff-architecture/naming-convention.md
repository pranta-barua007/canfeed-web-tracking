# Naming conventions

Consult this file when naming files, schemas, types, DAL queries, service methods, cache helpers, and entry actions across the BFF architecture. Consistent names make each layer's responsibility and error contract obvious at every call site.

---

## 1. File naming by layer

| Layer | Canonical path | Notes |
| --- | --- | --- |
| Shared types | `src/api/[feature]/types.ts` | Pure TypeScript interfaces only (`src/app/api/[feature]/types.ts` in Next.js) |
| Schemas and mappers | `src/api/[feature]/dto.ts` | Zod Input/Output schemas plus plain DB-to-Output mappers |
| Cache helpers | `src/api/[feature]/cache.ts` | Feature cache tags, `read*` helpers, and `invalidate` |
| Data Access Layer | `src/api/[feature]/dal.ts` | Stateless DB or HTTP storage adapter |
| Service | `src/api/[feature]/service.ts` | Single `<Feature>Service` class plus `<feature>Service` singleton |
| HTTP route | `src/api/[feature]/route.ts` | Optional (Flows 3, 6, and 7 only) |
| Server actions | `src/features/[feature]/actions/server-actions.ts` | Flow 1 SSR loaders and Flow 2 internal Server Functions |
| Client actions | `src/features/[feature]/actions/client-actions.ts` | Optional Flow 3 browser reads via `bffFetch` |
| Backend tests | `src/__tests__/api/[feature]/{service,route}.test.ts` | Mirrors `src/api/[feature]/` (`src/app/api/[feature]/` in Next.js) |
| Feature tests | `src/__tests__/features/[feature]/{actions,components}/*.test.{ts,tsx}` | Mirrors `src/features/[feature]/` |
| Shared lib tests | `src/__tests__/lib/*.test.ts` | Mirrors `src/lib/` |

---

## 2. Symbol naming table

| Layer | Naming rule | Examples |
| --- | --- | --- |
| `types.ts` (raw DAL) | `<Entity>Record`, `<Entity>With<Relation>Record`, `Find<Entities>Query`, `Create<Entity>DalInput` | `CommentRecord`, `CommentWithAuthorRecord`, `FindCommentsQuery` |
| `types.ts` (response) | `<Entity>Output` for single items; `<Feature><View>Output` for aggregates | `CommentOutput`, `EntityDashboardOutput` |
| `dto.ts` (input schemas) | `<Action><Entity>InputSchema` + `<Action><Entity>Input`; `<List><Entities>QuerySchema` + `<List><Entities>Query` | `CreateCommentInputSchema`, `ToggleResolveCommentInputSchema`, `ListCommentsQuerySchema` |
| `dto.ts` (output schemas) | `<Entity>OutputSchema` / `<Entities>OutputSchema` for untrusted third-party responses parsed via `parseUpstreamDto` (`500 INTERNAL_FATAL`) | `CommentOutputSchema`, `CommentsOutputSchema` |
| `dto.ts` (plain mappers) | `to<Entity>Output(record)` for trusted internal DB rows (zero Zod overhead) | `toCommentOutput`, `toEntityOutput` |
| `dal.ts` | Storage CRUD verbs: `findById`, `findMany`, `findBy<Field>`, `find<Stats>`, `count*`, `exists*`, `create*`, `update*`, `delete*`, `deleteOwned`; export singleton `<feature>Dal` | `findMany`, `findUrlCommentStats`, `create`, `updateResolution`, `deleteOwned` |
| `service.ts` | Domain use-case verbs on `<Feature>Service` + `<feature>Service` singleton; cached or invalidating methods pair `private <verb><Domain>` with public `<verb><Domain>Cached`; uncached methods stay plain public `<verb><Domain>` | `listCommentsCached`, `createCommentCached`, `updateCommentResolutionCached`, `getGroupedWorkspacesCached` |
| `cache.ts` | `<entity>CacheTags` + `<entity>Cache` with `read*` and `invalidate` | `commentCacheTags`, `commentCache.readList`, `commentCache.invalidate` |
| `actions/server-actions.ts` | Every exported function ends with `Action`: `load<Resource>Action` for Flow 1 SSR reads; `<verb><Resource>Action` for Flow 2 mutations | `loadGroupedWorkspacesAction`, `createCommentAction`, `toggleResolveCommentAction` |
| `actions/client-actions.ts` | Every exported function ends with `Action`: `fetch<Resource>Action` for Flow 3 browser reads via `bffFetch` | `fetchCommentsAction` |
| `route.ts` | Standard HTTP verb exports only | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` |

---

## 3. Core naming rules

1. **DAL speaks storage CRUD, Service speaks domain intent.** DAL methods use storage verbs (`findMany`, `findById`, `create`, `updateResolution`, `deleteOwned`) and return `null` or `[]` when missing rather than throwing `404`. Service methods use domain verbs (`getDashboardCached`, `updateCommentResolutionCached`), enforce business and ownership rules, throw `404` or `403`, and own caching and invalidation.
2. **Input versus Output separation in `dto.ts`.** Client input schemas end with `InputSchema` or `QuerySchema` and run through `parseDto` (`400 VALIDATION_ERROR`). Untrusted third-party response schemas end with `OutputSchema` and run through `parseUpstreamDto` (`500 INTERNAL_FATAL`). Trusted internal database rows use plain `to<Entity>Output` mapper functions so internal reads avoid Zod overhead and never return `400`.
3. **Every action export ends with `Action`.** Both `actions/server-actions.ts` (`load*Action`, `create*Action`, `toggle*Action`, `delete*Action`) and `actions/client-actions.ts` (`fetch*Action`) end with `Action`, distinguishing entry-boundary adapters from service methods (`*Cached`) and DAL methods (`find*`, `create`, `update*`, `delete*`) at every import site.
4. **Private pure logic plus public `<fnName>Cached` in `service.ts`.** When a service operation reads from or invalidates a cache, keep the pure domain method `private <fnName>` and expose public `<fnName>Cached` right below it. Leave operations that neither read nor invalidate cache as plain public methods.
