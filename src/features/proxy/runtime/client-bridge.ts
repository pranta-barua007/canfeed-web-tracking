import type { ResourceClass } from "../types";

export type ClientBridgeConfig = {
  proxyOrigin: string;
  proxyPath: string;
  targetOrigin: string;
  baseUrl: string;
};

type BridgeWindow = Window & {
  __canfeedBridgeV3?: boolean;
  URL?: typeof URL;
  Headers?: typeof Headers;
  Request?: typeof Request;
  ReadableStream?: typeof ReadableStream;
  XMLHttpRequest?: typeof XMLHttpRequest;
  EventSource?: typeof EventSource;
  FontFace?: typeof FontFace;
  Worker?: typeof Worker;
  HTMLScriptElement?: typeof HTMLScriptElement;
  HTMLLinkElement?: typeof HTMLLinkElement;
  HTMLImageElement?: typeof HTMLImageElement;
  HTMLSourceElement?: typeof HTMLSourceElement;
  HTMLMediaElement?: typeof HTMLMediaElement;
  History?: typeof History;
};

type FetchInitWithDuplex = RequestInit & {
  duplex?: string;
};

type RequestLike = {
  url: string;
  method: string;
  headers: HeadersInit;
  body: BodyInit | null;
  mode: RequestMode;
  credentials: RequestCredentials;
  cache: RequestCache;
  redirect: RequestRedirect;
  referrer: string;
  referrerPolicy: ReferrerPolicy;
  signal: AbortSignal;
};

type SrcsetCandidate = {
  url: string;
  descriptors: string[];
};

