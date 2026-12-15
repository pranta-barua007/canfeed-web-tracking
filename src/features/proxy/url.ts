import { PROXY_V3_PATH, type ResourceClass } from "./types";

const PASSTHROUGH_PREFIXES = [
  "data:",
  "blob:",
  "mailto:",
  "tel:",
  "javascript:",
  "about:",
] as const;

const SCRIPT_JSON_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

const MAX_UNWRAP_DEPTH = 5;

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\r";
}

function isProxyPathname(pathname: string): boolean {
  return pathname === PROXY_V3_PATH || pathname.startsWith(`${PROXY_V3_PATH}/`);
}

export function isPassthroughUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return PASSTHROUGH_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function safeResolveUrl(rawUrl: string, baseUrl: URL): string | null {
  const trimmed = rawUrl.trim();
  if (isPassthroughUrl(trimmed)) {
    return null;
  }

  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
}

export function isAlreadyProxied(
  rawUrl: string,
  proxyOrigin?: string
): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    try {
      return isProxyPathname(new URL(trimmed, "http://proxy.invalid").pathname);
    } catch {
      return false;
    }
  }

  const normalizedOrigin = proxyOrigin?.trim();

  if (trimmed.startsWith("//")) {
    try {
      const parsed = new URL(trimmed, normalizedOrigin || "https://proxy.invalid");
      if (!isProxyPathname(parsed.pathname)) {
        return false;
      }
      if (!normalizedOrigin) {
        return true;
      }
      return parsed.origin === new URL(normalizedOrigin).origin;
    } catch {
      return false;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (!isProxyPathname(parsed.pathname)) {
      return false;
    }
    if (!normalizedOrigin) {
      return true;
    }
    return parsed.origin === new URL(normalizedOrigin).origin;
  } catch {
    return false;
  }
}

function unwrapProxiedUrl(rawUrl: string, proxyOrigin: string): string {
  let current = rawUrl.trim();
  const originFilter = proxyOrigin || undefined;

  for (let i = 0; i < MAX_UNWRAP_DEPTH; i++) {
    if (!isAlreadyProxied(current, originFilter)) {
      break;
    }
    try {
      const base = proxyOrigin || "http://proxy.invalid";
      const parsed = new URL(current, base);
      const inner = parsed.searchParams.get("url");
      if (!inner || inner.trim().length === 0 || inner.trim() === current) {
        break;
      }
      current = inner.trim();
    } catch {
      break;
    }
  }

  return current;
}

export function buildProxyUrl(
  targetHref: string,
  proxyOrigin: string,
  kind: ResourceClass
): string {
  const normalizedOrigin = proxyOrigin.trim().replace(/\/+$/, "");
  const unwrapped = unwrapProxiedUrl(targetHref, normalizedOrigin);
  const base = `${normalizedOrigin}${PROXY_V3_PATH}?url=${encodeURIComponent(unwrapped)}&kind=${kind}`;
  return unwrapped.includes("/_next/") ? `${base}&__next_bypass=/_next/` : base;
}

type SrcsetCandidate = {
  url: string;
  descriptors: string[];
};

function parseSrcset(srcset: string): SrcsetCandidate[] {
  const candidates: SrcsetCandidate[] = [];
  const length = srcset.length;
  let position = 0;

  while (position < length) {
    while (
      position < length &&
      (isAsciiWhitespace(srcset[position]) || srcset[position] === ",")
    ) {
      position++;
    }

    if (position >= length) {
      break;
    }

    const urlStart = position;
    while (position < length && !isAsciiWhitespace(srcset[position])) {
      position++;
    }

    let url = srcset.slice(urlStart, position);
    if (url.endsWith(",")) {
      let end = url.length;
      while (end > 0 && url[end - 1] === ",") {
        end--;
      }
      url = url.slice(0, end);
      candidates.push({ url, descriptors: [] });
      continue;
    }

    while (position < length && isAsciiWhitespace(srcset[position])) {
      position++;
    }

    const descriptors: string[] = [];
    let currentDescriptor = "";
    let state: "in_descriptor" | "in_parens" | "after_descriptor" =
      "in_descriptor";

    while (position <= length) {
      const ch = position < length ? srcset[position] : undefined;

      if (state === "in_descriptor") {
        if (ch === undefined) {
          if (currentDescriptor.length > 0) {
            descriptors.push(currentDescriptor);
          }
          break;
        }
        if (isAsciiWhitespace(ch)) {
          if (currentDescriptor.length > 0) {
            descriptors.push(currentDescriptor);
            currentDescriptor = "";
          }
          state = "after_descriptor";
          position++;
        } else if (ch === ",") {
          position++;
          if (currentDescriptor.length > 0) {
            descriptors.push(currentDescriptor);
          }
          break;
        } else if (ch === "(") {
          currentDescriptor += ch;
          state = "in_parens";
          position++;
        } else {
          currentDescriptor += ch;
          position++;
        }
      } else if (state === "in_parens") {
        if (ch === undefined) {
          if (currentDescriptor.length > 0) {
            descriptors.push(currentDescriptor);
          }
          break;
        }
        currentDescriptor += ch;
        position++;
        if (ch === ")") {
          state = "in_descriptor";
        }
      } else {
        if (ch === undefined) {
          break;
        }
        if (isAsciiWhitespace(ch)) {
          position++;
        } else {
          state = "in_descriptor";
        }
      }
    }

    candidates.push({ url, descriptors });
  }

  return candidates;
}

export function rewriteSrcset(
  srcset: string,
  transform: (rawUrl: string) => string
): string {
  const candidates = parseSrcset(srcset);
  if (candidates.length === 0) {
    return "";
  }

  return candidates
    .map(({ url, descriptors }) => {
      const rewritten = transform(url);
      return descriptors.length > 0
        ? `${rewritten} ${descriptors.join(" ")}`
        : rewritten;
    })
    .join(", ");
}

export function escapeJsonForScript(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    return "null";
  }
  return serialized.replace(
    /[<>&\u2028\u2029]/g,
    (ch) => SCRIPT_JSON_ESCAPE_MAP[ch] ?? ch
  );
}
