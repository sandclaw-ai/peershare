/**
 * The Difficult App (`apps/difficult.app`) shared through PeerShare, in Chromium: which of its
 * hard features work for a Guest, with which of the Sharer's flags.
 *
 * One Sharer and one Guest stay joined. For each configuration the test switches the app's
 * features (live, on the app's side) and the service's flags (live, in the share dialog's Edit),
 * reloads the Guest's frame, and reads what the app's page reports. What each feature needs is
 * written once, in `apps/difficult.app/src/features.ts`; this test holds PeerShare to it:
 *
 *   - without a flag the feature needs, it must FAIL (else the flag is not needed, and the table is wrong);
 *   - with every flag it needs, it must PASS;
 *   - a feature marked `gap` has no flag that fixes it yet: it must fail, and the test says
 *     so when one starts to pass, so the gap is closed in the table.
 *
 * Mismatches are collected and shown as one table at the end.
 */

import { type DifficultApp, startDifficultApp } from "@statewalker/difficult.app";
import { FEATURES, type FeatureName, type Needs } from "@statewalker/difficult.app/features";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type LocalPeerShare, startLocalPeerShare } from "./local-server.js";
import { openMoreOptions, person } from "./scenario.js";

type Flags = Required<Needs>;
const NONE: Flags = { extraHost: false, patch: false, allowFraming: false, stubWorker: false };

let peershare: LocalPeerShare;
let app: DifficultApp;
let browser: Browser;
const mismatches: string[] = [];
const table: string[] = [];

beforeAll(async () => {
  app = await startDifficultApp();
  peershare = await startLocalPeerShare();
  // The app's two names do not resolve in the browsers: as on a real Guest's computer, a call
  // that PeerShare does not carry has nowhere to go. (The Bridge, in Node, still resolves them.)
  browser = await chromium.launch({
    args: [
      "--host-resolver-rules=MAP shop.difficult.localhost ~NOTFOUND, MAP auth.difficult.localhost ~NOTFOUND",
    ],
  });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  peershare?.stop();
  await app?.close();
});

const met = (needs: Needs, flags: Flags) =>
  (!needs.extraHost || flags.extraHost) &&
  (!needs.patch || flags.patch) &&
  (!needs.allowFraming || flags.allowFraming) &&
  (!needs.stubWorker || flags.stubWorker);

/** What the table says a feature does under these flags. */
function expectation(name: FeatureName, flags: Flags): "pass" | "fail" {
  const info: { needs: Needs; gap?: boolean; unsupported?: boolean } = FEATURES[name];
  if (info.gap || info.unsupported) return "fail";
  return met(info.needs, flags) ? "pass" : "fail";
}

