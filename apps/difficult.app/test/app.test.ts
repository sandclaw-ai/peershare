import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { type DifficultApp, startDifficultApp } from "../src/app.ts";
import { FEATURE_NAMES, FEATURES } from "../src/features.ts";

let app: DifficultApp;
beforeAll(async () => {
  app = await startDifficultApp();
});
afterAll(() => app.close());

// Node's fetch is what the Bridge is: not a browser.
const get = (path: string, init?: RequestInit) =>
  fetch(`${app.shopOrigin.replace("shop.difficult.localhost", "127.0.0.1")}${path}`, init);

describe("Difficult App", () => {
  it("names every feature, and says what each needs", () => {
    for (const name of FEATURE_NAMES) {
      expect(FEATURES[name].title).not.toBe("");
      expect(FEATURES[name].why).not.toBe("");
    }
  });

  it("serves its page, with the checks' configuration, and nothing strict by default", async () => {
    const response = await get("/");
    expect(response.headers.get("x-frame-options")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBeNull();
    const html = await response.text();
    expect(html).toContain('id="results"');
    expect(html).toContain('"features":[]');
  });

  it("changes while it runs: strict headers, a login, the checks on the page", async () => {
    app.setFeatures(["frame-deny", "csp-self"]);
    const strict = await get("/");
    expect(strict.headers.get("x-frame-options")).toBe("DENY");
    expect(strict.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(strict.headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(await strict.text()).toContain('"features":["frame-deny","csp-self"]');

    app.setFeatures(["login"]);
    const login = await get("/anything", { redirect: "manual" });
    expect(login.status).toBe(302);
    expect(login.headers.get("location")).toContain(`${app.authOrigin}/login?return=`);
    app.setFeatures([]);
  });

  it("walks the login: the login host sets a Domain cookie and its own `session`", async () => {
    app.setFeatures(["login"]);
    const back = `${app.shopOrigin}/cb`;
    const authAt = app.authOrigin.replace("auth.difficult.localhost", "127.0.0.1");
    const login = await fetch(`${authAt}/login?return=${encodeURIComponent(back)}`, {
      redirect: "manual",
    });
    expect(login.headers.getSetCookie()).toEqual([
      "sso=1; Domain=difficult.localhost; Path=/",
      "session=auth; Path=/",
    ]);
    expect(login.headers.get("location")).toBe(back);
    const denied = await get("/cb", { redirect: "manual" });
    expect(denied.status).toBe(403);
    const ok = await get("/cb", { redirect: "manual", headers: { cookie: "sso=1" } });
    expect(ok.headers.get("set-cookie")).toBe("session=shop; Path=/");
    app.setFeatures([]);
  });

  it("answers ranges, compression, uploads and streams", async () => {
    const range = await get("/api/range", { headers: { range: "bytes=10-19" } });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe("0123456789");
    expect(((await (await get("/api/gzip")).json()) as { items: unknown[] }).items).toHaveLength(
      2000,
    );
    const upload = await get("/api/upload", { method: "POST", body: new Uint8Array(70_000) });
    expect(await upload.json()).toEqual({ size: 70_000 });
    expect(await (await get("/api/sse")).text()).toBe(
      "data: tick 1\n\ndata: tick 2\n\ndata: tick 3\n\n",
    );
  });

  it("refuses a request that does not look like its own page's, only for the features that are on", async () => {
    const post = (headers: Record<string, string>) =>
      get("/api/protected", { method: "POST", body: "x", headers });
    const foreign = {
      origin: "https://peershare.example",
      referer: "https://peershare.example/",
      "sec-fetch-site": "cross-site",
    };
    expect((await post(foreign)).status).toBe(200);
    for (const feature of ["origin-check", "referer-check", "sec-fetch-check"] as const) {
      app.setFeatures([feature]);
      expect((await post(foreign)).status, feature).toBe(403);
      const own = {
        origin: app.shopOrigin,
        referer: `${app.shopOrigin}/`,
        "sec-fetch-site": "same-origin",
      };
      expect((await post(own)).status, feature).toBe(200);
      // A request with none of the headers is not a cross-site one.
      expect((await post({})).status, feature).toBe(200);
    }
    app.setFeatures([]);
  });
});

describe("the backend host", () => {
  it("answers on its own port, as a host the shop has not been told about", async () => {
    const at = app.apiOrigin.replace("api.difficult.localhost", "127.0.0.1");
    expect(await (await fetch(`${at}/api/data`)).json()).toEqual({ backend: "api" });
    expect(app.apiOrigin).toMatch(/^http:\/\/api\.difficult\.localhost:\d+$/);
  });
});

describe("the Keycloak-like login", () => {
  const at = () => app.authOrigin.replace("auth.difficult.localhost", "127.0.0.1");
  const home = "/realms/r/backstart-brand/home";

  it("sends the cookie and no Referer policy, and says no for a labelled reason each time", async () => {
    const page = await fetch(`${at()}/realms/r/protocol/openid-connect/auth`);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("set-cookie")).toContain("AUTH_SESSION_ID=s1");

    const ask = async (headers: Record<string, string>) => {
      const r = await fetch(`${at()}${home}`, { headers });
      return { status: r.status, body: await r.text() };
    };
    const cookie = { cookie: "AUTH_SESSION_ID=s1" };
    expect((await ask({})).body).toContain("reason=cookie-missing");
    expect((await ask({ ...cookie })).status).toBe(200);
    expect((await ask({ ...cookie, origin: "http://localhost:1" })).body).toContain(
      "reason=origin-foreign",
    );
    expect((await ask({ ...cookie, referer: "http://localhost:1/" })).body).toContain(
      "reason=referer-foreign",
    );
    expect((await ask({ ...cookie, "sec-fetch-site": "cross-site" })).body).toContain(
      "reason=sec-fetch-cross-site",
    );
    // Its own origin, as a page of its own would send: let through.
    expect(
      (
        await ask({
          ...cookie,
          origin: app.authOrigin,
          referer: `${app.authOrigin}/`,
          "sec-fetch-site": "same-origin",
        })
      ).status,
    ).toBe(200);
  });
});

describe("the socket lab", () => {
  const at = () =>
    app.authOrigin.replace("auth.difficult.localhost", "127.0.0.1").replace("http", "ws");

  /** A client that keeps what it gets, and reports how the handshake ended. */
  function open(path: string, protocols?: string[], headers?: Record<string, string>) {
    const ws = new WebSocket(`${at()}${path}`, protocols, { headers });
    const got: (string | Buffer)[] = [];
    ws.on("message", (data, isBinary) => got.push(isBinary ? (data as Buffer) : data.toString()));
    const result = new Promise<{ ok: true } | { ok: false; status?: number }>((resolve) => {
      ws.on("open", () => resolve({ ok: true }));
      ws.on("unexpected-response", (_req, res) => resolve({ ok: false, status: res.statusCode }));
      ws.on("error", () => resolve({ ok: false }));
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    return { ws, got, result, closed };
  }
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  };

  it("echoes text and binary, and picks the subprotocol it likes", async () => {
    const s = open("/ws-lab?mode=echo", ["v2.chat", "v1.chat"]);
    expect(await s.result).toEqual({ ok: true });
    expect(s.ws.protocol).toBe("v1.chat");
    s.ws.send("hello");
    s.ws.send(Buffer.from([1, 2, 3]));
    await until(() => s.got.length === 2);
    expect(s.got[0]).toBe("hello");
    expect(Buffer.from(s.got[1] as Buffer)).toEqual(Buffer.from([1, 2, 3]));
    s.ws.close();
  });

  it("speaks first when asked, and closes with its own code", async () => {
    const greet = open("/ws-lab?mode=greet");
    await greet.result;
    await until(() => greet.got.length === 1);
    expect(greet.got[0]).toBe("hello-from-server");
    greet.ws.close();

    const close = open("/ws-lab?mode=close");
    await close.result;
    close.ws.send("x");
    expect(await close.closed).toEqual({ code: 4001, reason: "bye" });
  });

  it("refuses a handshake that lacks the cookie, or the Origin, with a status", async () => {
    expect(await open("/ws-lab?mode=secure-cookie").result).toEqual({ ok: false, status: 401 });
    expect(await open("/ws-lab?mode=secure-origin").result).toEqual({ ok: false, status: 403 });
    const cookie = open("/ws-lab?mode=secure-cookie", undefined, { cookie: "wsauth=1" });
    expect(await cookie.result).toEqual({ ok: true });
    cookie.ws.close();
    const origin = open("/ws-lab?mode=secure-origin", undefined, { origin: app.authOrigin });
    expect(await origin.result).toEqual({ ok: true });
    origin.ws.close();
  });

  it("answers the old ping on /live and /ws, and refuses anything else", async () => {
    const live = open("/live");
    await live.result;
    live.ws.send("ping");
    await until(() => live.got.length === 1);
    expect(live.got[0]).toBe("pong");
    live.ws.close();
    expect(await open("/nope").result).toEqual({ ok: false, status: 404 });
  });
});
