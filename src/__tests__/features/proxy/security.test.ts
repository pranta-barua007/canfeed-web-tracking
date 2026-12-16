import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  ALLOWED_PROXY_METHODS,
  buildProxyResponseHeaders,
  buildUpstreamHeaders,
  checkRateLimit,
  isBlockedIp,
  MAX_REDIRECTS,
  MAX_REWRITE_BYTES,
  resetRateLimitStore,
  UPSTREAM_TIMEOUT_MS,
  validateTargetUrl,
  type DnsLookupFn,
} from "@/features/proxy/security";

afterEach(() => {
  resetRateLimitStore();
});

describe("security constants", () => {
  it("exports expected proxy guard limits and allowed methods", () => {
    expect(ALLOWED_PROXY_METHODS).toEqual(["GET", "HEAD", "POST", "OPTIONS"]);
    expect(MAX_REDIRECTS).toBe(5);
    expect(UPSTREAM_TIMEOUT_MS).toBe(15_000);
    expect(MAX_REWRITE_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe("isBlockedIp", () => {
  it("blocks all non-public IPv4 ranges", () => {
    const blockedIpv4 = [
      "0.0.0.0",
      "0.255.255.255",
      "10.0.0.1",
      "10.255.255.255",
      "100.64.0.1",
      "100.127.255.255",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "192.168.0.1",
      "192.168.255.255",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
    ];

    for (const ip of blockedIpv4) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it("allows public IPv4 addresses including neighbors of blocked ranges", () => {
    const publicIpv4 = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "192.167.255.255",
      "192.169.0.1",
      "198.17.255.255",
      "198.20.0.1",
      "223.255.255.254",
    ];

    for (const ip of publicIpv4) {
      expect(isBlockedIp(ip), `expected ${ip} to be allowed`).toBe(false);
    }
  });

  it("blocks non-public IPv6 ranges including dotted and hex IPv4-mapped forms", () => {
    const blockedIpv6 = [
      "::",
      "::1",
      "0:0:0:0:0:0:0:1",
      "::127.0.0.1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "febf::ffff",
      "ff00::1",
      "ff02::1",
      "2001:db8::1",
      "2001:0db8:85a3::8a2e:370:7334",
      "64:ff9b::1",
      "64:ff9b::169.254.169.254",
      "64:ff9b::a9fe:a9fe",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "::ffff:169.254.169.254",
      "0:0:0:0:0:ffff:7f00:0001",
      "0000:0000:0000:0000:0000:ffff:127.0.0.1",
      "::ffff:8.8.8.8",
    ];

    for (const ip of blockedIpv6) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it("allows public global unicast IPv6 addresses", () => {
    const publicIpv6 = [
      "2606:2800:220:1:248:1893:25c8:1946",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "2a00:1450:4001:800::200e",
    ];

    for (const ip of publicIpv6) {
      expect(isBlockedIp(ip), `expected ${ip} to be allowed`).toBe(false);
    }
  });

  it("fails closed for malformed or non-IP values", () => {
    const malformed = [
      "",
      "not-an-ip",
      "127.0.0.1 ",
      "[::1]",
      "fe80::1%eth0",
      "999.999.999.999",
      ":::1",
    ];

    for (const value of malformed) {
      expect(isBlockedIp(value), `expected ${value} to fail closed`).toBe(true);
    }
  });
});

describe("validateTargetUrl", () => {
  const publicLookup: DnsLookupFn = async () => [
    { address: "93.184.216.34", family: 4 },
  ];

  it("returns MISSING_URL (400) for null or empty input", async () => {
    for (const raw of [null, "", "   "]) {
      const result = await validateTargetUrl(raw, publicLookup);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("MISSING_URL");
        expect(result.error.status).toBe(400);
      }
    }
  });

  it("returns INVALID_URL (400) for malformed URLs, non-http schemes, and embedded credentials", async () => {
    const invalidUrls = [
      "not-a-valid-url",
      "file:///etc/passwd",
      "ftp://example.com/file.txt",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "https://user:pass@example.com/path",
      "https://user@example.com/path",
      "https://:secret@example.com/path",
    ];

    for (const raw of invalidUrls) {
      const result = await validateTargetUrl(raw, publicLookup);
      expect(result.ok, `expected ${raw} to fail`).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_URL");
        expect(result.error.status).toBe(400);
      }
    }
  });

  it("blocks reserved hostnames and literal private or mapped IP addresses with BLOCKED_HOST (403)", async () => {
    const lookupSpy = vi.fn(publicLookup);
    const blockedUrls = [
      "http://localhost/admin",
      "http://localhost./admin",
      "http://api.localhost:3000/",
      "http://printer.local/",
      "http://db.internal/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.google.internal./",
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://0x7f000001/",
      "http://2130706433/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[::ffff:a9fe:a9fe]/",
      "http://[fe80::1]/",
    ];

    for (const raw of blockedUrls) {
      const result = await validateTargetUrl(raw, lookupSpy);
      expect(result.ok, `expected ${raw} to be blocked`).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("BLOCKED_HOST");
        expect(result.error.status).toBe(403);
      }
    }

    expect(lookupSpy).not.toHaveBeenCalled();
  });

  it("allows literal public IPv4 and IPv6 URLs without DNS lookup", async () => {
    const lookupSpy = vi.fn(publicLookup);

    const ipv4 = await validateTargetUrl("https://93.184.216.34/doc", lookupSpy);
    expect(ipv4.ok).toBe(true);
    if (ipv4.ok) {
      expect(ipv4.url.href).toBe("https://93.184.216.34/doc");
    }

    const ipv6 = await validateTargetUrl(
      "https://[2606:4700:4700::1111]/doc",
      lookupSpy
    );
    expect(ipv6.ok).toBe(true);
    if (ipv6.ok) {
      expect(ipv6.url.hostname).toBe("[2606:4700:4700::1111]");
    }

    expect(lookupSpy).not.toHaveBeenCalled();
  });

  it("rejects domains whose DNS lookup returns any blocked IP, empty results, or errors", async () => {
    const privateDns: DnsLookupFn = async () => [
      { address: "10.0.0.42", family: 4 },
    ];
    const mixedDns: DnsLookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "::ffff:a9fe:a9fe", family: 6 },
    ];
    const emptyDns: DnsLookupFn = async () => [];
    const failingDns: DnsLookupFn = async () => {
      throw new Error("ENOTFOUND");
    };

    for (const resolver of [privateDns, mixedDns, emptyDns, failingDns]) {
      const result = await validateTargetUrl("https://evil.example.com/", resolver);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("BLOCKED_HOST");
        expect(result.error.status).toBe(403);
      }
    }
  });

  it("allows domains whose DNS records are all public", async () => {
    const dualStackPublicDns: DnsLookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ];

    const result = await validateTargetUrl(
      "https://example.com/articles/1?q=test",
      dualStackPublicDns
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.url.href).toBe("https://example.com/articles/1?q=test");
    }
  });
});

