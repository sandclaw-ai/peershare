/**
 * The Guest's screen, wired. The real Guest needs a mesh, which jsdom
 * cannot host; here a stand-in PeerShare answers at the views' seam (the
 * model and the commands). The real one is tested in @statewalker/peershare.
 */

import {
  CloseSession,
  createRuntime,
  type GuestState,
  Join,
  ListSharedServices,
  type PeerShareSnapshot,
  peershareModelSlot,
} from "@statewalker/peershare.share";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuestScreen, PeerShareProvider } from "../src/connected/index.js";

afterEach(cleanup);

/** `answer`: what Join says; a refused or unreachable Join leaves the Guest at "no-link". */
function standInPeerShare(answer: GuestState["stage"] = "joined") {
  const rt = createRuntime();
  let snapshot: PeerShareSnapshot = {
    sharer: { name: "", services: [] },
    sharing: { sharing: false },
    guests: [],
    guest: { stage: "no-link" },
    requests: [],
  };
  const listeners = new Set<() => void>();
  const setGuest = (guest: GuestState) => {
    snapshot = { ...snapshot, guest };
    for (const l of listeners) l();
  };
  rt.slots.provide(peershareModelSlot, {
    getSnapshot: () => snapshot,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });
  const joined = vi.fn(async ({ link }: { link: string }) => {
    void link;
    const state: GuestState = { stage: answer, sharerName: "Dirk", sharerPeerId: "12D3KooWDirk" };
    if (answer === "joined") setGuest(state);
    return state;
  });
  rt.commands.listen(Join, (cmd) => joined(cmd.payload));
  let catalog = [
    {
      id: "foo",
      name: "fooService",
      isDefault: true,
      paused: false,
      bookmarks: [{ label: "Orders", path: "/account/orders" }],
    },
    { id: "wiki", name: "Team wiki", isDefault: false, paused: true },
  ];
  const setCatalog = (next: typeof catalog) => {
    catalog = next;
  };
  rt.commands.listen(ListSharedServices, () => Promise.resolve(catalog));
  const closed = vi.fn(async () => {
    setGuest({ stage: "no-link" });
    return { stage: "no-link" } as GuestState;
  });
  rt.commands.listen(CloseSession, () => closed());
  return { rt, joined, closed, setGuest, setCatalog };
}

