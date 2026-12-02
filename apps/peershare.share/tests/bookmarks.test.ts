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
