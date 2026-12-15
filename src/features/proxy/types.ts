export const PROXY_V3_PATH = "/api/proxy/v3";

export const RESOURCE_CLASSES = [
  "document",
  "stylesheet",
  "script",
  "font",
  "data",
  "worker",
  "image",
  "media",
  "embed",
] as const;

export type ResourceClass = (typeof RESOURCE_CLASSES)[number];

export type RouteAction = "proxy" | "offload" | "passthrough";

export type RouteDecision = {
  resourceClass: ResourceClass;
  action: RouteAction;
  resolvedUrl: string;
};

export type ProxyContext = {
  targetUrl: URL;
  baseUrl: URL;
  proxyOrigin: string;
  kind: ResourceClass;
};

export type ProxyErrorCode =
  | "MISSING_URL"
  | "INVALID_URL"
  | "BLOCKED_HOST"
  | "METHOD_NOT_ALLOWED"
  | "TOO_MANY_REDIRECTS"
  | "UPSTREAM_TIMEOUT"
  | "PAYLOAD_TOO_LARGE"
  | "UPSTREAM_FAILED";

export type ProxyError = {
  code: ProxyErrorCode;
  status: number;
  message: string;
};

export type RewriteResult = {
  body: string;
  contentType: string;
  rewriteMs: number;
  rewrittenUrls: number;
  offloadedUrls: number;
};

const RESOURCE_CLASS_SET: ReadonlySet<string> = new Set(RESOURCE_CLASSES);

export function isResourceClass(value: string | null): value is ResourceClass {
  return value !== null && RESOURCE_CLASS_SET.has(value);
}
