/**
 * WHO SAID NO? A login page behind PeerShare answers 403, and several different things can say it.
 * This runs one Keycloak-like login (`apps/difficult.app`, feature `keycloak-like`) through each
 * ROUTE a Sharer can have, and records, for the two things a Guest does on a login page (follow a
 * link, submit the form), which of the page's own checks said no, or whether PeerShare did.
 *
 * The page's checks answer in order, each with its own label (`403 reason=…`):
 *
 *   cookie-missing        the cookie the login page set did not come back: the route sends no cookies back
 *   origin-foreign        the Origin is another site's: the route passes the Sharer's page's on
 *   referer-foreign       the Referer is another site's
 *   sec-fetch-cross-site  the request says it is cross-site
 *
 * and, before any of them: `redirect-followed` (the login page is not on the login host's own page:
 * the route followed the shop's redirect itself, which only the extension does), and
 * PeerShare's own session worker, which refuses a page load it cannot tell came from its own
 * app, says "Open this session from its app" (header `x-peershare-refusal`). The table this prints
 * is the key to a real 403: open the failing request in the network tab, and read its body (or
 * that header) against the table. Each route's row is held to what it must be.
 *
 * The routes:
 *   proxy                 the Bridge with its cookie jars and its Origin rewrite (the default)
 *   proxy --keep-origin   the rewrite off: the app sees the Sharer's page as the origin
 *   proxy --no-cookie-jars  the jars off: nothing comes back
 *   extension             the browser extension (0.5.0): the Guest's own jar, carried in two headers,
 *                         and the app's Origin set by a request rule; redirects handed back whole
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type DifficultApp, startDifficultApp } from "@statewalker/difficult.app";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type LocalPeerShare, startLocalPeerShare } from "./local-server.js";
import { openMoreOptions, person } from "./scenario.js";

type Outcome = string;
interface Route {
  name: string;
  peershareArgs: string[];
  extension?: boolean;
  /** What each step must give on this route. */
  expected: { link: Outcome; form: Outcome };
}

const ROUTES: Route[] = [
  { name: "proxy", peershareArgs: [], expected: { link: "ok", form: "ok" } },
  {
    name: "proxy --keep-origin",
    peershareArgs: ["--keep-origin"],
    expected: { link: "origin-foreign", form: "origin-foreign" },
  },
  {
    name: "proxy --no-cookie-jars",
    peershareArgs: ["--no-cookie-jars"],
    expected: { link: "cookie-missing", form: "cookie-missing" },
  },
  {
    name: "browser extension",
    peershareArgs: [],
    extension: true,
    // The Guest's side keeps the cookies and follows redirects; the extension sets the Cookie and
    // the Origin it is given (`chrome-extension/src/exchange.ts`), so this is as good as the proxy.
    expected: { link: "ok", form: "ok" },
  },
];

let app: DifficultApp;
let guests: Browser;
let sharers: Browser;
let extensionDir: string;
const profiles: string[] = [];
const results: Record<string, { link: Outcome; form: Outcome }> = {};

beforeAll(async () => {
  app = await startDifficultApp({ features: ["keycloak-like"] });
  // The Guests' browsers cannot resolve the app's names, as on a real Guest's computer.
  guests = await chromium.launch({
    args: [
      "--host-resolver-rules=MAP shop.difficult.localhost ~NOTFOUND, MAP auth.difficult.localhost ~NOTFOUND, MAP api.difficult.localhost ~NOTFOUND",
    ],
  });
  sharers = await chromium.launch();
  // The extension, built the way it ships.
  const build = (await import(
    pathToFileURL(resolve(import.meta.dirname, "../../../chrome-extension/build.mjs")).href
  )) as { buildExtension(out: string): Promise<void> };
  extensionDir = mkdtempSync(join(tmpdir(), "peershare-extension-build-"));
  profiles.push(extensionDir);
  await build.buildExtension(extensionDir);
}, 240_000);

afterAll(async () => {
  console.log(table());
  await guests?.close();
  await sharers?.close();
  await app?.close();
  for (const dir of profiles) rmSync(dir, { recursive: true, force: true });
});

function table(): string {
  const rows = ROUTES.map(
    (r) =>
      `${r.name.padEnd(24)} ${(results[r.name]?.link ?? "-").padEnd(22)} ${(results[r.name]?.form ?? "-").padEnd(22)}`,
  );
  return `\n${"route".padEnd(24)} ${"link (brand home)".padEnd(22)} ${"form (Sign in)".padEnd(22)}\n${rows.join("\n")}\n`;
}

/** Who said what, from what a page shows. */
function classify(text: string): Outcome | undefined {
  if (/Open this session from its app/.test(text)) return "peershare-worker";
  const reason = /403 reason=([a-z-]+)/.exec(text)?.[1];
  if (reason != null) return reason;
  if (/brand home|Difficult App/.test(text)) return "ok";
  return undefined;
}

