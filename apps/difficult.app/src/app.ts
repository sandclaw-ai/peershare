/**
 * The Difficult App: two HTTP hosts and everything that makes a website hard to host anywhere
 * but where it was built. Which of those things are on can change while it runs.
 *
 *   shop  http://shop.difficult.localhost:<port>   the app
 *   auth  http://auth.difficult.localhost:<port>   its login host, another address of the app
 *
 * Both are on 127.0.0.1; `*.localhost` names resolve to the loopback in browsers and in the
 * Bridge. The page (`public/client.js`) checks each feature that is on and writes the outcome
 * into `#results`, so a test, or a person, can read what works.
 *
 * THE TEST HIDES THE TWO NAMES FROM THE GUEST'S BROWSER (`--host-resolver-rules`), as they are
 * hidden on a real Guest's computer: a call that is not carried by PeerShare simply fails.
 */

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { FEATURE_NAMES, FEATURES, type FeatureName, isFeature } from "./features.ts";

export const SHOP_HOSTNAME = "shop.difficult.localhost";
export const AUTH_HOSTNAME = "auth.difficult.localhost";
/** A backend the Sharer may not have shared: what a Guest asks for. */
export const API_HOSTNAME = "api.difficult.localhost";
/** Where the Keycloak-like login lives on the login host: `/realms/<realm>`. */
const KC_BASE = "/realms/r";
/** The cookie domain both hosts share. */
const COOKIE_DOMAIN = "difficult.localhost";

const publicDir = new URL("../public/", import.meta.url);

export interface DifficultAppOptions {
  /** The features that are on at the start. Default: none. */
  features?: Iterable<FeatureName>;
  /** 0 picks a free port. */
  shopPort?: number;
  authPort?: number;
  apiPort?: number;
}

export interface DifficultApp {
  /** `http://shop.difficult.localhost:<port>` */
  shopOrigin: string;
  /** `http://auth.difficult.localhost:<port>` */
  authOrigin: string;
  /** `http://api.difficult.localhost:<port>` */
  apiOrigin: string;
  features(): FeatureName[];
  setFeatures(features: Iterable<FeatureName>): void;
  /** The path of every request the shop got, for tests that ask what reached it. */
  seen: string[];
  close(): Promise<void>;
}

function cookiesOf(req: IncomingMessage): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const pair of (req.headers.cookie ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0) jar[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return jar;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((done) =>
    server.listen(port, "127.0.0.1", () => done((server.address() as AddressInfo).port)),
  );
}