describe("buildUpstreamHeaders", () => {
  const targetUrl = new URL("https://target.example.com/app/page");

  it("forwards allowlisted headers, strips sensitive headers, and rewrites origin and referer", () => {
    const incoming = new Headers({
      accept: "text/html",
      "accept-language": "en-US,en;q=0.9",
      "cache-control": "no-cache",
      pragma: "no-cache",
      range: "bytes=0-1023",
      "if-none-match": '"etag-1"',
      "if-modified-since": "Wed, 21 Oct 2015 07:28:00 GMT",
      "sec-ch-ua": '"Chromium";v="131"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Linux"',
      "user-agent": "CustomBrowser/1.0",
      "content-type": "application/json",
      cookie: "session=secret",
      authorization: "Bearer top-secret",
      "proxy-authorization": "Basic abc",
      "x-forwarded-for": "203.0.113.5",
      host: "canfeed.example.com",
      origin: "https://canfeed.example.com",
      referer: "https://canfeed.example.com/canvas",
      "x-custom-secret": "drop-me",
    });

    const getHeaders = buildUpstreamHeaders(incoming, targetUrl, "GET");

    expect(getHeaders.get("accept")).toBe("text/html");
    expect(getHeaders.get("accept-language")).toBe("en-US,en;q=0.9");
    expect(getHeaders.get("range")).toBe("bytes=0-1023");
    expect(getHeaders.get("if-none-match")).toBe('"etag-1"');
    expect(getHeaders.get("user-agent")).toBe("CustomBrowser/1.0");
    expect(getHeaders.get("origin")).toBe("https://target.example.com");
    expect(getHeaders.get("referer")).toBe("https://target.example.com");

    expect(getHeaders.has("content-type")).toBe(false);
    expect(getHeaders.has("cookie")).toBe(false);
    expect(getHeaders.has("authorization")).toBe(false);
    expect(getHeaders.has("proxy-authorization")).toBe(false);
    expect(getHeaders.has("x-forwarded-for")).toBe(false);
    expect(getHeaders.has("host")).toBe(false);
    expect(getHeaders.has("x-custom-secret")).toBe(false);

    const postHeaders = buildUpstreamHeaders(incoming, targetUrl, "POST");
    expect(postHeaders.get("content-type")).toBe("application/json");
    expect(postHeaders.has("cookie")).toBe(false);
    expect(postHeaders.has("authorization")).toBe(false);
  });

  it("sets a default Chrome user-agent when incoming headers omit it", () => {
    const headers = buildUpstreamHeaders(new Headers(), targetUrl, "GET");
    const ua = headers.get("user-agent");
    expect(ua).toBeTruthy();
    expect(ua).toContain("Chrome/");
  });
});

