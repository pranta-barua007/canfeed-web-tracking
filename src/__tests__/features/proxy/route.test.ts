import * as cheerio from "cheerio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleProxyRequest } from "@/features/proxy/handler";
import {
  MAX_REWRITE_BYTES,
  resetRateLimitStore,
  type DnsLookupFn,
} from "@/features/proxy/security";

const PROXY_ORIGIN = "https://canfeed.test";

const publicLookup: DnsLookupFn = async () => [
  { address: "93.184.216.34", family: 4 },
];

function makeProxyRequest(
  targetUrl: string,
  options?: {
    kind?: string;
    method?: string;
    headers?: HeadersInit;
    body?: BodyInit | null;
  }
): Request {
  const params = new URLSearchParams({ url: targetUrl });
  if (options?.kind) {
    params.set("kind", options.kind);
  }
  const init: RequestInit = {
    method: options?.method ?? "GET",
    headers: options?.headers,
  };
  if (options?.body !== undefined) {
    init.body = options.body;
  }
  return new Request(`${PROXY_ORIGIN}/api/proxy/v3?${params.toString()}`, init);
}

afterEach(() => {
  resetRateLimitStore();
});

describe("handleProxyRequest", () => {
  it("rewrites HTML assets, offloads images, injects bridge with resolved base href, and hardens headers", async () => {
    const upstreamHtml = [
      "<!doctype html>",
      "<html>",
      "<head>",
      '<base href="/docs/">',
      '<link rel="stylesheet" href="styles/main.css" integrity="sha384-css">',
      '<link rel="preload" as="font" href="fonts/inter.woff2">',
      '<script src="js/app.js" integrity="sha384-js" nonce="n1"></script>',
      "</head>",
      "<body>",
      '<img src="images/hero.png" srcset="images/hero-1x.png 1x, images/hero-2x.png 2x">',
      "</body>",
      "</html>",
    ].join("");

    const mockFetch: typeof fetch = async () =>
      new Response(upstreamHtml, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": "session=secret; HttpOnly",
          "access-control-allow-origin": "*",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'none'",
        },
      });

    const res = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/start", { kind: "document" }),
      {
        lookupFn: publicLookup,
        fetchFn: mockFetch,
        disableRateLimit: true,
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("x-canfeed-proxy-mode")).toBe("rewrite-html");
    expect(res.headers.get("x-canfeed-rewrite-ms")).toMatch(/^\d+\.\d$/);
    expect(res.headers.get("access-control-allow-origin")).toBe(PROXY_ORIGIN);
    expect(res.headers.get("access-control-allow-origin")).not.toBe("*");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.has("set-cookie")).toBe(false);

    const html = await res.text();
    const $ = cheerio.load(html);

    const scriptEl = $('script[src]').first();
    expect(scriptEl.attr("src")).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/docs/js/app.js"
      )}&kind=script`
    );
    expect(scriptEl.attr("integrity")).toBeUndefined();
    expect(scriptEl.attr("nonce")).toBeUndefined();

    expect($('link[rel="stylesheet"]').attr("href")).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/docs/styles/main.css"
      )}&kind=stylesheet`
    );
    expect($('link[rel="preload"][as="font"]').attr("href")).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/docs/fonts/inter.woff2"
      )}&kind=font`
    );

    const imgEl = $("img").first();
    expect(imgEl.attr("src")).toBe("https://target.example.com/docs/images/hero.png");
    expect(imgEl.attr("srcset")).toBe(
      "https://target.example.com/docs/images/hero-1x.png 1x, https://target.example.com/docs/images/hero-2x.png 2x"
    );
    expect(imgEl.attr("referrerpolicy")).toBe("no-referrer");

    const bridgeScript = $('script[data-canfeed-bridge="v3"]').text();
    expect(bridgeScript).toContain('"proxyOrigin":"https://canfeed.test"');
    expect(bridgeScript).toContain('"proxyPath":"/api/proxy/v3"');
    expect(bridgeScript).toContain('"targetOrigin":"https://target.example.com"');
    expect(bridgeScript).toContain('"baseUrl":"https://target.example.com/docs/"');
  });

  it("preserves upstream 404 status when rewriting custom HTML error pages", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response("<html><body><h1>Not Found</h1></body></html>", {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8" },
      });

    const res = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/missing", { kind: "document" }),
      {
        lookupFn: publicLookup,
        fetchFn: mockFetch,
        disableRateLimit: true,
      }
    );

    expect(res.status).toBe(404);
    expect(res.headers.get("x-canfeed-proxy-mode")).toBe("rewrite-html");
    const body = await res.text();
    expect(body).toContain("Not Found");
    expect(body).toContain('data-canfeed-bridge="v3"');
  });

  it("rewrites CSS @import and font URLs through proxy and offloads image URLs", async () => {
    const upstreamCss = [
      '@import "./reset.css";',
      '@font-face { src: url("../fonts/inter.woff2"); }',
      '.hero { background-image: url("../img/hero.png"); }',
    ].join("\n");

    const mockFetch: typeof fetch = async () =>
      new Response(upstreamCss, {
        status: 200,
        headers: { "content-type": "text/css; charset=utf-8" },
      });

    const res = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/assets/css/app.css", {
        kind: "stylesheet",
      }),
      {
        lookupFn: publicLookup,
        fetchFn: mockFetch,
        disableRateLimit: true,
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(res.headers.get("x-canfeed-proxy-mode")).toBe("rewrite-css");
    expect(res.headers.get("x-canfeed-rewrite-ms")).toMatch(/^\d+\.\d$/);

    const css = await res.text();
    expect(css).toContain(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/assets/css/reset.css"
      )}&kind=stylesheet`
    );
    expect(css).toContain(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/assets/fonts/inter.woff2"
      )}&kind=font`
    );
    expect(css).toContain('url("https://target.example.com/assets/img/hero.png")');
  });

  it("rewrites relative JS module imports and returns safe fallback JS for failed scripts", async () => {
    const jsFetch: typeof fetch = async () =>
      new Response('import { boot } from "./chunk.js"; boot();', {
        status: 200,
        headers: { "content-type": "application/javascript; charset=utf-8" },
      });

    const jsRes = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/static/main.mjs", {
        kind: "script",
      }),
      {
        lookupFn: publicLookup,
        fetchFn: jsFetch,
        disableRateLimit: true,
      }
    );

    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("x-canfeed-proxy-mode")).toBe("rewrite-js");
    expect(jsRes.headers.get("x-canfeed-rewrite-ms")).toMatch(/^\d+\.\d$/);
    expect(await jsRes.text()).toContain(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/static/chunk.js"
      )}&kind=script`
    );

    const missingFetch: typeof fetch = async () =>
      new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain" },
      });

    const fallbackRes = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/static/missing.js", {
        kind: "script",
      }),
      {
        lookupFn: publicLookup,
        fetchFn: missingFetch,
        disableRateLimit: true,
      }
    );

    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("content-type")).toBe(
      "application/javascript; charset=utf-8"
    );
    expect(fallbackRes.headers.get("x-canfeed-proxy-mode")).toBe("script-fallback");
    const fallbackBody = await fallbackRes.text();
    expect(fallbackBody).toContain("console.warn");
    expect(fallbackBody).toContain("https://target.example.com/static/missing.js");
    expect(fallbackBody).toContain("status: 404");

    const htmlCatchAllFetch: typeof fetch = async () =>
      new Response("<html><body>SPA fallback</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });

    const catchAllRes = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/static/chunk-old.js", {
        kind: "script",
      }),
      {
        lookupFn: publicLookup,
        fetchFn: htmlCatchAllFetch,
        disableRateLimit: true,
      }
    );

    expect(catchAllRes.status).toBe(200);
    expect(catchAllRes.headers.get("x-canfeed-proxy-mode")).toBe("script-fallback");
    expect(catchAllRes.headers.get("content-type")).toBe(
      "application/javascript; charset=utf-8"
    );
  });

  it("streams binary media untouched and preserves range headers", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mockFetch: typeof fetch = async () =>
      new Response(pngBytes, {
        status: 206,
        headers: {
          "content-type": "image/png",
          "accept-ranges": "bytes",
          "content-range": "bytes 0-7/16",
          "content-length": String(pngBytes.byteLength),
        },
      });

    const res = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/media/logo.png", {
        kind: "image",
        headers: { range: "bytes=0-7" },
      }),
      {
        lookupFn: publicLookup,
        fetchFn: mockFetch,
        disableRateLimit: true,
      }
    );

    expect(res.status).toBe(206);
    expect(res.headers.get("x-canfeed-proxy-mode")).toBe("stream");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-range")).toBe("bytes 0-7/16");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes);
  });

  it("returns null body without throwing for 204, 304, and HEAD responses", async () => {
    const cases: Array<{ method: string; upstreamStatus: number }> = [
      { method: "GET", upstreamStatus: 204 },
      { method: "GET", upstreamStatus: 304 },
      { method: "HEAD", upstreamStatus: 200 },
    ];

    for (const testCase of cases) {
      const mockFetch: typeof fetch = async () =>
        new Response(null, {
          status: testCase.upstreamStatus,
          headers: { "content-type": "text/html; charset=utf-8", etag: '"v1"' },
        });

      const res = await handleProxyRequest(
        makeProxyRequest("https://target.example.com/resource", {
          method: testCase.method,
        }),
        {
          lookupFn: publicLookup,
          fetchFn: mockFetch,
          disableRateLimit: true,
        }
      );

      expect(res.status).toBe(testCase.upstreamStatus);
      expect(res.body).toBeNull();
      expect(res.headers.get("x-canfeed-proxy-mode")).toBe("passthrough");
      expect(await res.text()).toBe("");
    }
  });

  it("handles OPTIONS preflight with 204 and strict same-origin CORS", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const lookupSpy = vi.fn(publicLookup);

    const res = await handleProxyRequest(
      new Request(`${PROXY_ORIGIN}/api/proxy/v3`, { method: "OPTIONS" }),
      {
        lookupFn: lookupSpy,
        fetchFn: fetchSpy,
      }
    );

    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBe(PROXY_ORIGIN);
    expect(res.headers.get("access-control-allow-methods")).toBe(
      "GET, HEAD, POST, OPTIONS"
    );
    expect(res.headers.get("access-control-allow-headers")).toBe(
      "Content-Type, Accept, Range"
    );
    expect(res.headers.get("vary")).toBe("Origin");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lookupSpy).not.toHaveBeenCalled();
  });

  it("rejects DELETE with 405 METHOD_NOT_ALLOWED", async () => {
    const fetchSpy = vi.fn<typeof fetch>();

    const res = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/item", { method: "DELETE" }),
      {
        lookupFn: publicLookup,
        fetchFn: fetchSpy,
        disableRateLimit: true,
      }
    );

    expect(res.status).toBe(405);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.json()).toEqual({
      error: "Method not allowed",
      code: "METHOD_NOT_ALLOWED",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks cloud metadata SSRF targets with 403 BLOCKED_HOST", async () => {
    const fetchSpy = vi.fn<typeof fetch>();

    const res = await handleProxyRequest(
      makeProxyRequest("http://169.254.169.254/latest/meta-data/"),
      {
        lookupFn: publicLookup,
        fetchFn: fetchSpy,
        disableRateLimit: true,
      }
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const payload: unknown = await res.json();
    expect(payload).toMatchObject({ code: "BLOCKED_HOST" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enforces rate limiting and returns 429 with Retry-After when exceeded", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    const fixedNow = () => 1_700_000_000_000;

    for (let i = 0; i < 240; i++) {
      const res = await handleProxyRequest(
        makeProxyRequest("https://target.example.com/api/data", {
          kind: "data",
          headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1" },
        }),
        {
          lookupFn: publicLookup,
          fetchFn: fetchSpy,
          nowFn: fixedNow,
        }
      );
      expect(res.status).toBe(200);
    }

    const blocked = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/api/data", {
        kind: "data",
        headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1" },
      }),
      {
        lookupFn: publicLookup,
        fetchFn: fetchSpy,
        nowFn: fixedNow,
      }
    );

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(fetchSpy).toHaveBeenCalledTimes(240);
  });

  it("forwards bounded POST bodies and rejects oversized POST payloads with 413", async () => {
    let forwardedBody = "";
    const mockFetch: typeof fetch = async (_input, init) => {
      if (init?.body instanceof ArrayBuffer) {
        forwardedBody = new TextDecoder().decode(init.body);
      }
      return new Response('{"received":true}', {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    };

    const okRes = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/api/submit", {
        kind: "data",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"hello":"world"}',
      }),
      {
        lookupFn: publicLookup,
        fetchFn: mockFetch,
        disableRateLimit: true,
      }
    );

    expect(okRes.status).toBe(201);
    expect(forwardedBody).toBe('{"hello":"world"}');

    const fetchSpy = vi.fn<typeof fetch>();
    const tooLargeRes = await handleProxyRequest(
      makeProxyRequest("https://target.example.com/api/submit", {
        kind: "data",
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(MAX_REWRITE_BYTES + 1),
        },
        body: "small",
      }),
      {
        lookupFn: publicLookup,
        fetchFn: fetchSpy,
        disableRateLimit: true,
      }
    );

    expect(tooLargeRes.status).toBe(413);
    expect(await tooLargeRes.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("derives proxyOrigin from validated Host and X-Forwarded-Proto headers", async () => {
    const res = await handleProxyRequest(
      new Request("http://localhost:3000/api/proxy/v3", {
        method: "OPTIONS",
        headers: {
          host: "127.0.0.1:3199",
        },
      })
    );

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:3199");

    const httpsRes = await handleProxyRequest(
      new Request("http://localhost:3000/api/proxy/v3", {
        method: "OPTIONS",
        headers: {
          host: "canfeed.example.com",
          "x-forwarded-proto": "https",
        },
      })
    );

    expect(httpsRes.headers.get("access-control-allow-origin")).toBe("https://canfeed.example.com");

    const malformedRes = await handleProxyRequest(
      new Request("http://localhost:3000/api/proxy/v3", {
        method: "OPTIONS",
        headers: {
          host: "evil.com/path@hack",
        },
      })
    );

    expect(malformedRes.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  });
});
