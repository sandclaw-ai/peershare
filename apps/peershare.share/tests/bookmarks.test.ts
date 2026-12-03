import { describe, expect, it } from "vitest";
import { SharerManager } from "../src/internal/sharer.manager.js";
import {
  addressPath,
  formatBookmarks,
  parseBookmarks,
  type SharedCatalogEntry,
} from "../src/public/bookmarks.js";
import type { UpstreamKind } from "../src/public/extension-points.js";

describe("addressPath", () => {
  it.each([
    ["http://shop.localhost/a/b?x=1#y", "/a/b?x=1#y"],
    ["  /a/b ", "/a/b"],
    ["a/b", "/a/b"],
    ["//evil.example/x", "/evil.example/x"],
    ["\\\\evil.example\\x", "/evil.example/x"],
    ["https://shop.localhost//evil.example", "/evil.example"],
  ])("%s → %s", (input, path) => expect(addressPath(input)).toBe(path));

  it.each(["", "   ", "file:///etc/passwd"])("refuses %j", (input) =>
    expect(addressPath(input)).toBeUndefined(),
  );
});

describe("parseBookmarks", () => {
  it("reads labels, bare paths and full URLs of the Service", () => {
    const text = "Orders | /orders\n\n/help\nSubs | http://shop.localhost/account/subs";
    const { bookmarks, invalid } = parseBookmarks(text, "http://shop.localhost");
    expect(invalid).toEqual([]);
    expect(bookmarks).toEqual([
      { label: "Orders", path: "/orders" },
      { label: "/help", path: "/help" },
      { label: "Subs", path: "/account/subs" },
    ]);
    expect(parseBookmarks(formatBookmarks(bookmarks), "").bookmarks).toEqual(bookmarks);
  });

  it("drops the target's own path, and refuses another site's URL", () => {
    expect(
      parseBookmarks("http://host.localhost/wiki/page", "http://host.localhost/wiki/").bookmarks,
    ).toEqual([{ label: "/page", path: "/page" }]);
    expect(parseBookmarks("https://other.example/x", "http://shop.localhost").invalid).toEqual([
      "https://other.example/x",
    ]);
  });
});

describe("the catalog Guests read", () => {
  it("carries a Service's Bookmarks, until the Sharer clears them", async () => {
    const sharer = new SharerManager(
      { load: async () => undefined, save: async () => {} },
      // A kind that accepts any target; the Probe's request is answered at once.
      () =>
        new Map([
          [
            "direct",
            {
              check: () => ({ ok: true }),
              create: () => async () => new Response("ok"),
            } as unknown as UpstreamKind,
          ],
        ]),
    );
    await sharer.ready;
    const draft = { name: "Shop", kind: "direct", target: "https://shop.example" };
    const bookmarks = [{ label: "Orders", path: "/orders" }];
    await sharer.add({ ...draft, bookmarks });
    const catalog = async () =>
      (await sharer.mount()(new Request("http://hub/s/"))).json() as Promise<SharedCatalogEntry[]>;
    expect((await catalog())[0]?.bookmarks).toEqual(bookmarks);

    // A caller that does not know the field keeps them.
    await sharer.edit("shop", draft);
    expect((await catalog())[0]?.bookmarks).toEqual(bookmarks);
    await sharer.edit("shop", { ...draft, bookmarks: [] });
    expect((await catalog())[0]).not.toHaveProperty("bookmarks");
  });
});