describe("buildProxyResponseHeaders", () => {
  const proxyOrigin = "https://canfeed.example.com";

  it("relays allowlisted headers, strips unsafe upstream headers, and enforces strict proxyOrigin CORS", () => {
    const upstream = new Headers({
      "content-type": "text/css; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "last-modified": "Wed, 21 Oct 2015 07:28:00 GMT",
      etag: '"v1"',
      "accept-ranges": "bytes",
      "content-range": "bytes 0-99/100",
      "content-length": "100",
      "set-cookie": "sid=abc; HttpOnly",
      "content-security-policy": "default-src 'none'",
      "x-frame-options": "DENY",
      "strict-transport-security": "max-age=31536000",
      "cross-origin-embedder-policy": "require-corp",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
      "access-control-allow-origin": "*",
    });

    const headers = buildProxyResponseHeaders(upstream, proxyOrigin);

    expect(headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(headers.get("cache-control")).toBe("public, max-age=3600");
    expect(headers.get("etag")).toBe('"v1"');
    expect(headers.get("accept-ranges")).toBe("bytes");
    expect(headers.get("content-range")).toBe("bytes 0-99/100");
    expect(headers.get("content-length")).toBe("100");

    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("access-control-allow-origin")).toBe(proxyOrigin);
    expect(headers.get("access-control-allow-methods")).toBe(
      "GET, HEAD, POST, OPTIONS"
    );
    expect(headers.get("vary")).toBe("Origin");

    expect(headers.has("set-cookie")).toBe(false);
    expect(headers.has("content-security-policy")).toBe(false);
    expect(headers.has("x-frame-options")).toBe(false);
    expect(headers.has("strict-transport-security")).toBe(false);
    expect(headers.has("cross-origin-embedder-policy")).toBe(false);
    expect(headers.has("cross-origin-opener-policy")).toBe(false);
    expect(headers.has("cross-origin-resource-policy")).toBe(false);
  });

  it("omits content-length when response is rewritten or upstream sent content-encoding", () => {
    const plain = new Headers({ "content-length": "512" });
    const rewritten = buildProxyResponseHeaders(plain, proxyOrigin, {
      isRewritten: true,
    });
    expect(rewritten.has("content-length")).toBe(false);

    const compressed = new Headers({
      "content-length": "128",
      "content-encoding": "gzip",
    });
    const passthrough = buildProxyResponseHeaders(compressed, proxyOrigin);
    expect(passthrough.has("content-length")).toBe(false);
    expect(passthrough.has("content-encoding")).toBe(false);
  });
});

describe("checkRateLimit", () => {
  it("enforces exact boundary, returns retryAfterSec, and resets after window", () => {
    const start = 1_000_000;
    const config = { limit: 3, windowMs: 10_000 };

    expect(checkRateLimit("client-a", start, config)).toEqual({ allowed: true });
    expect(checkRateLimit("client-a", start + 1_000, config)).toEqual({
      allowed: true,
    });
    expect(checkRateLimit("client-a", start + 2_000, config)).toEqual({
      allowed: true,
    });

    const blocked = checkRateLimit("client-a", start + 3_500, config);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(7);

    expect(checkRateLimit("client-b", start + 3_500, config)).toEqual({
      allowed: true,
    });

    expect(checkRateLimit("client-a", start + 10_000, config)).toEqual({
      allowed: true,
    });
  });

  it("defaults to 240 requests per 60 seconds and bounds map size at 2000 keys", () => {
    const start = 5_000_000;

    for (let i = 0; i < 240; i++) {
      expect(checkRateLimit("burst-client", start + i)).toEqual({
        allowed: true,
      });
    }
    const overLimit = checkRateLimit("burst-client", start + 240);
    expect(overLimit.allowed).toBe(false);
    expect(overLimit.retryAfterSec).toBeGreaterThanOrEqual(1);

    resetRateLimitStore();

    const singleConfig = { limit: 1, windowMs: 60_000 };
    expect(checkRateLimit("key-0", start, singleConfig)).toEqual({
      allowed: true,
    });
    expect(checkRateLimit("key-0", start + 1, singleConfig).allowed).toBe(false);

    for (let i = 1; i <= 2_000; i++) {
      checkRateLimit(`key-${i}`, start + i, singleConfig);
    }

    expect(checkRateLimit("key-0", start + 2_001, singleConfig)).toEqual({
      allowed: true,
    });
  });
});
