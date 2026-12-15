import { describe, expect, it, vi } from "vitest";
import { fetchUpstream, readBoundedText } from "@/features/proxy/fetch-upstream";
import type { DnsLookupFn } from "@/features/proxy/security";

const publicLookup: DnsLookupFn = async () => [
  { address: "93.184.216.34", family: 4 },
];

describe("fetchUpstream", () => {
  it("rejects disallowed HTTP methods with METHOD_NOT_ALLOWED (405)", async () => {
    const fetchSpy = vi.fn<typeof fetch>();

    for (const method of ["DELETE", "PUT", "PATCH", "TRACE"]) {
      const result = await fetchUpstream({
        rawUrl: "https://example.com/",
        method,
        incomingHeaders: new Headers(),
        lookupFn: publicLookup,
        fetchFn: fetchSpy,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("METHOD_NOT_ALLOWED");
        expect(result.error.status).toBe(405);
      }
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards Range header, strips cookies and auth, and uses manual redirect", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response("chunk", { status: 206 });
    };

    const result = await fetchUpstream({
      rawUrl: "https://media.example.com/data.bin",
      method: "GET",
      incomingHeaders: new Headers({
        range: "bytes=0-1023",
        cookie: "session=secret",
        authorization: "Bearer token",
      }),
      lookupFn: publicLookup,
      fetchFn: mockFetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.response.status).toBe(206);
      expect(result.finalUrl.href).toBe("https://media.example.com/data.bin");
      expect(result.redirectsFollowed).toBe(0);
    }

    expect(capturedUrl).toBe("https://media.example.com/data.bin");
    expect(capturedInit?.redirect).toBe("manual");
    const sentHeaders = new Headers(capturedInit?.headers);
    expect(sentHeaders.get("range")).toBe("bytes=0-1023");
    expect(sentHeaders.get("origin")).toBe("https://media.example.com");
    expect(sentHeaders.get("referer")).toBe("https://media.example.com");
    expect(sentHeaders.has("cookie")).toBe(false);
    expect(sentHeaders.has("authorization")).toBe(false);
  });

  it("blocks redirect hops that target loopback or private addresses", async () => {
    const calledUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      calledUrls.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/internal-secret" },
      });
    };

    const result = await fetchUpstream({
      rawUrl: "https://public.example.com/start",
      method: "GET",
      incomingHeaders: new Headers(),
      lookupFn: publicLookup,
      fetchFn: mockFetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("BLOCKED_HOST");
      expect(result.error.status).toBe(403);
    }
    expect(calledUrls).toEqual(["https://public.example.com/start"]);
  });

  it("blocks redirect hops whose DNS resolves to a private IP", async () => {
    const calledUrls: string[] = [];
    const lookupFn: DnsLookupFn = async (hostname) => {
      if (hostname === "public.example.com") {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      return [{ address: "169.254.169.254", family: 4 }];
    };

    const mockFetch: typeof fetch = async (input) => {
      calledUrls.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: "https://rebind.example.com/latest/meta-data/" },
      });
    };

    const result = await fetchUpstream({
      rawUrl: "https://public.example.com/start",
      method: "GET",
      incomingHeaders: new Headers(),
      lookupFn,
      fetchFn: mockFetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("BLOCKED_HOST");
      expect(result.error.status).toBe(403);
    }
    expect(calledUrls).toEqual(["https://public.example.com/start"]);
  });

  it("converts POST to GET and drops body and content-type on 302 redirect", async () => {
    const calls: Array<{
      url: string;
      method: string | undefined;
      body: BodyInit | null | undefined;
      contentType: string | null;
      origin: string | null;
    }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method,
        body: init?.body,
        contentType: headers.get("content-type"),
        origin: headers.get("origin"),
      });

      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://cdn.example.com/done" },
        });
      }
      return new Response("ok", { status: 200 });
    };

    const payload = new TextEncoder().encode('{"a":1}').buffer;
    const result = await fetchUpstream({
      rawUrl: "https://api.example.com/submit",
      method: "POST",
      incomingHeaders: new Headers({ "content-type": "application/json" }),
      body: payload,
      lookupFn: publicLookup,
      fetchFn: mockFetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.finalUrl.href).toBe("https://cdn.example.com/done");
      expect(result.redirectsFollowed).toBe(1);
    }

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: "https://api.example.com/submit",
      method: "POST",
      contentType: "application/json",
      origin: "https://api.example.com",
    });
    expect(calls[0].body).toBe(payload);

    expect(calls[1]).toMatchObject({
      url: "https://cdn.example.com/done",
      method: "GET",
      body: undefined,
      contentType: null,
      origin: "https://cdn.example.com",
    });
  });

  it("preserves POST method, body, and content-type on 307 redirect", async () => {
    const methods: Array<string | undefined> = [];
    const bodies: Array<BodyInit | null | undefined> = [];
    const contentTypes: Array<string | null> = [];

    const mockFetch: typeof fetch = async (_input, init) => {
      methods.push(init?.method);
      bodies.push(init?.body);
      contentTypes.push(new Headers(init?.headers).get("content-type"));

      if (methods.length === 1) {
        return new Response(null, {
          status: 307,
          headers: { location: "/v2/submit" },
        });
      }
      return new Response("created", { status: 201 });
    };

    const payload = new TextEncoder().encode("payload").buffer;
    const result = await fetchUpstream({
      rawUrl: "https://api.example.com/v1/submit",
      method: "POST",
      incomingHeaders: new Headers({ "content-type": "text/plain" }),
      body: payload,
      lookupFn: publicLookup,
      fetchFn: mockFetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.finalUrl.href).toBe("https://api.example.com/v2/submit");
      expect(result.redirectsFollowed).toBe(1);
    }
    expect(methods).toEqual(["POST", "POST"]);
    expect(bodies).toEqual([payload, payload]);
    expect(contentTypes).toEqual(["text/plain", "text/plain"]);
  });

  it("allows up to 5 redirects and rejects redirect chains exceeding 5 with TOO_MANY_REDIRECTS (502)", async () => {
    let hop = 0;
    const fiveHopsFetch: typeof fetch = async () => {
      hop += 1;
      if (hop <= 5) {
        return new Response(null, {
          status: 302,
          headers: { location: `/step-${hop}` },
        });
      }
      return new Response("final", { status: 200 });
    };

    const okResult = await fetchUpstream({
      rawUrl: "https://example.com/step-0",
      method: "GET",
      incomingHeaders: new Headers(),
      lookupFn: publicLookup,
      fetchFn: fiveHopsFetch,
    });

    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.redirectsFollowed).toBe(5);
      expect(okResult.finalUrl.pathname).toBe("/step-5");
    }

    let loopCalls = 0;
    const loopFetch: typeof fetch = async () => {
      loopCalls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: `/loop-${loopCalls}` },
      });
    };

    const tooMany = await fetchUpstream({
      rawUrl: "https://example.com/loop-0",
      method: "GET",
      incomingHeaders: new Headers(),
      lookupFn: publicLookup,
      fetchFn: loopFetch,
    });

    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.error.code).toBe("TOO_MANY_REDIRECTS");
      expect(tooMany.error.status).toBe(502);
    }
    expect(loopCalls).toBe(6);
  });

  it("returns UPSTREAM_TIMEOUT (504) when fetch times out or aborts", async () => {
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        });
      });

    const result = await fetchUpstream({
      rawUrl: "https://slow.example.com/",
      method: "GET",
      incomingHeaders: new Headers(),
      lookupFn: publicLookup,
      fetchFn: slowFetch,
      timeoutMs: 25,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UPSTREAM_TIMEOUT");
      expect(result.error.status).toBe(504);
    }
  });

  it("returns generic UPSTREAM_FAILED (502) without leaking internal error details", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new TypeError("connect ECONNREFUSED 10.20.30.40:5432");
    };

    const result = await fetchUpstream({
      rawUrl: "https://down.example.com/",
      method: "GET",
      incomingHeaders: new Headers(),
      lookupFn: publicLookup,
      fetchFn: failingFetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UPSTREAM_FAILED");
      expect(result.error.status).toBe(502);
      expect(result.error.message).not.toContain("10.20.30.40");
      expect(result.error.message).not.toContain("ECONNREFUSED");
    }
  });
});

