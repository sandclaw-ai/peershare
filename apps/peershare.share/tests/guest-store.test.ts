import { generateKeyPair } from "@libp2p/crypto/keys";
import { describe, expect, it } from "vitest";
import { memoryGuestStore } from "../src/node/index.js";

async function identity(sharerPeerId: string, sharerName: string) {
  return {
    privateKey: await generateKeyPair("Ed25519"),
    sharerPeerId,
    sharerName,
    relayAddrs: [],
  };
}

describe("a Guest's identities, one per Sharer", () => {
  it("keeps both when invites of two Sharers are accepted, and the last is the one in use", async () => {
    const store = memoryGuestStore();
    await store.save(await identity("A", "Dirk"));
    await store.save(await identity("B", "Eve"));
    expect((await store.load("A"))?.sharerName).toBe("Dirk");
    expect((await store.load("B"))?.sharerName).toBe("Eve");
    // What a page without an invite resumes.
    expect((await store.load())?.sharerPeerId).toBe("B");
  });

  it("forgets one without touching the other", async () => {
    const store = memoryGuestStore();
    await store.save(await identity("A", "Dirk"));
    await store.save(await identity("B", "Eve"));
    await store.clear("A");
    expect(await store.load("A")).toBeUndefined();
    expect((await store.load("B"))?.sharerName).toBe("Eve");
    // Clearing the one in use leaves none in use, and the other still there to be opened by its link.
    await store.clear();
    expect(await store.load()).toBeUndefined();
  });
});
