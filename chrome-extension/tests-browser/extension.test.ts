/**
 * The built extension (dist/) in a real Chromium: a page on 127.0.0.1 finds
 * it, and reaches a local Service through it. Run `pnpm build` first.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { type BrowserContext, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";

const dist = join(import.meta.dirname, "../dist");
let context: BrowserContext;
let profile: string;
const servers: Server[] = [];

async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  if (address == null || typeof address === "string") throw new Error("no address");
  return `http://127.0.0.1:${address.port}`;
}

let page: string;
let service: string;

beforeAll(async () => {
  if (!existsSync(join(dist, "manifest.json"))) throw new Error("Run `pnpm build` first.");
  page = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>page</title>");
  });
  service = await serve((req, res) => {
    if (req.url === "/login") {
      res.writeHead(302, {
        location: "/who",
        "set-cookie": ["restart=abc; Path=/; HttpOnly", "theme=dark"],
      });
      return res.end();
    }
    if (req.url === "/who") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          cookie: req.headers.cookie ?? null,
          origin: req.headers.origin ?? null,
          method: req.method,
        }),
      );
    }
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => res.end(`posted ${Buffer.concat(chunks)}`));
      return;
    }
    res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
    res.end(gzipSync(`service at ${req.url}`));
  });
  // Live connections: the handshake's Cookie and Origin are told in the first frame.
  new WebSocketServer({ server: servers[servers.length - 1] as Server }).on(
    "connection",
    (ws, req) => {
      ws.send(
        JSON.stringify({
          cookie: req.headers.cookie ?? null,
          origin: req.headers.origin ?? null,
          url: req.url,
          protocol: ws.protocol,
        }),
      );
      ws.on("message", (data, isBinary) => ws.send(data, { binary: isBinary }));
    },
  );
  profile = mkdtempSync(join(tmpdir(), "peershare-extension-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
}, 60_000);

afterAll(async () => {
  await context?.close();
  for (const s of servers) s.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

/** The page's side of the protocol, by hand (`findExtension` does the same). */
async function askThroughExtension(
  path: string,
  target: string | null,
  send: { method: string; body?: string; headers?: Record<string, string> } = { method: "GET" },
  open?: Page,
) {
  // A tab that is already open is used as it is; else a new one.
  const tab = open ?? (await context.newPage());
  if (open == null) await tab.goto(page);
  return tab.evaluate(
    async ({ path, target, send }) => {
      const channel = "sandclaw-peershare-proxy";
      const port = await new Promise<{ port: MessagePort; version: string }>((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => reject(new Error("no extension")), 5000);
        const ask = () => window.postMessage({ channel, type: "connect", id }, location.origin);
        window.addEventListener("message", (e) => {
          if (e.source !== window || e.data?.channel !== channel) return;
          if (e.data.type === "ready") ask();
          const p = e.ports[0];
          if (e.data.type === "connected" && e.data.id === id && p != null) {
            clearTimeout(timer);
            resolve({ port: p, version: e.data.version });
          }
        });
        ask();
      });
      const headers: [string, string][] = [
        ...(target ? ([["x-peershare-target", target]] as [string, string][]) : []),
        ...Object.entries(send.headers ?? {}),
      ];
      const answer = await new Promise<{
        response?: { status: number; headers: [string, string][]; body: ArrayBuffer };
        error?: string;
      }>((resolve) => {
        port.port.onmessage = (e) => resolve(e.data);
        const body = send.body == null ? undefined : new TextEncoder().encode(send.body).buffer;
        port.port.postMessage(
          { id: 0, request: { method: send.method, path, headers, body } },
          body == null ? [] : [body],
        );
      });
      if (answer.response == null) return { error: answer.error, version: port.version };
      return {
        version: port.version,
        status: answer.response.status,
        headers: Object.fromEntries(answer.response.headers),
        text: new TextDecoder().decode(answer.response.body),
      };
    },
    { path, target, send },
  );
}

