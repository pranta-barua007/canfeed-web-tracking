import * as cheerio from "cheerio";
import { classifyHtmlAttribute, decideRoute } from "../policy";
import type { RewriteResult } from "../types";
import {
  buildProxyUrl,
  escapeJsonForScript,
  isAlreadyProxied,
  rewriteSrcset,
  safeResolveUrl,
} from "../url";
import { rewriteCss } from "./css";
import { isRewritableModuleSpecifier, rewriteJs } from "./js";

type RewriteHtmlOptions = {
  targetUrl: URL;
  proxyOrigin: string;
  clientBridgeScript: string | ((resolvedBaseUrl: URL) => string);
};

type AttributeRule = {
  selector: string;
  tag: string;
  attr: string;
};

const HTML_CONTENT_TYPE = "text/html; charset=utf-8";

const STRIPPED_META_HTTP_EQUIV: ReadonlySet<string> = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
]);

const SINGLE_URL_ATTRIBUTE_RULES: readonly AttributeRule[] = [
  { selector: "script[src]", tag: "script", attr: "src" },
  { selector: "img[src]", tag: "img", attr: "src" },
  { selector: "video[poster]", tag: "video", attr: "poster" },
  { selector: "video[src]", tag: "video", attr: "src" },
  { selector: "audio[src]", tag: "audio", attr: "src" },
  { selector: "source[src]", tag: "source", attr: "src" },
  { selector: "track[src]", tag: "track", attr: "src" },
  { selector: "object[data]", tag: "object", attr: "data" },
  { selector: "embed[src]", tag: "embed", attr: "src" },
  { selector: "iframe[src]", tag: "iframe", attr: "src" },
  { selector: "form[action]", tag: "form", attr: "action" },
  { selector: "image", tag: "image", attr: "href" },
  { selector: "image", tag: "image", attr: "xlink:href" },
];

const SRCSET_ATTRIBUTE_RULES: readonly AttributeRule[] = [
  { selector: "img[srcset]", tag: "img", attr: "srcset" },
  { selector: "source[srcset]", tag: "source", attr: "srcset" },
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defineOwnProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function rewriteImportMapSection(
  section: Record<string, unknown>,
  baseUrl: URL,
  proxyOrigin: string
): { rewritten: Record<string, unknown>; count: number } {
  const rewritten: Record<string, unknown> = {};
  let count = 0;

  for (const key of Object.keys(section)) {
    const value = section[key];
    let nextValue: unknown = value;
    if (
      typeof value === "string" &&
      isRewritableModuleSpecifier(value) &&
      !isAlreadyProxied(value, proxyOrigin)
    ) {
      const resolved = safeResolveUrl(value, baseUrl);
      if (resolved !== null) {
        nextValue = buildProxyUrl(resolved, proxyOrigin, "script");
        count++;
      }
    }
    defineOwnProp(rewritten, key, nextValue);
  }

  return { rewritten, count };
}

function rewriteImportMapJson(
  rawJson: string,
  baseUrl: URL,
  proxyOrigin: string
): { serialized: string; rewrittenCount: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!isPlainRecord(parsed)) {
    return null;
  }

  let rewrittenCount = 0;
  const output: Record<string, unknown> = {};

  for (const key of Object.keys(parsed)) {
    const value = parsed[key];
    let nextValue: unknown = value;

    if (key === "imports" && isPlainRecord(value)) {
      const result = rewriteImportMapSection(value, baseUrl, proxyOrigin);
      nextValue = result.rewritten;
      rewrittenCount += result.count;
    } else if (key === "scopes" && isPlainRecord(value)) {
      const scopesOut: Record<string, unknown> = {};
      for (const scopeKey of Object.keys(value)) {
        const scopeMap = value[scopeKey];
        let nextScopeMap: unknown = scopeMap;
        if (isPlainRecord(scopeMap)) {
          const result = rewriteImportMapSection(
            scopeMap,
            baseUrl,
            proxyOrigin
          );
          nextScopeMap = result.rewritten;
          rewrittenCount += result.count;
        }
        defineOwnProp(scopesOut, scopeKey, nextScopeMap);
      }
      nextValue = scopesOut;
    }

    defineOwnProp(output, key, nextValue);
  }

  return {
    serialized: escapeJsonForScript(output),
    rewrittenCount,
  };
}

