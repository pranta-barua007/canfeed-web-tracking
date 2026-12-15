# Security, operations, and testing

Consult this file when configuring authorization tiers, webhooks, streams, timeouts, structured logging, or layer unit tests. Symbol naming rules live in [naming-convention.md](./naming-convention.md).

---

## 1. Authorization tiers

Every entry boundary declares and enforces one explicit tier before calling `service.ts`:

| Tier | Entry boundary rule | Service and DAL rule |
| --- | --- | --- |
| Public | No session required; validate all inputs with a DTO schema and enforce rate limiting | Return strictly public projections; omit private fields in `dto.ts` response mappers |
| Authenticated | Verify server-side session; reject with `401 UNAUTHORIZED` or redirect to `/sign-in` | Receive `userId` and `tenantId` only as explicit parameters from the entry boundary |
| Resource-authorized | Verify session at entry boundary | Scope queries with `WHERE user_id = $1` or verify ownership/role inside `service.ts`; throw `403 FORBIDDEN` or `404 NOT_FOUND` on mismatch |

Never accept `userId`, `authorId`, `role`, or `tenantId` from request bodies, query strings, or Server Function arguments.

---

## 2. Webhooks, streams, and uploads (Flows 6 and 7)

### External webhooks (Flow 6)

- Read the raw request payload bytes or string before JSON parsing.
- Verify the HMAC signature using a constant-time comparison (`crypto.timingSafeEqual`) and check timestamp freshness to prevent replay attacks.
- Parse the verified payload with a Zod DTO schema in `dto.ts`.
- Pass an event idempotency key into `service.ts` so duplicate webhook deliveries converge to the same state.
- Do not require browser session cookies on webhook endpoints.

### Streams, proxies, and binary uploads (Flow 7)

- Validate authentication, URL or path allowlists, content types, and byte limits before reading or streaming bodies.
- For outbound proxies, block private, loopback, link-local, and cloud metadata IPs across every redirect hop, strip application cookies before forwarding upstream, and strip upstream `Set-Cookie` headers from responses.
- Stream large binary bodies through `ReadableStream` with a bounded byte counter instead of buffering whole payloads into memory.
- Set `X-Content-Type-Options: nosniff` on all binary and proxy responses.

---

## 3. Operational guardrails

- **Timeouts.** Set `AbortSignal.timeout()` inside `src/lib/http/client.ts` for every outbound HTTP request. Map `TimeoutError` and `AbortError` to `BffError(504, 'UPSTREAM_TIMEOUT', ..., { cause })`.
- **Retries and idempotency.** Never auto-retry `POST`, `PUT`, `PATCH`, or `DELETE` without an explicit `idempotencyKey`. Allow capped backoff retries (`maxRetries <= 2`) only on idempotent `GET` requests or keyed writes when transient network errors or `502`, `503`, or `504` responses occur.
- **Request correlation.** Read or generate a `requestId` at entry boundaries (`withActionBoundary` or `withRouteBoundary`), attach it to structured error logs, and forward it upstream as `x-request-id` in `HttpClient`.
- **Cancellation.** Accept an optional `AbortSignal` in Flow 3 `actions/client-actions.ts` so superseded search, filter, or pagination fetches abort cleanly.
- **Pagination bounds.** Clamp `limit` inside `dto.ts` (for example `1` to `100`, default `20`). Prefer cursor pagination for large or frequently mutated tables.
- **Root-cause preservation and 5xx scrubbing.** Attach original transport or database errors to `BffError` via `{ cause }` for server logs, and pass caught `BffError` instances through `error.toClientSafePayload()` at terminal boundaries so `cause`, stack traces, SQL errors, and internal upstream messages stay off the wire.

---

## 4. Structured logging taxonomy

Format every structured log event with one consistent key:

```text
<app>::<Layer>::<Domain>::<Action>::<State>
```

| Layer | Include HTTP verb | Example |
| --- | --- | --- |
| DAL | No, log transport state | `app::DAL::Entity::List::TransportError` |
| Service | No | `app::Service::Entity::Delete::Start` |
| Server Loader | No | Errors propagate to framework error boundary |
| Server Function | No | `app::ServerAction::Entity::Delete::Error` |
| HTTP Route | Yes, HTTP method | `app::API::Entity::GET::Error` |
| Client-Action | Yes, HTTP method | `app::ClientActions::Entity::List::GET::Failed` |

Include `requestId` in boundary and transport log payloads when present. Never log session tokens, cookies, passwords, API keys, or unmasked PII.

---

## 5. Per-layer behavioral testing contract

Test each layer through its public interface rather than asserting internal private calls. Mirror `src/` in tests by placing backend tests (`dal`, `dto`, `service`, `route`) under `src/__tests__/api/[feature]/`, feature action and UI tests under `src/__tests__/features/[feature]/`, and shared utility tests under `src/__tests__/lib/`:

