import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { parseProxyArgs, startProxy } from "../proxy/proxy.ts";

/** A local app with HTTP (a login that sets a cookie) and a socket lab, and what its handshakes carried. */
async function app() {
  const handshakes: { path: string; headers: IncomingHttpHeaders }[] = [];
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) => (offered.has("v1") ? "v1" : false),
  });
  wss.on("headers", (headers, req) => {
    if (req.url?.startsWith("/setcookie")) headers.push("Set-Cookie: ws=2; Path=/");
  });
  wss.on("connection", (socket, req) => {
    if (req.url?.startsWith("/greet")) socket.send("hello-from-app");
    socket.on("message", (data, isBinary) => {
      if (req.url?.startsWith("/close")) socket.close(4001, "bye");
      else socket.send(data, { binary: isBinary });
    });
  });
  const server: Server = createServer((req, res) => {
    if (req.url === "/login") res.writeHead(200, { "set-cookie": "sid=1; Path=/" }).end("ok");
    else res.end(req.headers.cookie ?? "no cookie");
  });
  server.on("upgrade", (req, socket, head) => {
    handshakes.push({ path: req.url ?? "", headers: req.headers });
    if (req.url?.startsWith("/refuse")) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    handshakes,
    close: () => {
      for (const c of wss.clients) c.terminate();
      server.closeAllConnections();
      server.close();
    },
  };
}

const KEY = "k";
const PAGE = "http://localhost:1234";
const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function setup(args: string[] = []) {
  const a = await app();
  const proxy = await startProxy({ ...parseProxyArgs(["--key", KEY, ...args]), port: 0 });
  closers.push(() => proxy.close(), a.close);
  const base = proxy.origin;
  /** A request over HTTP, through the proxy, for a Guest. */
  const http = (path: string, guest: string) =>
    fetch(`${base}${path}`, {
      headers: {
        "x-peershare-target": a.origin,
        "x-peershare-bridge-token": KEY,
        "x-peershare-guest": guest,
        origin: PAGE,
      },
    }).then((r) => r.text());
  /** A socket to the app, through the proxy, as the Sharer's page opens it. */
  function socket(
    path: string,
    options: { guest?: string; token?: string; origin?: string; protocols?: string[] } = {},
  ) {
    const q = new URLSearchParams({
      target: `ws://127.0.0.1:${a.port}${path}`,
      protocols: (options.protocols ?? []).join(","),
      ...(options.guest != null ? { guest: options.guest } : {}),
    });
    const ws = new WebSocket(
      `${base.replace("http", "ws")}/.peershare/socket?${q}`,
      [`peershare.${options.token ?? KEY}`, ...(options.protocols ?? [])],
      { headers: { origin: options.origin ?? PAGE } },
    );
    const got: (string | Buffer)[] = [];
    ws.on("message", (data, isBinary) => got.push(isBinary ? (data as Buffer) : data.toString()));
    const opened = new Promise<{ ok: true } | { ok: false; status?: number }>((resolve) => {
      ws.on("open", () => resolve({ ok: true }));
      ws.on("unexpected-response", (_req, res) => resolve({ ok: false, status: res.statusCode }));
      ws.on("error", () => resolve({ ok: false }));
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    return { ws, got, opened, closed };
  }
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 150 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  };
  return { a, http, socket, until };
}

describe("the proxy's socket handshake", () => {
  it("carries the Guest's cookies, from the jar the HTTP side keeps, and no one else's", async () => {
    const { a, http, socket } = await setup();
    await http("/login", "G");
    for (const [guest, want] of [
      ["G", "sid=1"],
      ["H", undefined],
      [undefined, undefined],
    ] as const) {
      const s = socket("/x", guest == null ? {} : { guest });
      expect(await s.opened).toEqual({ ok: true });
      s.ws.close();
      expect(a.handshakes.at(-1)?.headers.cookie).toBe(want);
    }
  });

  it("keeps the cookies an app sets on the upgrade, for the Guest's next request", async () => {
    const { http, socket } = await setup();
    const s = socket("/setcookie", { guest: "G" });
    await s.opened;
    s.ws.close();
    expect(await http("/anything", "G")).toBe("ws=2");
    expect(await http("/anything", "H")).toBe("no cookie");
  });

  it("gives no jar to an id that is not a peer id, and none when the jars are off", async () => {
    const odd = await setup();
    await odd.http("/login", "G");
    const s = odd.socket("/x", { guest: "G; evil" });
    await s.opened;
    s.ws.close();
    expect(odd.a.handshakes.at(-1)?.headers.cookie).toBeUndefined();

    const off = await setup(["--no-cookie-jars"]);
    await off.http("/login", "G");
    const t = off.socket("/x", { guest: "G" });
    await t.opened;
    t.ws.close();
    expect(off.a.handshakes.at(-1)?.headers.cookie).toBeUndefined();
  });

  it("sends the app's own Origin, as HTTP does, unless told not to or told to only for others", async () => {
    const own = await setup();
    const s = own.socket("/x", { guest: "G" });
    await s.opened;
    s.ws.close();
    expect(own.a.handshakes.at(-1)?.headers.origin).toBe(own.a.origin);

    const kept = await setup(["--keep-origin"]);
    const k = kept.socket("/x");
    await k.opened;
    k.ws.close();
    expect(kept.a.handshakes.at(-1)?.headers.origin).toBeUndefined();

    const other = await setup(["--rewrite-only", "http://elsewhere.example"]);
    const o = other.socket("/x");
    await o.opened;
    o.ws.close();
    expect(other.a.handshakes.at(-1)?.headers.origin).toBeUndefined();
  });

  it("relays text and binary, the app's subprotocol, a greeting sent first, and its close code", async () => {
    const { socket, until } = await setup();
    const echo = socket("/x", { protocols: ["v2", "v1"] });
    await echo.opened;
    expect(echo.ws.protocol).toBe("v1");
    echo.ws.send("hello");
    echo.ws.send(Buffer.from([1, 2, 3]));
    await until(() => echo.got.length === 2);
    expect(echo.got[0]).toBe("hello");
    expect(Buffer.from(echo.got[1] as Buffer)).toEqual(Buffer.from([1, 2, 3]));
    echo.ws.close();

    const greet = socket("/greet");
    await greet.opened;
    await until(() => greet.got.length === 1);
    expect(greet.got[0]).toBe("hello-from-app");
    greet.ws.close();

    const close = socket("/close");
    await close.opened;
    close.ws.send("x");
    expect(await close.closed).toEqual({ code: 4001, reason: "bye" });
  });

  it("passes on an app's refusal of the handshake, and still applies the library's own checks first", async () => {
    const { a, socket } = await setup();
    expect(await socket("/refuse").opened).toEqual({ ok: false, status: 401 });
    // The key, and the page's origin, are checked before the app is asked anything.
    const before = a.handshakes.length;
    expect(await socket("/x", { token: "wrong" }).opened).toEqual({ ok: false, status: 401 });
    expect(await socket("/x", { origin: "https://evil.example" }).opened).toEqual({
      ok: false,
      status: 403,
    });
    expect(a.handshakes.length).toBe(before);
  });
});
