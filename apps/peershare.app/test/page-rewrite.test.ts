import { describe, expect, it } from "vitest";
import {
  decodePageConfig,
  encodePageConfig,
  MAX_PAGE_BYTES,
  PAGE_HEADER,
  type PageConfig,
  prefixFor,
  processPage,
  rewriteCss,
  rewriteHtml,
  transformHtml,
  withPageConfig,
  withWorkerShim,
} from "../src/page-rewrite.ts";

const HOSTS = ["http://shop.backstart.localhost", "http://auth.backstart.localhost:8080"];

describe("the app's own addresses in what a page loads", () => {
  it("prefixes another host, and leaves the page's own host without one", () => {
    expect(prefixFor(0, 1)).toBe("/__peershare/h0");
    expect(prefixFor(1, 1)).toBe("");
  });

  it("rewrites CSS: url() and @import, on the auth page that loads the shop's brand", () => {
    const css = `@import url("http://shop.backstart.localhost/fonts/fonts.css");
.logo{background:url(http://shop.backstart.localhost/api/logo.png)}
.me{background:url('http://auth.backstart.localhost:8080/img/x.svg')}`;
    expect(rewriteCss(css, HOSTS, 1)).toBe(`@import url("/__peershare/h0/fonts/fonts.css");
.logo{background:url(/__peershare/h0/api/logo.png)}
.me{background:url('/img/x.svg')}`);
  });

  it("rewrites the references of subresource tags, and not the links of pages", () => {
    const html = `<head>
<link rel="stylesheet" href="http://shop.backstart.localhost/brand.css">
<link rel="canonical" href="http://shop.backstart.localhost/home">
<script src='http://shop.backstart.localhost/brand.js'></script>
<style>.a{background:url(http://shop.backstart.localhost/a.png)}</style></head>
<body><img src="http://shop.backstart.localhost/logo.png" srcset="http://shop.backstart.localhost/l1.png 1x, http://shop.backstart.localhost/l2.png 2x">
<a href="http://shop.backstart.localhost/orders">Orders</a>
<form action="http://shop.backstart.localhost/login"></form>
<div style="background:url(http://shop.backstart.localhost/bg.png)"></div></body>`;
    const out = rewriteHtml(html, HOSTS, 1);
    expect(out).toContain('<link rel="stylesheet" href="/__peershare/h0/brand.css">');
    expect(out).toContain("<script src='/__peershare/h0/brand.js'>");
    expect(out).toContain(".a{background:url(/__peershare/h0/a.png)}");
    expect(out).toContain('src="/__peershare/h0/logo.png"');
    expect(out).toContain('srcset="/__peershare/h0/l1.png 1x, /__peershare/h0/l2.png 2x"');
    expect(out).toContain('style="background:url(/__peershare/h0/bg.png)"');
    // Pages and forms are navigations: left for the patch's script to send to the host's own page.
    expect(out).toContain('<link rel="canonical" href="http://shop.backstart.localhost/home">');
    expect(out).toContain('<a href="http://shop.backstart.localhost/orders">');
    expect(out).toContain('<form action="http://shop.backstart.localhost/login">');
  });

  it("leaves a bare origin and other sites alone", () => {
    const css =
      "a{background:url(https://cdn.example/x.png)} b{content:'http://shop.backstart.localhost'}";
    expect(rewriteCss(css, HOSTS, 1)).toBe(css);
  });
});

