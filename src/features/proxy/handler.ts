import { fetchUpstream, readBoundedText, type FetchFn } from "./fetch-upstream";
import { rewriteCss } from "./rewriters/css";
import { rewriteHtml } from "./rewriters/html";
import { buildScriptErrorFallback, rewriteJs } from "./rewriters/js";
import { serializeClientBridge } from "./runtime/serialize";
import {
  ALLOWED_PROXY_METHODS,
  buildProxyResponseHeaders,
  checkRateLimit,
  isAllowedProxyMethod,
  MAX_REWRITE_BYTES,
  type DnsLookupFn,
} from "./security";
import { isResourceClass, PROXY_V3_PATH, type ResourceClass } from "./types";

export type ProxyHandlerDeps = {
  lookupFn?: DnsLookupFn;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  maxRewriteBytes?: number;
  disableRateLimit?: boolean;
  nowFn?: () => number;
};

const NO_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);
const CORS_ALLOW_HEADERS = "Content-Type, Accept, Range";

function cancelBodyQuietly(body: ReadableStream<Uint8Array> | null): void {
  if (body !== null) {
    void body.cancel().catch(() => undefined);
  }
}

function jsonErrorResponse(
  status: number,
  code: string,
  message: string,
  extraHeaders?: Record<string, string>
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers,
  });
}

function getClientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded !== null) {
    const firstIp = forwarded.split(",", 1)[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }
  return "local";
}

async function readBoundedPostBody(
  req: Request,
  maxBytes: number
): Promise<
  { ok: true; body: ArrayBuffer | null } | { ok: false; response: Response }
> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const trimmed = contentLengthHeader.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      cancelBodyQuietly(req.body);
      return {
        ok: false,
        response: jsonErrorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          "Request body exceeds maximum allowed size."
        ),
      };
    }
  }

  if (req.body === null) {
    const buffer = await req.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      return {
        ok: false,
        response: jsonErrorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          "Request body exceeds maximum allowed size."
        ),
      };
    }
    return { ok: true, body: buffer.byteLength > 0 ? buffer : null };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          response: jsonErrorResponse(
            413,
            "PAYLOAD_TOO_LARGE",
            "Request body exceeds maximum allowed size."
          ),
        };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return {
      ok: false,
      response: jsonErrorResponse(400, "INVALID_BODY", "Failed to read request body."),
    };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: true, body: null };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body: merged.buffer };
}

function normalizeStatus(status: number): number {
  return status >= 200 && status < 600 ? status : 200;
}

