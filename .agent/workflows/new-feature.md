---
description: How to create a new feature following the project's BFF architecture
---

# Feature Architecture Workflow

Follow these steps when implementing a new feature in `canfeed-web`. For full layer contracts, naming conventions, caching rules, and Next.js bindings, consult `src/specs/bff-architecture/README.md` and `src/specs/bff-architecture/naming-convention.md`.

### 0. Implementation Rules
- **Research First**: Do not blindly implement solutions. If in doubt, check `node_modules/next/dist/docs/` or official documentation first.
- **Package Selection**: When choosing external libraries or packages, evaluate:
  - **Security**: Check for known vulnerabilities (`npm audit` or Snyk).
  - **Community**: Prefer widely-used, well-maintained packages with active communities.
  - **Maintenance**: Check last update date, issue response time, and release frequency.
  - **Bundle Size**: Consider impact on bundle size and performance.
  - **Alternatives**: Compare 2 to 3 alternatives before deciding.

### 1. Structure
Split backend BFF modules under `src/app/api/[feature-name]/` and feature UI plus entry actions under `src/features/[feature-name]/`:

```text
src/
├── app/api/[feature-name]/
│   ├── types.ts                # Pure TypeScript interfaces (DAL records + view models; no DB imports)
│   ├── dto.ts                  # Optional: Zod input schemas + plain response mappers (to*View)
│   ├── cache.ts                # Branded CacheTag getters, read helpers, and invalidation
│   ├── dal.ts                  # Server-only: stateless DB/HTTP I/O via runDbQuery or HttpClient
│   ├── service.ts              # Server-only: single FeatureService class + singleton export
│   └── route.ts                # Optional: HTTP route (Flows 3, 6, 7 only; via withRouteBoundary)
└── features/[feature-name]/
    ├── actions/
    │   ├── server-actions.ts   # Flow 1 SSR loaders (server-only) or Flow 2 'use server' RPC mutations
    │   └── client-actions.ts   # Optional: Flow 3 browser fetch wrapper with AbortSignal -> ApiResponse<T>
    ├── components/             # Feature-specific UI components
    └── hooks/                  # Optional: client-side UI hooks
```

**Type Safety**: Strictly avoid `any`. Keep `types.ts` pure interfaces with zero runtime or `@/db` imports (enforced by ESLint).

### 2. Backend Layers (`src/app/api/[feature-name]/`)
- Add `import 'server-only';` at the top of `dal.ts`, `service.ts`, and `cache.ts`.
- **DAL (`dal.ts`)**: Stateless and uncached. Use storage CRUD verbs (`findMany`, `findById`, `create`, `update*`, `deleteOwned`). Compose `runDbQuery` or `HttpClient` via constructor defaults so all errors normalize to `BffError` with `{ cause }`. Never import cache modules or another feature's `dal.ts`.
- **DTO (`dto.ts`)**: Use Zod `*InputSchema` / `*QuerySchema` with `parseDto` (`400`) for untrusted inputs, `*OutputSchema` with `parseUpstreamDto` (`500`) for untrusted third-party responses, and plain TypeScript `to<Entity>Output` mapper functions for trusted database rows returning ISO 8601 UTC timestamps.
- **Service (`service.ts`)**: Export one `FeatureService` class and one singleton (`export const featureService = new FeatureService()`) using positional constructor defaults for DAL, `CachePort`, and sibling service singletons. For cached or invalidating operations, keep pure domain logic in `private <fnName>` and expose public `<fnName>Cached` right below it (always persist before invalidating). Leave uncached methods as normal public methods.
- **HTTP Route (`route.ts`)**: Omit for standard internal CRUD mutations. Create only for Flow 3 concurrent client `GET` reads, Flow 6 external APIs/webhooks, or Flow 7 streams/uploads, composing `withRouteBoundary` and calling `featureService` directly.

### 3. Feature Entry Actions (`src/features/[feature-name]/actions/`)
- Keep only `server-actions.ts` and optional `client-actions.ts` inside `actions/`, and end every exported action function with `Action` (`load*Action`, `create*Action`, `toggle*Action`, `fetch*Action`). Never import `dal.ts` or `cache.ts` directly (enforced by ESLint).
- **Flow 1 SSR loaders (`server-actions.ts`)**: Add `import 'server-only';`, wrap reads in React `cache()`, call `featureService.<fn>Cached(...)` directly, and let `BffError` bubble to the route error boundary.
- **Flow 2 internal mutations (`server-actions.ts`)**: Add `'use server';` (omit `import 'server-only'`), mark every exported function `async`, derive identity on the server, parse untrusted input with `parseDto`, wrap in `withActionBoundary`, call `featureService.<fn>Cached(...)`, and return `ApiResponse<T>`.
- **Flow 3 concurrent client reads (`client-actions.ts`)**: Compose `bffFetch` from `@/lib/api/client-fetch` to call same-origin `/api/...` routes with optional `AbortSignal` and always return `ApiResponse<T>` without throwing. Never call raw `fetch` or server `HttpClient` inside `client-actions.ts` (enforced by ESLint).

### 4. Components & Atomic Design
- **Atomic Decomposition**: Break down feature orchestrators (such as `CommentsSidebar`) into focused units (`CommentItem`, `CommentEmptyState`).
- **Import Boundary**: Components inside `components/` may import only `types.ts`, `dto.ts`, and `actions/{server-actions,client-actions}` (enforced by ESLint).
- **Placement Rules**:
  - **Global Atoms**: Generic UI primitives (`DeviceIcon`) live in `src/components/ui/`.
  - **Local Molecules**: Feature-specific UI (`WorkspaceGroup`) lives in `src/features/[feature-name]/components/`.
- **Composition**: Pass data and callbacks down, keeping child components pure and testable.

### 5. Performance & UX Patterns
- **Streaming with `use(promise)`**: Initiate Flow 1 server loaders unawaited in Server Components and pass the promise into Client Components wrapped in `<Suspense>`, resolving with React 19 `use()`.
- **Snappy UI with `useDeferredValue`**: Wrap search terms or filter inputs in `useDeferredValue` to keep typing responsive.
- **Suspense & Skeletons**: Pair every async feature orchestrator with a dedicated `Skeleton` fallback.

### 6. Side Effects & Stabilization
- **Stable Callbacks**: Use `useEffectEvent` for callbacks invoked inside `useEffect` that should not re-trigger the effect when dependencies change.
- **Preventing Render Loops**: Decouple reactive filter dependencies from reset callbacks using `useEffectEvent`.
- **Abort Superseded Fetches**: Pass `AbortController.signal` into Flow 3 `client-actions.ts` calls and abort previous in-flight requests on filter change or unmount.

### 7. Integration
- Import Flow 1 `server-actions.ts` loaders and feature UI components into `src/app/` route pages.
- Keep `src/app/` pages lean, focusing on routing, metadata, `<Suspense>` boundaries, and layout.
- Use `next/dynamic` for client-only canvas or heavy interactive components.

### 8. Git Workflow & Conventions
- **Atomic Commits**: Stage and commit changes in logical, granular units. Avoid giant "refactor everything" commits.
- **Convention**: Follow [Conventional Commits](https://www.conventionalcommits.org/):
  - `feat(feature-name): add new component`
  - `refactor(feature-name): split dal and service layers`
  - `fix(feature-name): resolve cache invalidation order`
- **Separate Staging**: Stage files individually or in small cohesive groups (`git add path/to/file && git commit -m '...'`).
