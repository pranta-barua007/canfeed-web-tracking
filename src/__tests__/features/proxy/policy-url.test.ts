import { describe, expect, it } from "bun:test";
import {
  classifyCssUrl,
  classifyHtmlAttribute,
  decideRoute,
  RESOURCE_ROUTE_POLICY,
} from "@/features/proxy/policy";
import {
  isResourceClass,
  PROXY_V3_PATH,
  RESOURCE_CLASSES,
  type ResourceClass,
} from "@/features/proxy/types";
import {
  buildProxyUrl,
  escapeJsonForScript,
  isAlreadyProxied,
  isPassthroughUrl,
  rewriteSrcset,
  safeResolveUrl,
} from "@/features/proxy/url";

const BASE_URL = new URL("https://target.example.com/articles/post-1");
const PROXY_ORIGIN = "https://canfeed.example.com";

describe("types", () => {
  it("recognizes every ResourceClass and rejects invalid values", () => {
    expect(PROXY_V3_PATH).toBe("/api/proxy/v3");

    for (const resourceClass of RESOURCE_CLASSES) {
      expect(isResourceClass(resourceClass)).toBe(true);
    }

    expect(isResourceClass(null)).toBe(false);
    expect(isResourceClass("")).toBe(false);
    expect(isResourceClass("SCRIPT")).toBe(false);
    expect(isResourceClass("style")).toBe(false);
    expect(isResourceClass("video")).toBe(false);
  });
});

describe("RESOURCE_ROUTE_POLICY", () => {
  it("proxies rewrite or CORS-sensitive classes and offloads heavy media classes", () => {
    const proxied: ResourceClass[] = [
      "document",
      "stylesheet",
      "script",
      "font",
      "data",
      "worker",
    ];
    const offloaded: ResourceClass[] = ["image", "media", "embed"];

    for (const kind of proxied) {
      expect(RESOURCE_ROUTE_POLICY[kind]).toBe("proxy");
    }
    for (const kind of offloaded) {
      expect(RESOURCE_ROUTE_POLICY[kind]).toBe("offload");
    }
  });
});

describe("classifyHtmlAttribute", () => {
  it("classifies scripts, images, media, embeds, and forms", () => {
    expect(classifyHtmlAttribute("script", "src")).toBe("script");
    expect(classifyHtmlAttribute("SCRIPT", "SRC")).toBe("script");

    expect(classifyHtmlAttribute("img", "src")).toBe("image");
    expect(classifyHtmlAttribute("img", "srcset")).toBe("image");
    expect(classifyHtmlAttribute("image", "href")).toBe("image");
    expect(classifyHtmlAttribute("image", "xlink:href")).toBe("image");
    expect(classifyHtmlAttribute("video", "poster")).toBe("image");
    expect(classifyHtmlAttribute("source", "srcset")).toBe("image");

    expect(classifyHtmlAttribute("video", "src")).toBe("media");
    expect(classifyHtmlAttribute("audio", "src")).toBe("media");
    expect(classifyHtmlAttribute("source", "src")).toBe("media");
    expect(classifyHtmlAttribute("track", "src")).toBe("media");

    expect(classifyHtmlAttribute("object", "data")).toBe("embed");
    expect(classifyHtmlAttribute("embed", "src")).toBe("embed");
    expect(classifyHtmlAttribute("iframe", "src")).toBe("embed");

    expect(classifyHtmlAttribute("form", "action")).toBe("document");
  });

  it("classifies fetched link[href] relations and preload hints", () => {
    expect(classifyHtmlAttribute("link", "href", "stylesheet")).toBe("stylesheet");
    expect(classifyHtmlAttribute("link", "href", "alternate stylesheet")).toBe(
      "stylesheet"
    );
    expect(classifyHtmlAttribute("link", "href", "preload", "style")).toBe(
      "stylesheet"
    );

    expect(classifyHtmlAttribute("link", "href", "modulepreload")).toBe("script");
    expect(classifyHtmlAttribute("link", "href", "preload", "script")).toBe(
      "script"
    );

    expect(classifyHtmlAttribute("link", "href", "font")).toBe("font");
    expect(classifyHtmlAttribute("link", "href", "preload", "font")).toBe("font");

    expect(classifyHtmlAttribute("link", "href", "icon")).toBe("image");
    expect(classifyHtmlAttribute("link", "href", "shortcut icon")).toBe("image");
    expect(classifyHtmlAttribute("link", "href", "apple-touch-icon")).toBe(
      "image"
    );
    expect(
      classifyHtmlAttribute("link", "href", "apple-touch-icon-precomposed")
    ).toBe("image");
    expect(classifyHtmlAttribute("link", "href", "preload", "image")).toBe(
      "image"
    );

    expect(classifyHtmlAttribute("link", "href", "manifest")).toBe("data");
    expect(classifyHtmlAttribute("link", "href", "preload", "fetch")).toBe("data");
    expect(classifyHtmlAttribute("link", "href", "preload", "audio")).toBe(
      "media"
    );
    expect(classifyHtmlAttribute("link", "href", "preload", "video")).toBe(
      "media"
    );
    expect(classifyHtmlAttribute("link", "href", "preload", "worker")).toBe(
      "worker"
    );
    expect(classifyHtmlAttribute("link", "href", "preload")).toBe("data");
    expect(classifyHtmlAttribute("link", "href", "prefetch")).toBe("data");
  });

  it("returns null for non-fetched metadata links and unrelated attributes", () => {
    const metadataRels = [
      "canonical",
      "preconnect",
      "dns-prefetch",
      "alternate",
      "author",
      "license",
      "search",
      "shortlink",
    ];

    for (const rel of metadataRels) {
      expect(classifyHtmlAttribute("link", "href", rel)).toBeNull();
    }

    expect(classifyHtmlAttribute("link", "href")).toBeNull();
    expect(classifyHtmlAttribute("a", "href")).toBeNull();
    expect(classifyHtmlAttribute("div", "data-src")).toBeNull();
    expect(classifyHtmlAttribute("toString", "constructor")).toBeNull();
  });
});

