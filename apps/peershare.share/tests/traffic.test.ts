import { describe, expect, it } from "vitest";
import {
  createTraffic,
  describeBrowser,
  formatLog,
  kindOf,
  OPEN_CAPACITY,
  pathWithQuery,
  shortType,
  USUAL_CAPACITY,
} from "../src/public/traffic.js";

const e = (host: string, status: number, path = "/x") => ({
  service: "Shop",
  host,
  method: "GET",
  path,
  status,
  ms: 5,
});

describe("the traffic log", () => {
  it("counts requests and failures per host, the host with trouble first", () => {
    const log = createTraffic();
    for (const s of [200, 200, 304]) log.record(e("shop.x.localhost", s));
    for (const s of [200, 403, 0]) log.record(e("auth.x.localhost", s));
    const { hosts } = log.snapshot();
    expect(hosts.map((h) => h.host)).toEqual(["auth.x.localhost", "shop.x.localhost"]);
    expect(hosts[0]).toMatchObject({
      requests: 3,
      failures: 2,
      statuses: { "200": 1, "403": 1, "0": 1 },
    });
    expect(hosts[1]).toMatchObject({ requests: 3, failures: 0 });
  });

  it("keeps path, query and fragment, and cuts a very long address", () => {
    expect(pathWithQuery("/cb?code=abc&state=s#t")).toBe("/cb?code=abc&state=s#t");
    expect(pathWithQuery(`/${"a".repeat(500)}`).length).toBeLessThan(410);
  });

  it("drops the oldest beyond its capacity, and clears", () => {
    const log = createTraffic(3);
    for (let i = 0; i < 5; i++) log.record(e("h", 200, `/${i}`));
    expect(log.entries().map((x) => x.path)).toEqual(["/2", "/3", "/4"]);
    log.clear();
    expect(log.snapshot().text).toContain("No requests yet.");
  });

  it("says in text what failed, without what succeeded", () => {
    const log = createTraffic(10, () => Date.UTC(2026, 0, 1, 12, 30, 5));
    log.record(e("auth.x.localhost", 200, "/ok"));
    log.record({ ...e("auth.x.localhost", 403, "/realms/r/auth"), note: "no referrer" });
    log.record({ ...e("auth.x.localhost", 0, "/ws"), note: "Failed to fetch" });
    const { text } = log.snapshot("Header");
    expect(text).toContain("Header");
    expect(text).toContain(
      "auth.x.localhost  3 requests, 2 failed  (no answer ×1, 200 ×1, 403 ×1)",
    );
    expect(text).toContain("12:30:05 GET /realms/r/auth → 403 5 ms (no referrer)");
    expect(text).toContain("/ws → no answer");
    expect(text).not.toContain("/ok");
  });
});

describe("where the list comes from", () => {
  it("prints the browser, the proxy and the jar at the top, and cookies per request", () => {
    const log = createTraffic(
      10,
      () => 0,
      () => ({ browser: "Firefox 133 on macOS" }),
    );
    log.setInfo("proxy", "0.4.1 (abc1234)");
    log.setInfo("cookie jar", "active");
    log.record({
      ...e("auth.x.localhost", 200, "/auth"),
      cookies: "kept KC_RESTART; kept AUTH_SESSION_ID",
    });
    log.record({
      ...e("auth.x.localhost", 400, "/login-actions/authenticate"),
      method: "POST",
      cookies: "sent AUTH_SESSION_ID",
    });
    const { text, info } = log.snapshot("Header");
    expect(info).toEqual({
      browser: "Firefox 133 on macOS",
      proxy: "0.4.1 (abc1234)",
      "cookie jar": "active",
    });
    expect(text.split("\n").slice(0, 4)).toEqual([
      "Header",
      "browser: Firefox 133 on macOS",
      "proxy: 0.4.1 (abc1234)",
      "cookie jar: active",
    ]);
    expect(text).toContain("[cookies: sent AUTH_SESSION_ID]");
    expect(text).toContain("GET /auth → 200 [kept KC_RESTART; kept AUTH_SESSION_ID]");
  });

  it("names a browser from its client hints or its user-agent", () => {
    expect(
      describeBrowser({
        userAgentData: {
          brands: [
            { brand: "Not A;Brand", version: "99" },
            { brand: "Google Chrome", version: "131" },
          ],
          platform: "macOS",
        },
      }),
    ).toBe("Google Chrome 131 on macOS");
    expect(
      describeBrowser({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
      }),
    ).toBe("Firefox 133.0 on macOS");
    expect(
      describeBrowser({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605 Version/17.2 Safari/605",
      }),
    ).toBe("Safari 17.2 on macOS");
    expect(describeBrowser({})).toBe("unknown browser");
  });
});

