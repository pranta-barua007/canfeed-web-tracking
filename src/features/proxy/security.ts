import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ProxyError, ProxyErrorCode } from "./types";

export const ALLOWED_PROXY_METHODS = ["GET", "HEAD", "POST", "OPTIONS"] as const;
export type AllowedProxyMethod = (typeof ALLOWED_PROXY_METHODS)[number];

export const MAX_REDIRECTS = 5;
export const UPSTREAM_TIMEOUT_MS = 15_000;
export const MAX_REWRITE_BYTES = 10 * 1024 * 1024;

export type DnsLookupFn = (
  hostname: string
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

export type TargetUrlValidationResult =
  | { ok: true; url: URL }
  | { ok: false; error: ProxyError };

export type RateLimitConfig = {
  limit?: number;
  windowMs?: number;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterSec?: number;
};

const ALLOWED_METHOD_SET: ReadonlySet<string> = new Set(ALLOWED_PROXY_METHODS);

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const UPSTREAM_REQUEST_HEADER_ALLOWLIST: ReadonlyArray<string> = [
  "accept",
  "accept-language",
  "cache-control",
  "pragma",
  "range",
  "if-none-match",
  "if-modified-since",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "user-agent",
];

const PROXY_RESPONSE_HEADER_ALLOWLIST: ReadonlyArray<string> = [
  "content-type",
  "cache-control",
  "last-modified",
  "etag",
  "accept-ranges",
  "content-range",
];

const BLOCKED_EXACT_HOSTNAMES: ReadonlySet<string> = new Set([
  "localhost",
  "metadata.google.internal",
]);

const BLOCKED_HOSTNAME_SUFFIXES: ReadonlyArray<string> = [
  ".localhost",
  ".local",
  ".internal",
];

type Ipv4Cidr = {
  network: number;
  mask: number;
};

type Ipv6Cidr = {
  prefix: readonly number[];
  bits: number;
};

function ipv4OctetsToUint32(a: number, b: number, c: number, d: number): number {
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
}

function makeIpv4Cidr(
  a: number,
  b: number,
  c: number,
  d: number,
  prefixBits: number
): Ipv4Cidr {
  const mask = prefixBits === 0 ? 0 : (~0 << (32 - prefixBits)) >>> 0;
  return {
    network: (ipv4OctetsToUint32(a, b, c, d) & mask) >>> 0,
    mask,
  };
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<Ipv4Cidr> = [
  makeIpv4Cidr(0, 0, 0, 0, 8),
  makeIpv4Cidr(10, 0, 0, 0, 8),
  makeIpv4Cidr(100, 64, 0, 0, 10),
  makeIpv4Cidr(127, 0, 0, 0, 8),
  makeIpv4Cidr(169, 254, 0, 0, 16),
  makeIpv4Cidr(172, 16, 0, 0, 12),
  makeIpv4Cidr(192, 0, 0, 0, 24),
  makeIpv4Cidr(192, 0, 2, 0, 24),
  makeIpv4Cidr(192, 168, 0, 0, 16),
  makeIpv4Cidr(198, 18, 0, 0, 15),
  makeIpv4Cidr(198, 51, 100, 0, 24),
  makeIpv4Cidr(203, 0, 113, 0, 24),
  makeIpv4Cidr(224, 0, 0, 0, 4),
  makeIpv4Cidr(240, 0, 0, 0, 4),
];

const BLOCKED_IPV6_CIDRS: ReadonlyArray<Ipv6Cidr> = [
  { prefix: [0, 0, 0, 0, 0, 0], bits: 96 },
  { prefix: [0, 0, 0, 0, 0, 0xffff], bits: 96 },
  { prefix: [0, 0, 0, 0, 0xffff, 0], bits: 96 },
  { prefix: [0x0064, 0xff9b, 0, 0, 0, 0], bits: 96 },
  { prefix: [0x0064, 0xff9b, 0x0001], bits: 48 },
  { prefix: [0x0100, 0, 0, 0], bits: 64 },
  { prefix: [0x2001, 0x0db8], bits: 32 },
  { prefix: [0xfc00], bits: 7 },
  { prefix: [0xfe80], bits: 10 },
  { prefix: [0xfec0], bits: 10 },
  { prefix: [0xff00], bits: 8 },
];

const DEFAULT_RATE_LIMIT = 240;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const MAX_RATE_LIMIT_KEYS = 2_000;

type RateLimitEntry = {
  count: number;
  resetAt: number;
};

// TODO(security): Replace in-memory rate limit Map with Redis/shared store for multi-instance prod and add optional Better Auth session gating.
const rateLimitStore = new Map<string, RateLimitEntry>();

const defaultDnsLookup: DnsLookupFn = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

function proxyError(
  code: ProxyErrorCode,
  status: number,
  message: string
): { ok: false; error: ProxyError } {
  return { ok: false, error: { code, status, message } };
}

function parseIpv4Uint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value < 0 || value > 255) {
      return null;
    }
    octets.push(value);
  }
  return ipv4OctetsToUint32(octets[0], octets[1], octets[2], octets[3]);
}