const config = (over: Partial<PageConfig> = {}): PageConfig => ({
  self: 1,
  hosts: HOSTS,
  patch: false,
  stub: false,
  framing: false,
  ...over,
});
const page = (body: string, type = "text/html", headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": type, ...headers } });

describe("the settings a page carries from the Guest's page to the worker", () => {
  it("survive the header, and only exactly that shape is believed", () => {
    const c = config({ patch: true, stub: true, framing: true });
    expect(decodePageConfig(encodePageConfig(c))).toEqual(c);
    for (const bad of [
      null,
      "",
      "x",
      encodeURIComponent("[]"),
      encodeURIComponent('{"self":"0"}'),
      encodeURIComponent('{"self":0,"hosts":[1],"patch":true,"stub":true,"framing":true}'),
    ])
      expect(decodePageConfig(bad)).toBeUndefined();
  });

  it("are set over whatever the app sent, so the app cannot name its own", async () => {
    const forged = page("x", "text/html", {
      [PAGE_HEADER]: encodePageConfig(config({ patch: true })),
    });
    const set = withPageConfig(forged, config({ patch: false }));
    expect(decodePageConfig(set.headers.get(PAGE_HEADER))?.patch).toBe(false);
    // A null-body answer stays one.
    expect(withPageConfig(new Response(null, { status: 304 }), config()).status).toBe(304);
  });
});

describe("processPage: what the Guest's side does to a page", () => {
  it("puts the WebSocket shim first in every HTML page, and nothing else when nothing is switched on", async () => {
    const out = await processPage(
      page("<!doctype html><html><head><title>x</title></head><body>hi</body></html>"),
      config(),
    ).text();
    expect(out).toContain('<head><script src="/_shell/ws-shim.js"></script><title>');
    expect(out).not.toContain("url-patch");
    expect(out).not.toContain("sw-stub");
  });

  it("adds the URL patch with the hosts and which one this page is, and rewrites what it loads, when patch is on", async () => {
    const html =
      '<head><link rel="stylesheet" href="http://shop.backstart.localhost/brand.css"></head><img src="http://shop.backstart.localhost/logo.png"><a href="http://shop.backstart.localhost/x">x</a>';
    const out = await processPage(page(html), config({ patch: true })).text();
    expect(out).toMatch(
      /<head><script src="\/_shell\/ws-shim\.js"><\/script><script src="\/_shell\/url-patch\.js" data-peershare="[^"]+"><\/script><link/,
    );
    const data = /data-peershare="([^"]+)"/.exec(out)?.[1] ?? "";
    expect(JSON.parse(decodeURIComponent(data))).toEqual({ self: 1, hosts: HOSTS });
    expect(out).toContain('href="/__peershare/h0/brand.css"');
    expect(out).toContain('src="/__peershare/h0/logo.png"');
    // A link is a navigation: for the script, not for the text.
    expect(out).toContain('<a href="http://shop.backstart.localhost/x">');
  });

  it("adds the service worker stand-in only when asked", async () => {
    expect(await processPage(page("<head></head>"), config({ stub: true })).text()).toContain(
      "sw-stub.js",
    );
    expect(await processPage(page("<head></head>"), config()).text()).not.toContain("sw-stub.js");
  });

  it("does not put a script twice that an older Sharer already put in", async () => {
    const already = '<head><script src="/_shell/url-patch.js" data-peershare="x"></script></head>';
    const out = await processPage(page(already), config({ patch: true })).text();
    expect(out.match(/url-patch\.js/g)).toHaveLength(1);
  });

  it("puts the shim first of all in a page without a head", () => {
    expect(transformHtml("<p>x</p>", config())).toBe(
      '<script src="/_shell/ws-shim.js"></script><p>x</p>',
    );
  });

  it("rewrites a stylesheet only with the patch on, and passes other bodies through unread", async () => {
    const css = "a{background:url(http://shop.backstart.localhost/x.png)}";
    expect(await processPage(page(css, "text/css"), config({ patch: true })).text()).toBe(
      "a{background:url(/__peershare/h0/x.png)}",
    );
    expect(await processPage(page(css, "text/css"), config()).text()).toBe(css);
    const json = page('{"u":"http://shop.backstart.localhost/x"}', "application/json");
    const out = processPage(json, config({ patch: true }));
    expect(await out.text()).toBe('{"u":"http://shop.backstart.localhost/x"}');
  });

  it("takes the frame rules off only when asked, and its own settings header always", async () => {
    const framed = () =>
      new Response("hi", {
        headers: {
          "content-type": "text/plain",
          "x-frame-options": "DENY",
          "content-security-policy": "frame-ancestors 'none'; default-src 'self'",
          [PAGE_HEADER]: encodePageConfig(config()),
        },
      });
    const kept = processPage(framed(), config());
    expect(kept.headers.get("x-frame-options")).toBe("DENY");
    expect(kept.headers.has(PAGE_HEADER)).toBe(false);
    const lifted = processPage(framed(), config({ framing: true }));
    expect(lifted.headers.get("x-frame-options")).toBeNull();
    expect(lifted.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(lifted.headers.has(PAGE_HEADER)).toBe(false);
  });

  it("makes a no-referrer page one the session can recognise, in its markup", async () => {
    const out = await processPage(
      page('<head><meta name="referrer" content="no-referrer"></head>'),
      config(),
    ).text();
    expect(out).toContain('content="strict-origin-when-cross-origin"');
  });

  it("passes a page larger than the limit through untouched", async () => {
    const big = page("<head></head>", "text/html", {
      "content-length": String(MAX_PAGE_BYTES + 1),
    });
    const out = processPage(big, config({ patch: true }));
    expect(await out.text()).toBe("<head></head>");
  });

  it("keeps the status, and leaves a body-less answer without one", async () => {
    const out = processPage(
      new Response("<head></head>", {
        status: 404,
        statusText: "Not Found",
        headers: { "content-type": "text/html" },
      }),
      config(),
    );
    expect(out.status).toBe(404);
    expect(out.statusText).toBe("Not Found");
    expect(processPage(new Response(null, { status: 204 }), config()).status).toBe(204);
  });
});

