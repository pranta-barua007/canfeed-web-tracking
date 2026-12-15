import type { ResourceClass, RouteAction, RouteDecision } from "./types";
import { isPassthroughUrl, safeResolveUrl } from "./url";

export const RESOURCE_ROUTE_POLICY: Readonly<Record<ResourceClass, RouteAction>> = {
  document: "proxy",
  stylesheet: "proxy",
  script: "proxy",
  font: "proxy",
  data: "proxy",
  worker: "proxy",
  image: "offload",
  media: "offload",
  embed: "offload",
};

const HTML_ATTRIBUTE_CLASS: ReadonlyMap<string, ResourceClass> = new Map([
  ["script:src", "script"],
  ["img:src", "image"],
  ["img:srcset", "image"],
  ["image:href", "image"],
  ["image:xlink:href", "image"],
  ["video:poster", "image"],
  ["source:srcset", "image"],
  ["video:src", "media"],
  ["audio:src", "media"],
  ["source:src", "media"],
  ["track:src", "media"],
  ["object:data", "embed"],
  ["embed:src", "embed"],
  ["iframe:src", "embed"],
  ["form:action", "document"],
]);

const PRELOAD_AS_CLASS: ReadonlyMap<string, ResourceClass> = new Map([
  ["style", "stylesheet"],
  ["script", "script"],
  ["font", "font"],
  ["image", "image"],
  ["fetch", "data"],
  ["audio", "media"],
  ["video", "media"],
  ["track", "media"],
  ["worker", "worker"],
]);

const CSS_EXTENSION_CLASS: ReadonlyMap<string, ResourceClass> = new Map([
  [".woff", "font"],
  [".woff2", "font"],
  [".ttf", "font"],
  [".otf", "font"],
  [".eot", "font"],
  [".css", "stylesheet"],
  [".png", "image"],
  [".jpg", "image"],
  [".jpeg", "image"],
  [".gif", "image"],
  [".webp", "image"],
  [".avif", "image"],
  [".svg", "image"],
  [".ico", "image"],
  [".bmp", "image"],
  [".cur", "image"],
  [".mp4", "media"],
  [".webm", "media"],
  [".ogg", "media"],
  [".mp3", "media"],
]);

const FONT_CDN_HOSTS: ReadonlySet<string> = new Set([
  "fonts.gstatic.com",
  "use.typekit.net",
  "fonts.googleapis.com",
]);

function isIconRel(relTokens: ReadonlySet<string>): boolean {
  if (relTokens.has("icon") || relTokens.has("apple-touch-icon")) {
    return true;
  }
  for (const token of relTokens) {
    if (token.startsWith("apple-touch-icon") || token.endsWith("-icon")) {
      return true;
    }
  }
  return false;
}

function classifyLink(rel?: string, asAttr?: string): ResourceClass | null {
  const relTokens = new Set(
    (rel ?? "").toLowerCase().split(/\s+/).filter(Boolean)
  );
  const normalizedAs = asAttr?.trim().toLowerCase() ?? "";

  if (relTokens.has("stylesheet") || normalizedAs === "style") {
    return "stylesheet";
  }
  if (relTokens.has("modulepreload") || normalizedAs === "script") {
    return "script";
  }
  if (relTokens.has("font") || normalizedAs === "font") {
    return "font";
  }
  if (isIconRel(relTokens) || normalizedAs === "image") {
    return "image";
  }
  if (relTokens.has("manifest")) {
    return "data";
  }
  if (relTokens.has("preload") || relTokens.has("prefetch")) {
    return PRELOAD_AS_CLASS.get(normalizedAs) ?? "data";
  }

  return null;
}

export function classifyHtmlAttribute(
  tagName: string,
  attrName: string,
  rel?: string,
  asAttr?: string
): ResourceClass | null {
  const tag = tagName.trim().toLowerCase();
  const attr = attrName.trim().toLowerCase();

  if (tag === "link" && attr === "href") {
    return classifyLink(rel, asAttr);
  }

  return HTML_ATTRIBUTE_CLASS.get(`${tag}:${attr}`) ?? null;
}

function extractExtension(pathname: string): string | null {
  const lastSlash = pathname.lastIndexOf("/");
  const segment = lastSlash === -1 ? pathname : pathname.slice(lastSlash + 1);
  const dotIndex = segment.lastIndexOf(".");
  if (dotIndex <= 0) {
    return null;
  }
  return segment.slice(dotIndex).toLowerCase();
}

export function classifyCssUrl(rawUrl: string): ResourceClass {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return "image";
  }

  let pathname: string;
  let hostname = "";

  try {
    const parsed = new URL(trimmed, "https://css.invalid");
    pathname = parsed.pathname;
    hostname = parsed.hostname.toLowerCase();
  } catch {
    pathname = trimmed.split(/[?#]/, 1)[0] ?? "";
  }

  const ext = extractExtension(pathname);
  if (ext !== null) {
    const extClass = CSS_EXTENSION_CLASS.get(ext);
    if (extClass !== undefined) {
      return extClass;
    }
  }

  if (FONT_CDN_HOSTS.has(hostname)) {
    return "font";
  }

  return "image";
}

export function decideRoute(
  resourceClass: ResourceClass,
  rawUrl: string,
  baseUrl: URL
): RouteDecision {
  if (isPassthroughUrl(rawUrl)) {
    return {
      resourceClass,
      action: "passthrough",
      resolvedUrl: rawUrl,
    };
  }

  const resolvedUrl = safeResolveUrl(rawUrl, baseUrl);
  if (resolvedUrl === null) {
    return {
      resourceClass,
      action: "passthrough",
      resolvedUrl: rawUrl,
    };
  }

  return {
    resourceClass,
    action: RESOURCE_ROUTE_POLICY[resourceClass],
    resolvedUrl,
  };
}