describe("classifyCssUrl", () => {
  it("classifies fonts, stylesheets, images, and media by extension ignoring query and hash", () => {
    expect(classifyCssUrl("../fonts/inter.woff2?v=4.7#iefix")).toBe("font");
    expect(classifyCssUrl("/fonts/roboto.WOFF")).toBe("font");
    expect(classifyCssUrl("/fonts/open.ttf")).toBe("font");
    expect(classifyCssUrl("/fonts/open.otf")).toBe("font");
    expect(classifyCssUrl("/fonts/legacy.eot#iefix")).toBe("font");

    expect(classifyCssUrl("/styles/theme.css?v=2")).toBe("stylesheet");

    expect(classifyCssUrl("/img/hero.png?w=1200")).toBe("image");
    expect(classifyCssUrl("/img/photo.jpeg")).toBe("image");
    expect(classifyCssUrl("/img/photo.jpg")).toBe("image");
    expect(classifyCssUrl("/img/anim.gif")).toBe("image");
    expect(classifyCssUrl("/img/modern.webp")).toBe("image");
    expect(classifyCssUrl("/img/modern.avif")).toBe("image");
    expect(classifyCssUrl("/icons/sprite.svg#arrow")).toBe("image");
    expect(classifyCssUrl("/favicon.ico")).toBe("image");
    expect(classifyCssUrl("/img/old.bmp")).toBe("image");
    expect(classifyCssUrl("/cursors/pointer.cur")).toBe("image");

    expect(classifyCssUrl("/media/loop.mp4#t=5")).toBe("media");
    expect(classifyCssUrl("/media/loop.webm")).toBe("media");
    expect(classifyCssUrl("/media/sound.ogg")).toBe("media");
    expect(classifyCssUrl("/media/sound.mp3")).toBe("media");
  });

  it("classifies extensionless font CDNs as font and unknown extensionless URLs as image", () => {
    expect(
      classifyCssUrl(
        "https://fonts.gstatic.com/s/inter/v18/UcCO3FwrK3iLTeHuS_fvQtMwCp50KnMw"
      )
    ).toBe("font");
    expect(
      classifyCssUrl("//use.typekit.net/af/12345/000000007735a082/27/l?primer=abc")
    ).toBe("font");
    expect(
      classifyCssUrl("https://fonts.googleapis.com/css2?family=Inter:wght@400")
    ).toBe("font");

    expect(
      classifyCssUrl("https://images.unsplash.com/photo-12345?auto=format&w=800")
    ).toBe("image");
    expect(classifyCssUrl("/api/v1.2/background-image")).toBe("image");
    expect(
      classifyCssUrl("https://evil.example.com/fonts.gstatic.com/bg")
    ).toBe("image");
    expect(classifyCssUrl("https://fonts.gstatic.com/preview.png")).toBe("image");
  });
});

