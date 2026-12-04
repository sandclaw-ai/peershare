import { describe, expect, it } from "vitest";
import { CookieJar } from "../proxy/cookie-jar.ts";
import { COOKIE_HEADER, keepCookies, SET_COOKIE_HEADER, withCookie } from "../src/guest-cookies.ts";

const answer = (cookies: string[], init: ResponseInit = {}) =>
  new Response("body", {
    ...init,
    headers: { ...(cookies.length > 0 ? { [SET_COOKIE_HEADER]: JSON.stringify(cookies) } : {}) },
  });

describe("the Guest's own cookie jar", () => {
  const url = new URL("http://auth.shop.localhost/realms/x/login");

  it("keeps what an answer sets, takes the header off, and sends it back to the same host", async () => {
    const jar = new CookieJar();
    const { response, note } = keepCookies(
      answer(["KC_RESTART=abc; Path=/realms/x; HttpOnly", "other=1; Domain=evil.com"]),
      jar,
      url,
      undefined,
    );
    expect(response.headers.has(SET_COOKIE_HEADER)).toBe(false);
    expect(await response.text()).toBe("body");
    expect(note).toBe("kept KC_RESTART; refused: Domain=evil.com other");

    const post = new Request("http://x.invalid/realms/x/login-actions/authenticate", {
      method: "POST",
      body: "u=1",
    });
    const asked = await withCookie(
      post,
      jar,
      new URL("http://auth.shop.localhost/realms/x/login-actions/authenticate"),
    );
    expect(asked.cookie).toBe("KC_RESTART=abc");
    expect(asked.request.headers.get(COOKIE_HEADER)).toBe("KC_RESTART=abc");
    expect(await asked.request.text()).toBe("u=1");
    // Another host and another path get none.
    expect(jar.header(new URL("http://shop.localhost/realms/x/a"))).toBeUndefined();
    expect(jar.header(new URL("http://auth.shop.localhost/other"))).toBeUndefined();
  });

  it("shares a Domain cookie between a share's hosts, and sends nothing without one", async () => {
    const jar = new CookieJar();
    keepCookies(answer(["sso=1; Domain=shop.localhost; Path=/"]), jar, url, undefined);
    expect(jar.header(new URL("http://app.shop.localhost/"))).toBe("sso=1");
    const plain = new Request("http://x.invalid/");
    const none = await withCookie(plain, new CookieJar(), url);
    expect(none.request).toBe(plain);
    expect(none.cookie).toBeUndefined();
  });

  it("notes which cookies were sent, and leaves an answer with nothing to keep as it was", () => {
    const jar = new CookieJar();
    const plain = answer([]);
    const same = keepCookies(plain, jar, url, "a=1; b=2");
    expect(same.response).toBe(plain);
    expect(same.note).toBe("sent a,b");
  });
});