describe("readBoundedText", () => {
  it("decodes multi-chunk UTF-8 text cleanly up to exact maxBytes boundary", async () => {
    const emojiBytes = new TextEncoder().encode("hello 🌍!");
    const splitIndex = 7;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(emojiBytes.subarray(0, splitIndex));
        controller.enqueue(emojiBytes.subarray(splitIndex));
        controller.close();
      },
    });

    const response = new Response(stream);
    const result = await readBoundedText(response, emojiBytes.byteLength);

    expect(result).toEqual({ ok: true, text: "hello 🌍!" });
  });

  it("rejects via content-length fast-path with PAYLOAD_TOO_LARGE (413) before reading", async () => {
    let pullCalled = false;
    let cancelled = false;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCalled = true;
        controller.enqueue(new Uint8Array([65]));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });

    const response = new Response(stream, {
      headers: { "content-length": "1025" },
    });

    const result = await readBoundedText(response, 1024);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAYLOAD_TOO_LARGE");
      expect(result.error.status).toBe(413);
    }
    expect(pullCalled).toBe(false);
    expect(cancelled).toBe(true);
  });

  it("cancels stream and returns PAYLOAD_TOO_LARGE (413) when streamed bytes exceed maxBytes", async () => {
    let cancelled = false;
    let chunksSent = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent += 1;
        controller.enqueue(new Uint8Array(64).fill(97));
      },
      cancel() {
        cancelled = true;
      },
    });

    const response = new Response(stream, {
      headers: { "content-length": "64" },
    });

    const result = await readBoundedText(response, 100);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAYLOAD_TOO_LARGE");
      expect(result.error.status).toBe(413);
    }
    expect(cancelled).toBe(true);
    expect(chunksSent).toBe(2);
  });

  it("returns empty string for null response body", async () => {
    const response = new Response(null, { status: 204 });
    const result = await readBoundedText(response, 1024);
    expect(result).toEqual({ ok: true, text: "" });
  });
});
