import { describe, expect, it } from "vitest";
import { CookieJar } from "../proxy/cookie-jar.ts";

const u = (href: string) => new URL(href);

describe("CookieJar", () => {
  it("keeps same-named cookies of different hosts apart", () => {
    const jar = new CookieJar();
    jar.store(u("http://shop.x.localhost/"), "session=shop");
    jar.store(u("http://auth.x.localhost/"), "session=auth");
    expect(jar.header(u("http://shop.x.localhost/a"))).toBe("session=shop");
    expect(jar.header(u("http://auth.x.localhost/a"))).toBe("session=auth");
  });

  it("sends a Domain cookie to the sibling host, and a host-only cookie to its own host only", () => {
    const jar = new CookieJar();
    jar.store(u("http://auth.x.localhost/login"), "sso=1; Domain=.x.localhost; Path=/");
    jar.store(u("http://auth.x.localhost/login"), "own=2");
    expect(jar.header(u("http://shop.x.localhost/"))).toBe("sso=1");
    expect(jar.header(u("http://auth.x.localhost/"))).toBe("sso=1; own=2");
    expect(jar.header(u("http://other.localhost/"))).toBeUndefined();
  });

  it("refuses a Domain the host does not belong to, or a bare suffix", () => {
    const jar = new CookieJar();
    jar.store(u("http://shop.x.localhost/"), "a=1; Domain=y.localhost");
    jar.store(u("http://shop.example.com/"), "b=1; Domain=com");
    expect(jar.header(u("http://y.localhost/"))).toBeUndefined();
    expect(jar.header(u("http://example.com/"))).toBeUndefined();
  });

  it("matches paths, longest first", () => {
    const jar = new CookieJar();
    jar.store(u("http://h.localhost/"), "t=root; Path=/");
    jar.store(u("http://h.localhost/"), "t=api; Path=/api");
    expect(jar.header(u("http://h.localhost/api/x"))).toBe("t=api; t=root");
    expect(jar.header(u("http://h.localhost/apix"))).toBe("t=root");
    expect(jar.header(u("http://h.localhost/other"))).toBe("t=root");
  });

  it("replaces by name, domain and path; Max-Age=0 and past Expires delete", () => {
    const jar = new CookieJar();
    jar.store(u("http://h.localhost/"), "a=1");
    jar.store(u("http://h.localhost/"), "a=2");
    expect(jar.header(u("http://h.localhost/"))).toBe("a=2");
    jar.store(u("http://h.localhost/"), "a=; Max-Age=0");
    expect(jar.header(u("http://h.localhost/"))).toBeUndefined();
    jar.store(u("http://h.localhost/"), "b=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(jar.header(u("http://h.localhost/"))).toBeUndefined();
  });

  it("drops a cookie once it has expired", () => {
    const jar = new CookieJar();
    jar.store(u("http://h.localhost/"), "a=1; Max-Age=10", 1_000);
    expect(jar.header(u("http://h.localhost/"), 5_000)).toBe("a=1");
    expect(jar.header(u("http://h.localhost/"), 12_000)).toBeUndefined();
  });

  it("sends Secure cookies over https and on loopback names, not over plain http elsewhere", () => {
    const jar = new CookieJar();
    jar.store(u("https://site.example/"), "s=1; Secure");
    expect(jar.header(u("http://site.example/"))).toBeUndefined();
    expect(jar.header(u("https://site.example/"))).toBe("s=1");
    jar.store(u("http://app.localhost/"), "l=1; Secure");
    expect(jar.header(u("http://app.localhost/"))).toBe("l=1");
  });
});

describe("what the jar says it did", () => {
  it("names each cookie with kept, deleted or why it was refused", () => {
    const jar = new CookieJar();
    const url = new URL("http://auth.x.localhost/realms/r/auth");
    expect(jar.store(url, "KC_RESTART=a; Path=/realms/r/")).toEqual({
      name: "KC_RESTART",
      result: "kept",
    });
    expect(jar.store(url, "KC_RESTART=; Max-Age=0; Path=/realms/r/")).toEqual({
      name: "KC_RESTART",
      result: "deleted",
    });
    expect(jar.store(url, "X=1; Domain=elsewhere.example").result).toBe(
      "refused: Domain=elsewhere.example",
    );
    expect(jar.store(url, "novalue").result).toBe("refused: no name");
  });
});