function parseSafeOrigin(protocol: string, rawHost: string): string | null {
  const proto = protocol.trim().toLowerCase();
  if (proto !== "http" && proto !== "https") {
    return null;
  }
  const host = rawHost.trim();
  if (host.length === 0 || /[\s/\\@?#]/.test(host)) {
    return null;
  }
  try {
    const parsed = new URL(`${proto}://${host}`);
    if (
      parsed.pathname !== "/" ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0 ||
      parsed.username.length > 0 ||
      parsed.password.length > 0
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getProxyOrigin(req: Request, requestUrl: URL): string {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",", 1)[0];
  const fallbackProto = requestUrl.protocol.replace(/:$/, "");
  const proto = forwardedProto?.trim() || fallbackProto;
  const host = req.headers.get("host");
  if (host !== null) {
    const origin = parseSafeOrigin(proto, host);
    if (origin !== null) {
      return origin;
    }
  }
  return requestUrl.origin;
}

// TODO(security): Enforce Better Auth session and CSRF checks when workspace previews move behind authentication.
export async function handleProxyRequest(
  req: Request,
  deps?: ProxyHandlerDeps
): Promise<Response> {
  const requestUrl = new URL(req.url);
  const proxyOrigin = getProxyOrigin(req, requestUrl);
  const method = req.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": proxyOrigin,
        "access-control-allow-methods": ALLOWED_PROXY_METHODS.join(", "),
        "access-control-allow-headers": CORS_ALLOW_HEADERS,
        vary: "Origin",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (!isAllowedProxyMethod(method)) {
    return jsonErrorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed");
  }

  if (!deps?.disableRateLimit) {
    const rateLimit = checkRateLimit(
      getClientKey(req.headers),
      deps?.nowFn?.()
    );
    if (!rateLimit.allowed) {
      return jsonErrorResponse(429, "RATE_LIMITED", "Rate limit exceeded.", {
        "retry-after": String(rateLimit.retryAfterSec ?? 60),
      });
    }
  }

  const rawUrl = requestUrl.searchParams.get("url");
  const kindParam = requestUrl.searchParams.get("kind");
  const kind: ResourceClass = isResourceClass(kindParam)
    ? kindParam
    : "document";

  let body: ArrayBuffer | null = null;
  if (method === "POST") {
    const bodyResult = await readBoundedPostBody(req, MAX_REWRITE_BYTES);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }
    body = bodyResult.body;
  }

  const upstream = await fetchUpstream({
    rawUrl,
    method,
    incomingHeaders: req.headers,
    body,
    lookupFn: deps?.lookupFn,
    fetchFn: deps?.fetchFn,
    timeoutMs: deps?.timeoutMs,
  });

  if (!upstream.ok) {
    return jsonErrorResponse(
      upstream.error.status,
      upstream.error.code,
      upstream.error.message
    );
  }

  const status = upstream.response.status;
  const contentType = (
    upstream.response.headers.get("content-type") ?? ""
  ).toLowerCase();

  if (method === "HEAD" || NO_BODY_STATUSES.has(status)) {
    cancelBodyQuietly(upstream.response.body);
    const headers = buildProxyResponseHeaders(
      upstream.response.headers,
      proxyOrigin
    );
    headers.set("X-CanFeed-Proxy-Mode", "passthrough");
    return new Response(null, { status, headers });
  }

  const isScriptRequest =
    kind === "script" ||
    kind === "worker" ||
    /\.(m?js)($|\?)/i.test(upstream.finalUrl.pathname);

  if (isScriptRequest && (status >= 400 || contentType.includes("text/html"))) {
    cancelBodyQuietly(upstream.response.body);
    const fallbackJs = buildScriptErrorFallback(upstream.finalUrl.href, status);
    const headers = buildProxyResponseHeaders(
      upstream.response.headers,
      proxyOrigin,
      { isRewritten: true }
    );
    headers.set("content-type", "application/javascript; charset=utf-8");
    headers.set("X-CanFeed-Proxy-Mode", "script-fallback");
    return new Response(fallbackJs, { status: 200, headers });
  }

  if (
    contentType.includes("text/html") ||
    contentType.includes("application/xhtml+xml")
  ) {
    const bounded = await readBoundedText(
      upstream.response,
      deps?.maxRewriteBytes
    );
    if (!bounded.ok) {
      return jsonErrorResponse(
        bounded.error.status,
        bounded.error.code,
        bounded.error.message
      );
    }

    const result = rewriteHtml(bounded.text, {
      targetUrl: upstream.finalUrl,
      proxyOrigin,
      clientBridgeScript: (resolvedBaseUrl) =>
        serializeClientBridge({
          proxyOrigin,
          proxyPath: PROXY_V3_PATH,
          targetOrigin: upstream.finalUrl.origin,
          baseUrl: resolvedBaseUrl.href,
        }),
    });

    const headers = buildProxyResponseHeaders(
      upstream.response.headers,
      proxyOrigin,
      { isRewritten: true }
    );
    headers.set("content-type", "text/html; charset=utf-8");
    headers.set("x-frame-options", "SAMEORIGIN");
    headers.set("content-security-policy", "frame-ancestors 'self'");
    headers.set("X-CanFeed-Proxy-Mode", "rewrite-html");
    headers.set("X-CanFeed-Rewrite-Ms", result.rewriteMs.toFixed(1));

    return new Response(result.body, {
      status: normalizeStatus(status),
      headers,
    });
  }

  if (
    contentType.includes("text/css") ||
    (kind === "stylesheet" && status < 400)
  ) {
    const bounded = await readBoundedText(
      upstream.response,
      deps?.maxRewriteBytes
    );
    if (!bounded.ok) {
      return jsonErrorResponse(
        bounded.error.status,
        bounded.error.code,
        bounded.error.message
      );
    }

    const result = rewriteCss(bounded.text, {
      baseUrl: upstream.finalUrl,
      proxyOrigin,
    });

    const headers = buildProxyResponseHeaders(
      upstream.response.headers,
      proxyOrigin,
      { isRewritten: true }
    );
    headers.set("content-type", result.contentType);
    headers.set("X-CanFeed-Proxy-Mode", "rewrite-css");
    headers.set("X-CanFeed-Rewrite-Ms", result.rewriteMs.toFixed(1));

    return new Response(result.body, {
      status: normalizeStatus(status),
      headers,
    });
  }

  if (
    isScriptRequest ||
    contentType.includes("javascript") ||
    contentType.includes("ecmascript")
  ) {
    const bounded = await readBoundedText(
      upstream.response,
      deps?.maxRewriteBytes
    );
    if (!bounded.ok) {
      return jsonErrorResponse(
        bounded.error.status,
        bounded.error.code,
        bounded.error.message
      );
    }

    const result = rewriteJs(bounded.text, {
      baseUrl: upstream.finalUrl,
      proxyOrigin,
    });

    const headers = buildProxyResponseHeaders(
      upstream.response.headers,
      proxyOrigin,
      { isRewritten: true }
    );
    headers.set("content-type", result.contentType);
    headers.set("X-CanFeed-Proxy-Mode", "rewrite-js");
    headers.set("X-CanFeed-Rewrite-Ms", result.rewriteMs.toFixed(1));

    return new Response(result.body, {
      status: normalizeStatus(status),
      headers,
    });
  }

  const headers = buildProxyResponseHeaders(
    upstream.response.headers,
    proxyOrigin,
    { isRewritten: false }
  );
  headers.set("X-CanFeed-Proxy-Mode", "stream");
  return new Response(upstream.response.body, { status, headers });
}
