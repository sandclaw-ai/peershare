/**
 * The PeerShare proxy: the Bridge of `@statewalker/httpeers-share/bridge` on
 * a loopback port, for pages that must reach local services without CORS.
 */

import { parseArgs } from "node:util";
import { createBridge, type Listening } from "@statewalker/httpeers-share/bridge";
import { GuestJars } from "./cookie-jar.ts";
import { listenWithSockets } from "./listen.ts";
import { ownPageFetch } from "./own-page.ts";

export const HUB = "https://peershare.sandclaw.ai";

/** The proxy's own version; each release has an entry in `CHANGELOG.txt`, next to this file. */
export const PROXY_VERSION = "0.4.1";

declare const __PEERSHARE_PROXY_COMMIT__: string | undefined;
/** The git commit it was built from (scripts/build-proxy.mjs); "dev" when run from source. */
export const PROXY_COMMIT =
  typeof __PEERSHARE_PROXY_COMMIT__ !== "undefined" ? __PEERSHARE_PROXY_COMMIT__ : "dev";

/** On every answer: which proxy this is, for the page's diagnostics. */
export const PROXY_VERSION_HEADER = "x-peershare-proxy";

/** The hub and pages served from this machine; `--origin` replaces the list. */
export const DEFAULT_ORIGINS = [HUB, "http://localhost:*", "http://127.0.0.1:*"];

export interface ProxyOptions {
  port: number;
  /** `""`: no key is asked for. */
  key: string;
  origins: string[];
  cookieJars: boolean;
  /** Pass the browser's `Origin`, `Referer` and `Sec-Fetch-Site` on as they are. */
  keepOrigin: boolean;
  /** With `keepOrigin` off: rewrite only for these origins (empty: every target). */
  rewriteOnly: string[];
}

export function parseProxyArgs(argv: string[]): ProxyOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      port: { type: "string", default: "9090" },
      key: { type: "string", default: "" },
      origin: { type: "string", multiple: true },
      "no-cookie-jars": { type: "boolean", default: false },
      "keep-origin": { type: "boolean", default: false },
      "rewrite-only": { type: "string", multiple: true },
    },
  });
  const origins = (values.origin ?? [])
    .flatMap((o) => o.split(","))
    .map((o) => o.trim())
    .filter(Boolean);
  return {
    port: Number(values.port),
    key: values.key,
    origins: origins.length > 0 ? origins : DEFAULT_ORIGINS,
    cookieJars: !values["no-cookie-jars"],
    keepOrigin: values["keep-origin"],
    rewriteOnly: (values["rewrite-only"] ?? [])
      .flatMap((o) => o.split(","))
      .map((o) => o.trim())
      .filter(Boolean),
  };
}

/** Starts the proxy; `hubLink` opens the hub already set up to use it. */
export async function startProxy(o: ProxyOptions): Promise<Listening & { hubLink: string }> {
  // One set of jars for the HTTP side and the sockets' handshakes.
  const jars = o.cookieJars ? new GuestJars() : undefined;
  const listening = await listenWithSockets(
    withVersion(
      withDecodedBodies(
        withJars(
          o.cookieJars,
          createBridge({
            token: o.key,
            allowedOrigins: o.origins,
            ...(o.keepOrigin ? {} : { fetchImpl: ownPageFetch({ only: o.rewriteOnly }) }),
          }),
          jars,
        ),
      ),
    ),
    { port: o.port, jars, keepOrigin: o.keepOrigin, rewriteOnly: o.rewriteOnly },
  );
  const hubLink = `${HUB}/#${new URLSearchParams({ localUrl: listening.origin, t: o.key })}`;
  return { ...listening, hubLink };
}

type Bridge = ReturnType<typeof createBridge>;

/**
 * The Bridge reaches the Service with `fetch`, which DECODES a compressed body
 * but leaves the Service's `content-encoding` on the response, and relays both.
 * The browser then un-gzips plain text and the read fails ("Failed to fetch"),
 * for every Service that compresses. What leaves here is what was received:
 * decoded, so neither the encoding nor the encoded length applies.
 * (A fix for `@statewalker/httpeers-share`'s `createBridge`; drop it once that has it.)
 */