function parseIpv6SegmentList(segment: string): number[] | null {
  if (segment === "") {
    return [];
  }
  const parts = segment.split(":");
  const groups: number[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.includes(".")) {
      if (i !== parts.length - 1) {
        return null;
      }
      const ipv4 = parseIpv4Uint32(part);
      if (ipv4 === null) {
        return null;
      }
      groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(part)) {
      return null;
    }
    groups.push(Number.parseInt(part, 16));
  }

  return groups;
}

function parseIpv6Groups(ip: string): readonly number[] | null {
  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  if (doubleColonParts.length === 1) {
    const groups = parseIpv6SegmentList(doubleColonParts[0]);
    return groups !== null && groups.length === 8 ? groups : null;
  }

  const [leftRaw, rightRaw] = doubleColonParts;
  if (leftRaw.includes(".")) {
    return null;
  }
  const left = parseIpv6SegmentList(leftRaw);
  const right = parseIpv6SegmentList(rightRaw);
  if (left === null || right === null) {
    return null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function matchesIpv6Cidr(groups: readonly number[], cidr: Ipv6Cidr): boolean {
  const fullGroups = Math.floor(cidr.bits / 16);
  const remBits = cidr.bits % 16;

  for (let i = 0; i < fullGroups; i++) {
    if (groups[i] !== (cidr.prefix[i] ?? 0)) {
      return false;
    }
  }

  if (remBits > 0) {
    const mask = (0xffff << (16 - remBits)) & 0xffff;
    const target = (cidr.prefix[fullGroups] ?? 0) & mask;
    if ((groups[fullGroups] & mask) !== target) {
      return false;
    }
  }

  return true;
}

export function isAllowedProxyMethod(
  method: string
): method is AllowedProxyMethod {
  return ALLOWED_METHOD_SET.has(method);
}

export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const addr = parseIpv4Uint32(ip);
    if (addr === null) {
      return true;
    }
    return BLOCKED_IPV4_CIDRS.some(
      (cidr) => ((addr & cidr.mask) >>> 0) === cidr.network
    );
  }

  if (version === 6) {
    const groups = parseIpv6Groups(ip);
    if (groups === null) {
      return true;
    }
    return BLOCKED_IPV6_CIDRS.some((cidr) => matchesIpv6Cidr(groups, cidr));
  }

  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, "");
  if (BLOCKED_EXACT_HOSTNAMES.has(normalized)) {
    return true;
  }
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) =>
    normalized.endsWith(suffix)
  );
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