describe("decideRoute", () => {
  it("routes proxied and offloaded classes with resolved URLs", () => {
    expect(decideRoute("script", "/static/app.js", BASE_URL)).toEqual({
      resourceClass: "script",
      action: "proxy",
      resolvedUrl: "https://target.example.com/static/app.js",
    });

    expect(decideRoute("font", "//cdn.example.com/inter.woff2", BASE_URL)).toEqual({
      resourceClass: "font",
      action: "proxy",
      resolvedUrl: "https://cdn.example.com/inter.woff2",
    });

    expect(decideRoute("image", "../images/hero.webp", BASE_URL)).toEqual({
      resourceClass: "image",
      action: "offload",
      resolvedUrl: "https://target.example.com/images/hero.webp",
    });

    expect(decideRoute("media", "clip.mp4", BASE_URL)).toEqual({
      resourceClass: "media",
      action: "offload",
      resolvedUrl: "https://target.example.com/articles/clip.mp4",
    });

    expect(
      decideRoute("embed", "https://player.example.com/v/1", BASE_URL)
    ).toEqual({
      resourceClass: "embed",
      action: "offload",
      resolvedUrl: "https://player.example.com/v/1",
    });
  });

  it("passes through non-network schemes, anchors, empty, and invalid URLs", () => {
    const passthroughInputs = [
      "",
      "   ",
      "#section-1",
      "data:image/png;base64,iVBORw0KGgo=",
      "BLOB:https://target.example.com/123",
      "mailto:hello@example.com",
      "tel:+15551234567",
      "JavaScript:void(0)",
      "about:blank",
      "ftp://files.example.com/archive.zip",
      "http://[broken-host",
    ];

    for (const rawUrl of passthroughInputs) {
      expect(decideRoute("image", rawUrl, BASE_URL)).toEqual({
        resourceClass: "image",
        action: "passthrough",
        resolvedUrl: rawUrl,
      });
    }
  });
});

describe("isPassthroughUrl and safeResolveUrl", () => {
  it("detects passthrough URLs case-insensitively and ignores http/relative URLs", () => {
    expect(isPassthroughUrl("")).toBe(true);
    expect(isPassthroughUrl("  #top  ")).toBe(true);
    expect(isPassthroughUrl("DATA:text/plain;base64,SGk=")).toBe(true);
    expect(isPassthroughUrl("blob:https://example.com/abc")).toBe(true);
    expect(isPassthroughUrl("mailto:test@example.com")).toBe(true);
    expect(isPassthroughUrl("tel:123")).toBe(true);
    expect(isPassthroughUrl("javascript:alert(1)")).toBe(true);
    expect(isPassthroughUrl("about:srcdoc")).toBe(true);

    expect(isPassthroughUrl("https://example.com/app.js")).toBe(false);
    expect(isPassthroughUrl("//cdn.example.com/app.js")).toBe(false);
    expect(isPassthroughUrl("/assets/app.js")).toBe(false);
    expect(isPassthroughUrl("logo.png")).toBe(false);
  });

  it("resolves valid http(s) URLs and rejects unsafe schemes or malformed inputs", () => {
    expect(safeResolveUrl("  /app.js  ", BASE_URL)).toBe(
      "https://target.example.com/app.js"
    );
    expect(safeResolveUrl("//cdn.example.com/a.css", BASE_URL)).toBe(
      "https://cdn.example.com/a.css"
    );
    expect(safeResolveUrl("http://insecure.example.com/x", BASE_URL)).toBe(
      "http://insecure.example.com/x"
    );

    expect(safeResolveUrl("data:image/svg+xml,<svg/>", BASE_URL)).toBeNull();
    expect(safeResolveUrl("java\tscript:alert(1)", BASE_URL)).toBeNull();
    expect(safeResolveUrl("file:///etc/passwd", BASE_URL)).toBeNull();
    expect(safeResolveUrl("ftp://example.com/file", BASE_URL)).toBeNull();
    expect(safeResolveUrl("http://[::1", BASE_URL)).toBeNull();
  });
});

