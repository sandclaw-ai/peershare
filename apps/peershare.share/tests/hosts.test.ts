import { describe, expect, it } from "vitest";
import {
  addressKey,
  addressOf,
  hostOrigins,
  hostSessionName,
  resolveAddress,
  sessionBaseName,
  splitHostPath,
  withHostPrefix,
} from "../src/public/hosts.js";

describe("hosts", () => {
  it("prefixes a path for host N, once", () => {
    expect(withHostPrefix(0, "/a")).toBe("/a");
    expect(withHostPrefix(2, "/a?b=1")).toBe("/__peershare/h2/a?b=1");
    expect(withHostPrefix(1, "/__peershare/h2/a")).toBe("/__peershare/h2/a");
  });

  it("splits the prefix off again", () => {
    expect(splitHostPath("/__peershare/h12/a/b")).toEqual({ index: 12, path: "/a/b" });
    expect(splitHostPath("/__peershare/h1")).toEqual({ index: 1, path: "/" });
    expect(splitHostPath("/plain")).toEqual({ index: 0, path: "/plain" });
    expect(splitHostPath("/__peershare/hx/a")).toEqual({ index: 0, path: "/__peershare/hx/a" });
  });

  it("names the sessions of one service after one base", () => {
    expect(hostSessionName("abc", 0)).toBe("abc");
    expect(hostSessionName("abc", 2)).toBe("abc-h2");
    expect(sessionBaseName("abc-h2", 2)).toBe("abc");
    expect(sessionBaseName("abc", 0)).toBe("abc");
  });

  it("lists the origins of the targets", () => {
    expect(
      hostOrigins(["http://shop.x.localhost/tenant/a", "http://auth.x.localhost:81", "no"]),
    ).toEqual(["http://shop.x.localhost", "http://auth.x.localhost:81", ""]);
  });
});

describe("the address bar", () => {
  const shares = [
    { id: "shop", origins: ["http://shop.x.localhost", "http://auth.x.localhost:8443"] },
    { id: "docs", origins: ["http://docs.x.localhost:8080"] },
    { id: "alone" },
  ];

  it("treats a default port as the same address, whatever the scheme says", () => {
    expect(addressKey("http://a.localhost")).toBe(addressKey("https://a.localhost:80"));
    expect(addressKey("http://a.localhost")).not.toBe(addressKey("http://a.localhost:8080"));
    expect(addressKey("HTTPS://A.localhost")).toBe("a.localhost:443");
  });

  it("finds the share that has the host of a full address, and activates it", () => {
    expect(resolveAddress("http://docs.x.localhost:8080/guide?q=1#top", shares, "shop")).toEqual({
      serviceId: "docs",
      path: "/guide?q=1#top",
    });
    expect(resolveAddress("https://shop.x.localhost:80/orders", shares, "docs")).toEqual({
      serviceId: "shop",
      path: "/orders",
    });
  });

  it("opens another host of the same share on its own session", () => {
    expect(resolveAddress("http://auth.x.localhost:8443/login", shares, "shop")).toEqual({
      serviceId: "shop",
      path: "/__peershare/h1/login",
    });
  });

  it("lets the open share take any address when its Sharer does not say its hosts", () => {
    expect(resolveAddress("http://whatever.example/a/b?c=1", shares, "alone")).toEqual({
      serviceId: "alone",
      path: "/a/b?c=1",
    });
    // ...but not when it does say them and the host is none of them.
    expect(resolveAddress("http://whatever.example/a", shares, "shop")).toBeUndefined();
  });

  it("gives a path, or text that is not a full address, to the current share", () => {
    expect(resolveAddress("/orders?open=1", shares, "docs")).toEqual({
      serviceId: "docs",
      path: "/orders?open=1",
    });
    expect(resolveAddress("orders", shares, "shop")).toEqual({
      serviceId: "shop",
      path: "/orders",
    });
  });

  it("says nothing for a host no share has, another scheme, nothing, or a path without a share", () => {
    expect(resolveAddress("http://elsewhere.example/x", shares, "shop")).toBeUndefined();
    expect(resolveAddress("ftp://shop.x.localhost/x", shares, "shop")).toBeUndefined();
    expect(resolveAddress("   ", shares, "shop")).toBeUndefined();
    expect(resolveAddress("/x", shares)).toBeUndefined();
  });

  it("writes a page of a share as the full address the app knows, a path when it has none", () => {
    expect(addressOf(shares[0] as never, "/orders")).toBe("http://shop.x.localhost/orders");
    expect(addressOf(shares[0] as never, "/__peershare/h1/login")).toBe(
      "http://auth.x.localhost:8443/login",
    );
    expect(addressOf(shares[2] as never, "/orders")).toBe("/orders");
  });
});