export async function validateTargetUrl(
  rawUrl: string | null,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<TargetUrlValidationResult> {
  if (rawUrl === null || rawUrl.trim() === "") {
    return proxyError("MISSING_URL", 400, "Missing target URL.");
  }

  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return proxyError("INVALID_URL", 400, "Invalid target URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return proxyError("INVALID_URL", 400, "Only http and https URLs are allowed.");
  }

  if (url.username !== "" || url.password !== "") {
    return proxyError("INVALID_URL", 400, "URL credentials are not allowed.");
  }

  const host = stripIpv6Brackets(url.hostname.toLowerCase());
  const normalizedHost = host.replace(/\.+$/, "");
  if (normalizedHost === "") {
    return proxyError("INVALID_URL", 400, "Invalid target host.");
  }

  if (isBlockedHostname(normalizedHost)) {
    return proxyError("BLOCKED_HOST", 403, "Target host is blocked.");
  }

  if (isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      return proxyError("BLOCKED_HOST", 403, "Target IP address is blocked.");
    }
    return { ok: true, url };
  }

  if (host !== normalizedHost && isIP(normalizedHost) !== 0) {
    return proxyError("BLOCKED_HOST", 403, "Target IP address is blocked.");
  }

  // TODO(security): Pin resolved IP on outbound socket in prod to close DNS rebinding TOCTOU window.
  let records: ReadonlyArray<{ address: string; family: number }>;
  try {
    records = await lookupFn(host);
  } catch {
    return proxyError("BLOCKED_HOST", 403, "Target host could not be resolved.");
  }

  if (records.length === 0) {
    return proxyError("BLOCKED_HOST", 403, "Target host resolved to no addresses.");
  }

  for (const record of records) {
    if (isBlockedIp(record.address)) {
      return proxyError("BLOCKED_HOST", 403, "Target host resolves to a blocked IP.");
    }
  }

  return { ok: true, url };
}

export function buildUpstreamHeaders(
  incoming: Headers,
  targetUrl: URL,
  method: string
): Headers {
  const headers = new Headers();

  for (const name of UPSTREAM_REQUEST_HEADER_ALLOWLIST) {
    const value = incoming.get(name);
    if (value !== null && value.trim() !== "") {
      headers.set(name, value);
    }
  }

  if (method.toUpperCase() === "POST") {
    const contentType = incoming.get("content-type");
    if (contentType !== null && contentType.trim() !== "") {
      headers.set("content-type", contentType);
    }
  }

  if (!headers.has("user-agent")) {
    headers.set("user-agent", DEFAULT_USER_AGENT);
  }

  headers.set("referer", targetUrl.origin);
  headers.set("origin", targetUrl.origin);

  return headers;
}

export function buildProxyResponseHeaders(
  upstreamHeaders: Headers,
  proxyOrigin: string,
  options?: { isRewritten?: boolean }
): Headers {
  const headers = new Headers();

  for (const name of PROXY_RESPONSE_HEADER_ALLOWLIST) {
    const value = upstreamHeaders.get(name);
    if (value !== null && value.trim() !== "") {
      headers.set(name, value);
    }
  }

  if (!options?.isRewritten && !upstreamHeaders.has("content-encoding")) {
    const contentLength = upstreamHeaders.get("content-length");
    if (contentLength !== null && contentLength.trim() !== "") {
      headers.set("content-length", contentLength);
    }
  }

  headers.set("x-content-type-options", "nosniff");
  headers.set("access-control-allow-origin", proxyOrigin);
  headers.set("access-control-allow-methods", ALLOWED_PROXY_METHODS.join(", "));
  headers.set("vary", "Origin");

  return headers;
}

export function checkRateLimit(
  clientKey: string,
  now: number = Date.now(),
  config?: RateLimitConfig
): RateLimitResult {
  const limit = config?.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = config?.windowMs ?? DEFAULT_RATE_WINDOW_MS;

  if (limit <= 0 || windowMs <= 0) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil(Math.max(windowMs, 1_000) / 1_000)),
    };
  }

  const existing = rateLimitStore.get(clientKey);
  if (existing !== undefined && now < existing.resetAt) {
    if (existing.count >= limit) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1_000)),
      };
    }
    existing.count += 1;
    return { allowed: true };
  }

  if (existing !== undefined) {
    rateLimitStore.delete(clientKey);
  }

  while (rateLimitStore.size >= MAX_RATE_LIMIT_KEYS) {
    const oldestKey = rateLimitStore.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    rateLimitStore.delete(oldestKey);
  }

  rateLimitStore.set(clientKey, {
    count: 1,
    resetAt: now + windowMs,
  });

  return { allowed: true };
}

export function resetRateLimitStore(): void {
  rateLimitStore.clear();
}