function resolveBaseUrl(
  $: cheerio.CheerioAPI,
  targetUrl: URL,
  proxyOrigin: string
): URL {
  const firstBaseHref = $("base[href]").first().attr("href");
  $("base").remove();

  if (firstBaseHref === undefined || isAlreadyProxied(firstBaseHref, proxyOrigin)) {
    return targetUrl;
  }

  const resolved = safeResolveUrl(firstBaseHref, targetUrl);
  if (resolved === null) {
    return targetUrl;
  }

  try {
    return new URL(resolved);
  } catch {
    return targetUrl;
  }
}

export function rewriteHtml(
  html: string,
  options: RewriteHtmlOptions
): RewriteResult {
  const start = performance.now();
  const { targetUrl, proxyOrigin, clientBridgeScript } = options;

  const $ = cheerio.load(html);
  let rewrittenUrls = 0;
  let offloadedUrls = 0;

  $("meta[http-equiv]").each((_idx, el) => {
    const httpEquiv = $(el).attr("http-equiv")?.trim().toLowerCase();
    if (httpEquiv && STRIPPED_META_HTTP_EQUIV.has(httpEquiv)) {
      $(el).remove();
    }
  });

  const baseUrl = resolveBaseUrl($, targetUrl, proxyOrigin);

  for (const rule of SINGLE_URL_ATTRIBUTE_RULES) {
    const resourceClass = classifyHtmlAttribute(rule.tag, rule.attr);
    if (resourceClass === null) {
      continue;
    }

    $(rule.selector).each((_idx, el) => {
      const node = $(el);
      const rawVal = node.attr(rule.attr);
      if (rawVal === undefined) {
        return;
      }

      if (isAlreadyProxied(rawVal, proxyOrigin)) {
        if (rule.tag === "script") {
          node.removeAttr("integrity");
          node.removeAttr("nonce");
        }
        return;
      }

      const decision = decideRoute(resourceClass, rawVal, baseUrl);
      if (decision.action === "proxy") {
        node.attr(
          rule.attr,
          buildProxyUrl(decision.resolvedUrl, proxyOrigin, decision.resourceClass)
        );
        if (rule.tag === "script") {
          node.removeAttr("integrity");
          node.removeAttr("nonce");
        }
        rewrittenUrls++;
      } else if (decision.action === "offload") {
        node.attr(rule.attr, decision.resolvedUrl);
        if (rule.tag === "img") {
          node.attr("referrerpolicy", "no-referrer");
        }
        offloadedUrls++;
      }
    });
  }

  for (const rule of SRCSET_ATTRIBUTE_RULES) {
    const resourceClass = classifyHtmlAttribute(rule.tag, rule.attr);
    if (resourceClass === null) {
      continue;
    }

    $(rule.selector).each((_idx, el) => {
      const node = $(el);
      const rawSrcset = node.attr(rule.attr);
      if (rawSrcset === undefined || rawSrcset.trim().length === 0) {
        return;
      }

      let elementOffloaded = false;
      const nextSrcset = rewriteSrcset(rawSrcset, (candidateUrl) => {
        if (isAlreadyProxied(candidateUrl, proxyOrigin)) {
          return candidateUrl;
        }
        const decision = decideRoute(resourceClass, candidateUrl, baseUrl);
        if (decision.action === "offload") {
          offloadedUrls++;
          elementOffloaded = true;
          return decision.resolvedUrl;
        }
        if (decision.action === "proxy") {
          rewrittenUrls++;
          return buildProxyUrl(
            decision.resolvedUrl,
            proxyOrigin,
            decision.resourceClass
          );
        }
        return candidateUrl;
      });

      node.attr(rule.attr, nextSrcset);
      if (rule.tag === "img" && elementOffloaded) {
        node.attr("referrerpolicy", "no-referrer");
      }
    });
  }

  $("link[href]").each((_idx, el) => {
    const node = $(el);
    const rawHref = node.attr("href");
    if (rawHref === undefined) {
      return;
    }

    const resourceClass = classifyHtmlAttribute(
      "link",
      "href",
      node.attr("rel"),
      node.attr("as")
    );
    if (resourceClass === null) {
      return;
    }

    if (isAlreadyProxied(rawHref, proxyOrigin)) {
      node.removeAttr("integrity");
      return;
    }

    const decision = decideRoute(resourceClass, rawHref, baseUrl);
    if (decision.action === "proxy") {
      node.attr(
        "href",
        buildProxyUrl(decision.resolvedUrl, proxyOrigin, decision.resourceClass)
      );
      node.removeAttr("integrity");
      rewrittenUrls++;
    } else if (decision.action === "offload") {
      node.attr("href", decision.resolvedUrl);
      offloadedUrls++;
    }
  });

  $("style").each((_idx, el) => {
    const node = $(el);
    const cssText = node.text();
    if (cssText.trim().length === 0) {
      return;
    }
    const cssResult = rewriteCss(cssText, { baseUrl, proxyOrigin });
    rewrittenUrls += cssResult.rewrittenUrls;
    offloadedUrls += cssResult.offloadedUrls;
    if (cssResult.body !== cssText) {
      node.text(cssResult.body);
    }
  });

  $("[style]").each((_idx, el) => {
    const node = $(el);
    const styleAttr = node.attr("style");
    if (styleAttr === undefined || styleAttr.trim().length === 0) {
      return;
    }
    const cssResult = rewriteCss(styleAttr, { baseUrl, proxyOrigin });
    rewrittenUrls += cssResult.rewrittenUrls;
    offloadedUrls += cssResult.offloadedUrls;
    if (cssResult.body !== styleAttr) {
      node.attr("style", cssResult.body);
    }
  });

  $("script:not([src])").each((_idx, el) => {
    const node = $(el);
    const scriptType = node.attr("type")?.trim().toLowerCase();
    const rawBody = node.text();
    if (rawBody.trim().length === 0) {
      return;
    }

    if (scriptType === "importmap") {
      const importMapResult = rewriteImportMapJson(rawBody, baseUrl, proxyOrigin);
      if (importMapResult !== null && importMapResult.rewrittenCount > 0) {
        node.text(importMapResult.serialized);
        rewrittenUrls += importMapResult.rewrittenCount;
      }
      return;
    }

    if (scriptType === "module") {
      const jsResult = rewriteJs(rawBody, { baseUrl, proxyOrigin });
      rewrittenUrls += jsResult.rewrittenUrls;
      if (jsResult.body !== rawBody) {
        node.text(jsResult.body);
      }
    }
  });

  let head = $("head").first();
  if (head.length === 0) {
    const htmlEl = $("html").first();
    if (htmlEl.length > 0) {
      htmlEl.prepend("<head></head>");
    } else {
      $.root().prepend("<head></head>");
    }
    head = $("head").first();
  }

  const baseEl = $("<base>").attr("href", baseUrl.href);
  const resolvedBridgeScript =
    typeof clientBridgeScript === "function"
      ? clientBridgeScript(baseUrl)
      : clientBridgeScript;
  const bridgeEl = $("<script>")
    .attr("data-canfeed-bridge", "v3")
    .text(resolvedBridgeScript);
  head.prepend(baseEl, bridgeEl);

  return {
    body: $.html(),
    contentType: HTML_CONTENT_TYPE,
    rewriteMs: performance.now() - start,
    rewrittenUrls,
    offloadedUrls,
  };
}