describe("the extension in Chromium", () => {
  it("is found by a local page, and says which version runs", async () => {
    const answer = await askThroughExtension("/", null);
    const { version } = JSON.parse(
      readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
    );
    expect(answer.version).toBe(version);
    const body = JSON.parse(answer.text ?? "");
    expect(body).toMatchObject({ bridge: "peershare", via: "extension", version });
    // Stamped in by the build: a git commit, not "dev".
    expect(body.commit).toMatch(/^[0-9a-f]{7,}/);
  });

  it("relays to a local Service across origins, decoded", async () => {
    const answer = await askThroughExtension("/hello?x=1", service);
    expect(answer).toMatchObject({ status: 200, text: "service at /hello?x=1" });
    expect(answer.headers?.["x-peershare-bridge"]).toBe("relayed");
    expect(answer.headers?.["content-encoding"]).toBeUndefined();
  });

  // Chromium streams a request body only over HTTP/2 or later; a local Service speaks HTTP/1.1.
  it("relays a POST with its body to an HTTP/1.1 Service", async () => {
    const answer = await askThroughExtension("/action/click", service, {
      method: "POST",
      body: '{"id":"r"}',
    });
    expect(answer).toMatchObject({ status: 200, text: 'posted {"id":"r"}' });
  });

  // A content script runs only in pages loaded after it: the tabs open when the extension is
  // installed or updated get it started by the background worker (`startInOpenTabs`, on
  // `onInstalled`). Playwright cannot install an extension into a running browser, so this does
  // what that does, by hand: finds the tab with the manifest's patterns, and starts the script
  // in it, where a copy already runs (an update leaves the old one). The old copy must stand down.
  it("starts the script in an open tab, finds it by the manifest's patterns, and leaves one copy answering", async () => {
    const tab = await context.newPage();
    await tab.goto(page);
    const [worker] = context.serviceWorkers();
    const started = await worker?.evaluate(async (url) => {
      const patterns =
        chrome.runtime.getManifest().content_scripts?.flatMap((c) => c.matches ?? []) ?? [];
      const tabs = await chrome.tabs.query({ url: patterns });
      const found = tabs.find((t) => t.url === url);
      if (found?.id == null) return false;
      await chrome.scripting.executeScript({ target: { tabId: found.id }, files: ["content.js"] });
      return true;
    }, `${page}/`);
    expect(started).toBe(true);
    // One answer to one `connect`: the copy from page load stood down.
    const answers = await tab.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let connected = 0;
          const id = crypto.randomUUID();
          window.addEventListener("message", (e) => {
            if (e.source === window && e.data?.type === "connected" && e.data.id === id)
              connected++;
          });
          window.postMessage(
            { channel: "sandclaw-peershare-proxy", type: "connect", id },
            location.origin,
          );
          setTimeout(() => resolve(connected), 800);
        }),
    );
    expect(answers).toBe(1);
    const answer = await askThroughExtension("/hello", service, { method: "GET" }, tab);
    expect(answer).toMatchObject({ status: 200, text: "service at /hello" });
    await tab.close();
  });

  // The extension keeps no jar: the Guest's side hands it the Cookie, and takes the Set-Cookie back.
  // Chrome's `fetch` can do neither, so this is the test of the request rules and `webRequest`.
  it("sends the Cookie and the app's own Origin it is given, and hands Set-Cookie and a redirect back", async () => {
    const login = await askThroughExtension("/login", service);
    expect(login.status).toBe(302);
    expect(login.headers?.location).toBe("/who");
    expect(JSON.parse(login.headers?.["x-peershare-set-cookie"] ?? "[]")).toEqual([
      "restart=abc; Path=/; HttpOnly",
      "theme=dark",
    ]);
    expect(login.headers?.["set-cookie"]).toBeUndefined();

    const post = await askThroughExtension("/who", service, {
      method: "POST",
      body: "u=1",
      headers: { "x-peershare-cookie": "restart=abc; theme=dark" },
    });
    expect(JSON.parse(post.text ?? "{}")).toEqual({
      cookie: "restart=abc; theme=dark",
      origin: service,
      method: "POST",
    });
    // A GET sends none, as a page of the app's own origin would; and no cookie where none was given.
    const get = await askThroughExtension("/who", service);
    expect(JSON.parse(get.text ?? "{}")).toEqual({ cookie: null, origin: null, method: "GET" });
  });

  // Chrome applies no request rule to a WebSocket handshake: the app sees the extension's origin and
  // no cookie. (The proxy can do both; the help says so.) What the extension does give is the tunnel.
  it("opens a socket, with the subprotocol it asks for, and relays text and binary frames both ways", async () => {
    const tab = await context.newPage();
    await tab.goto(page);
    const seen = await tab.evaluate(async (target) => {
      const channel = "sandclaw-peershare-proxy";
      const port = await new Promise<MessagePort>((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => reject(new Error("no extension")), 5000);
        const ask = () => window.postMessage({ channel, type: "connect", id }, location.origin);
        window.addEventListener("message", (e) => {
          if (e.source !== window || e.data?.channel !== channel) return;
          if (e.data.type === "ready") ask();
          const p = e.ports[0];
          if (e.data.type === "connected" && e.data.id === id && p != null) {
            clearTimeout(timer);
            resolve(p);
          }
        });
        ask();
      });
      const events: Record<string, unknown>[] = [];
      const done = new Promise<void>((resolve) => {
        port.onmessage = (e) => {
          events.push(e.data);
          if (e.data.event === "open") {
            port.postMessage({ socket: 0, text: "hi" });
            port.postMessage({ socket: 0, binary: btoa(String.fromCharCode(1, 2, 255)) });
          }
          if (e.data.event === "binary")
            port.postMessage({ socket: 0, close: { code: 1000, reason: "done" } });
          if (e.data.event === "close" || e.data.event === "error") resolve();
        };
      });
      port.postMessage({
        socket: 0,
        open: { target, path: "/ws?x=1", protocols: ["chat"] },
      });
      await Promise.race([done, new Promise((r) => setTimeout(r, 8000))]);
      return events;
    }, service);
    await tab.close();
    const kinds = seen.map((e) => e.event);
    expect(kinds).toEqual(["open", "text", "text", "binary", "close"]);
    expect(JSON.parse(String(seen[1]?.data))).toMatchObject({ url: "/ws?x=1", protocol: "chat" });
    expect(seen[2]?.data).toBe("hi");
    expect(
      atob(String(seen[3]?.data))
        .split("")
        .map((c) => c.charCodeAt(0)),
    ).toEqual([1, 2, 255]);
  });

  it("refuses a public target", async () => {
    const answer = await askThroughExtension("/", "https://example.com");
    expect(answer.status).toBe(403);
  });
});
