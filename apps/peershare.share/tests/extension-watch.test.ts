import { describe, expect, it } from "vitest";
import { findExtension, watchForExtension } from "../src/browser/extension.js";
import { EXTENSION_CHANNEL, EXTENSION_PROTOCOL } from "../src/public/extension.js";

/** A window with only what the extension's handshake uses, and a content script that can load late. */
function fakeWindow() {
  const listeners = new Set<(e: MessageEvent) => void>();
  const win = {
    location: { origin: "https://page.example" },
    addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.delete(fn),
    posted: [] as unknown[],
    postMessage(data: unknown) {
      win.posted.push(data);
      // The content script, once it is there, answers a `connect`.
      const message = data as { type?: string; id?: string };
      if (win.contentScript && message.type === "connect") win.announce("connected", message.id);
    },
    contentScript: false,
    announce(type: string, id?: string, override: Record<string, unknown> = {}) {
      const channel = new MessageChannel();
      const event = {
        source: win,
        data: {
          channel: EXTENSION_CHANNEL,
          protocol: EXTENSION_PROTOCOL,
          version: "9.9.9",
          type,
          id,
          ...override,
        },
        ports: type === "connected" ? [channel.port2] : [],
      } as unknown as MessageEvent;
      for (const fn of [...listeners]) fn(event);
    },
  };
  return win;
}

describe("an extension that starts after the page", () => {
  it("is not there for findExtension, then found by the watch when it announces itself", async () => {
    const win = fakeWindow();
    expect(await findExtension({ win: win as unknown as Window, timeoutMs: 20 })).toBeUndefined();

    const found: string[] = [];
    const stop = watchForExtension((relay) => found.push(relay.version), {
      win: win as unknown as Window,
    });
    // The content script is started in the open tab: it answers, and says `ready`.
    win.contentScript = true;
    win.announce("ready");
    await new Promise((r) => setTimeout(r, 50));
    expect(found).toEqual(["9.9.9"]);

    // An update announces itself again: found again, so the page uses the new copy.
    win.announce("ready");
    await new Promise((r) => setTimeout(r, 50));
    expect(found).toEqual(["9.9.9", "9.9.9"]);

    stop();
    win.announce("ready");
    await new Promise((r) => setTimeout(r, 50));
    expect(found).toHaveLength(2);
  });

  it("ignores a `ready` of another channel or protocol", async () => {
    const win = fakeWindow();
    win.contentScript = true;
    const found: string[] = [];
    watchForExtension((relay) => found.push(relay.version), { win: win as unknown as Window });
    win.announce("ready", undefined, { channel: "someone-else" });
    win.announce("ready", undefined, { protocol: EXTENSION_PROTOCOL + 1 });
    await new Promise((r) => setTimeout(r, 50));
    // Nothing was asked of the extension, and nothing was found.
    expect(win.posted).toEqual([]);
    expect(found).toEqual([]);
  });
});
