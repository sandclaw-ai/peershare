import { describe, expect, it } from "vitest";
import {
  prefixFor,
  rewriteCss,
  rewriteHtml,
  rewriteResponse,
} from "../src/internal/rewrite-hosts.js";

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

  it("rewrites a response of CSS or HTML, and passes any other kind through untouched", async () => {
    const css = await rewriteResponse(
      new Response("a{background:url(http://shop.backstart.localhost/x.png)}", {
        headers: { "content-type": "text/css", "content-length": "55", "content-encoding": "gzip" },
      }),
      HOSTS,
      1,
    );
    expect(await css.text()).toBe("a{background:url(/__peershare/h0/x.png)}");
    expect(css.headers.get("content-length")).toBeNull();
    expect(css.headers.get("content-encoding")).toBeNull();

    const json = new Response('{"u":"http://shop.backstart.localhost/x"}', {
      headers: { "content-type": "application/json" },
    });
    expect(await rewriteResponse(json, HOSTS, 1)).toBe(json);
  });
});