describe("what a request was for", () => {
  it("is read from the answer's type first, then the file's ending, then what was accepted", () => {
    const k = (input: Partial<Parameters<typeof kindOf>[0]>) =>
      kindOf({ method: "GET", path: "/x", ...input });
    expect(k({ contentType: "text/html; charset=utf-8" })).toBe("page");
    expect(k({ contentType: "application/javascript" })).toBe("script");
    expect(k({ contentType: "text/css" })).toBe("style");
    expect(k({ contentType: "image/svg+xml" })).toBe("image");
    expect(k({ contentType: "font/woff2" })).toBe("font");
    expect(k({ contentType: "video/mp4" })).toBe("media");
    expect(k({ contentType: "application/json" })).toBe("data");
    expect(k({ path: "/a/logo.PNG" })).toBe("image");
    expect(k({ path: "/app.mjs" })).toBe("script");
    expect(k({ path: "/login", accept: "text/html,application/xhtml+xml" })).toBe("page");
    expect(k({ path: "/blob" })).toBe("other");
    expect(k({ method: "WS", path: "/live" })).toBe("socket");
  });

  it("shortens a content type for the list", () => {
    expect(shortType("text/html; charset=utf-8")).toBe("html");
    expect(shortType("image/svg+xml")).toBe("svg");
    expect(shortType("application/x-www-form-urlencoded")).toBe("www-form-urlencoded");
    expect(shortType("")).toBeUndefined();
    expect(shortType(null)).toBeUndefined();
  });
});

describe("how much is kept", () => {
  it("keeps more while open and goes back to the usual, the newest staying", () => {
    const log = createTraffic();
    expect(log.snapshot().capacity).toBe(USUAL_CAPACITY);
    log.setCapacity(OPEN_CAPACITY);
    for (let i = 0; i < 1200; i++) log.record(e("h", 200, `/${i}`));
    expect(log.snapshot().entries).toHaveLength(1200);
    log.setCapacity(USUAL_CAPACITY);
    const kept = log.snapshot().entries;
    expect(kept).toHaveLength(USUAL_CAPACITY);
    expect(kept.at(-1)?.path).toBe("/1199");
  });
});

describe("the detailed log as text", () => {
  it("has the facts on top and one line per request, with cookies, redirects and notes", () => {
    const text = formatLog(
      [
        {
          at: Date.UTC(2026, 0, 1, 12, 0, 0, 123),
          service: "Shop",
          host: "auth.x.localhost",
          method: "POST",
          path: "/login-actions/authenticate?session_code=abc&tab_id=7",
          status: 400,
          ms: 61,
          kind: "page",
          type: "html",
          size: 120,
          cookies: "sent sso",
          note: "no restart cookie",
        },
        {
          at: Date.UTC(2026, 0, 1, 12, 0, 1),
          service: "Shop",
          host: "shop.x.localhost",
          method: "GET",
          path: "/cb",
          status: 302,
          ms: 3,
          redirect: "shop.x.localhost/",
        },
        {
          at: Date.UTC(2026, 0, 1, 12, 0, 2),
          service: "Shop",
          host: "shop.x.localhost",
          method: "GET",
          path: "/x",
          status: 0,
          ms: 5000,
          note: "Failed to fetch",
        },
      ],
      { browser: "Chrome 158", proxy: "extension 0.4.1 (dev), no cookies" },
      "Request log: Shop",
    );
    const lines = text.split("\n");
    expect(lines.slice(0, 4)).toEqual([
      "Request log: Shop",
      "browser: Chrome 158",
      "proxy: extension 0.4.1 (dev), no cookies",
      "3 requests",
    ]);
    expect(text).toContain("12:00:00.123  POST  400");
    expect(text).toContain(
      "auth.x.localhost  /login-actions/authenticate?session_code=abc&tab_id=7  [html 120 B]  cookies: sent sso  (no restart cookie)",
    );
    expect(text).toContain("-> shop.x.localhost/");
    expect(text).toContain("no answer");
  });
});