export function withDecodedBodies(bridge: Bridge): Bridge {
  const handler = async (request: Request): Promise<Response> => {
    const response = await bridge(request);
    if (!response.headers.has("content-encoding")) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  return Object.assign(handler, { sockets: bridge.sockets }) as Bridge;
}

/**
 * Every answer names the proxy, `x-peershare-proxy: 0.1.2 (abc1234)`, readable
 * by the page (added to what CORS exposes), so the hub's diagnostics say which
 * proxy it reached.
 */
/**
 * One browser-like cookie jar per Guest (`./cookie-jar.ts`), in place of the Bridge's own, which
 * keeps name and value only. The Bridge runs with `cookieJars: false`; this reads the Guest and
 * the target from the headers the Sharer's page sets, adds the `Cookie` header on the way in,
 * and keeps `Set-Cookie` on the way out, as the Bridge's jar does (the page cannot read it).
 */
const GUEST_HEADER = "x-peershare-guest";
const TARGET_HEADER = "x-peershare-target";
const COOKIES_KEPT_HEADER = "x-peershare-cookies";
/** What the jar did, by cookie NAME only: for the Sharer's list of requests; it never goes on to the Guest. */
const COOKIES_NOTE_HEADER = "x-peershare-cookie-note";

/** The Bridge with a cookie jar per Guest, or as it is when `on` is false. */
export function withJars(on: boolean, bridge: Bridge, jars?: GuestJars): Bridge {
  return on ? withCookieJars(bridge, jars) : bridge;
}

export function withCookieJars(bridge: Bridge, jars: GuestJars = new GuestJars()): Bridge {
  const handler = async (request: Request): Promise<Response> => {
    const guest = request.headers.get(GUEST_HEADER);
    const target = request.headers.get(TARGET_HEADER);
    let url: URL | undefined;
    try {
      const from = new URL(request.url);
      if (guest != null && target != null)
        url = new URL(
          `.${from.pathname}${from.search}`,
          target.endsWith("/") ? target : `${target}/`,
        );
    } catch {
      // Not a request the Bridge can serve: it says so itself.
    }
    if (guest == null || url == null) return bridge(request);
    if (!GuestJars.valid(guest)) return bridge(request);
    const jar = jars.jarFor(guest);

    const cookie = jar.header(url);
    let outgoing = request;
    if (cookie != null) {
      const headers = new Headers(request.headers);
      headers.set("cookie", cookie);
      const body = request.method === "GET" || request.method === "HEAD" ? null : request.body;
      outgoing = new Request(request.url, {
        method: request.method,
        headers,
        body,
        ...(body != null ? { duplex: "half" as const } : {}),
        signal: request.signal,
      });
    }
    const response = await bridge(outgoing);
    const cookies = response.headers.getSetCookie();
    // What the jar did, by NAME only, for the Sharer's list of requests: a login that fails for a
    // cookie that was not kept, or not sent, is then told in one line.
    const names = (list: string[]) => list.map((n) => n.replace(/[^\w.\-%]/g, "")).join(",");
    const sent = cookie == null ? [] : cookie.split(";").map((c) => c.split("=")[0]?.trim() ?? "");
    const noted = cookies.map((c) => jar.store(url, c));
    const summary = [
      sent.length > 0 ? `sent ${names(sent)}` : "",
      ...noted.map((n) => `${n.result} ${names([n.name])}`),
    ]
      .filter((s) => s !== "")
      .join("; ");
    if (summary === "" && cookies.length === 0) return response;
    const headers = new Headers(response.headers);
    headers.delete("set-cookie");
    if (cookies.length > 0) headers.set(COOKIES_KEPT_HEADER, "kept");
    if (summary !== "") headers.set(COOKIES_NOTE_HEADER, summary);
    const exposed = headers.get("access-control-expose-headers");
    const more = [
      cookies.length > 0 ? COOKIES_KEPT_HEADER : "",
      summary !== "" ? COOKIES_NOTE_HEADER : "",
    ]
      .filter((h) => h !== "")
      .join(", ");
    if (exposed != null) headers.set("access-control-expose-headers", `${exposed}, ${more}`);
    const nullBody = [101, 204, 205, 304].includes(response.status);
    return new Response(nullBody ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  return Object.assign(handler, { sockets: bridge.sockets }) as Bridge;
}

export function withVersion(bridge: Bridge): Bridge {
  const handler = async (request: Request): Promise<Response> => {
    const response = await bridge(request);
    const headers = new Headers(response.headers);
    headers.set(PROXY_VERSION_HEADER, `${PROXY_VERSION} (${PROXY_COMMIT})`);
    const exposed = headers.get("access-control-expose-headers");
    if (exposed != null)
      headers.set("access-control-expose-headers", `${exposed}, ${PROXY_VERSION_HEADER}`);
    else if (headers.has("access-control-allow-origin"))
      headers.set("access-control-expose-headers", PROXY_VERSION_HEADER);
    const nullBody = [101, 204, 205, 304].includes(response.status);
    return new Response(nullBody ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  return Object.assign(handler, { sockets: bridge.sockets }) as Bridge;
}