describe("isAlreadyProxied", () => {
  it("detects relative and same-origin v3 proxy URLs while rejecting other paths and origins", () => {
    expect(
      isAlreadyProxied(
        "/api/proxy/v3?url=https%3A%2F%2Fexample.com&kind=script",
        PROXY_ORIGIN
      )
    ).toBe(true);
    expect(
      isAlreadyProxied(
        `${PROXY_ORIGIN}/api/proxy/v3?url=https%3A%2F%2Fexample.com&kind=script`,
        PROXY_ORIGIN
      )
    ).toBe(true);
    expect(
      isAlreadyProxied(
        `${PROXY_ORIGIN}/api/proxy/v3?url=https%3A%2F%2Fexample.com`,
        `${PROXY_ORIGIN}/`
      )
    ).toBe(true);
    expect(
      isAlreadyProxied(
        "//canfeed.example.com/api/proxy/v3?url=https%3A%2F%2Fexample.com",
        PROXY_ORIGIN
      )
    ).toBe(true);

    expect(
      isAlreadyProxied(
        "https://other.example.com/api/proxy/v3?url=https%3A%2F%2Fexample.com",
        PROXY_ORIGIN
      )
    ).toBe(false);
    expect(
      isAlreadyProxied(
        "//other.example.com/api/proxy/v3?url=https%3A%2F%2Fexample.com",
        PROXY_ORIGIN
      )
    ).toBe(false);
    expect(
      isAlreadyProxied(
        "https://other.example.com/api/proxy/v3?url=https%3A%2F%2Fexample.com"
      )
    ).toBe(true);

    expect(isAlreadyProxied("/api/proxy/v2?url=https%3A%2F%2Fexample.com")).toBe(
      false
    );
    expect(isAlreadyProxied("/api/proxy?url=https%3A%2F%2Fexample.com")).toBe(
      false
    );
    expect(isAlreadyProxied("/api/proxy/v30?url=https%3A%2F%2Fexample.com")).toBe(
      false
    );
    expect(
      isAlreadyProxied("/api/proxy/v3-other?url=https%3A%2F%2Fexample.com")
    ).toBe(false);
    expect(isAlreadyProxied("")).toBe(false);
  });
});