describe("the Difficult App, shared", () => {
  it("works with the flags its features need, and not without them", async () => {
    const dirk = await person(browser);
    await dirk.tab.goto(peershare.sharerUrl.href);
    await dirk.tab.getByText("Proxy connected").waitFor({ timeout: 30_000 });
    await dirk.tab.getByRole("button", { name: /Stop sharing/ }).waitFor({ timeout: 60_000 });
    await dirk.tab.getByLabel("Your name").fill("Dirk");
    await dirk.tab.getByLabel("Name", { exact: true }).fill("Difficult");
    await dirk.tab.getByLabel("Address", { exact: true }).fill(app.shopOrigin);
    await dirk.tab.getByRole("button", { name: "Share service" }).click();
    await dirk.tab.getByRole("heading", { name: "Difficult" }).waitFor();

    await dirk.tab.getByRole("button", { name: "Invite", exact: true }).first().click();
    const link = await dirk.tab.getByLabel("Invite link", { exact: true }).inputValue();
    await dirk.tab.keyboard.press("Escape");
    const claudia = await person(browser);
    await claudia.tab.goto(link);
    await claudia.tab.getByRole("button", { name: /Join Dirk/ }).click();

    const iframe = claudia.tab.locator('iframe[title^="Difficult"]');
    const shown = claudia.tab.frameLocator('iframe[title^="Difficult"]');
    await iframe.waitFor({ timeout: 60_000 });
    await expect.poll(() => iframe.getAttribute("src"), { timeout: 60_000 }).toMatch(/^http/);
    let root = (await iframe.getAttribute("src")) ?? "";

    let flags = NONE;
    async function setFlags(next: Flags) {
      flags = next;
      const page: Page = dirk.tab;
      await page.getByRole("button", { name: "More for Difficult" }).click();
      await page.getByRole("menuitem", { name: "Edit" }).click();
      const dialog = page.getByRole("dialog");
      await openMoreOptions(dialog);
      await dialog
        .getByLabel("Other addresses of this app (optional)")
        .fill(next.extraHost ? app.authOrigin : "");
      for (const [name, on] of [
        [/Fix logins and links/, next.patch],
        [/Show it even if it forbids embedding/, next.allowFraming],
        [/Pretend its service worker is installed/, next.stubWorker],
      ] as const) {
        const toggle = dialog.getByRole("switch", { name });
        if (((await toggle.getAttribute("aria-checked")) === "true") !== on) await toggle.click();
      }
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
    }

    /** Sets the service's flags; a changed host list is picked up by the Guest's page by itself. */
    async function useFlags(next: Flags) {
      if (JSON.stringify(next) === JSON.stringify(flags)) return;
      const hostsChanged = next.extraHost !== flags.extraHost;
      await setFlags(next);
      if (!hostsChanged) return;
      // The Guest's page learns of it from its watch (every 5 s) and opens a session for each host.
      const before = root;
      await expect.poll(() => iframe.getAttribute("src"), { timeout: 30_000 }).not.toBe(before);
      root = (await iframe.getAttribute("src")) ?? before;
    }

    /** Reloads the Guest's frame at the app's root, and reads what its page reports. */
    async function observe(features: FeatureName[], waitMs = 30_000) {
      app.setFeatures(features);
      await iframe.evaluate((f) => f.setAttribute("src", "about:blank"));
      await claudia.tab.waitForTimeout(300);
      await iframe.evaluate((f, src) => f.setAttribute("src", src), root);
      try {
        await shown.locator("#results[data-done]").waitFor({ timeout: waitMs });
      } catch {
        return undefined; // the page never ran: the browser refused the frame, or it is gone
      }
      return shown.locator("#results li").evaluateAll((items) =>
        Object.fromEntries(
          items.map((li) => {
            const d = (li as HTMLElement).dataset;
            return [d.feature ?? "", { status: d.status ?? "", detail: d.detail ?? "" }];
          }),
        ),
      );
    }

    async function check(label: string, features: FeatureName[], next: Flags, waitMs?: number) {
      await useFlags(next);
      const seen = await observe(features, waitMs);
      if (process.env.DEBUG_DIFFICULT && seen == null && !features.includes("frame-deny")) {
        const where = claudia.tab.frames().map((f) => f.url());
        const text = await shown
          .locator("body")
          .innerText({ timeout: 3_000 })
          .catch((e) => String(e));
        console.log(
          `NO RESULTS for ${label}: frames ${JSON.stringify(where)}\n${text.slice(0, 400)}`,
        );
      }
      const flagText =
        Object.entries(next)
          .filter(([, on]) => on)
          .map(([k]) => k)
          .join("+") || "no flags";
      for (const name of features) {
        const want = expectation(name, next);
        // A page that refuses framing is not shown at all: nothing of it can report.
        // A page that never reported did not run: refused, or left for a host that is not there.
        const got =
          name === "frame-deny"
            ? seen == null
              ? "fail"
              : "pass"
            : seen == null
              ? "fail"
              : (seen[name]?.status ?? "missing");
        const detail = seen?.[name]?.detail ?? "";
        table.push(
          `${label.padEnd(22)} ${flagText.padEnd(28)} ${name.padEnd(15)} want ${want}, got ${got}${detail ? `  (${detail.replace(/\s+/g, " ").slice(0, 160)})` : ""}`,
        );
        if (got !== want)
          mismatches.push(`${label} [${flagText}] ${name}: want ${want}, got ${got} ${detail}`);
      }
      // The page itself must sit in the session whenever a feature that leaves it is met.
      if (seen != null && !features.includes("login")) {
        const origin = seen.origin?.status;
        if (origin !== "pass")
          mismatches.push(`${label} [${flagText}] origin: ${origin} ${seen.origin?.detail}`);
      }
    }

    /** Clicks the link to the app's own absolute address: where does the Guest land? */
    async function absoluteLink(next: Flags) {
      await useFlags(next);
      await observe(["abs-nav"]);
      // With the patch the link already names the host's own page, before anyone clicks: so a
      // middle-click or "copy link" is right too. Without it, it is the app's own address.
      const href = (await shown.locator("#abs-link").getAttribute("href")) ?? "";
      if (next.patch === (href === `${app.shopOrigin}/landing`))
        mismatches.push(`abs-nav link [${JSON.stringify(next)}]: href is ${href}`);
      await shown.locator("#abs-link").click();
      // Outside the session the app's own address is not there for the Guest: no page at all.
      await shown
        .getByText("landing page")
        .waitFor({ timeout: next.patch ? 30_000 : 8_000 })
        .catch(() => undefined);
      const landed = claudia.tab.frames().find((f) => new URL(f.url()).pathname === "/landing");
      const inside = landed != null && peershare.sessionUrl.test(landed.url());
      // (A page found outside the session would be the real app reached directly.)
      const want = met(FEATURES["abs-nav"].needs, next);
      table.push(
        `${"abs-nav click".padEnd(22)} ${String(
          Object.entries(next)
            .filter(([, v]) => v)
            .map(([k]) => k)
            .join("+") || "no flags",
        ).padEnd(
          28,
        )} abs-nav         want ${want ? "inside" : "outside"}, got ${inside ? "inside" : "outside"}`,
      );
      if (inside !== want)
        mismatches.push(
          `abs-nav click [${JSON.stringify(next)}]: want ${want ? "inside" : "outside"}, got ${inside ? "inside" : "outside"}`,
        );
    }

    /** Clicks a link, then submits a form, inside a page that sends no Referer: do they land? */
    async function insideNoReferrer(label: string) {
      for (const [what, action] of [
        ["link", () => shown.locator("#rel-link").click()],
        ["form", () => shown.locator("#rel-submit").click()],
      ] as const) {
        await observe(["no-referrer"]);
        await action();
        const landed = await shown
          .getByText("landing page")
          .waitFor({ timeout: 8_000 })
          .then(
            () => true,
            () => false,
          );
        const detail = landed
          ? ""
          : ` (${await shown
              .locator("body")
              .innerText()
              .catch(() => "")})`.slice(0, 120);
        table.push(
          `${label.padEnd(22)} ${what.padEnd(41)} want landed, got ${landed ? "landed" : "refused"}${detail}`,
        );
        if (!landed)
          mismatches.push(`${label}: a ${what} inside a no-referrer page was refused${detail}`);
      }
    }

    // 1. What needs no flag, the proxy's rewrite of Origin, Referer and Sec-Fetch-Site among it.
    await check("plain", ["ws-own", "sse", "gzip", "range", "upload"], NONE);
    await check("looks like own page", ["origin-check", "referer-check", "sec-fetch-check"], NONE);
    // 2. A page that refuses to be framed, and the flag that lifts it.
    await check("absolute assets", ["abs-assets"], NONE);
    await insideNoReferrer("no-referrer page");
    await check("refuses framing", ["frame-deny"], NONE, 8_000);
    await absoluteLink(NONE);
    // 3. The login host.
    await check("login", ["login"], NONE);
    await check("framing allowed", ["frame-deny", "ws-own"], { ...NONE, allowFraming: true });
    await check("login", ["login"], { ...NONE, extraHost: true });
    await check("calls to login host", ["fetch-other", "ws-other"], { ...NONE, extraHost: true });
    await check("websockets: no patch", ["ws-subprotocol", "ws-binary", "ws-http-scheme"], {
      ...NONE,
      extraHost: true,
    });
    await check("websockets in workers: no patch", ["ws-worker-own", "ws-worker-url"], {
      ...NONE,
      extraHost: true,
    });
    await check("oidc redirect", ["oidc-redirect"], { ...NONE, extraHost: true });
    // A login host's hidden iframe (keycloak-js): needs its address and origins rewritten, but not
    // the framing flag: a share's own hosts may frame one another.
    await check("login iframe: no patch", ["login-iframe"], { ...NONE, extraHost: true });
    await check("login iframe", ["login-iframe"], { ...NONE, extraHost: true, patch: true });
    // 4. Everything, with the patch.
    const all: Flags = { extraHost: true, patch: true, allowFraming: true, stubWorker: false };
    await check("calls to login host", ["fetch-other", "ws-other"], all);
    await check("absolute assets", ["abs-assets"], all);
    await check("oidc redirect", ["oidc-redirect"], all);
    // 4b. WebSockets to another host, in every way a socket can be hard to carry.
    const sockets: FeatureName[] = [
      "ws-subprotocol",
      "ws-binary",
      "ws-order",
      "ws-server-first",
      "ws-close-code",
      "ws-http-scheme",
      "ws-concurrent",
    ];
    await check("websockets: patch on", sockets, all);
    await check("websockets: hard ones", ["ws-cookie", "ws-origin-check"], all);
    // Web Workers have a WebSocket of their own: blob, classic by URL, module by URL.
    await check(
      "websockets in workers",
      ["ws-worker", "ws-worker-url", "ws-worker-module", "ws-worker-own"],
      all,
    );
    await check("strict CSP", ["csp-self", "fetch-other", "ws-other", "ws-own"], all);
    await absoluteLink(all);
    // 5. The app's own service worker, and the stand-in for it.
    await check("service worker", ["sw-register", "sw-needs-worker"], all);
    await check("service worker", ["sw-register", "sw-needs-worker"], {
      ...all,
      stubWorker: true,
    });

    console.log(`\n${table.join("\n")}\n`);
    expect(
      mismatches,
      `the table in difficult.app/src/features.ts and PeerShare disagree:\n${mismatches.join("\n")}`,
    ).toEqual([]);
    await dirk.tab.context().close();
    await claudia.tab.context().close();
  }, 900_000);
});