async function outcomeOf(page: Page, frame: string): Promise<Outcome> {
  let last = "";
  for (let i = 0; i < 100; i++) {
    last = await page
      .frameLocator(frame)
      .locator("body")
      .innerText({ timeout: 1_000 })
      .catch(() => "");
    const outcome = classify(last);
    if (outcome != null) return outcome;
    await page.waitForTimeout(150);
  }
  return `unknown: ${last.slice(0, 100)}`;
}

async function runRoute(route: Route): Promise<{ link: Outcome; form: Outcome }> {
  const peershare: LocalPeerShare = await startLocalPeerShare(route.peershareArgs);
  let context: BrowserContext | undefined;
  try {
    // Dirk, the Sharer: in a browser with the extension for that route, else in a plain one.
    let dirk: Page;
    if (route.extension) {
      const profile = mkdtempSync(join(tmpdir(), "peershare-sharer-"));
      profiles.push(profile);
      context = await chromium.launchPersistentContext(profile, {
        channel: "chromium",
        args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
      });
      await context.grantPermissions(["local-network-access"]).catch(() => {});
      dirk = await context.newPage();
    } else {
      dirk = (await person(sharers)).tab;
    }
    await dirk.goto(peershare.sharerUrl.href);
    await dirk
      .getByText(route.extension ? "Browser extension connected" : "Proxy connected")
      .waitFor({ timeout: 60_000 });
    await dirk.getByRole("button", { name: /Stop sharing/ }).waitFor({ timeout: 60_000 });
    await dirk.getByLabel("Your name").fill("Dirk");
    await dirk.getByLabel("Name", { exact: true }).fill("Difficult");
    await dirk.getByLabel("Address", { exact: true }).fill(app.shopOrigin);
    await openMoreOptions(dirk);
    await dirk.getByLabel("Other addresses of this app (optional)").fill(app.authOrigin);
    await dirk.getByRole("switch", { name: /Fix logins and links/ }).click();
    await dirk.getByRole("button", { name: "Share service" }).click();
    await dirk.getByRole("heading", { name: "Difficult" }).waitFor();
    await dirk.getByRole("button", { name: "Invite", exact: true }).first().click();
    const link = await dirk.getByLabel("Invite link", { exact: true }).inputValue();
    await dirk.keyboard.press("Escape");

    const claudia = (await person(guests)).tab;
    await claudia.goto(link);
    await claudia.getByRole("button", { name: /Join Dirk/ }).click();
    const frame = 'iframe[title^="Difficult"]';
    const shown = claudia.frameLocator(frame);
    const iframe = claudia.locator(frame);

    // The shop sends her to the login page (on the login host's own session); she follows a link.
    await shown.locator("#kc-login").waitFor({ timeout: 60_000 });
    // Where is the login page? On the login host's own page (a session of its own), or on the shop's:
    // then the route followed the shop's redirect itself, and nothing after it can be the login's.
    const loginAt = claudia
      .frames()
      .find(
        (f) =>
          f.url().endsWith("-h1.localhost") ||
          (/-h1\.localhost:\d+\//.test(f.url()) && !f.url().endsWith("/relay.html")),
      );
    if (loginAt == null) {
      await claudia.context().close();
      return { link: "redirect-followed", form: "redirect-followed" };
    }
    await shown.locator("#kc-home").click();
    if (process.env.DEBUG_DIAG) {
      claudia.on("console", (m) => console.log("CLAUDIA", m.type(), m.text().slice(0, 200)));
      await claudia.waitForTimeout(6_000);
      console.log(
        "FRAMES",
        claudia.frames().map((f) => f.url()),
      );
      console.log(
        "BODY",
        await shown
          .locator("body")
          .innerText()
          .catch((e) => String(e)),
      );
      console.log("SEEN", app.seen.slice(-6));
    }
    const linkOutcome = await outcomeOf(claudia, frame);

    // Back to the login page, and the form.
    await iframe.waitFor();
    const root = (await iframe.getAttribute("src")) ?? "";
    await iframe.evaluate((f) => f.setAttribute("src", "about:blank"));
    await claudia.waitForTimeout(300);
    await iframe.evaluate((f, src) => f.setAttribute("src", src), root);
    await shown.locator("#kc-login").waitFor({ timeout: 60_000 });
    await shown.locator("#kc-submit").click();
    const formOutcome = await outcomeOf(claudia, frame);

    if (route.name === "proxy") {
      // PeerShare's own refusal, for what it looks like: a page load typed into the address bar.
      const stranger = await claudia.context().newPage();
      const response = await stranger.goto(root);
      expect(response?.status()).toBe(403);
      expect(response?.headers()["x-peershare-refusal"]).toBe("navigation-without-referrer");
      expect(classify(await stranger.locator("body").innerText())).toBe("peershare-worker");
    }
    await claudia.context().close();
    return { link: linkOutcome, form: formOutcome };
  } finally {
    await context?.close();
    peershare.stop();
  }
}

describe("who said no: one login, through each route", () => {
  for (const route of ROUTES) {
    it(`${route.name}: ${route.expected.link} on the link, ${route.expected.form} on the form`, async () => {
      results[route.name] = await runRoute(route);
      expect(results[route.name]).toEqual(route.expected);
    }, 240_000);
  }
});
