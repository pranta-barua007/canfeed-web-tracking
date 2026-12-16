import * as cheerio from "cheerio";
import { describe, expect, it } from "bun:test";
import { rewriteCss } from "@/features/proxy/rewriters/css";
import { rewriteHtml } from "@/features/proxy/rewriters/html";
import {
  buildScriptErrorFallback,
  rewriteJs,
} from "@/features/proxy/rewriters/js";
import { PROXY_V3_PATH } from "@/features/proxy/types";

const TARGET_URL = new URL("https://site.com/blog/post.html");
const ROOT_TARGET_URL = new URL("https://site.com/");
const CSS_BASE_URL = new URL("https://site.com/assets/css/app.css");
const JS_BASE_URL = new URL("https://site.com/assets/js/main.js");
const PROXY_ORIGIN = "https://canfeed.example.com";
const BRIDGE_SCRIPT = 'window.__CANFEED_V3__ = true; if (1 < 2 && 3 > 1) {}';

function expectedProxyUrl(targetHref: string, kind: string): string {
  const base = `${PROXY_ORIGIN}${PROXY_V3_PATH}?url=${encodeURIComponent(targetHref)}&kind=${kind}`;
  return targetHref.includes("/_next/")
    ? `${base}&__next_bypass=/_next/`
    : base;
}

describe("rewriteCss", () => {
  it("proxies @import rules once as stylesheet without double-wrapping url()", () => {
    const css = [
      '@import "./reset.css";',
      "@import '/theme/tokens.css' screen;",
      '@import url("../shared/base.css");',
      "@import url(https://cdn.example.com/grid.css) (min-width: 600px);",
    ].join("\n");

    const result = rewriteCss(css, {
      baseUrl: CSS_BASE_URL,
      proxyOrigin: PROXY_ORIGIN,
    });

    expect(result.contentType).toBe("text/css; charset=utf-8");
    expect(result.rewriteMs).toBeGreaterThanOrEqual(0);
    expect(result.rewrittenUrls).toBe(4);
    expect(result.offloadedUrls).toBe(0);

    expect(result.body).toContain(
      `@import "${expectedProxyUrl("https://site.com/assets/css/reset.css", "stylesheet")}";`
    );
    expect(result.body).toContain(
      `@import '${expectedProxyUrl("https://site.com/theme/tokens.css", "stylesheet")}' screen;`
    );
    expect(result.body).toContain(
      `@import url("${expectedProxyUrl("https://site.com/assets/shared/base.css", "stylesheet")}");`
    );
    expect(result.body).toContain(
      `@import url("${expectedProxyUrl("https://cdn.example.com/grid.css", "stylesheet")}") (min-width: 600px);`
    );

    const proxyOccurrences = result.body.split(PROXY_V3_PATH).length - 1;
    expect(proxyOccurrences).toBe(4);
  });

  it("proxies fonts and offloads images in url() tokens", () => {
    const css = `
      @font-face {
        font-family: "Inter";
        src: url('../fonts/inter.woff2?v=2#iefix') format("woff2"),
             url(https://fonts.gstatic.com/s/inter/v12/abc) format("woff2");
      }
      .hero {
        background-image: url("/images/hero.webp");
        mask-image: url(../img/mask.png);
      }
    `;

    const result = rewriteCss(css, {
      baseUrl: CSS_BASE_URL,
      proxyOrigin: PROXY_ORIGIN,
    });

    expect(result.rewrittenUrls).toBe(2);
    expect(result.offloadedUrls).toBe(2);
    expect(result.body).toContain(
      `url('${expectedProxyUrl("https://site.com/assets/fonts/inter.woff2?v=2#iefix", "font")}')`
    );
    expect(result.body).toContain(
      `url("${expectedProxyUrl("https://fonts.gstatic.com/s/inter/v12/abc", "font")}")`
    );
    expect(result.body).toContain('url("https://site.com/images/hero.webp")');
    expect(result.body).toContain('url("https://site.com/assets/img/mask.png")');
  });

  it("preserves data URLs, hash fragments, comments, strings, and already-proxied URLs", () => {
    const alreadyProxied = expectedProxyUrl(
      "https://site.com/assets/fonts/inter.woff2",
      "font"
    );
    const css = `
      /* @import "./ignored.css"; background: url(/ignored.png); */
      .icon {
        content: "url(/inside-string.png)";
        background: url("data:image/svg+xml;base64,PHN2Zz4=");
        clip-path: url(#clip-shape);
        src: url("${alreadyProxied}");
      }
    `;

    const result = rewriteCss(css, {
      baseUrl: CSS_BASE_URL,
      proxyOrigin: PROXY_ORIGIN,
    });

    expect(result.rewrittenUrls).toBe(0);
    expect(result.offloadedUrls).toBe(0);
    expect(result.body).toBe(css);
  });
});

