/**
 * The proxy's WebSockets: the library's own (`listenLoopback`) opens the app's socket with a bare
 * `WebSocket(url, protocols)`, so an app that wants a cookie or an `Origin` on the handshake was
 * refused, however well its page's HTTP worked. This is the same relay with the handshake of a
 * browser's own page:
 *
 *   - the Guest's cookies, from the SAME per-Guest jar the HTTP side keeps (`GuestJars`), which
 *     the Sharer's page names (`&guest=<peer id>`; none named, none sent), and the app's
 *     `Set-Cookie` on the upgrade goes into it;
 *   - the app's own `Origin`, under the rules HTTP has (`--keep-origin`, `--rewrite-only`).
 *
 * WHAT THE LIBRARY STILL DECIDES: whether a socket is let through at all (`gate`: the page's origin,
 * the key, the target's address), exactly as for HTTP. This replaces only what happens after.
 *
 * WHAT IT COSTS: the same as the rewrite of HTTP headers (the help's "Why it is safe", section 9),
 * for the handshake of a socket: a caller the proxy lets in passes an app's Origin check, which is
 * the cross-site socket hijacking defence of an app that has one.
 */

import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { SocketGate, SocketPlan } from "@statewalker/httpeers-share/bridge";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { GuestJars } from "./cookie-jar.ts";
import { rewritesOriginFor } from "./own-page.ts";

export interface SocketOptions {
  /** The library's checks: the page's origin, the key, the target (`bridge.sockets`). */
  gate: SocketGate;
  /** The jars of the Guests; none when they are switched off. */
  jars?: GuestJars | undefined;
  /** Send no Origin of the app's own (`--keep-origin`). */
  keepOrigin?: boolean;
  /** Send the app's Origin only to these apps (`--rewrite-only`). */
  rewriteOnly?: readonly string[];
  /** How long the app has to accept the handshake. Default 10 s. */
  handshakeTimeoutMs?: number;
}

/** The app refused the handshake, with this status. */
class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`the app refused the socket: ${status}`);
    this.status = status;
  }
}

/** A close code that may be sent: 1005, 1006 and 1015 are reports, never sent. */
function sendable(code: number): number {
  const ok =
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999);
  return ok ? code : 1000;
}

interface Connected {
  ws: WebSocket;
  /** Hands over what the app sent so far, then everything after. */
  listen(next: (data: RawData, isBinary: boolean) => void): void;
  /** How the app's socket ended, if it already has. */
  ended(): { code: number; reason: string } | undefined;
}

function connectApp(
  plan: SocketPlan,
  guest: string | undefined,
  o: SocketOptions,
): Promise<Connected> {
  const http = new URL(plan.target);
  http.protocol = http.protocol === "wss:" ? "https:" : "http:";
  const jar = guest != null ? o.jars?.jarFor(guest) : undefined;
  const headers: Record<string, string> = {};
  const cookie = jar?.header(http);
  if (cookie != null) headers.cookie = cookie;
  if (o.keepOrigin !== true && rewritesOriginFor(http.origin, o.rewriteOnly))
    headers.origin = http.origin;

  const ws = new WebSocket(plan.target, plan.protocols, {
    headers,
    handshakeTimeout: o.handshakeTimeoutMs ?? 10_000,
    followRedirects: false,
  });
  const keep = (res: IncomingMessage) => {
    const set = res.headers["set-cookie"];
    if (jar != null && set != null) for (const c of set) jar.store(http, c);
  };
  // What the app sends before the page's side is listening is held, not lost.
  const held: { data: RawData; isBinary: boolean }[] = [];
  let sink: ((data: RawData, isBinary: boolean) => void) | undefined;
  let end: { code: number; reason: string } | undefined;
  ws.on("message", (data, isBinary) => {
    if (sink != null) sink(data, isBinary);
    else held.push({ data, isBinary });
  });
  ws.on("close", (code, reason) => {
    end = { code, reason: reason.toString() };
  });
  // Later errors are `close`'s to report.
  ws.on("error", () => {});
  return new Promise((resolve, reject) => {
    ws.once("upgrade", keep);
    ws.once("open", () =>
      resolve({
        ws,
        listen(next) {
          for (const m of held.splice(0)) next(m.data, m.isBinary);
          sink = next;
        },
        ended: () => end,
      }),
    );
    ws.once("unexpected-response", (_req, res) => {
      keep(res);
      res.resume();
      ws.terminate();
      reject(new Refused(res.statusCode ?? 502));
    });
    ws.once("error", reject);
  });
}

/** Relays the sockets the library's gate lets through, with the handshake above. Returns what stops it. */
export function attachSockets(server: Server, options: SocketOptions): () => void {
  // The subprotocol to accept travels on the request itself, so concurrent upgrades cannot take each other's.
  const accepts = new WeakMap<IncomingMessage, string>();
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (_offered, req) => accepts.get(req) ?? false,
  });

  async function handle(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const url = new URL(req.url ?? "/", "http://bridge");
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const verdict = await options.gate(url, headers);
    if (!verdict.ok) {
      socket.end(`HTTP/1.1 ${verdict.status} Refused\r\nconnection: close\r\n\r\n`);
      return;
    }
    const guest = url.searchParams.get("guest");
    let app: Connected;
    try {
      app = await connectApp(verdict.plan, GuestJars.valid(guest) ? guest : undefined, options);
    } catch (error) {
      // An app's own 401, 403 or 404 is passed on; anything else is a failure to reach it.
      const status =
        error instanceof Refused && [401, 403, 404].includes(error.status) ? error.status : 502;
      socket.end(`HTTP/1.1 ${status} Refused\r\nconnection: close\r\n\r\n`);
      return;
    }
    const offered = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
    accepts.set(
      req,
      app.ws.protocol !== "" && offered.includes(app.ws.protocol)
        ? app.ws.protocol
        : verdict.plan.accept,
    );
    wss.handleUpgrade(req, socket, head, (client) => {
      const send = (data: RawData, isBinary: boolean) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
      };
      app.listen(send);
      client.on("message", (data, isBinary) => {
        if (app.ws.readyState === WebSocket.OPEN) app.ws.send(data, { binary: isBinary });
      });
      const finish = (end: { code: number; reason: string }) =>
        client.close(sendable(end.code), end.reason);
      const already = app.ended();
      if (already != null) finish(already);
      app.ws.on("close", (code, reason) => finish({ code, reason: reason.toString() }));
      app.ws.on("error", () => client.close(1011, "the app's socket failed"));
      client.on("close", (code, reason) => app.ws.close(sendable(code), reason.toString()));
      client.on("error", () => app.ws.terminate());
    });
  }

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void handle(req, socket, head).catch(() => socket.destroy());
  });
  return () => {
    for (const client of wss.clients) client.terminate();
  };
}