| Layer | Test setup | Required assertions |
| --- | --- | --- |
| `src/lib/api/boundary.ts` | Run with valid/invalid inputs and upstreams | `parseDto` throws `400 VALIDATION_ERROR` with safe `details`; `parseUpstreamDto` throws `500 INTERNAL_FATAL` scrubbed on the wire; `withActionBoundary` scrubs 5xx errors |
| `src/lib/http/client.ts` and `src/lib/db/query.ts` | Mock `fetch` or throw DB driver codes once | Timeout -> `504 UPSTREAM_TIMEOUT`; network/DB failure -> `503 UPSTREAM_FAILURE`; unique violation -> `409 CONFLICT`; malformed JSON -> `500 INTERNAL_FATAL`; non-2xx -> matching `BffError` status; `cause` preserved without leaking in `toClientSafePayload()`; `x-request-id` forwarded; non-idempotent writes never retried |
| `dal.ts` | Inject stub `HttpClient` or mock DB client | Correct paths, `encodeURIComponent` escaping, query filters, and request payloads without re-testing transport plumbing |
| `service.ts` | Instantiate `new FeatureService(mockDal, noopCachePort, mockRecService)` or pass a spy `CachePort` | Domain rules and `dto.ts` mapping; `404`/`403` ownership rejection; `Promise.allSettled` partial degradation; `cache.read` tags and `cache.invalidateTags` calls on write and skipped on write failure |
| `actions/server-actions.ts` and `route.ts` | Inject or mock session and service | Missing session -> `401` / `UNAUTHORIZED`; invalid DTO -> `400` / `VALIDATION_ERROR`; 4xx `BffError` returned safely; 5xx `BffError` and unknown errors scrubbed via `withActionBoundary` / `withRouteBoundary`; webhook invalid signature -> `401` |
| `src/lib/api/client-fetch.ts` | Mock `fetch` once | Query serialization (including `Date`), `AbortSignal` forwarding, non-JSON 502/504 handling, `AbortError` -> `ABORTED`, network throw -> `UPSTREAM_FAILURE` without throwing |
| `actions/client-actions.ts` | Mock `fetch` or `bffFetch` | Correct `/api/[feature]` path, serialized query parameters, and `AbortSignal` forwarding without re-testing transport plumbing |

---

## 6. Structural enforcement (TypeScript and ESLint)

Encode separation of concerns and DRY boundaries in the compiler and linter rather than relying on code review alone:

- **Branded `CacheTag` in TypeScript.** Because `CachePort` accepts only `readonly CacheTag[]` from `src/lib/cache/tags.ts`, inline tag strings fail typecheck automatically.
- **Built-in ESLint 9 flat-config boundary rules.** Add file-scoped blocks using core ESLint rules with zero extra plugins:

```javascript
// eslint.config.mjs (excerpt; replace src/api/** with src/app/api/** in Next.js)
export default [
  {
    files: ['src/api/**/dal.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Compose HttpClient from @/lib/http/client instead of raw fetch.' }],
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['next/*', 'react', 'react/*'], message: 'DAL must stay framework-agnostic.' },
          { group: ['@/lib/cache/*', './cache', '../**/cache', '@/api/*/cache'], message: 'DAL stays uncached; move caching to service.ts.' },
          { group: ['@/lib/api/client-fetch'], message: 'DAL must compose HttpClient from @/lib/http/client, not browser bffFetch.' },
          { group: ['@/api/*/dal'], message: 'Do not import another feature DAL directly.' },
        ],
      }],
    },
  },
  {
    files: ['src/api/**/service.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['next/*', 'react', 'react/*'], message: 'Service must stay framework-agnostic; inject CachePort instead.' },
          { group: ['@/api/*/dal'], message: 'Compose another feature via its service.ts, never its dal.ts.' },
        ],
      }],
    },
  },
  {
    files: [
      'src/features/**/actions/server-actions.ts',
      'src/features/**/actions/client-actions.ts',
      'src/api/**/route.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['./dal', '../dal', '@/api/*/dal'], message: 'Entry boundaries must call service.ts, never dal.ts directly.' },
          { group: ['./cache', '../cache', '@/api/*/cache', '@/lib/cache/tags'], message: 'Entry boundaries must delegate data caching and tag invalidation to service.ts.' },
        ],
      }],
    },
  },
  {
    files: ['src/features/**/actions/client-actions.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Use bffFetch from @/lib/api/client-fetch instead of raw fetch in client-actions.ts.' }],
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['@/api/*/service', '@/api/*/dal', '@/api/*/cache'], message: 'client-actions.ts runs in the browser and must call HTTP routes via bffFetch, never server modules.' },
          { group: ['@/lib/http/client'], message: 'Use bffFetch from @/lib/api/client-fetch in browser code; @/lib/http/client is for server DALs.' },
        ],
      }],
    },
  },
  {
    files: ['src/features/**/components/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['@/api/*/dal', '@/api/*/service', '@/api/*/cache', '../dal', '../service', '../cache'], message: 'UI components may import only types, dto, and actions/{server-actions,client-actions}.' },
        ],
      }],
    },
  },
  {
    files: ['src/api/**/types.ts', 'src/features/**/types.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['./dal', './service', './cache', './route', './actions/*', '@/db', '@/db/*'], message: 'types.ts must stay pure interfaces with zero runtime or database schema imports.' },
        ],
      }],
    },
  },
];
```
