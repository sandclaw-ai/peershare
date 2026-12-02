/**
 * The invitations a receiver accepted, on the home page: two Sharers invite one Guest, who sees
 * both listed, goes back into either without a new invite, and deletes one for ever.
 *
 * Run locally through `local/serve.mjs`, in Chromium: Dirk and Eve are two browser contexts
 * (two IndexedDBs), Claudia a third, kept across her visits.
 */

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type LocalPeerShare, startLocalPeerShare } from "./local-server.js";
import { person, startDirksApp } from "./scenario.js";

let peershare: LocalPeerShare;
let app: Awaited<ReturnType<typeof startDirksApp>>;
let browser: Browser;

beforeAll(async () => {
  app = await startDirksApp();
  peershare = await startLocalPeerShare();
  browser = await chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  peershare?.stop();
  await app?.close();
});

/** A Sharer who shares the app under `service`, and the invite link they make. */
async function sharer(name: string, service: string): Promise<{ tab: Page; link: string }> {
  const { tab } = await person(browser);
  await tab.goto(peershare.sharerUrl.href);
  await tab.getByText("Proxy connected").waitFor({ timeout: 30_000 });
  await tab.getByRole("button", { name: /Stop sharing/ }).waitFor({ timeout: 60_000 });
  await tab.getByLabel("Your name").fill(name);
  await tab.getByLabel("Name", { exact: true }).fill(service);
  await tab.getByLabel("Address", { exact: true }).fill(app.origin);
  await tab.getByRole("button", { name: "Share service" }).click();
  await tab.getByRole("heading", { name: service }).waitFor();
  await tab.getByRole("button", { name: "Invite", exact: true }).first().click();
  const link = await tab.getByLabel("Invite link", { exact: true }).inputValue();
  await tab.keyboard.press("Escape");
  return { tab, link };
}

describe("the invitations a receiver accepted", () => {
  it("lists both Sharers, goes back into either without a new invite, and deletes one for ever", async () => {
    const dirk = await sharer("Dirk", "Dirk's app");
    const eve = await sharer("Eve", "Eve's app");
    const claudia = (await person(browser)).tab;
    const home = peershare.sharerUrl.origin;
    const inside = claudia.getByRole("button", { name: /Close session/ });

    // Nothing accepted yet: no card.
    await claudia.goto(`${home}/`);
    await claudia.getByRole("heading", { name: "Share your first service" }).waitFor();
    expect(await claudia.getByText("Invitations you accepted").count()).toBe(0);

    // Accepts Dirk's invite, then Eve's. Eve's page does not drop her into Dirk's session.
    await claudia.goto(dirk.link);
    await claudia.getByRole("button", { name: /Join Dirk/ }).click();
    await inside.waitFor({ timeout: 60_000 });
    await claudia.goto(eve.link);
    await claudia.getByRole("button", { name: /Join Eve/ }).waitFor({ timeout: 30_000 });
    await claudia.getByRole("button", { name: /Join Eve/ }).click();
    await inside.waitFor({ timeout: 60_000 });

    // The home page lists both, newest first.
    await claudia.goto(`${home}/`);
    const card = claudia.getByLabel("Invitations you accepted");
    await card.waitFor();
    await expect.poll(() => card.getByRole("listitem").count()).toBe(2);
    expect(await card.getByRole("listitem").first().innerText()).toContain("Eve");

    // Dirk's invite is spent, and Claudia's current session is Eve's: Open still gets her into
    // Dirk's, with the key she was accepted with.
    await card.getByRole("link", { name: "Open Dirk's services" }).click();
    await inside.waitFor({ timeout: 60_000 });
    expect(await claudia.getByText("This invite was already used").count()).toBe(0);
    await claudia
      .frameLocator('iframe[title^="Dirk"]')
      .getByText("hello from Dirk's app")
      .waitFor({ timeout: 60_000 });

    // Delete Eve's for ever: asked first; then only Dirk's is left, also after a reload.
    await claudia.goto(`${home}/`);
    await claudia.getByRole("button", { name: "Delete Eve's invitation" }).click();
    await claudia.getByText(/Delete Eve's invitation for ever\?/).waitFor();
    await claudia.getByRole("button", { name: "Keep it" }).click();
    const listed = () =>
      claudia.getByLabel("Invitations you accepted").getByRole("listitem").count();
    await expect.poll(listed).toBe(2);
    await claudia.getByRole("button", { name: "Delete Eve's invitation" }).click();
    await claudia.getByRole("button", { name: "Delete for ever" }).click();
    await expect.poll(listed).toBe(1);
    await claudia.reload();
    await expect.poll(listed).toBe(1);
    expect(
      await claudia.evaluate(() =>
        JSON.parse(localStorage.getItem("peershare:invitations") ?? "[]"),
      ),
    ).toHaveLength(1);

    // The key is gone from this browser too, not only the list's entry.
    const stored = await claudia.evaluate(
      () =>
        new Promise<string[]>((done) => {
          const open = indexedDB.open("peershare");
          open.onsuccess = () => {
            const keys = open.result
              .transaction("state", "readonly")
              .objectStore("state")
              .getAllKeys();
            keys.onsuccess = () =>
              done(keys.result.map(String).filter((k) => k.startsWith("guest:")));
          };
        }),
    );
    expect(stored).toHaveLength(1);
    // Deleted means gone: Eve's old link is a spent invite, and there is no key to come back with.
    await claudia.goto(eve.link);
    await claudia.getByRole("button", { name: /Join Eve/ }).click();
    await claudia.getByText("This invite was already used").waitFor({ timeout: 60_000 });

    // Dirk's is still there.
    await claudia.goto(`${home}/`);
    await claudia.getByLabel("Invitations you accepted").getByText("Dirk").waitFor();

    await dirk.tab.context().close();
    await eve.tab.context().close();
    await claudia.context().close();
  }, 300_000);
});