export async function startDifficultApp(options: DifficultAppOptions = {}): Promise<DifficultApp> {
  const on = new Set<FeatureName>(options.features ?? []);
  const has = (name: FeatureName) => on.has(name);
  const seen: string[] = [];
  let shopPort = 0;
  let authPort = 0;
  let apiPort = 0;
  const shopOrigin = () => `http://${SHOP_HOSTNAME}:${shopPort}`;
  const authOrigin = () => `http://${AUTH_HOSTNAME}:${authPort}`;
  const apiOrigin = () => `http://${API_HOSTNAME}:${apiPort}`;

  /** The headers the app puts on every page and answer, the strict ones among them. */
  const headers = (extra: Record<string, string> = {}): Record<string, string> => {
    const policy: string[] = [];
    const out: Record<string, string> = { ...extra };
    if (has("frame-deny")) {
      out["x-frame-options"] = "DENY";
      policy.push("frame-ancestors 'none'");
    }
    // Keycloak and many login pages: nothing is sent as Referer, not even to the same origin.
    if (has("no-referrer")) out["referrer-policy"] = "no-referrer";
    if (has("csp-self")) {
      policy.push(
        "default-src 'self'",
        "connect-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
      );
    }
    if (policy.length > 0) out["content-security-policy"] = policy.join("; ");
    return out;
  };

  const send = (
    res: ServerResponse,
    status: number,
    body: string | Buffer,
    type: string,
    extra: Record<string, string> = {},
  ) => res.writeHead(status, headers({ "content-type": type, ...extra })).end(body);

  const json = (res: ServerResponse, value: unknown, extra: Record<string, string> = {}) =>
    send(res, 200, JSON.stringify(value), "application/json", extra);

  function page(res: ServerResponse, body: string, head = "") {
    const config = JSON.stringify({
      features: [...on],
      shopOrigin: shopOrigin(),
      authOrigin: authOrigin(),
      shopHost: `${SHOP_HOSTNAME}:${shopPort}`,
      authHost: `${AUTH_HOSTNAME}:${authPort}`,
      apiOrigin: apiOrigin(),
      apiHost: `${API_HOSTNAME}:${apiPort}`,
    }).replaceAll("<", "\\u003c");
    send(
      res,
      200,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Difficult App</title>${head}</head>
<body><h1>Difficult App</h1>${body}<ul id="results"></ul>
<script type="application/json" id="cfg">${config}</script>
<script type="module" src="/client.js"></script></body></html>`,
      "text/html; charset=utf-8",
    );
  }

  const shop = createServer((req, res): unknown => {
    const url = new URL(req.url ?? "/", shopOrigin());
    const path = url.pathname;
    const cookie = cookiesOf(req);
    seen.push(path);

    if (path === "/client.js")
      return send(res, 200, readFileSync(new URL("client.js", publicDir)), "text/javascript");
    if (path === "/sw.js")
      return send(
        res,
        200,
        "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('fetch', () => {});\n",
        "text/javascript",
      );
    if (path === "/__difficult") return admin(req, res);

    if (path === "/kc/done")
      return void res
        .writeHead(302, headers({ "set-cookie": "kc=1; Path=/", location: "/" }))
        .end();
    if (path === "/cb") {
      if (cookie.sso !== "1") return send(res, 403, "no sso cookie", "text/plain");
      return void res
        .writeHead(302, headers({ "set-cookie": "session=shop; Path=/", location: "/" }))
        .end();
    }
    if (path === "/api/ping") return json(res, { ok: true });
    if (path === "/api/me")
      return json(res, {
        user: cookie.session === "shop" ? "alice" : null,
        sso: cookie.sso === "1",
        cookies: Object.keys(cookie),
      });
    if (path === "/api/gzip") {
      const items = Array.from({ length: 2000 }, (_, i) => ({ i, text: `item number ${i}` }));
      return send(res, 200, gzipSync(JSON.stringify({ items })), "application/json", {
        "content-encoding": "gzip",
      });
    }
    if (path === "/api/range") {
      const data = Buffer.from("abcdefghij0123456789klmnopqrst");
      const range = /^bytes=(\d+)-(\d+)?$/.exec(req.headers.range ?? "");
      if (range == null) return send(res, 200, data, "text/plain", { "accept-ranges": "bytes" });
      const from = Number(range[1]);
      const to = Math.min(Number(range[2] ?? data.length - 1), data.length - 1);
      return send(res, 206, data.subarray(from, to + 1), "text/plain", {
        "accept-ranges": "bytes",
        "content-range": `bytes ${from}-${to}/${data.length}`,
      });
    }
    if (path === "/api/upload" && req.method === "POST") {
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
      });
      return void req.on("end", () => json(res, { size }));
    }
    if (path === "/api/headers") return json(res, { ...req.headers });
    if (path === "/api/protected" && req.method === "POST") {
      // What an app does that checks where a request came from: all of it, as it is on.
      req.resume();
      const origin = req.headers.origin;
      const referer = req.headers.referer;
      const site = req.headers["sec-fetch-site"];
      const own = shopOrigin();
      if (has("origin-check") && origin != null && origin !== own)
        return send(res, 403, `Origin ${origin} is not ${own}`, "text/plain");
      if (has("referer-check") && referer != null && !referer.startsWith(`${own}/`))
        return send(res, 403, `Referer ${referer} is not ${own}`, "text/plain");
      if (has("sec-fetch-check") && site != null && site !== "same-origin" && site !== "none")
        return send(res, 403, `Sec-Fetch-Site is ${site}`, "text/plain");
      return send(res, 200, "ok", "text/plain");
    }
    if (path === "/api/csrf" && req.method === "POST") {
      // The check many apps make: the request must come from the app's own page.
      const origin = req.headers.origin;
      req.resume();
      if (has("origin-check") && origin != null && origin !== shopOrigin())
        return send(res, 403, `Origin ${origin} is not ${shopOrigin()}`, "text/plain");
      return send(res, 200, "ok", "text/plain");
    }
    if (path === "/api/sse") {
      res.writeHead(
        200,
        headers({ "content-type": "text/event-stream", "cache-control": "no-store" }),
      );
      let n = 0;
      const timer = setInterval(() => {
        res.write(`data: tick ${++n}\n\n`);
        if (n === 3) {
          clearInterval(timer);
          // Left open a moment: the client has what it wants, the stream is not the end of it.
          setTimeout(() => res.end(), 200);
        }
      }, 80);
      return void res.on("close", () => clearInterval(timer));
    }
    if (path === "/assets/pixel.png")
      return send(
        res,
        200,
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          "base64",
        ),
        "image/png",
      );
    if (path === "/assets/style.css") return send(res, 200, ":root{--ok:1}", "text/css");
    if (path === "/assets/import.css")
      return send(res, 200, `@import url("${shopOrigin()}/assets/style.css");`, "text/css");
    if (path === "/assets/dynamic.css") return send(res, 200, ":root{--dynamic:1}", "text/css");
    if (path === "/oidc/cb") return page(res, "", "");
    if (path === "/landing")
      return send(
        res,
        200,
        "<!doctype html><title>landing</title><h1 id=landing>landing page</h1>",
        "text/html",
      );

    // The login page of a Keycloak-like server, on the login host.
    if (has("keycloak-like") && cookie.kc !== "1")
      return void res
        .writeHead(
          302,
          headers({ location: `${authOrigin()}${KC_BASE}/protocol/openid-connect/auth` }),
        )
        .end();
    // Every other path is a page: a single-page app routes it itself.
    if (has("login") && cookie.session !== "shop") {
      const back = encodeURIComponent(`${shopOrigin()}/cb`);
      return void res
        .writeHead(302, headers({ location: `${authOrigin()}/login?return=${back}` }))
        .end();
    }
    page(
      res,
      has("abs-nav")
        ? `<p><a id="abs-link" href="${shopOrigin()}/landing">the app's own absolute address</a></p>`
        : has("abs-assets")
          ? `<img id="abs-img" src="${shopOrigin()}/assets/pixel.png" alt="">`
          : has("no-referrer")
            ? `<p><a id="rel-link" href="/landing">a link inside the page</a></p>
<form id="rel-form" method="post" action="/landing"><button id="rel-submit">a form inside the page</button></form>`
            : "",
      has("abs-assets") ? `<link rel="stylesheet" href="${shopOrigin()}/assets/import.css">` : "",
    );
    return undefined;
  });

  /**
   * The checks a login server makes of a request, in the order it makes them. Each fails with its
   * own label, so a 403 says WHICH part of the route failed: a cookie that did not come back, an
   * Origin or a Referer that is another site's, a request that is not same-origin.
   */
  function gate(req: IncomingMessage): string | undefined {
    if (cookiesOf(req).AUTH_SESSION_ID !== "s1") return "cookie-missing";
    const origin = req.headers.origin;
    if (origin != null && origin !== authOrigin()) return "origin-foreign";
    const referer = req.headers.referer;
    if (referer != null && !referer.startsWith(`${authOrigin()}/`)) return "referer-foreign";
    const site = req.headers["sec-fetch-site"];
    if (site != null && site !== "same-origin" && site !== "none") return "sec-fetch-cross-site";
    return undefined;
  }

  const refused = (res: ServerResponse, req: IncomingMessage, reason: string) =>
    send(
      res,
      403,
      `403 reason=${reason} (cookie=${Object.keys(cookiesOf(req)).join(",") || "none"}; origin=${req.headers.origin ?? "none"}; referer=${req.headers.referer ?? "none"}; sec-fetch-site=${req.headers["sec-fetch-site"] ?? "none"})`,
      "text/plain",
    );

  function keycloakLike(req: IncomingMessage, res: ServerResponse, url: URL): unknown {
    if (url.pathname === `${KC_BASE}/protocol/openid-connect/auth`)
      return send(
        res,
        200,
        `<!doctype html><html><head><title>Sign in</title></head><body>
<h1 id="kc-login">Sign in</h1>
<a id="kc-home" href="${KC_BASE}/backstart-brand/home">home</a>
<form id="kc-form" method="post" action="${KC_BASE}/login-actions/authenticate"><button id="kc-submit">Sign in</button></form>
</body></html>`,
        "text/html; charset=utf-8",
        // What Keycloak sends: the cookie the later requests must bring back, and no Referer.
        {
          "set-cookie": `AUTH_SESSION_ID=s1; Path=${KC_BASE}/; HttpOnly`,
          "referrer-policy": "no-referrer",
        },
      );
    const reason = gate(req);
    if (reason != null) return refused(res, req, reason);
    if (url.pathname === `${KC_BASE}/backstart-brand/home`)
      return send(res, 200, '<h1 id="kc-home-ok">brand home</h1>', "text/html");
    if (url.pathname === `${KC_BASE}/login-actions/authenticate` && req.method === "POST") {
      req.resume();
      return void res.writeHead(302, { location: `${shopOrigin()}/kc/done` }).end();
    }
    return send(res, 404, "not found", "text/plain");
  }

  const auth = createServer((req, res): unknown => {
    const url = new URL(req.url ?? "/", authOrigin());
    if (url.pathname === "/login") {
      const back = url.searchParams.get("return") ?? "";
      return void res
        .writeHead(302, {
          // `sso` is for both hosts; `session` is the login host's own, named like the shop's.
          "set-cookie": [`sso=1; Domain=${COOKIE_DOMAIN}; Path=/`, "session=auth; Path=/"],
          location: back.startsWith(shopOrigin()) ? back : "/",
        })
        .end();
    }
    if (url.pathname.startsWith(KC_BASE)) return keycloakLike(req, res, url);
    if (url.pathname === "/oidc/auth") {
      // The redirect_uri must be the one this client is registered with, as a login server checks.
      const redirect = url.searchParams.get("redirect_uri") ?? "";
      if (redirect !== `${shopOrigin()}/oidc/cb`)
        return send(res, 400, "Invalid parameter: redirect_uri", "text/plain");
      return void res.writeHead(302, { location: `${redirect}?code=ok` }).end();
    }
    if (url.pathname === "/api/whoami")
      return send(res, 200, `auth sees cookie=${req.headers.cookie ?? ""}`, "text/plain");
    if (url.pathname === "/account") {
      const ok = cookiesOf(req).session === "auth";
      return send(
        res,
        ok ? 200 : 401,
        ok ? "<h1 id=account>account page of auth</h1>" : "<h1>not logged in</h1>",
        "text/html",
      );
    }
    send(res, 404, "not found", "text/plain");
    return undefined;
  });

  // The backend: answers a page that asks for it, and says so in a header and a socket.
  const api = createServer((req, res): unknown => {
    const url = new URL(req.url ?? "/", apiOrigin());
    if (url.pathname === "/api/data")
      return send(res, 200, JSON.stringify({ backend: "api" }), "application/json");
    send(res, 404, "not found", "text/plain");
    return undefined;
  });

  function admin(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", shopOrigin());
    const toggle = url.searchParams.get("toggle");
    if (toggle != null && isFeature(toggle)) {
      if (on.has(toggle)) on.delete(toggle);
      else on.add(toggle);
      return void res.writeHead(302, { location: "/__difficult" }).end();
    }
    const rows = FEATURE_NAMES.map(
      (name) =>
        `<li><a href="/__difficult?toggle=${name}">${on.has(name) ? "ON " : "off"}</a> <b>${name}</b>: ${FEATURES[name].title}</li>`,
    ).join("");
    send(
      res,
      200,
      `<!doctype html><title>Difficult App</title><h1>Difficult App</h1><ul>${rows}</ul><p><a href="/">open the app</a></p>`,
      "text/html",
    );
  }

  /** A socket that answers `ping` with `pong`. */
  const sockets = (server: Server, path: string) =>
    new WebSocketServer({ server, path }).on("connection", (socket) =>
      socket.on("message", (m) => socket.send(m.toString() === "ping" ? "pong" : "?")),
    );
  const shopSockets = sockets(shop, "/ws");
  const authSockets = sockets(auth, "/live");
  const apiSockets = sockets(api, "/live");

  [shopPort, authPort, apiPort] = await Promise.all([
    listen(shop, options.shopPort ?? 0),
    listen(auth, options.authPort ?? 0),
    listen(api, options.apiPort ?? 0),
  ]);

  return {
    get shopOrigin() {
      return shopOrigin();
    },
    get authOrigin() {
      return authOrigin();
    },
    get apiOrigin() {
      return apiOrigin();
    },
    features: () => [...on],
    setFeatures(features) {
      on.clear();
      for (const f of features) on.add(f);
    },
    seen,
    close: () =>
      new Promise((done) => {
        for (const wss of [shopSockets, authSockets, apiSockets])
          for (const c of wss.clients) c.terminate();
        shop.closeAllConnections();
        auth.closeAllConnections();
        api.closeAllConnections();
        shop.close(() => auth.close(() => api.close(() => done())));
      }),
  };
}
