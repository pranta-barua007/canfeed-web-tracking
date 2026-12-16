import { createRequire } from "node:module";
import { describe, expect, it, vi } from "bun:test";
import {
  installClientBridge,
  type ClientBridgeConfig,
} from "@/features/proxy/runtime/client-bridge";
import { serializeClientBridge } from "@/features/proxy/runtime/serialize";
import { PROXY_V3_PATH } from "@/features/proxy/types";

type JsdomInstance = {
  window: Window & typeof globalThis;
};

type JsdomModule = {
  JSDOM: new (
    html?: string,
    options?: {
      url?: string;
    }
  ) => JsdomInstance;
};

const loadFromNode = createRequire(import.meta.url);
const { JSDOM } = loadFromNode("jsdom") as JsdomModule;

const DEFAULT_CONFIG: ClientBridgeConfig = {
  proxyOrigin: "https://canfeed.example",
  proxyPath: PROXY_V3_PATH,
  targetOrigin: "https://target.example",
  baseUrl: "https://target.example/articles/post-1",
};

type InstallMode = "direct" | "serialized";

type CapturedEventSourceCall = {
  url: string | URL;
  init?: EventSourceInit;
};

type CapturedFontFaceCall = {
  family: string;
  source: string | BufferSource;
  descriptors?: FontFaceDescriptors;
};

type CapturedWorkerCall = {
  scriptURL: string | URL;
  options?: WorkerOptions;
};

type TestHarness = {
  win: Window & typeof globalThis;
  doc: Document;
  fetchSpy: ReturnType<typeof vi.fn>;
  xhrOpenSpy: ReturnType<typeof vi.fn>;
  sendBeaconSpy: ReturnType<typeof vi.fn>;
  postMessageSpy: ReturnType<typeof vi.fn>;
  eventSourceCalls: CapturedEventSourceCall[];
  fontFaceCalls: CapturedFontFaceCall[];
  workerCalls: CapturedWorkerCall[];
};

function createHarness(
  mode: InstallMode,
  config: ClientBridgeConfig = DEFAULT_CONFIG
): TestHarness {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: `${config.proxyOrigin}${config.proxyPath}?url=${encodeURIComponent(config.baseUrl)}&kind=document`,
  });
  const win = dom.window;
  const doc = win.document;

  const fetchSpy = vi.fn(() => Promise.resolve(new Response("ok")));
  const xhrOpenSpy = vi.fn();
  const sendBeaconSpy = vi.fn(() => true);
  const postMessageSpy = vi.fn();
  const eventSourceCalls: CapturedEventSourceCall[] = [];
  const fontFaceCalls: CapturedFontFaceCall[] = [];
  const workerCalls: CapturedWorkerCall[] = [];

  class FakeEventSource {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly url: string;
    constructor(url: string | URL, init?: EventSourceInit) {
      this.url = String(url);
      eventSourceCalls.push({ url, init });
    }
  }

  class FakeFontFace {
    readonly family: string;
    readonly source: string | BufferSource;
    constructor(
      family: string,
      source: string | BufferSource,
      descriptors?: FontFaceDescriptors
    ) {
      this.family = family;
      this.source = source;
      fontFaceCalls.push({ family, source, descriptors });
    }
  }

  class FakeWorker {
    readonly scriptURL: string;
    constructor(scriptURL: string | URL, options?: WorkerOptions) {
      this.scriptURL = String(scriptURL);
      workerCalls.push({ scriptURL, options });
    }
  }

  Object.defineProperty(win, "fetch", {
    configurable: true,
    writable: true,
    value: fetchSpy,
  });
  Object.defineProperty(win, "Request", {
    configurable: true,
    writable: true,
    value: Request,
  });
  Object.defineProperty(win, "Headers", {
    configurable: true,
    writable: true,
    value: Headers,
  });
  Object.defineProperty(win, "ReadableStream", {
    configurable: true,
    writable: true,
    value: ReadableStream,
  });
  Object.defineProperty(win.XMLHttpRequest.prototype, "open", {
    configurable: true,
    writable: true,
    value: xhrOpenSpy,
  });
  Object.defineProperty(win.navigator, "sendBeacon", {
    configurable: true,
    writable: true,
    value: sendBeaconSpy,
  });
  Object.defineProperty(win, "EventSource", {
    configurable: true,
    writable: true,
    value: FakeEventSource,
  });
  Object.defineProperty(win, "FontFace", {
    configurable: true,
    writable: true,
    value: FakeFontFace,
  });
  Object.defineProperty(win, "Worker", {
    configurable: true,
    writable: true,
    value: FakeWorker,
  });
  Object.defineProperty(win, "parent", {
    configurable: true,
    value: { postMessage: postMessageSpy },
  });

  if (mode === "direct") {
    installClientBridge(config, win);
  } else {
    const serialized = serializeClientBridge(config);
    const runner = new Function("window", "document", serialized);
    runner(win, doc);
  }

  return {
    win,
    doc,
    fetchSpy,
    xhrOpenSpy,
    sendBeaconSpy,
    postMessageSpy,
    eventSourceCalls,
    fontFaceCalls,
    workerCalls,
  };
}

