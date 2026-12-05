/**
 * One service with two hosts, run locally through `local/serve.mjs` (so through the cookie jars):
 * a shop that sends the browser to its login host and back, the way a login does.
 *
 *   shop.demo.localhost → 302 auth.demo.localhost/login → 302 shop.demo.localhost/cb → page
 *
 * What it shows, in Chromium, for a Guest: the redirects between the hosts are followed (each
 * host is its own session origin), the login host's cookies and the shop's do not overwrite
 * each other although both are called `session`, a `Domain` cookie reaches the shop, and with
 * the URL patch on (switched on while sharing) the shop's `fetch`, WebSocket and links to the
 * login host work.
 */

import { createServer, type IncomingMessage, type Server } from "node:http";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { type LocalPeerShare, startLocalPeerShare } from "./local-server.js";
import { openMoreOptions, person, viewerFrame } from "./scenario.js";

let peershare: LocalPeerShare;
let browser: Browser;
const servers: Server[] = [];
let shopPort = 0;
let authPort = 0;
const cookieSeenByShop: string[] = [];

function listen(handler: (req: IncomingMessage, res: import("node:http").ServerResponse) => void) {
  const http = createServer(handler);
  servers.push(http);
  return new Promise<{ http: Server; port: number }>((done) =>
    http.listen(0, "127.0.0.1", () => {
      const address = http.address();
      done({ http, port: typeof address === "object" && address != null ? address.port : 0 });
    }),
  );
}

