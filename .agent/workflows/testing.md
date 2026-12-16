---
description: Rules for testing the application, focusing on BFF layer boundaries, business logic, and user behavior.
---

# Testing Rules & Workflow

Follow these rules when writing tests for `canfeed-web`. Our goal is maximum confidence with minimum maintenance, focusing on **Layer Contracts**, **Business Logic**, and **User Behavior**. See `src/specs/bff-architecture/security-and-ops.md` and `src/specs/bff-architecture/naming-convention.md` for the full per-layer testing and naming contracts.

## 1. Core Principles

- **Analyze Duty First**: Before writing a test, identify the file's single responsibility. Avoid unnecessary mocks (such as mocking the database in an action test or mocking `next/cache` in a service test). Test the layer's real contract through its public interface.
- **Test Logic, Not Libs**: Do not test external libraries (shadcn/ui, Radix, Lucide, Drizzle internals). Test our usage and behavior.
- **Research First**: Check official Bun test, React Testing Library, Playwright, or Next.js docs before introducing new test patterns.
- **No Any**: Strictly avoid `any` in tests. Use proper types, typed fakes, or direct `vi.fn()`/`mock()` references.
- **Package Selection**: Evaluate security, community maintenance, bundle/CI cost, and alternatives before adding testing packages.
- **Centralized Tests**: Keep all tests under `src/__tests__/`, mirroring `src/lib/`, `src/app/api/`, and `src/features/` directly (`src/__tests__/lib/`, `src/__tests__/api/`, and `src/__tests__/features/`).
- **The Testing Trophy**:
  - **Static**: TypeScript (`npx tsc --noEmit`) plus ESLint boundary rules (`bun run lint`).
  - **Unit**: Shared `src/lib/*` infrastructure, DAL contracts, `dto.ts` mappers, and `Service` business logic plus cache invalidation.
  - **Integration**: Actions, Route Handlers, Client Actions, and Component interactions with `bun test` and React Testing Library.
  - **E2E**: Critical user journeys in Playwright only.

## 2. Directory Structure

Place tests in `src/__tests__/`, mirroring the BFF layout:

```text
src/
├── lib/
│   └── ...
├── app/api/[feature-name]/
│   ├── dal.ts
│   ├── dto.ts
│   ├── service.ts
│   └── route.ts                            # Optional (Flows 3, 6, 7)
├── features/[feature-name]/
│   ├── actions/
│   │   ├── server-actions.ts
│   │   └── client-actions.ts               # Optional (Flow 3)
│   └── components/
└── __tests__/
    ├── lib/
    │   └── bff-infrastructure.test.ts
    ├── api/[feature-name]/
    │   ├── service.test.ts                 # DAL (stub DB/HTTP) + Service (mock DAL + spy CachePort) + DTO mappers
    │   └── route.test.ts                   # Optional: route.ts status codes, headers, 5xx scrubbing
    └── features/[feature-name]/
        ├── actions/
        │   ├── server-actions.test.ts      # actions/server-actions.ts validation, auth/identity, 5xx scrubbing
        │   └── client-actions.test.ts      # Optional: actions/client-actions.ts path, query params, AbortSignal
        └── components/
            └── FeatureView.test.tsx
```

## 3. What to Test

### Shared Infrastructure (`src/lib/*`)
- Test `BffError` `cause` preservation and 5xx scrubbing once.
- Test `requireSession`, `parseDto`, `parseUpstreamDto`, `withActionBoundary`, `bffFetch` (query serialization, non-JSON 502 handling, `AbortError`, offline), `createHttpClient` (timeouts, idempotent-only retries, `x-request-id`), `runDbQuery` (Postgres codes), `tags.ts`, and `createNextjsCachePort` once.

### DAL, DTO Mappers, and Service (`src/app/api/[feature-name]/`)
- **DAL (`dal.ts`)**: Inject a stub DB or `HttpClient` via constructor (no `mock.module('@/db', ...)`) and verify queries, escaping, and `BffError` translation.
- **DTO (`dto.ts`)**: Assert response mappers (`to*Output`) produce ISO 8601 UTC timestamps and omit private fields.
- **Service (`service.ts`)**: Instantiate `new FeatureService(mockDal, spyCache, mockSiblingService)` with plain fakes and zero module mocking. Assert domain rules, `404`/`403` errors, partial degradation, `cache.read` tags, and post-write `cache.invalidateTags` calls (including skipping invalidation on write failure).

### Entry Boundaries (`actions/server-actions.ts`, `route.ts`, `actions/client-actions.ts`)
- **Server Actions and Routes**: Spy on `auth.api.getSession` and the service singleton with `vi.spyOn` (restored in `afterEach`) rather than `mock.module` on internal app modules so bare `bun test` stays isolated. Assert invalid DTO returns `400 VALIDATION_ERROR` without calling service, server-derived identity ignores spoofed client IDs, 4xx `BffError` passes safely, and 5xx or unknown errors scrub to `INTERNAL_FATAL`.
- **Client Actions**: Verify path, query serialization, and `AbortSignal` forwarding through `bffFetch` without duplicating transport plumbing tests.

### Components (`components/`)
- **Integration over Unit**: Test how feature orchestrators behave when actions or client-actions resolve or fail.
- **Accessibility & Roles**: Prefer `getByRole`, `getByLabelText`, and visible text over `data-testid`.
- **No Snapshot Testing**: Assert visible UI state instead of brittle snapshots.

## 4. Tooling & Commands

### Bun Test + React Testing Library (Unit & Integration)
- **Config**: `bunfig.toml` preloads `src/__tests__/setup.ts` and excludes `src/__tests__/e2e/**`.
- **Scope**: `src/__tests__/api/**`, `src/__tests__/features/**`, and `src/__tests__/lib/**`.
- **Isolation**: Always run with `--isolate` (`bun run test`) so `mock.module` overrides never leak across test files.
- Run: `bun run test`

### Playwright (E2E)
- **Scope**: Full pages, workspace interactions, async Server Components, and critical database mutations (`src/__tests__/e2e/**`).
- **CI**: `.github/workflows/ci.yml` runs `quality` (migrations check, typecheck, lint, Bun tests) and `build` in parallel, then `e2e` applies committed Drizzle migrations (`bun run db:mig`) to an ephemeral PostgreSQL service, boots the built `.next` artifact, runs Playwright, and uploads `playwright-report/`.
- Run: `bun run test:e2e`

## 5. Avoid These Pitfalls

- Do not test private methods directly (test public `<fnName>Cached` or public methods).
- Do not mock the database inside `server-actions.test.ts` or `route.test.ts`.
- Do not test CSS classes or third-party UI library internals.
- Do not call `mock.module` on internal app modules (`service.ts`, `actions/*`, `auth.ts`) when `vi.spyOn` on the exported singleton or `globalThis.fetch` avoids global module registry leakage under bare `bun test`.