describe("GuestScreen", () => {
  it("opens a pasted address or a Bookmark inside the Service", async () => {
    const { rt } = standInPeerShare();
    const frameFor = vi.fn((_service: { id: string }, path?: string) => ({
      srcDoc: path ?? "start",
    }));
    render(
      <PeerShareProvider rt={rt}>
        <GuestScreen
          link="https://x/invite#join=x&from=Dirk"
          sharerName="Dirk"
          frameFor={frameFor}
        />
      </PeerShareProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Join Dirk/ }));
    });
    const field = await screen.findByLabelText("Address");
    fireEvent.change(field, { target: { value: "http://shop.localhost/tenant/maps?x=1#y" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(frameFor.mock.lastCall?.[1]).toBe("/tenant/maps?x=1#y");

    fireEvent.click(screen.getByRole("button", { name: "Orders" }));
    expect(frameFor.mock.lastCall?.[1]).toBe("/account/orders");
  });

  it("lands on the launch page, shows bookmarks inside their share's tab, and writes an opened page in the address bar", async () => {
    const { rt, setCatalog } = standInPeerShare();
    setCatalog([
      {
        id: "shop",
        name: "Shop",
        isDefault: true,
        paused: false,
        bookmarks: [
          { label: "Orders", path: "/orders" },
          { label: "Cart", path: "/cart" },
        ],
        launch: "/orders",
        origins: ["http://shop.x.localhost", "http://auth.x.localhost:8443"],
      } as never,
      {
        id: "docs",
        name: "Docs",
        isDefault: false,
        paused: false,
        bookmarks: [{ label: "Guide", path: "/guide" }],
        origins: ["http://docs.x.localhost:8080"],
      } as never,
    ]);
    const frameFor = vi.fn((_service: { id: string }, path?: string) => ({
      srcDoc: path ?? "start",
    }));
    render(
      <PeerShareProvider rt={rt}>
        <GuestScreen
          link="https://x/invite#join=x&from=Dirk"
          sharerName="Dirk"
          frameFor={frameFor}
        />
      </PeerShareProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Join Dirk/ }));
    });
    // The first page is the launch page.
    await screen.findByRole("tab", { name: "Shop" });
    expect(frameFor.mock.lastCall?.[1]).toBe("/orders");
    // The open share's bookmarks are in the strip, the other share's are not.
    expect(screen.getByRole("button", { name: /Cart/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Guide" })).toBeNull();

    // A bookmark opens its page and writes its full address into the bar.
    fireEvent.click(screen.getByRole("button", { name: /Cart/ }));
    expect(frameFor.mock.lastCall?.[1]).toBe("/cart");
    expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(
      "http://shop.x.localhost/cart",
    );

    // A full address of the other share activates that share and opens it there.
    fireEvent.change(screen.getByLabelText("Address"), {
      target: { value: "http://docs.x.localhost:8080/guide?q=1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("tab", { name: "Docs" }).getAttribute("aria-selected")).toBe("true");
    expect(frameFor.mock.lastCall?.[0]).toMatchObject({ id: "docs" });
    expect(frameFor.mock.lastCall?.[1]).toBe("/guide?q=1");

    // ...and a host no share has is said so, nothing opened.
    fireEvent.change(screen.getByLabelText("Address"), {
      target: { value: "http://elsewhere.example/x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByText(/None of the shared services has that address/)).toBeTruthy();
    // The page open is still the one before.
    expect(frameFor.mock.lastCall?.[0]).toMatchObject({ id: "docs" });
    expect(frameFor.mock.lastCall?.[1]).toBe("/guide?q=1");
  });

  it("Join sends the link; the Viewer then lists Dirk's Services; Close session ends it", async () => {
    const { rt, joined, closed } = standInPeerShare();
    render(
      <PeerShareProvider rt={rt}>
        <GuestScreen
          link="https://tools.sandclaw.ai/peer-share/invite#join=x&from=Dirk"
          sharerName="Dirk"
        />
      </PeerShareProvider>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Join Dirk/ }));
    });
    expect(joined).toHaveBeenCalledWith({
      link: "https://tools.sandclaw.ai/peer-share/invite#join=x&from=Dirk",
    });
    expect(await screen.findByText(/Team wiki/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Close session/ }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Close and forget" }));
    });
    expect(closed).toHaveBeenCalled();
    // The invite was used up and this browser forgot it: no Join button, a page that says so.
    expect(await screen.findByText("Session closed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join Dirk/ })).toBeNull();
  });

  it.each([
    ["invite-used", /This invite was already used/],
    ["machine-offline", /Dirk's computer isn't answering/],
  ] as const)(
    "a Join that does not get in (%s) says why, and opens no Viewer",
    async (stage, what) => {
      const { rt } = standInPeerShare(stage);
      render(
        <PeerShareProvider rt={rt}>
          <GuestScreen link="https://x/peer-share/invite#join=x&from=Dirk" sharerName="Dirk" />
        </PeerShareProvider>,
      );

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /Join Dirk/ }));
      });
      expect(await screen.findByText(what)).toBeTruthy();
      expect(screen.queryByText(/Team wiki/)).toBeNull();
    },
  );

  it("when Dirk revokes her, the Viewer says so in place of his services, and the tab title too", async () => {
    const { rt, setGuest } = standInPeerShare();
    document.title = "PeerShare";
    render(
      <PeerShareProvider rt={rt}>
        <GuestScreen link="https://x/invite#join=x&from=Dirk" sharerName="Dirk" />
      </PeerShareProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Join Dirk/ }));
    });

    await act(async () => {
      setGuest({ stage: "revoked", sharerName: "Dirk", sharerPeerId: "12D3KooWDirk" });
    });

    expect(screen.getByText("Dirk removed your access")).toBeTruthy();
    expect(screen.queryByTitle(/shared by Dirk/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Close session/ })).toBeNull();
    expect(document.title).toBe("Access removed · PeerShare");
  });

  it("when Dirk's list changes, the Viewer reads it again", async () => {
    const { rt, setGuest, setCatalog } = standInPeerShare();
    render(
      <PeerShareProvider rt={rt}>
        <GuestScreen link="https://x/invite#join=x&from=Dirk" sharerName="Dirk" />
      </PeerShareProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Join Dirk/ }));
    });
    expect(screen.queryByRole("tab", { name: "Notes" })).toBeNull();
    setCatalog([
      { id: "foo", name: "fooService", isDefault: true, paused: false },
      { id: "notes", name: "Notes", isDefault: false, paused: false },
    ]);
    await act(async () => {
      setGuest({ stage: "joined", sharerName: "Dirk", sharerPeerId: "x", catalogVersion: 1 });
    });
    expect(screen.getByRole("tab", { name: "Notes" })).toBeTruthy();
  });

  it("the share link sits beside the invite page: /peer-share/invite → /peer-share/", async () => {
    const { rt } = standInPeerShare();
    render(
      <PeerShareProvider rt={rt}>
        <GuestScreen
          link="https://x.example/peer-share/invite#join=x&from=Dirk"
          sharerName="Dirk"
        />
      </PeerShareProvider>,
    );
    expect(screen.getByRole("link", { name: /Share your own/ }).getAttribute("href")).toBe(
      "/peer-share/",
    );
  });
});
