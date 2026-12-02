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
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => res.end(`posted ${Buffer.concat(chunks)}`));
      return;
    }
    res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
    res.end(gzipSync(`service at ${req.url}`));
  });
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
  send: { method: string; body?: string } = { method: "GET" },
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
      const headers: [string, string][] = target ? [["x-peershare-target", target]] : [];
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

  it("refuses a public target", async () => {
    const answer = await askThroughExtension("/", "https://example.com");
    expect(answer.status).toBe(403);
  });
});