describe("rewriteJs", () => {
  it("rewrites static import, side-effect import, export from, and dynamic import specifiers", () => {
    const code = [
      'import defaultExport, { a, b as c } from "./utils.js";',
      "import * as ns from '../shared/ns.js';",
      'import "/polyfills/fetch.js";',
      'export { foo, bar as baz } from "./reexport.js";',
      'export * from "https://cdn.example.com/lib.js";',
      'export * as ext from "http://cdn.example.com/ext.js";',
      'const lazy = () => import( /* chunk */ "./chunk.js" );',
      'const jsonMod = () => import("./data.js", { with: { type: "javascript" } });',
    ].join("\n");

    const result = rewriteJs(code, {
      baseUrl: JS_BASE_URL,
      proxyOrigin: PROXY_ORIGIN,
    });

    expect(result.contentType).toBe("application/javascript; charset=utf-8");
    expect(result.rewriteMs).toBeGreaterThanOrEqual(0);
    expect(result.rewrittenUrls).toBe(8);
    expect(result.offloadedUrls).toBe(0);

    expect(result.body).toContain(
      `from "${expectedProxyUrl("https://site.com/assets/js/utils.js", "script")}"`
    );
    expect(result.body).toContain(
      `from '${expectedProxyUrl("https://site.com/assets/shared/ns.js", "script")}'`
    );
    expect(result.body).toContain(
      `import "${expectedProxyUrl("https://site.com/polyfills/fetch.js", "script")}";`
    );
    expect(result.body).toContain(
      `from "${expectedProxyUrl("https://site.com/assets/js/reexport.js", "script")}"`
    );
    expect(result.body).toContain(
      `from "${expectedProxyUrl("https://cdn.example.com/lib.js", "script")}"`
    );
    expect(result.body).toContain(
      `from "${expectedProxyUrl("http://cdn.example.com/ext.js", "script")}"`
    );
    expect(result.body).toContain(
      `import( /* chunk */ "${expectedProxyUrl("https://site.com/assets/js/chunk.js", "script")}" )`
    );
    expect(result.body).toContain(
      `import("${expectedProxyUrl("https://site.com/assets/js/data.js", "script")}", { with: { type: "javascript" } })`
    );
  });

  it("leaves bare specifiers, non-literal dynamic imports, member calls, and already-proxied URLs untouched", () => {
    const alreadyProxied = expectedProxyUrl(
      "https://site.com/assets/js/already.js",
      "script"
    );
    const code = [
      'import React from "react";',
      'import { debounce } from "lodash";',
      'export { render } from "@scope/pkg";',
      'const m = import("react");',
      'const dynamicExpr = (name) => import("./locales/" + name + ".js");',
      'const meta = import.meta.url;',
      'const call = loader.import("./not-dynamic.js");',
      'const opt = loader?.import("./not-dynamic-opt.js");',
      `import "${alreadyProxied}";`,
    ].join("\n");

    const result = rewriteJs(code, {
      baseUrl: JS_BASE_URL,
      proxyOrigin: PROXY_ORIGIN,
    });

    expect(result.rewrittenUrls).toBe(0);
    expect(result.body).toBe(code);
  });

  it("does not rewrite imports inside strings or comments and survives regex literals", () => {
    const code = [
      `const str1 = "import './not-real.js'";`,
      `const str2 = 'export * from "./also-not-real.js"';`,
      "const tpl = `import './template-fake.js' ${await import('./template-real.js')}`;",
      "// import './comment.js'",
      "/* export { x } from './block-comment.js' */",
      "const quoteRe = /'/;",
      'import "./after-regex.js";',
    ].join("\n");

    const result = rewriteJs(code, {
      baseUrl: JS_BASE_URL,
      proxyOrigin: PROXY_ORIGIN,
    });

    expect(result.rewrittenUrls).toBe(2);
    expect(result.body).toContain(`const str1 = "import './not-real.js'";`);
    expect(result.body).toContain(
      `const str2 = 'export * from "./also-not-real.js"';`
    );
    expect(result.body).toContain("import './template-fake.js'");
    expect(result.body).toContain("// import './comment.js'");
    expect(result.body).toContain(
      "/* export { x } from './block-comment.js' */"
    );
    expect(result.body).toContain(
      `import('${expectedProxyUrl("https://site.com/assets/js/template-real.js", "script")}')`
    );
    expect(result.body).toContain(
      `import "${expectedProxyUrl("https://site.com/assets/js/after-regex.js", "script")}";`
    );
  });

  it("buildScriptErrorFallback safely escapes quotes and </script>", () => {
    const maliciousUrl = 'https://evil.example.com/"</script><script>alert(1)</script>';
    const fallback = buildScriptErrorFallback(maliciousUrl, 502);

    expect(fallback).not.toContain("</script>");
    expect(fallback).not.toContain("<script>");
    expect(fallback).toContain("\\u003c/script\\u003e");
    expect(fallback).toContain('\\"');
    expect(fallback).toContain("502");
    expect(() => new Function(fallback)).not.toThrow();
  });
});