describe.each(["direct", "serialized"] as const)(
  "client-bridge (%s mode)",
  (mode) => {
    it("offloads dynamic img.src to absolute upstream URL and sets no-referrer", () => {
      const { doc } = createHarness(mode);
      const img = doc.createElement("img");

      img.src = "/hero.jpg";

      expect(img.src).toBe("https://target.example/hero.jpg");
      expect(img.getAttribute("src")).toBe("https://target.example/hero.jpg");
      expect(img.src).not.toContain(PROXY_V3_PATH);
      expect(img.referrerPolicy).toBe("no-referrer");
      expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    });

    it("preserves an explicit img referrerPolicy and leaves data URLs untouched", () => {
      const { doc } = createHarness(mode);
      const img = doc.createElement("img");
      img.referrerPolicy = "origin";
      img.src = "/banner.png";

      expect(img.referrerPolicy).toBe("origin");
      expect(img.src).toBe("https://target.example/banner.png");

      const inlineImg = doc.createElement("img");
      const dataUri = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
      inlineImg.src = dataUri;
      expect(inlineImg.src).toBe(dataUri);
    });

    it("offloads dynamic img.srcset and source/media elements including Cloudinary comma URLs", () => {
      const { doc } = createHarness(mode);
      const img = doc.createElement("img");
      img.srcset =
        "/cdn-cgi/image/w_400,f_auto,q_80/hero.jpg 400w, https://res.cloudinary.com/demo/image/upload/w_800,c_fill,q_auto/sample.jpg 800w";

      expect(img.srcset).toBe(
        "https://target.example/cdn-cgi/image/w_400,f_auto,q_80/hero.jpg 400w, https://res.cloudinary.com/demo/image/upload/w_800,c_fill,q_auto/sample.jpg 800w"
      );
      expect(img.srcset).not.toContain(PROXY_V3_PATH);

      const source = doc.createElement("source");
      source.srcset = "/img/w_320,q_75/card.webp 1x, /img/w_640,q_75/card.webp 2x";
      source.src = "/media/clip.mp4";
      expect(source.srcset).toBe(
        "https://target.example/img/w_320,q_75/card.webp 1x, https://target.example/img/w_640,q_75/card.webp 2x"
      );
      expect(source.src).toBe("https://target.example/media/clip.mp4");

      const video = doc.createElement("video");
      video.src = "/media/intro.mp4";
      expect(video.src).toBe("https://target.example/media/intro.mp4");
      expect(video.src).not.toContain(PROXY_V3_PATH);
    });

    it("retries a failing offloaded image once via proxy kind=media and clears srcset", () => {
      const { win, doc } = createHarness(mode);
      const img = doc.createElement("img");
      img.src = "/hero.jpg";
      img.srcset = "/hero-2x.jpg 2x";
      doc.body.appendChild(img);

      img.dispatchEvent(new win.Event("error"));

      const expectedFallback =
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fhero.jpg&kind=media";
      expect(img.src).toBe(expectedFallback);
      expect(img.dataset.cfFallback).toBe("1");
      expect(img.hasAttribute("srcset")).toBe(false);

      img.dispatchEvent(new win.Event("error"));
      expect(img.src).toBe(expectedFallback);
    });

    it("proxies fetch(Request) while preserving method, headers, body, and merged init", async () => {
      const { win, fetchSpy } = createHarness(mode);
      const req = new Request("https://target.example/api/items", {
        method: "POST",
        headers: { "x-custom": "ok" },
        body: '{"a":1}',
      });

      await win.fetch(req);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchSpy.mock.calls[0] as [
        string,
        RequestInit,
      ];
      expect(calledUrl).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapi%2Fitems&kind=data"
      );
      expect(calledInit.method).toBe("POST");
      expect(new Headers(calledInit.headers).get("x-custom")).toBe("ok");
      const bodyText = await new Response(calledInit.body).text();
      expect(bodyText).toBe('{"a":1}');

      const getReq = new Request("https://target.example/api/items", {
        method: "GET",
        headers: { "x-req": "1" },
      });
      await win.fetch(getReq, {
        headers: { "x-override": "2" },
        credentials: "include",
      });

      const [, mergedGetInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
      expect(mergedGetInit.method).toBe("GET");
      expect("body" in mergedGetInit).toBe(false);
      expect(mergedGetInit.credentials).toBe("include");
      expect(new Headers(mergedGetInit.headers).get("x-req")).toBe("1");
      expect(new Headers(mergedGetInit.headers).get("x-override")).toBe("2");
    });

    it("handles fetch URL/string, _next bypass, skip lists, and proxyOrigin re-resolution", async () => {
      const { win, fetchSpy } = createHarness(mode);

      await win.fetch("/_next/data/build-id/home.json");
      expect(fetchSpy.mock.calls[0]?.[0]).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2F_next%2Fdata%2Fbuild-id%2Fhome.json&kind=data&__next_bypass=/_next/"
      );

      await win.fetch(new URL("https://target.example/api/search?q=1"));
      expect(fetchSpy.mock.calls[1]?.[0]).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapi%2Fsearch%3Fq%3D1&kind=data"
      );

      await win.fetch("https://challenges.cloudflare.com/turnstile/v0/api.js");
      expect(fetchSpy.mock.calls[2]?.[0]).toBe(
        "https://challenges.cloudflare.com/turnstile/v0/api.js"
      );

      await win.fetch("/_vercel/insights/script.js");
      expect(fetchSpy.mock.calls[3]?.[0]).toBe("/_vercel/insights/script.js");

      await win.fetch("https://canfeed.example/data/config.json");
      expect(fetchSpy.mock.calls[4]?.[0]).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fdata%2Fconfig.json&kind=data"
      );

      await win.fetch("https://canfeed.example/api/internal-status");
      expect(fetchSpy.mock.calls[5]?.[0]).toBe(
        "https://canfeed.example/api/internal-status"
      );
    });

    it("proxies XHR, sendBeacon, EventSource, and Worker cleanly", () => {
      const {
        win,
        xhrOpenSpy,
        sendBeaconSpy,
        eventSourceCalls,
        workerCalls,
      } = createHarness(mode);

      const xhr = new win.XMLHttpRequest();
      xhr.open("POST", "/api/submit", true, "alice", "secret");
      expect(xhrOpenSpy).toHaveBeenNthCalledWith(
        1,
        "POST",
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapi%2Fsubmit&kind=data",
        true,
        "alice",
        "secret"
      );

      xhr.open("GET", "/api/ping");
      expect(xhrOpenSpy.mock.calls[1]).toEqual([
        "GET",
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapi%2Fping&kind=data",
      ]);

      win.navigator.sendBeacon("/api/analytics", "event=1");
      expect(sendBeaconSpy).toHaveBeenCalledWith(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapi%2Fanalytics&kind=data",
        "event=1"
      );

      const es = new win.EventSource("/api/events", { withCredentials: true });
      expect(es).toBeInstanceOf(win.EventSource);
      expect(eventSourceCalls).toEqual([
        {
          url: "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapi%2Fevents&kind=data",
          init: { withCredentials: true },
        },
      ]);

      const worker = new win.Worker("/workers/render.js", { type: "module" });
      expect(worker).toBeInstanceOf(win.Worker);
      expect(workerCalls[0]).toEqual({
        scriptURL:
          "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fworkers%2Frender.js&kind=worker",
        options: { type: "module" },
      });

      new win.Worker("blob:https://canfeed.example/worker-1");
      expect(workerCalls[1]?.scriptURL).toBe(
        "blob:https://canfeed.example/worker-1"
      );
    });

    it("proxies only url(...) inside FontFace source as kind=font and keeps format/local intact", () => {
      const { win, fontFaceCalls } = createHarness(mode);

      const face = new win.FontFace(
        "Inter",
        "url('/fonts/inter.woff2') format('woff2')"
      );
      expect(face).toBeInstanceOf(win.FontFace);
      expect(fontFaceCalls[0]?.source).toBe(
        "url('https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Ffonts%2Finter.woff2&kind=font') format('woff2')"
      );

      new win.FontFace(
        "Inter",
        'local("Inter"), url("/fonts/inter.woff2") format("woff2")'
      );
      expect(fontFaceCalls[1]?.source).toBe(
        'local("Inter"), url("https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Ffonts%2Finter.woff2&kind=font") format("woff2")'
      );

      const binary = new Uint8Array([1, 2, 3]).buffer;
      new win.FontFace("BinaryFont", binary);
      expect(fontFaceCalls[2]?.source).toBe(binary);
    });

    it("proxies script.src as kind=script, strips integrity, and unwraps getter to upstream URL", () => {
      const { doc } = createHarness(mode);
      const script = doc.createElement("script");
      script.setAttribute("integrity", "sha384-fakehash");

      script.src = "/app.js";

      expect(script.getAttribute("src")).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fapp.js&kind=script"
      );
      expect(script.hasAttribute("integrity")).toBe(false);
      expect(script.src).toBe("https://target.example/app.js");
    });

    it("selectively proxies, offloads, or preserves HTMLLinkElement.href by rel and as", () => {
      const { doc } = createHarness(mode);

      const stylesheet = doc.createElement("link");
      stylesheet.rel = "stylesheet";
      stylesheet.setAttribute("integrity", "sha384-csshash");
      stylesheet.href = "/styles/main.css";
      expect(stylesheet.href).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fstyles%2Fmain.css&kind=stylesheet"
      );
      expect(stylesheet.hasAttribute("integrity")).toBe(false);

      const modulePreload = doc.createElement("link");
      modulePreload.rel = "modulepreload";
      modulePreload.href = "/chunks/entry.js";
      expect(modulePreload.href).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fchunks%2Fentry.js&kind=script"
      );

      const preloadFont = doc.createElement("link");
      preloadFont.rel = "preload";
      preloadFont.as = "font";
      preloadFont.href = "/fonts/inter.woff2";
      expect(preloadFont.href).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Ffonts%2Finter.woff2&kind=font"
      );

      const manifest = doc.createElement("link");
      manifest.rel = "manifest";
      manifest.href = "/site.webmanifest";
      expect(manifest.href).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fsite.webmanifest&kind=data"
      );

      const preloadImage = doc.createElement("link");
      preloadImage.rel = "preload";
      preloadImage.as = "image";
      preloadImage.href = "/hero.webp";
      expect(preloadImage.href).toBe("https://target.example/hero.webp");

      const icon = doc.createElement("link");
      icon.rel = "shortcut icon";
      icon.href = "/favicon.ico";
      expect(icon.href).toBe("https://target.example/favicon.ico");

      const canonical = doc.createElement("link");
      canonical.rel = "canonical";
      canonical.href = "https://target.example/canonical-page";
      expect(canonical.getAttribute("href")).toBe(
        "https://target.example/canonical-page"
      );

      const preconnect = doc.createElement("link");
      preconnect.rel = "preconnect";
      preconnect.href = "https://cdn.example";
      expect(preconnect.getAttribute("href")).toBe("https://cdn.example");
    });

    it("intercepts same-origin anchor clicks with explicit proxyOrigin and ignores special clicks", () => {
      const { win, doc, postMessageSpy } = createHarness(mode);

      function dispatchClickAndCheckIntercepted(
        target: Element,
        event: MouseEvent
      ): boolean {
        let preventedByBridge = false;
        const observeBubble = (e: Event): void => {
          preventedByBridge = e.defaultPrevented;
          e.preventDefault();
        };
        doc.addEventListener("click", observeBubble, false);
        target.dispatchEvent(event);
        doc.removeEventListener("click", observeBubble, false);
        return preventedByBridge;
      }

      const anchor = doc.createElement("a");
      anchor.setAttribute("href", "/pricing");
      const label = doc.createElement("span");
      label.textContent = "Pricing";
      anchor.appendChild(label);
      doc.body.appendChild(anchor);

      const normalClick = new win.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
      });
      expect(dispatchClickAndCheckIntercepted(label, normalClick)).toBe(true);
      expect(postMessageSpy).toHaveBeenCalledTimes(1);
      expect(postMessageSpy).toHaveBeenCalledWith(
        { type: "CANFEED_NAVIGATE", url: "https://target.example/pricing" },
        "https://canfeed.example"
      );
      expect(postMessageSpy.mock.calls[0]?.[1]).not.toBe("*");

      expect(
        dispatchClickAndCheckIntercepted(
          anchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            metaKey: true,
            button: 0,
          })
        )
      ).toBe(false);

      expect(
        dispatchClickAndCheckIntercepted(
          anchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 1,
          })
        )
      ).toBe(false);

      const blankAnchor = doc.createElement("a");
      blankAnchor.setAttribute("href", "/docs");
      blankAnchor.setAttribute("target", "_blank");
      doc.body.appendChild(blankAnchor);
      expect(
        dispatchClickAndCheckIntercepted(
          blankAnchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          })
        )
      ).toBe(false);

      const downloadAnchor = doc.createElement("a");
      downloadAnchor.setAttribute("href", "/report.pdf");
      downloadAnchor.setAttribute("download", "");
      doc.body.appendChild(downloadAnchor);
      expect(
        dispatchClickAndCheckIntercepted(
          downloadAnchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          })
        )
      ).toBe(false);

      const hashAnchor = doc.createElement("a");
      hashAnchor.setAttribute("href", "#section-2");
      doc.body.appendChild(hashAnchor);
      expect(
        dispatchClickAndCheckIntercepted(
          hashAnchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          })
        )
      ).toBe(false);

      const jsAnchor = doc.createElement("a");
      jsAnchor.setAttribute("href", "javascript:void(0)");
      doc.body.appendChild(jsAnchor);
      expect(
        dispatchClickAndCheckIntercepted(
          jsAnchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          })
        )
      ).toBe(false);

      const externalAnchor = doc.createElement("a");
      externalAnchor.setAttribute("href", "https://external.example/about");
      doc.body.appendChild(externalAnchor);
      expect(
        dispatchClickAndCheckIntercepted(
          externalAnchor,
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          })
        )
      ).toBe(false);

      expect(postMessageSpy).toHaveBeenCalledTimes(1);
    });

    it("rewrites History pushState/replaceState to same-origin document URL and updates baseUrl", () => {
      const { win, doc } = createHarness(mode);

      win.history.pushState({ step: 1 }, "", "/docs/getting-started");
      expect(win.location.href).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fdocs%2Fgetting-started&kind=document"
      );

      const img = doc.createElement("img");
      img.src = "diagram.png";
      expect(img.src).toBe("https://target.example/docs/diagram.png");

      win.history.replaceState({ step: 2 }, "", "?tab=api");
      expect(win.location.href).toBe(
        "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fdocs%2Fgetting-started%3Ftab%3Dapi&kind=document"
      );
    });

    it("stubs navigator.serviceWorker safely and guards idempotent re-installation", async () => {
      const { win, doc, postMessageSpy } = createHarness(mode);

      expect(win.navigator.serviceWorker.controller).toBeNull();
      const reg = await win.navigator.serviceWorker.register("/sw.js");
      expect(reg).toBeDefined();
      expect(await win.navigator.serviceWorker.getRegistration()).toBeUndefined();
      expect(await win.navigator.serviceWorker.getRegistrations()).toEqual([]);
      expect(await win.navigator.serviceWorker.ready).toBeDefined();

      installClientBridge(DEFAULT_CONFIG, win);

      const anchor = doc.createElement("a");
      anchor.setAttribute("href", "/about");
      doc.body.appendChild(anchor);
      anchor.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
      expect(postMessageSpy).toHaveBeenCalledTimes(1);
    });
  }
);

describe("serializeClientBridge", () => {
  it("escapes </script> in config safely and executes cleanly via new Function", () => {
    const hostileConfig: ClientBridgeConfig = {
      proxyOrigin: "https://canfeed.example",
      proxyPath: PROXY_V3_PATH,
      targetOrigin: "https://target.example",
      baseUrl: "https://target.example/page?q=</script><script>alert(1)</script>&x=1",
    };

    const serialized = serializeClientBridge(hostileConfig);

    expect(serialized.toLowerCase()).not.toContain("</script");
    expect(serialized).toContain("\\u003c/script\\u003e");

    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://canfeed.example/api/proxy/v3?url=https%3A%2F%2Ftarget.example%2Fpage&kind=document",
    });

    const runner = new Function("window", "document", serialized);
    expect(() => runner(dom.window, dom.window.document)).not.toThrow();

    const img = dom.window.document.createElement("img");
    img.src = "/safe.jpg";
    expect(img.src).toBe("https://target.example/safe.jpg");
  });
});