describe("buildProxyUrl", () => {
  it("constructs proxy v3 URLs and adds __next_bypass for /_next/ targets", () => {
    expect(
      buildProxyUrl("https://target.example.com/app.js?v=1", PROXY_ORIGIN, "script")
    ).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/app.js?v=1"
      )}&kind=script`
    );

    expect(
      buildProxyUrl(
        "https://target.example.com/_next/static/chunks/main.js",
        `${PROXY_ORIGIN}/`,
        "script"
      )
    ).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/_next/static/chunks/main.js"
      )}&kind=script&__next_bypass=/_next/`
    );
  });

  it("unwraps already-proxied v3 URLs instead of double-wrapping", () => {
    const first = buildProxyUrl(
      "https://target.example.com/_next/static/app.css",
      PROXY_ORIGIN,
      "stylesheet"
    );
    const second = buildProxyUrl(first, PROXY_ORIGIN, "stylesheet");

    expect(second).toBe(first);

    const fromRelative = buildProxyUrl(
      `/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/font.woff2"
      )}&kind=document`,
      PROXY_ORIGIN,
      "font"
    );
    expect(fromRelative).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        "https://target.example.com/font.woff2"
      )}&kind=font`
    );

    const foreignProxyUrl =
      "https://thirdparty.example.com/api/proxy/v3?url=https%3A%2F%2Finner.example.com%2Fa.js&kind=script";
    expect(buildProxyUrl(foreignProxyUrl, PROXY_ORIGIN, "script")).toBe(
      `${PROXY_ORIGIN}/api/proxy/v3?url=${encodeURIComponent(
        foreignProxyUrl
      )}&kind=script`
    );
  });
});

describe("rewriteSrcset", () => {
  const resolveCandidate = (rawUrl: string): string =>
    safeResolveUrl(rawUrl, BASE_URL) ?? rawUrl;

  it("preserves commas inside Cloudinary and Imgix URLs with width descriptors", () => {
    const input =
      "https://res.cloudinary.com/demo/image/upload/w_800,q_auto/sample.jpg 800w, https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg 400w";

    const seen: string[] = [];
    const output = rewriteSrcset(input, (url) => {
      seen.push(url);
      return url;
    });

    expect(seen).toEqual([
      "https://res.cloudinary.com/demo/image/upload/w_800,q_auto/sample.jpg",
      "https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg",
    ]);
    expect(output).toBe(input);
  });

  it("handles comma-containing URLs with no descriptors", () => {
    const input =
      "https://res.cloudinary.com/demo/image/upload/w_800,q_auto/sample.jpg, https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg";

    const seen: string[] = [];
    const output = rewriteSrcset(input, (url) => {
      seen.push(url);
      return `[${url}]`;
    });

    expect(seen).toEqual([
      "https://res.cloudinary.com/demo/image/upload/w_800,q_auto/sample.jpg",
      "https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg",
    ]);
    expect(output).toBe(
      "[https://res.cloudinary.com/demo/image/upload/w_800,q_auto/sample.jpg], [https://res.cloudinary.com/demo/image/upload/w_400,q_auto/sample.jpg]"
    );
  });

  it("handles mixed descriptors, missing descriptors, whitespace, and data URLs", () => {
    const input =
      "  /img/a.png 1x,\n\t../img/b.png 2x, data:image/png;base64,iVBORw0KGgo= 3x, /img/c.png  ";

    const output = rewriteSrcset(input, resolveCandidate);

    expect(output).toBe(
      "https://target.example.com/img/a.png 1x, https://target.example.com/img/b.png 2x, data:image/png;base64,iVBORw0KGgo= 3x, https://target.example.com/img/c.png"
    );
  });

  it("handles data URL without descriptor followed by another candidate", () => {
    const input = "data:image/svg+xml;base64,PHN2Zz4=, /img/fallback.png 2x";
    const output = rewriteSrcset(input, resolveCandidate);

    expect(output).toBe(
      "data:image/svg+xml;base64,PHN2Zz4=, https://target.example.com/img/fallback.png 2x"
    );
  });

  it("preserves parenthesized descriptor tokens containing commas", () => {
    const input = "/img/a.png 800w (foo, bar), /img/b.png 400w";
    const output = rewriteSrcset(input, resolveCandidate);

    expect(output).toBe(
      "https://target.example.com/img/a.png 800w (foo, bar), https://target.example.com/img/b.png 400w"
    );
  });

  it("handles single URLs, trailing commas, and empty srcsets", () => {
    expect(rewriteSrcset("/solo.jpg", resolveCandidate)).toBe(
      "https://target.example.com/solo.jpg"
    );
    expect(rewriteSrcset(",,, /solo.jpg,,", resolveCandidate)).toBe(
      "https://target.example.com/solo.jpg"
    );
    expect(rewriteSrcset("", resolveCandidate)).toBe("");
    expect(rewriteSrcset("   ", resolveCandidate)).toBe("");
  });
});

describe("escapeJsonForScript", () => {
  it("escapes script breakout characters and line separators while remaining valid JSON", () => {
    const payload = {
      xss: "</script><script>alert(1)</script>",
      comment: "<!-- comment --> & ]]> ",
      separators: "line\u2028para\u2029end",
    };

    const escaped = escapeJsonForScript(payload);

    expect(escaped).not.toContain("</script>");
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).not.toContain("&");
    expect(escaped).not.toContain("\u2028");
    expect(escaped).not.toContain("\u2029");
    expect(escaped).toContain("\\u003c/script\\u003e");
    expect(escaped).toContain("\\u0026");
    expect(escaped).toContain("\\u2028");
    expect(escaped).toContain("\\u2029");
    expect(JSON.parse(escaped)).toEqual(payload);
  });

  it("returns valid JSON null for undefined values", () => {
    expect(escapeJsonForScript(undefined)).toBe("null");
  });
});