describe("a service with several hosts", () => {
  /** A kind whose upstream says which target and path it got. */
  function sharerWith(html = false) {
    const seen: string[] = [];
    const sockets: string[] = [];
    const kind = {
      check: (t: string) =>
        t.startsWith("http") ? { ok: true } : { ok: false, reason: "not-http" },
      create: (target: string) => async (request: Request) => {
        const url = new URL(request.url);
        seen.push(`${target} ${url.pathname}${url.search}`);
        if (request.method === "POST") seen.push(`${target} body=${await request.text()}`);
        return html
          ? new Response(
              "<!doctype html><html><head><title>x</title></head><body>hi</body></html>",
              {
                headers: { "content-type": "text/html", "content-length": "5" },
              },
            )
          : new Response(`${target}${url.pathname}`);
      },
      socket: (target: string, path: string) => {
        sockets.push(`${target} ${path}`);
        return {} as WebSocket;
      },
    };
    const sharer = new SharerManager(
      { load: async () => undefined, save: async () => {} },
      () => new Map([["direct", kind as unknown as UpstreamKind]]),
    );
    return { sharer, seen, sockets };
  }
  const draft = {
    name: "Shop",
    kind: "direct",
    target: "https://shop.example",
    extraTargets: ["https://auth.example"],
  };

  it("sends a request to the host its prefix names, and only to listed hosts", async () => {
    const { sharer, seen } = sharerWith();
    await sharer.ready;
    await sharer.add(draft);
    const mount = sharer.mount();
    seen.length = 0;
    const get = async (path: string) =>
      (await mount(new Request(`http://hub/s/shop${path}`))).status;
    expect(await get("/orders?a=1")).toBe(200);
    expect(await get("/__peershare/h1/login?next=x")).toBe(200);
    expect(await get("/__peershare/h2/x")).toBe(404);
    expect(seen.filter((l) => !l.endsWith(" /")).sort()).toEqual([
      "https://auth.example /login?next=x",
      "https://shop.example /orders?a=1",
    ]);
  });

  it("sends a POST body to the other host too", async () => {
    const { sharer, seen } = sharerWith();
    await sharer.ready;
    await sharer.add(draft);
    seen.length = 0;
    const response = await sharer.mount()(
      new Request("http://hub/s/shop/__peershare/h1/token", { method: "POST", body: "a=1" }),
    );
    expect(response.status).toBe(200);
    expect(seen).toContain("https://auth.example body=a=1");
  });

  it("opens a socket at the host its prefix names", async () => {
    const { sharer, sockets } = sharerWith();
    await sharer.ready;
    await sharer.add(draft);
    const entry = (
      sharer as unknown as { entries(): { socket(p: string, q: string[]): unknown }[] }
    ).entries()[0];
    entry?.socket("/live", []);
    entry?.socket("/__peershare/h1/events", []);
    expect(sockets).toEqual(["https://shop.example /live", "https://auth.example /events"]);
    expect(() => entry?.socket("/__peershare/h5/x", [])).toThrow();
  });

  it("publishes the hosts' origins to Guests: all of them, the first its own", async () => {
    const { sharer } = sharerWith();
    await sharer.ready;
    await sharer.add(draft);
    await sharer.add({ name: "Solo", kind: "direct", target: "https://solo.example" });
    const catalog = (await (
      await sharer.mount()(new Request("http://hub/s/"))
    ).json()) as SharedCatalogEntry[];
    expect(catalog.find((c) => c.id === "shop")?.origins).toEqual([
      "https://shop.example",
      "https://auth.example",
    ]);
    expect(catalog.find((c) => c.id === "solo")?.origins).toEqual(["https://solo.example"]);
  });

  it("passes a page through unread, whatever is switched on; the house rules go to Guests in the catalog", async () => {
    const { sharer } = sharerWith(true);
    await sharer.ready;
    await sharer.add({ ...draft, patch: true, stubServiceWorker: true, allowFraming: true });
    const page = async (path: string) =>
      (await sharer.mount()(new Request(`http://hub/s/shop${path}`))).text();
    // The app's own text: no script tag, nothing rewritten. That is the Guest's side's work.
    const original = "<!doctype html><html><head><title>x</title></head><body>hi</body></html>";
    expect(await page("/")).toBe(original);
    expect(await page("/__peershare/h1/")).toBe(original);

    const catalog = async () =>
      (
        (await (await sharer.mount()(new Request("http://hub/s/"))).json()) as SharedCatalogEntry[]
      )[0];
    expect((await catalog())?.rules).toEqual({
      allowFraming: true,
      patch: true,
      stubServiceWorker: true,
    });
    // Switched off while sharing: the next catalog says so. A caller that omits it keeps it on.
    await sharer.edit("shop", { ...draft });
    expect((await catalog())?.rules).toMatchObject({ patch: true });
    await sharer.edit("shop", {
      ...draft,
      patch: false,
      stubServiceWorker: false,
      allowFraming: false,
    });
    const off = await catalog();
    // No house rule on: no `rules` at all.
    expect(off).not.toHaveProperty("rules");
  });

  it("refuses an extra address its kind does not accept", async () => {
    const { sharer } = sharerWith();
    await sharer.ready;
    expect(await sharer.add({ ...draft, extraTargets: ["ftp://x"] })).toEqual({
      ok: false,
      reason: "extra-target: not-http",
    });
  });
});