describe("a hostile page cannot make the rewrite slow", () => {
  const time = (fn: () => void) => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  };
  const KB = 1_000;

  // What matters is HOW THE TIME GROWS, not how fast a machine is: four times the input may take
  // about four times as long (linear), never sixteen (quadratic). A slow CI runner passes; a rewrite
  // that rescans from every start does not. The absolute cap is only a backstop.
  it.each([
    ["unterminated tags", (n: number) => "<img ".repeat(n / 5)],
    ["unterminated style blocks", (n: number) => "<style>a".repeat(n / 8)],
    ["unterminated attributes", (n: number) => '<link rel="stylesheet" href="'.repeat(n / 30)],
    ["a long run of whitespace", (n: number) => `<img src${" ".repeat(n)}=`],
    ["nested open brackets", (n: number) => "<".repeat(n)],
    ["many head-like starts", (n: number) => "<head ".repeat(n / 6)],
  ])("passes %s in about one pass", (_, make) => {
    const run = (n: number) => time(() => transformHtml(make(n), config({ patch: true })));
    run(50 * KB); // warm-up: the first run pays for compiling
    const small = Math.max(run(250 * KB), 25);
    const large = run(1_000 * KB);
    expect(large / small).toBeLessThan(9);
    expect(large).toBeLessThan(15_000);
  });
});

describe("a Web Worker's script, with the worker shim first", () => {
  const SHIM = "/_shell/worker-shim.js";
  const script = (text: string, status = 200) =>
    new Response(text, {
      status,
      headers: { "content-type": "text/javascript", "content-length": String(text.length) },
    });
  const run = (text: string) => withWorkerShim(script(text)).text();

  it("puts importScripts, harmlessly, in front of a classic script, whole and in order", async () => {
    const out = await run('importScripts("./lib.js");\nonmessage = () => {};');
    expect(out).toBe(
      `try{importScripts("${SHIM}")}catch(e){}importScripts("./lib.js");\nonmessage = () => {};`,
    );
  });

  it("puts an import in front of a script that has module syntax, whatever its position", async () => {
    for (const text of [
      'import { tag } from "./lib.js";\nonmessage = () => tag("x");',
      "onmessage = () => {};\nexport const x = 1;",
      "export default function () {}",
    ])
      expect(await run(text)).toBe(`import "${SHIM}";${text}`);
  });

  it("keeps a leading use strict first, and its comments", async () => {
    expect(await run('"use strict";\nonmessage = () => {};')).toBe(
      `"use strict";try{importScripts("${SHIM}")}catch(e){}\nonmessage = () => {};`,
    );
    expect(await run("// a worker\n'use strict'\nx();")).toContain(`'use strict'try{importScripts`);
  });

  it("does not mistake the word import in a string or a comment, or a dynamic import, for a module", async () => {
    for (const text of [
      'const s = "import x from y";',
      "// import a from b\nx();",
      'import("./x.js");',
    ])
      expect(await run(text)).toBe(`try{importScripts("${SHIM}")}catch(e){}${text}`);
  });

  it("gives an empty script the prelude, and passes a refused or body-less answer through", async () => {
    expect(await run("")).toBe(`try{importScripts("${SHIM}")}catch(e){}`);
    const refused = script("not found", 404);
    expect(withWorkerShim(refused)).toBe(refused);
    expect(withWorkerShim(new Response(null, { status: 204 })).status).toBe(204);
  });

  it("carries a script that arrives in many pieces, and drops its length", async () => {
    const pieces = ["onmessage = ", "() => {", "};"];
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of pieces) c.enqueue(new TextEncoder().encode(p));
        c.close();
      },
    });
    const out = withWorkerShim(
      new Response(stream, {
        headers: { "content-type": "text/javascript", "content-length": "99" },
      }),
    );
    expect(await out.text()).toBe(`try{importScripts("${SHIM}")}catch(e){}onmessage = () => {};`);
    expect(out.headers.has("content-length")).toBe(false);
  });
});
