import { classifyCssUrl, decideRoute } from "../policy";
import type { RewriteResult } from "../types";
import { buildProxyUrl, isAlreadyProxied } from "../url";

type RewriteCssOptions = {
  baseUrl: URL;
  proxyOrigin: string;
};

type ParsedToken = {
  rawUrl: string;
  quote: '"' | "'" | null;
  end: number;
};

const CSS_CONTENT_TYPE = "text/css; charset=utf-8";

function isCssWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isCssIdentChar(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45 ||
    code === 95 ||
    code >= 128
  );
}

function skipCommentEnd(css: string, start: number): number {
  const close = css.indexOf("*/", start + 2);
  return close === -1 ? css.length : close + 2;
}

function skipWhitespaceAndComments(css: string, start: number): number {
  let pos = start;
  while (pos < css.length) {
    if (isCssWhitespace(css[pos])) {
      pos++;
      continue;
    }
    if (css[pos] === "/" && css[pos + 1] === "*") {
      pos = skipCommentEnd(css, pos);
      continue;
    }
    break;
  }
  return pos;
}

function parseCssString(css: string, start: number): ParsedToken | null {
  const quote = css[start];
  if (quote !== '"' && quote !== "'") {
    return null;
  }

  let value = "";
  let pos = start + 1;
  while (pos < css.length) {
    const ch = css[pos];
    if (ch === "\\") {
      pos++;
      if (pos >= css.length) {
        return null;
      }
      if (css[pos] === "\r" && css[pos + 1] === "\n") {
        pos += 2;
        continue;
      }
      if (css[pos] === "\n" || css[pos] === "\r" || css[pos] === "\f") {
        pos++;
        continue;
      }
      value += css[pos];
      pos++;
      continue;
    }
    if (ch === quote) {
      return { rawUrl: value, quote, end: pos + 1 };
    }
    value += ch;
    pos++;
  }

  return null;
}

function parseCssUrlFunction(css: string, start: number): ParsedToken | null {
  let pos = skipWhitespaceAndComments(css, start + 4);
  if (pos >= css.length) {
    return null;
  }

  const ch = css[pos];
  if (ch === '"' || ch === "'") {
    const parsedString = parseCssString(css, pos);
    if (parsedString === null) {
      return null;
    }
    pos = skipWhitespaceAndComments(css, parsedString.end);
    if (css[pos] !== ")") {
      return null;
    }
    return {
      rawUrl: parsedString.rawUrl,
      quote: parsedString.quote,
      end: pos + 1,
    };
  }

  let value = "";
  while (pos < css.length) {
    const current = css[pos];
    if (current === ")") {
      return { rawUrl: value.trim(), quote: null, end: pos + 1 };
    }
    if (current === "\\") {
      pos++;
      if (pos >= css.length) {
        return null;
      }
      value += css[pos];
      pos++;
      continue;
    }
    if (current === '"' || current === "'" || current === "(") {
      return null;
    }
    value += current;
    pos++;
  }

  return null;
}

function formatCssString(value: string, preferredQuote: '"' | "'" | null): string {
  if (preferredQuote === "'" && !value.includes("'")) {
    return `'${value.replace(/\\/g, "\\\\")}'`;
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function matchesKeywordAt(css: string, index: number, keyword: string): boolean {
  if (index + keyword.length > css.length) {
    return false;
  }
  return css.slice(index, index + keyword.length).toLowerCase() === keyword;
}

export function rewriteCss(
  css: string,
  options: RewriteCssOptions
): RewriteResult {
  const start = performance.now();
  const { baseUrl, proxyOrigin } = options;

  let rewrittenUrls = 0;
  let offloadedUrls = 0;
  const parts: string[] = [];
  let lastEmit = 0;
  let pos = 0;

  while (pos < css.length) {
    const ch = css[pos];

    if (ch === "/" && css[pos + 1] === "*") {
      pos = skipCommentEnd(css, pos);
      continue;
    }

    if (ch === '"' || ch === "'") {
      const parsed = parseCssString(css, pos);
      pos = parsed ? parsed.end : css.length;
      continue;
    }

    if (
      ch === "@" &&
      matchesKeywordAt(css, pos, "@import") &&
      !isCssIdentChar(css[pos + 7])
    ) {
      const targetStart = skipWhitespaceAndComments(css, pos + 7);

      if (css[targetStart] === '"' || css[targetStart] === "'") {
        const parsed = parseCssString(css, targetStart);
        if (parsed !== null) {
          if (!isAlreadyProxied(parsed.rawUrl, proxyOrigin)) {
            const decision = decideRoute("stylesheet", parsed.rawUrl, baseUrl);
            if (decision.action === "proxy") {
              const proxied = buildProxyUrl(
                decision.resolvedUrl,
                proxyOrigin,
                "stylesheet"
              );
              parts.push(
                css.slice(lastEmit, targetStart),
                formatCssString(proxied, parsed.quote)
              );
              lastEmit = parsed.end;
              rewrittenUrls++;
            }
          }
          pos = parsed.end;
          continue;
        }
      } else if (matchesKeywordAt(css, targetStart, "url(")) {
        const parsed = parseCssUrlFunction(css, targetStart);
        if (parsed !== null) {
          if (!isAlreadyProxied(parsed.rawUrl, proxyOrigin)) {
            const decision = decideRoute("stylesheet", parsed.rawUrl, baseUrl);
            if (decision.action === "proxy") {
              const proxied = buildProxyUrl(
                decision.resolvedUrl,
                proxyOrigin,
                "stylesheet"
              );
              parts.push(
                css.slice(lastEmit, targetStart),
                `url(${formatCssString(proxied, parsed.quote)})`
              );
              lastEmit = parsed.end;
              rewrittenUrls++;
            }
          }
          pos = parsed.end;
          continue;
        }
      }

      pos += 7;
      continue;
    }

    if (
      (ch === "u" || ch === "U") &&
      matchesKeywordAt(css, pos, "url(") &&
      !isCssIdentChar(css[pos - 1])
    ) {
      const parsed = parseCssUrlFunction(css, pos);
      if (parsed !== null) {
        if (!isAlreadyProxied(parsed.rawUrl, proxyOrigin)) {
          const resourceClass = classifyCssUrl(parsed.rawUrl);
          const decision = decideRoute(resourceClass, parsed.rawUrl, baseUrl);

          if (decision.action === "proxy") {
            const proxied = buildProxyUrl(
              decision.resolvedUrl,
              proxyOrigin,
              decision.resourceClass
            );
            parts.push(
              css.slice(lastEmit, pos),
              `url(${formatCssString(proxied, parsed.quote)})`
            );
            lastEmit = parsed.end;
            rewrittenUrls++;
          } else if (decision.action === "offload") {
            parts.push(
              css.slice(lastEmit, pos),
              `url(${formatCssString(decision.resolvedUrl, parsed.quote)})`
            );
            lastEmit = parsed.end;
            offloadedUrls++;
          }
        }
        pos = parsed.end;
        continue;
      }
    }

    pos++;
  }

  parts.push(css.slice(lastEmit));

  return {
    body: parts.join(""),
    contentType: CSS_CONTENT_TYPE,
    rewriteMs: performance.now() - start,
    rewrittenUrls,
    offloadedUrls,
  };
}
