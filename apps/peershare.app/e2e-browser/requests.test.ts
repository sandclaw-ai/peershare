/**
 * A Guest asks the Sharer to also share an address, in Chromium: the Difficult App's page calls a
 * backend (`api.difficult.localhost`) that the Sharer did not share. The Guest's page notices the
 * failed call and offers to ask; the Sharer's page shows the request, with the full "Fix links and
 * live connections" switch; allowed, the service has the address as if it had been listed, and the
 * Guest's page works. A second request is declined, and the Guest is told.
 *
 * The app's three names do not resolve in the browsers (as on a real Guest's computer), so a call
 * PeerShare does not carry has nowhere to go.
 */

import { type DifficultApp, startDifficultApp } from "@statewalker/difficult.app";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type LocalPeerShare, startLocalPeerShare } from "./local-server.js";
import { openMoreOptions, person } from "./scenario.js";

let peershare: LocalPeerShare;
let app: DifficultApp;
let browser: Browser;

beforeAll(async () => {
  app = await startDifficultApp({ features: ["api-host"] });
  peershare = await startLocalPeerShare();
  browser = await chromium.launch({
    args: [
      "--host-resolver-rules=MAP shop.difficult.localhost ~NOTFOUND, MAP auth.difficult.localhost ~NOTFOUND, MAP api.difficult.localhost ~NOTFOUND",
    ],
  });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  peershare?.stop();
  await app?.close();
});

describe("a Guest asks the Sharer to also share an address", () => {
  it("is offered the address its page could not reach; the Sharer allows it, with the switch; the page then works", async () => {
    const dirk = (await person(browser)).tab;
    await dirk.goto(peershare.sharerUrl.href);
    await dirk.getByText("Proxy connected").waitFor({ timeout: 30_000 });
    await dirk.getByRole("button", { name: /Stop sharing/ }).waitFor({ timeout: 60_000 });
    await dirk.getByLabel("Your name").fill("Dirk");
    await dirk.getByLabel("Name", { exact: true }).fill("Difficult");
    await dirk.getByLabel("Address", { exact: true }).fill(app.shopOrigin);
    await dirk.getByRole("button", { name: "Share service" }).click();
    await dirk.getByRole("heading", { name: "Difficult" }).waitFor();
    await dirk.getByRole("button", { name: "Invite", exact: true }).first().click();
    const link = await dirk.getByLabel("Invite link", { exact: true }).inputValue();
    await dirk.keyboard.press("Escape");

    const claudia = (await person(browser)).tab;
    await claudia.goto(link);
    await claudia.getByRole("button", { name: /Join Dirk/ }).click();
    const shown = claudia.frameLocator('iframe[title^="Difficult"]');

    // The page's call to the backend fails for the Guest, and the Guest is offered to ask.
    await shown.locator("#results[data-done]").waitFor({ timeout: 60_000 });
    expect(await shown.locator('[data-feature="api-host"]').getAttribute("data-status")).toBe(
      "fail",
    );
    const apiHost = new URL(app.apiOrigin).host;
    await claudia.getByText(new RegExp(`This page tried to reach ${apiHost}`)).waitFor({
      timeout: 30_000,
    });
    await claudia.getByRole("button", { name: /Ask Dirk to share it/ }).click();
    await claudia.getByText(/Waiting for their answer/).waitFor();

    // Dirk's page shows it: who, for which service, the address. Nothing was contacted yet.
    const requests = dirk.getByLabel("Requests for more addresses");
    await requests.waitFor({ timeout: 30_000 });
    await requests.getByText(/asks you to also share an address of Difficult/).waitFor();
    await requests.getByText(app.apiOrigin).waitFor();
    await requests.getByText(/everyone you invited to Difficult/).waitFor();
    // He looks (his own click), and the backend answers.
    await requests.getByRole("button", { name: /Check what's there/ }).click();
    await requests.getByText(/Answers with HTTP 404/).waitFor({ timeout: 30_000 });
    // The URL patch is his decision, with its full words: off until he turns it on.
    const patch = requests.getByRole("switch");
    expect(await patch.getAttribute("aria-checked")).toBe("false");
    // Its exact words are under "Technical details", closed until asked for.
    await requests.getByRole("button", { name: /Technical details/ }).click();
    await requests.getByText(/runs with the page's own rights/).waitFor();
    await patch.click();
    await requests.getByRole("button", { name: "Allow" }).click();
    await requests.waitFor({ state: "detached", timeout: 10_000 });

    // The Guest is told, and the page reloads onto the new host and works.
    await claudia.getByText(new RegExp(`Dirk shared ${apiHost}`)).waitFor({ timeout: 30_000 });
    await expect
      .poll(
        async () =>
          shown
            .locator('[data-feature="api-host"]')
            .getAttribute("data-status", { timeout: 1_000 })
            .catch(() => ""),
        { timeout: 60_000 },
      )
      .toBe("pass");

    // As if Dirk had listed it: it is in the service's other addresses, and the switch is on.
    await dirk.getByRole("button", { name: "More for Difficult" }).click();
    await dirk.getByRole("menuitem", { name: "Edit" }).click();
    const dialog = dirk.getByRole("dialog");
    await openMoreOptions(dialog);
    expect(
      await dialog.getByLabel("Other addresses of this app (optional)").inputValue(),
    ).toContain(app.apiOrigin);
    expect(
      await dialog
        .getByRole("switch", { name: /Fix logins and links/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await dirk.keyboard.press("Escape");

    // A second request, declined: the Guest is told, and nothing is added.
    await claudia.getByRole("button", { name: /Ask Dirk to share another address/ }).click();
    await claudia.getByLabel("Address to ask for").fill("http://localhost:9/whatever");
    await claudia.getByRole("button", { name: /Ask Dirk to share it/ }).click();
    await requests.waitFor({ timeout: 30_000 });
    await requests.getByText("http://localhost:9").waitFor();
    await requests.getByRole("button", { name: "Deny" }).click();
    await claudia.getByText(/Dirk declined to share localhost:9/).waitFor({ timeout: 30_000 });

    await dirk.context().close();
    await claudia.context().close();
  }, 300_000);
});
