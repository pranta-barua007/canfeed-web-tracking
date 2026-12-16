import type { ProxyError, ProxyErrorCode } from "./types";
import {
  buildUpstreamHeaders,
  isAllowedProxyMethod,
  MAX_REDIRECTS,
  MAX_REWRITE_BYTES,
  UPSTREAM_TIMEOUT_MS,
  validateTargetUrl,
  type AllowedProxyMethod,
  type DnsLookupFn,
} from "./security";

export type UpstreamFetchResult =
  | {
      ok: true;
      response: Response;
      finalUrl: URL;
      redirectsFollowed: number;
    }
  | {
      ok: false;
      error: ProxyError;
    };

export type FetchFn = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export type FetchUpstreamParams = {
  rawUrl: string | null;
  method: string;
  incomingHeaders: Headers;
  body?: ArrayBuffer | null;
  lookupFn?: DnsLookupFn;
  fetchFn?: FetchFn;
  timeoutMs?: number;
};

export type BoundedTextResult =
  | { ok: true; text: string }
  | { ok: false; error: ProxyError };

const REDIRECT_STATUS_CODES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

const POST_TO_GET_REDIRECT_CODES: ReadonlySet<number> = new Set([
  301, 302, 303,
]);

function proxyError(
  code: ProxyErrorCode,
  status: number,
  message: string
): { ok: false; error: ProxyError } {
  return { ok: false, error: { code, status, message } };
}

function getErrorName(error: unknown): string | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    typeof error.name === "string"
  ) {
    return error.name;
  }
  return null;
}

function isTimeoutOrAbortError(error: unknown): boolean {
  const name = getErrorName(error);
  return name === "TimeoutError" || name === "AbortError";
}

function cancelBodyQuietly(body: ReadableStream<Uint8Array> | null): void {
  if (body !== null) {
    void body.cancel().catch(() => undefined);
  }
}

export async function fetchUpstream(
  params: FetchUpstreamParams
): Promise<UpstreamFetchResult> {
  const normalizedMethod = params.method.toUpperCase();
  if (!isAllowedProxyMethod(normalizedMethod)) {
    return proxyError("METHOD_NOT_ALLOWED", 405, "HTTP method not allowed.");
  }

  const initialValidation = await validateTargetUrl(
    params.rawUrl,
    params.lookupFn
  );
  if (!initialValidation.ok) {
    return initialValidation;
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const timeoutMs = params.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const startedAt = Date.now();

  let currentUrl = initialValidation.url;
  let currentMethod: AllowedProxyMethod = normalizedMethod;
  let currentBody: ArrayBuffer | undefined =
    currentMethod === "POST" && params.body != null ? params.body : undefined;
  let redirectsFollowed = 0;

  while (true) {
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 0) {
      return proxyError("UPSTREAM_TIMEOUT", 504, "Upstream request timed out.");
    }

    const upstreamHeaders = buildUpstreamHeaders(
      params.incomingHeaders,
      currentUrl,
      currentMethod
    );

    const requestInit: RequestInit = {
      method: currentMethod,
      headers: upstreamHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(remainingMs),
    };

    if (currentBody !== undefined) {
      requestInit.body = currentBody;
    }

    let response: Response;
    try {
      response = await fetchImpl(currentUrl.toString(), requestInit);
    } catch (error: unknown) {
      if (isTimeoutOrAbortError(error)) {
        return proxyError("UPSTREAM_TIMEOUT", 504, "Upstream request timed out.");
      }
      return proxyError("UPSTREAM_FAILED", 502, "Failed to fetch upstream resource.");
    }

    const location = response.headers.get("location")?.trim() ?? "";
    if (!REDIRECT_STATUS_CODES.has(response.status) || location === "") {
      return {
        ok: true,
        response,
        finalUrl: currentUrl,
        redirectsFollowed,
      };
    }

    cancelBodyQuietly(response.body);

    if (redirectsFollowed >= MAX_REDIRECTS) {
      return proxyError(
        "TOO_MANY_REDIRECTS",
        502,
        "Upstream exceeded maximum redirect limit."
      );
    }

    let nextUrlRaw: string;
    try {
      nextUrlRaw = new URL(location, currentUrl).toString();
    } catch {
      return proxyError("INVALID_URL", 400, "Upstream redirect URL is invalid.");
    }

    const nextValidation = await validateTargetUrl(nextUrlRaw, params.lookupFn);
    if (!nextValidation.ok) {
      return nextValidation;
    }

    if (
      POST_TO_GET_REDIRECT_CODES.has(response.status) &&
      currentMethod === "POST"
    ) {
      currentMethod = "GET";
      currentBody = undefined;
    }

    currentUrl = nextValidation.url;
    redirectsFollowed += 1;
  }
}

export async function readBoundedText(
  response: Response,
  maxBytes: number = MAX_REWRITE_BYTES
): Promise<BoundedTextResult> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const trimmed = contentLengthHeader.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      cancelBodyQuietly(response.body);
      return proxyError(
        "PAYLOAD_TOO_LARGE",
        413,
        "Upstream response exceeds maximum rewrite size."
      );
    }
  }

  if (response.body === null) {
    return { ok: true, text: "" };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let text = "";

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
        return proxyError(
          "PAYLOAD_TOO_LARGE",
          413,
          "Upstream response exceeds maximum rewrite size."
        );
      }
      text += decoder.decode(value, { stream: true });
    }

    text += decoder.decode();
    return { ok: true, text };
  } catch (error: unknown) {
    await reader.cancel().catch(() => undefined);
    if (isTimeoutOrAbortError(error)) {
      return proxyError("UPSTREAM_TIMEOUT", 504, "Upstream request timed out.");
    }
    return proxyError("UPSTREAM_FAILED", 502, "Failed to read upstream response.");
  } finally {
    reader.releaseLock();
  }
}