beforeAll(async () => {
  // The login host: sets a Domain cookie for both hosts and a host-only `session` of its own.
  const auth = await listen((req, res) => {
    const url = new URL(req.url ?? "/", "http://auth");
    if (url.pathname === "/login") {
      res
        .writeHead(302, {
          "set-cookie": ["sso=1; Domain=demo.localhost; Path=/", "session=auth; Path=/"],
          location: url.searchParams.get("return") ?? "/",
        })
        .end();
    } else if (url.pathname === "/whoami") {
      res.writeHead(200, { "content-type": "text/plain" }).end(`auth sees: ${req.headers.cookie}`);
    } else if (url.pathname === "/account") {
      const ok = /session=auth/.test(req.headers.cookie ?? "");
      res
        .writeHead(ok ? 200 : 401, { "content-type": "text/html" })
        .end(ok ? "<h1>account page of auth</h1>" : "<h1>not logged in</h1>");
    } else res.writeHead(404).end();
  });
  authPort = auth.port;
  new WebSocketServer({ server: auth.http, path: "/live" }).on("connection", (socket) =>
    socket.on("message", (m) => socket.send(m.toString() === "ping" ? "pong" : "?")),
  );

  // The shop: asks the login host for a login, and shows what its own calls to it say.
  const shop = await listen((req, res) => {
    const url = new URL(req.url ?? "/", "http://shop");
    const cookie = req.headers.cookie ?? "";
    cookieSeenByShop.push(`${url.pathname} ${cookie}`);
    if (url.pathname === "/cb") {
      if (!/sso=1/.test(cookie)) return void res.writeHead(403).end("no sso cookie");
      return void res.writeHead(302, { "set-cookie": "session=shop; Path=/", location: "/" }).end();
    }
    if (!/session=shop/.test(cookie)) {
      const back = encodeURIComponent(`http://shop.demo.localhost:${shopPort}/cb`);
      return void res
        .writeHead(302, { location: `http://auth.demo.localhost:${authPort}/login?return=${back}` })
        .end();
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html>
<html><head><title>shop</title></head><body>
<h1>welcome shop</h1><p id=who>who: waiting</p><p id=live>live: waiting</p>
<a id=acct href="http://auth.demo.localhost:${authPort}/account">account</a>
<script>
fetch("http://auth.demo.localhost:${authPort}/whoami")
  .then((r) => r.text())
  .then((t) => { document.getElementById("who").textContent = "who: " + t; },
        () => { document.getElementById("who").textContent = "who: failed"; });
const ws = new WebSocket("ws://auth.demo.localhost:${authPort}/live");
ws.onopen = () => ws.send("ping");
ws.onmessage = (e) => { document.getElementById("live").textContent = "live: " + e.data; };
</script></body></html>`);
  });
  shopPort = shop.port;

  peershare = await startLocalPeerShare();
  browser = await chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  peershare?.stop();
  for (const s of servers) s.close();
});

describe("a service with two hosts", () => {
  it("follows the login between them, keeps their cookies apart, and is fixed by the patch", async () => {
    const dirk = await person(browser);
    await dirk.tab.goto(peershare.sharerUrl.href);
    await dirk.tab.getByText("Proxy connected").waitFor({ timeout: 30_000 });
    await dirk.tab.getByRole("button", { name: /Stop sharing/ }).waitFor({ timeout: 60_000 });

    await dirk.tab.getByLabel("Your name").fill("Dirk");
    await dirk.tab.getByLabel("Name", { exact: true }).fill("Shop");
    await dirk.tab
      .getByLabel("Address", { exact: true })
      .fill(`http://shop.demo.localhost:${shopPort}`);
    await openMoreOptions(dirk.tab);
    await dirk.tab
      .getByLabel("Other addresses of this app (optional)")
      .fill(`http://auth.demo.localhost:${authPort}`);
    await dirk.tab.getByRole("button", { name: "Share service" }).click();
    await dirk.tab.getByRole("heading", { name: "Shop" }).waitFor();

    await dirk.tab.getByRole("button", { name: "Invite", exact: true }).first().click();
    const link = await dirk.tab.getByLabel("Invite link", { exact: true }).inputValue();
    await dirk.tab.keyboard.press("Escape");

    const claudia = await person(browser);
    await claudia.tab.goto(link);
    await claudia.tab.getByRole("button", { name: /Join Dirk/ }).click();
    const shown = claudia.tab.frameLocator(`iframe[title^="Shop"]`);

    // The login: shop → login host → shop, each a session origin of its own, the cookies kept.
    await shown.getByText("welcome shop").waitFor({ timeout: 60_000 });

    // The browser's Reload button: the page inside the frame loads again (its own marker is gone).
    const first = await viewerFrame(claudia.tab, peershare.sessionUrl);
    await first.evaluate(() => {
      (window as unknown as { __marker: number }).__marker = 1;
    });
    await claudia.tab.getByRole("button", { name: "Reload this page" }).click();
    await expect
      .poll(async () =>
        (await viewerFrame(claudia.tab, peershare.sessionUrl))
          .evaluate(() => (window as unknown as { __marker?: number }).__marker ?? 0)
          .catch(() => 1),
      )
      .toBe(0);
    await shown.getByText("welcome shop").waitFor({ timeout: 60_000 });
    const sessionUrl = peershare.sessionUrl;
    const frame = await viewerFrame(claudia.tab, sessionUrl);
    expect(new URL(frame.url()).hostname).not.toContain("-h");
    // The shop got the login host's Domain cookie on /cb, and never the host-only `session`.
    const cb = cookieSeenByShop.find((l) => l.startsWith("/cb")) ?? "";
    expect(cb).toContain("sso=1");
    expect(cb).not.toContain("session=auth");

    // Without the patch the page's own calls to the login host cannot work.
    await shown.getByText("who: failed").waitFor({ timeout: 30_000 });

    // Dirk switches the patch on while sharing: the next page load has it.
    await dirk.tab.getByRole("button", { name: "More for Shop" }).click();
    await dirk.tab.getByRole("menuitem", { name: "Edit" }).click();
    await openMoreOptions(dirk.tab.getByRole("dialog"));
    await dirk.tab.getByRole("switch", { name: /Fix logins and links/ }).click();
    await dirk.tab.getByRole("button", { name: "Save" }).click();
    await dirk.tab.getByRole("dialog").waitFor({ state: "hidden", timeout: 10_000 });

    await frame.evaluate(() => location.reload());
    await shown.getByText(/who: auth sees:/).waitFor({ timeout: 60_000 });
    // The login host saw its own cookies: not the shop's `session`, although both are called that.
    const who = (await shown.locator("#who").textContent()) ?? "";
    expect(who).toContain("session=auth");
    expect(who).toContain("sso=1");
    expect(who).not.toContain("session=shop");
    await shown.getByText("live: pong").waitFor({ timeout: 30_000 });

    // A link to the login host opens on the login host's own origin, logged in.
    await shown.locator("#acct").click();
    await shown.getByText("account page of auth").waitFor({ timeout: 30_000 });
    expect(new URL((await viewerFrame(claudia.tab, sessionUrl)).url()).hostname).toContain("-h1");

    // Both sides can show this share's request logs from its "…" menu, to read aloud on a call.
    for (const [tab, side] of [
      [claudia.tab, "receiver"],
      [dirk.tab, "sharer"],
    ] as const) {
      await tab
        .getByRole("button", { name: side === "sharer" ? "More for Shop" : "More for this share" })
        .click();
      await tab.getByRole("menuitem", { name: "Show request logs" }).click();
      const dialog = tab.getByRole("dialog", { name: /Request logs: Shop/ });
      const list = dialog.getByRole("list", { name: "Requests" });
      await list.getByText(`shop.demo.localhost:${shopPort}`).first().waitFor({ timeout: 15_000 });
      await list.getByText(`auth.demo.localhost:${authPort}`).first().waitFor({ timeout: 15_000 });
      const text = await dialog.innerText();
      // Where the list comes from: the browser on both sides, the proxy and its cookie jar on the sharer's.
      expect(text, side).toMatch(/browser\s+\S+/i);
      if (side === "sharer") {
        expect(text).toMatch(/proxy\s+\d+\.\d+\.\d+/);
        expect(text).toMatch(/cookie jar\s+active/);
        // The cookie symbol is there for the requests that had cookies.
        expect(await list.getByRole("img", { name: "cookies" }).count()).toBeGreaterThan(0);
      }
      // Copy log gives every shown request, one line each (the clipboard may be refused: then it is shown).
      await dialog.getByRole("button", { name: "Copy log" }).click();
      await dialog
        .getByRole("button", { name: "Copied" })
        .or(dialog.getByLabel("Summary, as text"))
        .waitFor({ timeout: 5_000 });
      // Clear empties this share's list (it then fills again from the next request, so only check it shrinks).
      const before = await list.getByRole("listitem").count();
      await dialog.getByRole("button", { name: "Clear" }).click();
      await expect.poll(async () => list.getByRole("listitem").count()).toBeLessThan(before);
      await tab.keyboard.press("Escape");
    }

    expect([...dirk.errors, ...claudia.errors]).toEqual([]);
    await dirk.tab.context().close();
    await claudia.tab.context().close();
  }, 240_000);
});