describe("rewriteHtml", () => {
  it("prepends <base> and bridge <script> into <head lang='en'>, <HEAD>, and missing <head>", () => {
    const cases = [
      '<!doctype html><html><head lang="en"><title>A</title></head><body>Hi</body></html>',
      "<!doctype html><html><HEAD><title>B</title></HEAD><body>Hi</body></html>",
      "<div>No head at all</div>",
      "<html><body><main>Missing head</main></body></html>",
    ];

    for (const html of cases) {
      const result = rewriteHtml(html, {
        targetUrl: TARGET_URL,
        proxyOrigin: PROXY_ORIGIN,
        clientBridgeScript: BRIDGE_SCRIPT,
      });

      expect(result.contentType).toBe("text/html; charset=utf-8");
      expect(result.rewriteMs).toBeGreaterThanOrEqual(0);

      const $ = cheerio.load(result.body);
      const head = $("head").first();
      expect(head.length).toBe(1);

      const children = head.children();
      expect(children.eq(0).is("base")).toBe(true);
      expect(children.eq(0).attr("href")).toBe(TARGET_URL.href);

      expect(children.eq(1).is("script")).toBe(true);
      expect(children.eq(1).attr("data-canfeed-bridge")).toBe("v3");
      expect(children.eq(1).text()).toBe(BRIDGE_SCRIPT);
    }

    const withLang = rewriteHtml(cases[0], {
      targetUrl: TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });
    const $lang = cheerio.load(withLang.body);
    expect($lang("head").attr("lang")).toBe("en");
  });

  it("proxies same-origin scripts (v2 regression), strips integrity/nonce, and avoids double-wrapping", () => {
    const alreadyProxied = expectedProxyUrl("https://site.com/already.js", "script");
    const html = `
      <html>
        <head>
          <script src="https://site.com/app.js" integrity="sha384-abc" nonce="n1"></script>
          <script src="/vendor/chunk.js" integrity="sha384-def" nonce="n2"></script>
          <script src="${alreadyProxied}" integrity="sha384-old"></script>
        </head>
        <body></body>
      </html>
    `;

    const result = rewriteHtml(html, {
      targetUrl: ROOT_TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });

    const $ = cheerio.load(result.body);
    const scripts = $("script[src]");
    expect(scripts.length).toBe(3);

    expect(scripts.eq(0).attr("src")).toBe(
      expectedProxyUrl("https://site.com/app.js", "script")
    );
    expect(scripts.eq(0).attr("integrity")).toBeUndefined();
    expect(scripts.eq(0).attr("nonce")).toBeUndefined();

    expect(scripts.eq(1).attr("src")).toBe(
      expectedProxyUrl("https://site.com/vendor/chunk.js", "script")
    );
    expect(scripts.eq(1).attr("integrity")).toBeUndefined();
    expect(scripts.eq(1).attr("nonce")).toBeUndefined();

    expect(scripts.eq(2).attr("src")).toBe(alreadyProxied);
    expect(scripts.eq(2).attr("integrity")).toBeUndefined();
    expect(result.rewrittenUrls).toBe(2);
  });

  it("proxies link fonts once, strips SRI on proxied links, offloads icons/preload images, and leaves canonical/preconnect untouched", () => {
    const html = `
      <html>
        <head>
          <link rel="preload" as="font" href="/fonts/inter.woff2" integrity="sha384-font">
          <link rel="stylesheet" href="/css/main.css" integrity="sha384-css">
          <link rel="modulepreload" href="/js/app.mjs" integrity="sha384-js">
          <link rel="manifest" href="/manifest.webmanifest">
          <link rel="icon" href="/favicon.ico">
          <link rel="preload" as="image" href="/images/hero.avif">
          <link rel="canonical" href="https://site.com/blog/post.html">
          <link rel="preconnect" href="https://fonts.gstatic.com">
          <link rel="alternate" type="application/rss+xml" href="/feed.xml">
        </head>
        <body></body>
      </html>
    `;

    const result = rewriteHtml(html, {
      targetUrl: TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });

    const $ = cheerio.load(result.body);

    const fontHref = $('link[rel="preload"][as="font"]').attr("href") ?? "";
    expect(fontHref).toBe(
      expectedProxyUrl("https://site.com/fonts/inter.woff2", "font")
    );
    expect(fontHref.split(PROXY_V3_PATH).length - 1).toBe(1);
    expect($('link[rel="preload"][as="font"]').attr("integrity")).toBeUndefined();

    expect($('link[rel="stylesheet"]').attr("href")).toBe(
      expectedProxyUrl("https://site.com/css/main.css", "stylesheet")
    );
    expect($('link[rel="stylesheet"]').attr("integrity")).toBeUndefined();

    expect($('link[rel="modulepreload"]').attr("href")).toBe(
      expectedProxyUrl("https://site.com/js/app.mjs", "script")
    );
    expect($('link[rel="modulepreload"]').attr("integrity")).toBeUndefined();

    expect($('link[rel="manifest"]').attr("href")).toBe(
      expectedProxyUrl("https://site.com/manifest.webmanifest", "data")
    );

    expect($('link[rel="icon"]').attr("href")).toBe(
      "https://site.com/favicon.ico"
    );
    expect($('link[rel="preload"][as="image"]').attr("href")).toBe(
      "https://site.com/images/hero.avif"
    );

    expect($('link[rel="canonical"]').attr("href")).toBe(
      "https://site.com/blog/post.html"
    );
    expect($('link[rel="preconnect"]').attr("href")).toBe(
      "https://fonts.gstatic.com"
    );
    expect($('link[rel="alternate"]').attr("href")).toBe("/feed.xml");

    expect(result.rewrittenUrls).toBe(4);
    expect(result.offloadedUrls).toBe(2);
  });

  it("offloads img src, Cloudinary comma srcset, media, embeds, and SVG images while setting referrerpolicy on img", () => {
    const html = `
      <html>
        <body>
          <img
            id="hero"
            src="/images/hero.jpg"
            srcset="https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg 400w, /cdn/w_800,f_auto/sample.jpg 800w"
          >
          <img id="data-img" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
          <picture>
            <source srcset="/images/pic-1x.webp 1x, /images/pic-2x.webp 2x">
          </picture>
          <video poster="/images/poster.jpg" src="/media/clip.mp4">
            <source src="/media/clip.webm">
            <track src="/media/captions.vtt">
          </video>
          <audio src="/media/podcast.mp3"></audio>
          <object data="/embeds/doc.pdf"></object>
          <embed src="/embeds/widget.swf">
          <iframe src="/embeds/frame.html"></iframe>
          <svg>
            <image id="svg-href" href="/images/icon.svg"></image>
            <image id="svg-xlink" xlink:href="/images/legacy.svg"></image>
          </svg>
          <form id="search" action="/search"></form>
          <form id="empty-action" action=""></form>
        </body>
      </html>
    `;

    const result = rewriteHtml(html, {
      targetUrl: TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });

    const $ = cheerio.load(result.body);

    expect($("#hero").attr("src")).toBe("https://site.com/images/hero.jpg");
    expect($("#hero").attr("srcset")).toBe(
      "https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg 400w, https://site.com/cdn/w_800,f_auto/sample.jpg 800w"
    );
    expect($("#hero").attr("referrerpolicy")).toBe("no-referrer");

    expect($("#data-img").attr("src")).toBe(
      "data:image/gif;base64,R0lGODlhAQABAAAAACw="
    );
    expect($("picture source").attr("srcset")).toBe(
      "https://site.com/images/pic-1x.webp 1x, https://site.com/images/pic-2x.webp 2x"
    );
    expect($("video").attr("poster")).toBe(
      "https://site.com/images/poster.jpg"
    );
    expect($("video").attr("src")).toBe("https://site.com/media/clip.mp4");
    expect($("video source").attr("src")).toBe(
      "https://site.com/media/clip.webm"
    );
    expect($("track").attr("src")).toBe("https://site.com/media/captions.vtt");
    expect($("audio").attr("src")).toBe("https://site.com/media/podcast.mp3");
    expect($("object").attr("data")).toBe("https://site.com/embeds/doc.pdf");
    expect($("embed").attr("src")).toBe("https://site.com/embeds/widget.swf");
    expect($("iframe").attr("src")).toBe("https://site.com/embeds/frame.html");
    expect($("#svg-href").attr("href")).toBe("https://site.com/images/icon.svg");
    expect(result.body).toContain(
      '<image id="svg-xlink" xlink:href="https://site.com/images/legacy.svg">'
    );

    expect($("#search").attr("action")).toBe(
      expectedProxyUrl("https://site.com/search", "document")
    );
    expect($("#empty-action").attr("action")).toBe("");
  });

  it("rewrites importmap URLs safely, escapes </script>, and ignores invalid importmap JSON", () => {
    const html = `
      <html>
        <head>
          <script type="importmap" id="valid-map">
            {
              "imports": {
                "react": "/vendor/react.mjs",
                "local": "./local.mjs",
                "cdn": "https://cdn.example.com/lib.mjs",
                "bare": "bare-pkg",
                "danger": "\\u003c/script\\u003e"
              },
              "scopes": {
                "/admin/": {
                  "react": "../vendor/admin-react.mjs"
                }
              }
            }
          </script>
          <script type="importmap" id="broken-map">{ not valid json</script>
          <script type="module" id="inline-mod">
            import x from "./entry.js";
            import React from "react";
          </script>
        </head>
        <body></body>
      </html>
    `;

    const result = rewriteHtml(html, {
      targetUrl: TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });

    const $ = cheerio.load(result.body);
    const rawMapText = $("#valid-map").text();
    expect(rawMapText).not.toContain("</script>");

    const parsedMap = JSON.parse(rawMapText) as {
      imports: Record<string, string>;
      scopes: Record<string, Record<string, string>>;
    };
    expect(parsedMap.imports.react).toBe(
      expectedProxyUrl("https://site.com/vendor/react.mjs", "script")
    );
    expect(parsedMap.imports.local).toBe(
      expectedProxyUrl("https://site.com/blog/local.mjs", "script")
    );
    expect(parsedMap.imports.cdn).toBe(
      expectedProxyUrl("https://cdn.example.com/lib.mjs", "script")
    );
    expect(parsedMap.imports.bare).toBe("bare-pkg");
    expect(parsedMap.imports.danger).toBe("</script>");
    expect(rawMapText).toContain("\\u003c/script\\u003e");
    expect(parsedMap.scopes["/admin/"].react).toBe(
      expectedProxyUrl("https://site.com/vendor/admin-react.mjs", "script")
    );

    expect($("#broken-map").text()).toBe("{ not valid json");

    const inlineMod = $("#inline-mod").text();
    expect(inlineMod).toContain(
      `from "${expectedProxyUrl("https://site.com/blog/entry.js", "script")}"`
    );
    expect(inlineMod).toContain('import React from "react";');
  });

  it("rewrites inline <style> and style attributes, strips CSP/XFO meta tags, and honors valid <base>", () => {
    const html = `
      <html>
        <head>
          <base href="/sub/app/">
          <base href="https://ignored-second.example.com/">
          <meta http-equiv="  Content-Security-Policy  " content="default-src 'self'">
          <META HTTP-EQUIV="Content-Security-Policy-Report-Only" content="default-src 'none'">
          <meta http-equiv="X-Frame-Options" content="DENY">
          <meta http-equiv="X-UA-Compatible" content="IE=edge">
          <style>
            @font-face { src: url("fonts/brand.woff2"); }
            body { background: url("images/bg.png"); }
          </style>
        </head>
        <body>
          <div id="card" style="background: url(images/card.webp)"></div>
        </body>
      </html>
    `;

    const result = rewriteHtml(html, {
      targetUrl: TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });

    const $ = cheerio.load(result.body);

    expect($("base").length).toBe(1);
    expect($("base").attr("href")).toBe("https://site.com/sub/app/");

    expect($("meta[http-equiv]").length).toBe(1);
    expect($("meta[http-equiv]").attr("http-equiv")).toBe("X-UA-Compatible");

    const styleText = $("style").text();
    expect(styleText).toContain(
      `url("${expectedProxyUrl("https://site.com/sub/app/fonts/brand.woff2", "font")}")`
    );
    expect(styleText).toContain('url("https://site.com/sub/app/images/bg.png")');

    expect($("#card").attr("style")).toBe(
      'background: url("https://site.com/sub/app/images/card.webp")'
    );

    expect(result.rewrittenUrls).toBe(1);
    expect(result.offloadedUrls).toBe(2);
  });

  it("ignores malformed or unsafe <base> and falls back to targetUrl", () => {
    const html = `
      <html>
        <head>
          <base href="javascript:alert(1)">
          <img src="pic.png">
        </head>
        <body></body>
      </html>
    `;

    const result = rewriteHtml(html, {
      targetUrl: TARGET_URL,
      proxyOrigin: PROXY_ORIGIN,
      clientBridgeScript: BRIDGE_SCRIPT,
    });

    const $ = cheerio.load(result.body);
    expect($("base").length).toBe(1);
    expect($("base").attr("href")).toBe(TARGET_URL.href);
    expect($("img").attr("src")).toBe("https://site.com/blog/pic.png");
  });
});