export function installClientBridge(
  config: ClientBridgeConfig,
  win?: Window
): void {
  const w: Window = win || window;
  const bridgeWin = w as unknown as BridgeWindow;
  if (bridgeWin.__canfeedBridgeV3) {
    return;
  }
  bridgeWin.__canfeedBridgeV3 = true;

  const doc: Document = w.document;
  const UrlCtor = bridgeWin.URL || URL;

  function normalizeOrigin(origin: string): string {
    const trimmed = origin.trim().replace(/\/+$/, "");
    if (trimmed.length === 0) {
      return "";
    }
    try {
      return new UrlCtor(trimmed).origin;
    } catch {
      return trimmed;
    }
  }

  const proxyOrigin = normalizeOrigin(config.proxyOrigin);
  const proxyPath = config.proxyPath.trim().replace(/\/+$/, "");
  const targetOrigin = normalizeOrigin(config.targetOrigin);
  let currentBaseUrl = config.baseUrl;

  function isAsciiWhitespace(ch: string): boolean {
    return ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\r";
  }

  function isPassthrough(u: string): boolean {
    if (typeof u !== "string") {
      return true;
    }
    const trimmed = u.trim();
    if (trimmed.length === 0 || trimmed.charAt(0) === "#") {
      return true;
    }
    const lower = trimmed.toLowerCase();
    return (
      lower.startsWith("data:") ||
      lower.startsWith("blob:") ||
      lower.startsWith("mailto:") ||
      lower.startsWith("tel:") ||
      lower.startsWith("javascript:") ||
      lower.startsWith("about:")
    );
  }

  function hasProxyPathname(pathname: string): boolean {
    return pathname === proxyPath || pathname.startsWith(proxyPath + "/");
  }

  function isSystemProxyPath(pathname: string): boolean {
    return (
      pathname.startsWith("/api/") ||
      pathname.startsWith("/_next/") ||
      pathname === "/workspace" ||
      pathname.startsWith("/workspace/")
    );
  }

  function isProxied(u: string): boolean {
    if (typeof u !== "string") {
      return false;
    }
    const trimmed = u.trim();
    if (trimmed.length === 0) {
      return false;
    }
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
      try {
        return hasProxyPathname(
          new UrlCtor(trimmed, "http://proxy.invalid").pathname
        );
      } catch {
        return false;
      }
    }
    try {
      const parsed = trimmed.startsWith("//")
        ? new UrlCtor(trimmed, proxyOrigin || "https://proxy.invalid")
        : new UrlCtor(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return false;
      }
      if (!hasProxyPathname(parsed.pathname)) {
        return false;
      }
      return proxyOrigin ? parsed.origin === proxyOrigin : true;
    } catch {
      return false;
    }
  }

  function unwrapProxyUrl(u: string): string {
    let current = u.trim();
    for (let i = 0; i < 5; i++) {
      if (!isProxied(current)) {
        break;
      }
      try {
        const parsed = new UrlCtor(current, proxyOrigin || "http://proxy.invalid");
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

  function toAbsolute(u: string): string {
    if (isPassthrough(u)) {
      return u;
    }
    const trimmed = u.trim();
    try {
      const resolved = new UrlCtor(trimmed, currentBaseUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        return u;
      }
      if (
        proxyOrigin &&
        resolved.origin === proxyOrigin &&
        !isSystemProxyPath(resolved.pathname)
      ) {
        return new UrlCtor(
          resolved.pathname + resolved.search + resolved.hash,
          targetOrigin
        ).href;
      }
      return resolved.href;
    } catch {
      return u;
    }
  }

  function shouldSkipProxy(raw: string, parsed: URL): boolean {
    if (raw.includes("_vercel/insights")) {
      return true;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === "challenges.cloudflare.com" ||
      host.endsWith(".challenges.cloudflare.com")
    ) {
      return true;
    }
    return parsed.pathname.includes("_vercel/insights");
  }

  function formatProxyUrl(abs: string, kind: ResourceClass): string {
    const base =
      proxyOrigin +
      proxyPath +
      "?url=" +
      encodeURIComponent(abs) +
      "&kind=" +
      kind;
    return abs.includes("/_next/") ? base + "&__next_bypass=/_next/" : base;
  }

  function toProxy(u: string, kind: ResourceClass): string {
    if (isPassthrough(u)) {
      return u;
    }
    const trimmed = u.trim();
    if (trimmed.includes("_vercel/insights")) {
      return u;
    }
    if (isProxied(trimmed)) {
      if (!proxyOrigin) {
        return trimmed;
      }
      try {
        return new UrlCtor(trimmed, proxyOrigin).href;
      } catch {
        return trimmed;
      }
    }
    let resolved: URL;
    try {
      resolved = new UrlCtor(trimmed, currentBaseUrl);
    } catch {
      return u;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return u;
    }
    if (shouldSkipProxy(trimmed, resolved)) {
      return u;
    }
    if (proxyOrigin && resolved.origin === proxyOrigin) {
      if (isSystemProxyPath(resolved.pathname)) {
        return u;
      }
      try {
        resolved = new UrlCtor(
          resolved.pathname + resolved.search + resolved.hash,
          targetOrigin
        );
      } catch {
        return u;
      }
    }
    return formatProxyUrl(resolved.href, kind);
  }

  function rewriteSrcsetToAbsolute(srcset: string): string {
    if (typeof srcset !== "string") {
      return srcset;
    }
    const candidates: SrcsetCandidate[] = [];
    const length = srcset.length;
    let position = 0;

    while (position < length) {
      while (
        position < length &&
        (isAsciiWhitespace(srcset.charAt(position)) ||
          srcset.charAt(position) === ",")
      ) {
        position++;
      }
      if (position >= length) {
        break;
      }

      const urlStart = position;
      while (position < length && !isAsciiWhitespace(srcset.charAt(position))) {
        position++;
      }

      let url = srcset.slice(urlStart, position);
      if (url.endsWith(",")) {
        let end = url.length;
        while (end > 0 && url.charAt(end - 1) === ",") {
          end--;
        }
        url = url.slice(0, end);
        candidates.push({ url, descriptors: [] });
        continue;
      }

      while (position < length && isAsciiWhitespace(srcset.charAt(position))) {
        position++;
      }

      const descriptors: string[] = [];
      let currentDescriptor = "";
      let state: "in_descriptor" | "in_parens" | "after_descriptor" =
        "in_descriptor";

      while (position <= length) {
        const ch = position < length ? srcset.charAt(position) : "";
        if (state === "in_descriptor") {
          if (ch === "") {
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
          if (ch === "") {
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
          if (ch === "") {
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

    if (candidates.length === 0) {
      return "";
    }

    const parts: string[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const rewritten = isPassthrough(candidate.url)
        ? candidate.url
        : toAbsolute(candidate.url);
      parts.push(
        candidate.descriptors.length > 0
          ? rewritten + " " + candidate.descriptors.join(" ")
          : rewritten
      );
    }
    return parts.join(", ");
  }

  function rewriteFontSource(source: string): string {
    return source.replace(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi,
      function replaceFontUrl(
        match: string,
        dq: string | undefined,
        sq: string | undefined,
        bare: string | undefined
      ): string {
        const raw = dq !== undefined ? dq : sq !== undefined ? sq : bare || "";
        const rewritten = toProxy(raw, "font");
        if (rewritten === raw) {
          return match;
        }
        if (sq !== undefined) {
          return "url('" + rewritten + "')";
        }
        return 'url("' + rewritten + '")';
      }
    );
  }

  function isUrlInstance(value: unknown): value is URL {
    if (typeof bridgeWin.URL === "function" && value instanceof bridgeWin.URL) {
      return true;
    }
    return typeof URL === "function" && value instanceof URL;
  }

  function isRequestLike(value: unknown): value is RequestLike {
    if (
      typeof bridgeWin.Request === "function" &&
      value instanceof bridgeWin.Request
    ) {
      return true;
    }
    if (typeof Request === "function" && value instanceof Request) {
      return true;
    }
    return (
      value !== null &&
      typeof value === "object" &&
      typeof (value as RequestLike).url === "string" &&
      typeof (value as RequestLike).method === "string"
    );
  }

  function isReadableStreamLike(value: unknown): boolean {
    if (
      typeof bridgeWin.ReadableStream === "function" &&
      value instanceof bridgeWin.ReadableStream
    ) {
      return true;
    }
    if (
      typeof ReadableStream === "function" &&
      value instanceof ReadableStream
    ) {
      return true;
    }
    return (
      value !== null &&
      typeof value === "object" &&
      typeof (value as { getReader?: unknown }).getReader === "function"
    );
  }

  if (typeof w.fetch === "function") {
    const origFetch = w.fetch;
    w.fetch = function fetch(
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      if (typeof input === "string") {
        return origFetch.call(w, toProxy(input, "data"), init);
      }
      if (isUrlInstance(input)) {
        return origFetch.call(w, toProxy(input.href, "data"), init);
      }
      if (isRequestLike(input)) {
        const proxiedUrl = toProxy(input.url, "data");
        const method = (
          init && init.method ? init.method : input.method || "GET"
        ).toUpperCase();
        const HeadersCtor =
          bridgeWin.Headers || (typeof Headers === "function" ? Headers : null);
        let mergedHeaders: HeadersInit | undefined;
        if (HeadersCtor) {
          const headers = new HeadersCtor(input.headers);
          if (init && init.headers) {
            const overrideHeaders = new HeadersCtor(init.headers);
            overrideHeaders.forEach(function applyHeader(value, key) {
              headers.set(key, value);
            });
          }
          mergedHeaders = headers;
        } else {
          mergedHeaders =
            init && init.headers !== undefined ? init.headers : input.headers;
        }

        const mergedInit: FetchInitWithDuplex = Object.assign({}, init, {
          method,
          headers: mergedHeaders,
          mode: init && init.mode !== undefined ? init.mode : input.mode,
          credentials:
            init && init.credentials !== undefined
              ? init.credentials
              : input.credentials,
          cache: init && init.cache !== undefined ? init.cache : input.cache,
          redirect:
            init && init.redirect !== undefined ? init.redirect : input.redirect,
          referrer:
            init && init.referrer !== undefined ? init.referrer : input.referrer,
          referrerPolicy:
            init && init.referrerPolicy !== undefined
              ? init.referrerPolicy
              : input.referrerPolicy,
          signal: init && init.signal !== undefined ? init.signal : input.signal,
        });

        if (mergedInit.mode === "navigate") {
          delete mergedInit.mode;
        }

        if (method === "GET" || method === "HEAD") {
          delete mergedInit.body;
        } else {
          const body =
            init && init.body !== undefined ? init.body : input.body;
          if (body !== null && body !== undefined) {
            mergedInit.body = body;
            if (isReadableStreamLike(body) && !mergedInit.duplex) {
              mergedInit.duplex = "half";
            }
          } else {
            delete mergedInit.body;
          }
        }

        return origFetch.call(w, proxiedUrl, mergedInit);
      }
      return origFetch.call(w, input, init);
    };
  }

  if (bridgeWin.XMLHttpRequest && bridgeWin.XMLHttpRequest.prototype) {
    const origXhrOpen = bridgeWin.XMLHttpRequest.prototype.open;
    if (typeof origXhrOpen === "function") {
      bridgeWin.XMLHttpRequest.prototype.open = function open(
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        ...rest: [boolean?, (string | null)?, (string | null)?]
      ): void {
        const urlStr = typeof url === "string" ? url : String(url);
        const args: unknown[] = [method, toProxy(urlStr, "data")];
        for (let i = 0; i < rest.length; i++) {
          args.push(rest[i]);
        }
        (origXhrOpen as (...callArgs: unknown[]) => void).apply(this, args);
      } as typeof XMLHttpRequest.prototype.open;
    }
  }

  if (w.navigator && typeof w.navigator.sendBeacon === "function") {
    const origSendBeacon = w.navigator.sendBeacon.bind(w.navigator);
    try {
      Object.defineProperty(w.navigator, "sendBeacon", {
        configurable: true,
        writable: true,
        value: function sendBeacon(
          url: string | URL,
          data?: BodyInit | null
        ): boolean {
          const urlStr = typeof url === "string" ? url : String(url);
          const proxied = toProxy(urlStr, "data");
          return data !== undefined
            ? origSendBeacon(proxied, data)
            : origSendBeacon(proxied);
        },
      });
    } catch {
      void 0;
    }
  }

  if (typeof bridgeWin.EventSource === "function") {
    const OrigEventSource = bridgeWin.EventSource;
    const WrappedEventSource: typeof EventSource = new Proxy(OrigEventSource, {
      construct(target, argArray, newTarget): EventSource {
        const nextArgs = argArray.slice();
        if (
          nextArgs.length > 0 &&
          nextArgs[0] !== undefined &&
          nextArgs[0] !== null
        ) {
          const rawUrl =
            typeof nextArgs[0] === "string" ? nextArgs[0] : String(nextArgs[0]);
          nextArgs[0] = toProxy(rawUrl, "data");
        }
        return (
          newTarget === WrappedEventSource
            ? Reflect.construct(target, nextArgs)
            : Reflect.construct(target, nextArgs, newTarget)
        ) as EventSource;
      },
    });
    try {
      bridgeWin.EventSource = WrappedEventSource;
    } catch {
      try {
        Object.defineProperty(w, "EventSource", {
          configurable: true,
          writable: true,
          value: WrappedEventSource,
        });
      } catch {
        void 0;
      }
    }
  }

  if (typeof bridgeWin.FontFace === "function") {
    const OrigFontFace = bridgeWin.FontFace;
    const WrappedFontFace: typeof FontFace = new Proxy(OrigFontFace, {
      construct(target, argArray, newTarget): FontFace {
        const nextArgs = argArray.slice();
        if (nextArgs.length > 1 && typeof nextArgs[1] === "string") {
          nextArgs[1] = rewriteFontSource(nextArgs[1]);
        }
        return (
          newTarget === WrappedFontFace
            ? Reflect.construct(target, nextArgs)
            : Reflect.construct(target, nextArgs, newTarget)
        ) as FontFace;
      },
    });
    try {
      bridgeWin.FontFace = WrappedFontFace;
    } catch {
      try {
        Object.defineProperty(w, "FontFace", {
          configurable: true,
          writable: true,
          value: WrappedFontFace,
        });
      } catch {
        void 0;
      }
    }
  }

  if (typeof bridgeWin.Worker === "function") {
    const OrigWorker = bridgeWin.Worker;
    const WrappedWorker: typeof Worker = new Proxy(OrigWorker, {
      construct(target, argArray, newTarget): Worker {
        const nextArgs = argArray.slice();
        if (
          nextArgs.length > 0 &&
          nextArgs[0] !== undefined &&
          nextArgs[0] !== null
        ) {
          const rawUrl =
            typeof nextArgs[0] === "string" ? nextArgs[0] : String(nextArgs[0]);
          nextArgs[0] = toProxy(rawUrl, "worker");
        }
        return (
          newTarget === WrappedWorker
            ? Reflect.construct(target, nextArgs)
            : Reflect.construct(target, nextArgs, newTarget)
        ) as Worker;
      },
    });
    try {
      bridgeWin.Worker = WrappedWorker;
    } catch {
      try {
        Object.defineProperty(w, "Worker", {
          configurable: true,
          writable: true,
          value: WrappedWorker,
        });
      } catch {
        void 0;
      }
    }
  }

  function hasToken(tokens: string[], expected: string): boolean {
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === expected) {
        return true;
      }
    }
    return false;
  }

  function hasIconRel(tokens: string[]): boolean {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (
        token === "icon" ||
        token === "apple-touch-icon" ||
        token.startsWith("apple-touch-icon") ||
        token.endsWith("-icon")
      ) {
        return true;
      }
    }
    return false;
  }

  function classifyLinkKind(
    relRaw: string,
    asRaw: string
  ):
    | { action: "proxy"; kind: ResourceClass }
    | { action: "offload" }
    | { action: "keep" } {
    const relTokens = relRaw
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const asVal = asRaw.toLowerCase().trim();

    if (hasToken(relTokens, "stylesheet")) {
      return { action: "proxy", kind: "stylesheet" };
    }
    if (hasToken(relTokens, "modulepreload")) {
      return { action: "proxy", kind: "script" };
    }
    if (hasToken(relTokens, "font")) {
      return { action: "proxy", kind: "font" };
    }
    if (hasIconRel(relTokens) || asVal === "image") {
      return { action: "offload" };
    }
    if (hasToken(relTokens, "manifest")) {
      return { action: "proxy", kind: "data" };
    }
    if (hasToken(relTokens, "preload") || hasToken(relTokens, "prefetch")) {
      if (asVal === "style") {
        return { action: "proxy", kind: "stylesheet" };
      }
      if (asVal === "script") {
        return { action: "proxy", kind: "script" };
      }
      if (asVal === "font") {
        return { action: "proxy", kind: "font" };
      }
      if (asVal === "worker") {
        return { action: "proxy", kind: "worker" };
      }
      if (asVal === "audio" || asVal === "video" || asVal === "track") {
        return { action: "offload" };
      }
      return { action: "proxy", kind: "data" };
    }
    return { action: "keep" };
  }

  if (bridgeWin.HTMLScriptElement && bridgeWin.HTMLScriptElement.prototype) {
    const scriptProto = bridgeWin.HTMLScriptElement.prototype;
    const scriptSrcDesc = Object.getOwnPropertyDescriptor(scriptProto, "src");
    if (scriptSrcDesc && scriptSrcDesc.get && scriptSrcDesc.set) {
      const origGet = scriptSrcDesc.get;
      const origSet = scriptSrcDesc.set;
      Object.defineProperty(scriptProto, "src", {
        configurable: true,
        enumerable: scriptSrcDesc.enumerable,
        get(this: HTMLScriptElement): string {
          const raw = origGet.call(this);
          if (typeof raw === "string" && isProxied(raw)) {
            return unwrapProxyUrl(raw);
          }
          return raw;
        },
        set(this: HTMLScriptElement, value: string): void {
          if (typeof this.removeAttribute === "function") {
            this.removeAttribute("integrity");
          }
          origSet.call(this, toProxy(String(value), "script"));
        },
      });
    }
  }

  if (bridgeWin.HTMLLinkElement && bridgeWin.HTMLLinkElement.prototype) {
    const linkProto = bridgeWin.HTMLLinkElement.prototype;
    const linkHrefDesc = Object.getOwnPropertyDescriptor(linkProto, "href");
    if (linkHrefDesc && linkHrefDesc.set) {
      const origSet = linkHrefDesc.set;
      Object.defineProperty(linkProto, "href", {
        configurable: true,
        enumerable: linkHrefDesc.enumerable,
        get: linkHrefDesc.get,
        set(this: HTMLLinkElement, value: string): void {
          const strVal = String(value);
          const relVal = this.rel || this.getAttribute("rel") || "";
          const asVal = this.as || this.getAttribute("as") || "";
          const decision = classifyLinkKind(relVal, asVal);
          if (decision.action === "proxy") {
            if (typeof this.removeAttribute === "function") {
              this.removeAttribute("integrity");
            }
            origSet.call(this, toProxy(strVal, decision.kind));
            return;
          }
          if (decision.action === "offload") {
            origSet.call(this, toAbsolute(strVal));
            return;
          }
          origSet.call(this, strVal);
        },
      });
    }
  }

  if (bridgeWin.HTMLImageElement && bridgeWin.HTMLImageElement.prototype) {
    const imgProto = bridgeWin.HTMLImageElement.prototype;
    const imgSrcDesc = Object.getOwnPropertyDescriptor(imgProto, "src");
    if (imgSrcDesc && imgSrcDesc.set) {
      const origSet = imgSrcDesc.set;
      Object.defineProperty(imgProto, "src", {
        configurable: true,
        enumerable: imgSrcDesc.enumerable,
        get: imgSrcDesc.get,
        set(this: HTMLImageElement, value: string): void {
          const strVal = String(value);
          const isFallbackProxy = Boolean(
            this.dataset && this.dataset.cfFallback === "1" && isProxied(strVal)
          );
          if (isFallbackProxy) {
            origSet.call(this, strVal);
            return;
          }
          if (!this.referrerPolicy && !this.getAttribute("referrerpolicy")) {
            try {
              this.referrerPolicy = "no-referrer";
            } catch {
              void 0;
            }
            if (!this.getAttribute("referrerpolicy")) {
              this.setAttribute("referrerpolicy", "no-referrer");
            }
          }
          origSet.call(this, toAbsolute(strVal));
        },
      });
    }

    const imgSrcsetDesc = Object.getOwnPropertyDescriptor(imgProto, "srcset");
    if (imgSrcsetDesc && imgSrcsetDesc.set) {
      const origSet = imgSrcsetDesc.set;
      Object.defineProperty(imgProto, "srcset", {
        configurable: true,
        enumerable: imgSrcsetDesc.enumerable,
        get: imgSrcsetDesc.get,
        set(this: HTMLImageElement, value: string): void {
          origSet.call(this, rewriteSrcsetToAbsolute(String(value)));
        },
      });
    }
  }

  if (bridgeWin.HTMLSourceElement && bridgeWin.HTMLSourceElement.prototype) {
    const sourceProto = bridgeWin.HTMLSourceElement.prototype;
    const sourceSrcsetDesc = Object.getOwnPropertyDescriptor(
      sourceProto,
      "srcset"
    );
    if (sourceSrcsetDesc && sourceSrcsetDesc.set) {
      const origSet = sourceSrcsetDesc.set;
      Object.defineProperty(sourceProto, "srcset", {
        configurable: true,
        enumerable: sourceSrcsetDesc.enumerable,
        get: sourceSrcsetDesc.get,
        set(this: HTMLSourceElement, value: string): void {
          origSet.call(this, rewriteSrcsetToAbsolute(String(value)));
        },
      });
    }

    const sourceSrcDesc = Object.getOwnPropertyDescriptor(sourceProto, "src");
    if (sourceSrcDesc && sourceSrcDesc.set) {
      const origSet = sourceSrcDesc.set;
      Object.defineProperty(sourceProto, "src", {
        configurable: true,
        enumerable: sourceSrcDesc.enumerable,
        get: sourceSrcDesc.get,
        set(this: HTMLSourceElement, value: string): void {
          origSet.call(this, toAbsolute(String(value)));
        },
      });
    }
  }

  if (bridgeWin.HTMLMediaElement && bridgeWin.HTMLMediaElement.prototype) {
    const mediaProto = bridgeWin.HTMLMediaElement.prototype;
    const mediaSrcDesc = Object.getOwnPropertyDescriptor(mediaProto, "src");
    if (mediaSrcDesc && mediaSrcDesc.set) {
      const origSet = mediaSrcDesc.set;
      Object.defineProperty(mediaProto, "src", {
        configurable: true,
        enumerable: mediaSrcDesc.enumerable,
        get: mediaSrcDesc.get,
        set(this: HTMLMediaElement, value: string): void {
          origSet.call(this, toAbsolute(String(value)));
        },
      });
    }
  }

  w.addEventListener(
    "error",
    function onMediaError(event: Event): void {
      const target = event.target;
      if (
        !target ||
        typeof target !== "object" ||
        (target as Element).tagName !== "IMG"
      ) {
        return;
      }
      const img = target as HTMLImageElement;
      if (img.dataset && img.dataset.cfFallback === "1") {
        return;
      }
      const currentSrc = (
        img.currentSrc ||
        img.src ||
        img.getAttribute("src") ||
        ""
      ).trim();
      if (
        !currentSrc ||
        (!currentSrc.startsWith("http://") && !currentSrc.startsWith("https://"))
      ) {
        return;
      }
      if (isProxied(currentSrc)) {
        return;
      }
      const fallbackUrl = toProxy(currentSrc, "media");
      if (!fallbackUrl || fallbackUrl === currentSrc) {
        return;
      }
      if (img.dataset) {
        img.dataset.cfFallback = "1";
      } else {
        img.setAttribute("data-cf-fallback", "1");
      }
      img.removeAttribute("srcset");
      img.src = fallbackUrl;
    },
    true
  );

  if (bridgeWin.History && bridgeWin.History.prototype) {
    const historyProto = bridgeWin.History.prototype;
    const historyMethods: ("pushState" | "replaceState")[] = [
      "pushState",
      "replaceState",
    ];
    for (let i = 0; i < historyMethods.length; i++) {
      const methodName = historyMethods[i];
      const origMethod = historyProto[methodName];
      if (typeof origMethod !== "function") {
        continue;
      }
      historyProto[methodName] = function patchedHistoryState(
        this: History,
        data: unknown,
        unused: string,
        url?: string | URL | null
      ): void {
        if (url === undefined || url === null || url === "") {
          if (arguments.length < 3) {
            origMethod.call(this, data, unused);
          } else {
            origMethod.call(this, data, unused, url);
          }
          return;
        }
        const rawUrl = typeof url === "string" ? url : String(url);
        const unwrapped = isProxied(rawUrl) ? unwrapProxyUrl(rawUrl) : rawUrl;
        let abs: string;
        try {
          const parsed = new UrlCtor(unwrapped, currentBaseUrl);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            origMethod.call(this, data, unused, url);
            return;
          }
          if (
            proxyOrigin &&
            parsed.origin === proxyOrigin &&
            !isSystemProxyPath(parsed.pathname)
          ) {
            abs = new UrlCtor(
              parsed.pathname + parsed.search + parsed.hash,
              targetOrigin
            ).href;
          } else {
            abs = parsed.href;
          }
        } catch {
          origMethod.call(this, data, unused, url);
          return;
        }

        currentBaseUrl = abs;
        const proxied = toProxy(abs, "document");
        try {
          origMethod.call(this, data, unused, proxied);
        } catch {
          try {
            const rel = new UrlCtor(proxied, proxyOrigin || "http://proxy.invalid");
            origMethod.call(this, data, unused, rel.pathname + rel.search + rel.hash);
          } catch {
            void 0;
          }
        }
      };
    }
  }

  doc.addEventListener(
    "click",
    function onDocumentClick(event: Event): void {
      if (event.defaultPrevented) {
        return;
      }
      const mouseEvent = event as MouseEvent;
      if (
        mouseEvent.metaKey ||
        mouseEvent.ctrlKey ||
        mouseEvent.shiftKey ||
        mouseEvent.altKey ||
        (typeof mouseEvent.button === "number" && mouseEvent.button !== 0)
      ) {
        return;
      }

      const rawTarget = event.target;
      let el: Element | null = null;
      if (rawTarget && typeof rawTarget === "object") {
        if (typeof (rawTarget as Element).closest === "function") {
          el = rawTarget as Element;
        } else if ("parentElement" in rawTarget) {
          el = (rawTarget as Node).parentElement;
        }
      }

      const anchor = el ? el.closest("a") : null;
      if (!anchor) {
        return;
      }

      const targetAttr = (anchor.getAttribute("target") || "")
        .trim()
        .toLowerCase();
      if (targetAttr === "_blank" || anchor.hasAttribute("download")) {
        return;
      }

      const rawHref = anchor.getAttribute("href");
      if (!rawHref) {
        return;
      }
      const trimmedHref = rawHref.trim();
      if (
        trimmedHref.length === 0 ||
        trimmedHref.charAt(0) === "#" ||
        isPassthrough(trimmedHref)
      ) {
        return;
      }

      const candidate = isProxied(trimmedHref)
        ? unwrapProxyUrl(trimmedHref)
        : trimmedHref;

      let resolved: URL;
      try {
        resolved = new UrlCtor(candidate, currentBaseUrl);
      } catch {
        return;
      }

      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        return;
      }

      try {
        const currentParsed = new UrlCtor(currentBaseUrl);
        if (
          resolved.hash &&
          resolved.origin === currentParsed.origin &&
          resolved.pathname === currentParsed.pathname &&
          resolved.search === currentParsed.search
        ) {
          return;
        }
      } catch {
        void 0;
      }

      if (resolved.origin !== targetOrigin) {
        return;
      }

      event.preventDefault();
      if (w.parent && typeof w.parent.postMessage === "function") {
        w.parent.postMessage(
          { type: "CANFEED_NAVIGATE", url: resolved.href },
          proxyOrigin
        );
      }
    },
    true
  );

  if (w.navigator) {
    const noopRegistration = {
      scope: "/",
      active: null,
      installing: null,
      waiting: null,
      unregister: function unregister(): Promise<boolean> {
        return Promise.resolve(true);
      },
      update: function update(): Promise<void> {
        return Promise.resolve();
      },
      addEventListener: function addEventListener(): void {
        return;
      },
      removeEventListener: function removeEventListener(): void {
        return;
      },
    };
    const swStub = {
      controller: null,
      ready: Promise.resolve(noopRegistration),
      register: function register(): Promise<typeof noopRegistration> {
        return Promise.resolve(noopRegistration);
      },
      getRegistration: function getRegistration(): Promise<undefined> {
        return Promise.resolve(undefined);
      },
      getRegistrations: function getRegistrations(): Promise<never[]> {
        return Promise.resolve([]);
      },
      addEventListener: function addEventListener(): void {
        return;
      },
      removeEventListener: function removeEventListener(): void {
        return;
      },
    };
    try {
      Object.defineProperty(w.navigator, "serviceWorker", {
        configurable: true,
        get: function getServiceWorker() {
          return swStub;
        },
      });
    } catch {
      void 0;
    }
  }
}
