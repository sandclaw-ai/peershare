import { describe, expect, it } from "vitest";
import {
  ANSWER_KEPT_MS,
  HostRequests,
  type HostRequestsEnv,
  MAX_PENDING_PER_GUEST,
  MUTE_AFTER_DENIALS,
} from "../src/internal/host-requests.js";
import { requestedOrigin } from "../src/public/hosts.js";

function setup(options: { targets?: string[]; accepts?: (t: string) => string | undefined } = {}) {
  let now = 1_000_000;
  const added: { serviceId: string; target: string; patch: boolean }[] = [];
  const checked: string[] = [];
  let notified = 0;
  const env: HostRequestsEnv = {
    service: (id) =>
      id === "shop"
        ? {
            name: "Shop",
            targets: options.targets ?? ["http://shop.localhost:3000"],
            accepts: options.accepts ?? (() => undefined),
          }
        : undefined,
    add: async (serviceId, target, patch) => void added.push({ serviceId, target, patch }),
    check: async (_id, target) => {
      checked.push(target);
      return { state: "done", answers: true, status: 200, title: "Admin console", ms: 3 };
    },
    notify: () => void notified++,
    now: () => now,
  };
  return {
    requests: new HostRequests(env),
    added,
    checked,
    notified: () => notified,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("requestedOrigin", () => {
  it("keeps only host and port", () => {
    expect(requestedOrigin(" http://localhost:8080/api/x?y=1#z ")).toBe("http://localhost:8080");
    expect(requestedOrigin("https://api.dev.localhost")).toBe("https://api.dev.localhost");
  });
  it.each(["", "localhost:8080", "ftp://x", "javascript:alert(1)", "http://u:p@localhost:1"])(
    "refuses %j",
    (text) => expect(requestedOrigin(text)).toBeUndefined(),
  );
});

describe("a Guest's request for one more address", () => {
  it("is pending until the Sharer answers, and contacts nothing", () => {
    const { requests, checked } = setup();
    expect(requests.ask("claudia", "shop", "http://localhost:8080/anything")).toEqual({
      status: "pending",
    });
    expect(requests.pending()).toMatchObject([
      {
        serviceId: "shop",
        serviceName: "Shop",
        target: "http://localhost:8080",
        peerIds: ["claudia"],
      },
    ]);
    // The Guest sees it is open, and nothing else about the address.
    expect(requests.of("claudia")).toMatchObject([
      { target: "http://localhost:8080", status: "pending" },
    ]);
    expect(checked).toEqual([]);
  });

  it("is refused for an unknown service, a non-address, and what the kind would not accept", () => {
    const { requests } = setup({
      accepts: (t) => (t.includes("evil") ? "needs-domain" : undefined),
    });
    expect(requests.ask("c", "nope", "http://localhost:1")).toEqual({
      status: "refused",
      reason: "unknown-service",
    });
    expect(requests.ask("c", "shop", "localhost:1")).toEqual({
      status: "refused",
      reason: "not-an-address",
    });
    expect(requests.ask("c", "shop", "https://evil.example")).toEqual({
      status: "refused",
      reason: "needs-domain",
    });
    expect(requests.pending()).toEqual([]);
  });

  it("is answered at once when the address is already the Service's", () => {
    const { requests } = setup({
      targets: ["http://shop.localhost:3000", "http://auth.localhost:4000/x"],
    });
    expect(requests.ask("c", "shop", "http://auth.localhost:4000")).toEqual({ status: "allowed" });
    expect(requests.pending()).toEqual([]);
  });

  it("is one card for the same address asked by two Guests", () => {
    const { requests } = setup();
    requests.ask("claudia", "shop", "http://localhost:8080");
    requests.ask("eve", "shop", "http://localhost:8080/");
    expect(requests.pending()).toHaveLength(1);
    expect(requests.pending()[0]?.peerIds).toEqual(["claudia", "eve"]);
  });

  it("is limited per Guest", () => {
    const { requests } = setup();
    for (let i = 0; i < MAX_PENDING_PER_GUEST; i++)
      expect(requests.ask("c", "shop", `http://localhost:${9000 + i}`).status).toBe("pending");
    expect(requests.ask("c", "shop", "http://localhost:9999")).toEqual({
      status: "refused",
      reason: "too-many-requests",
    });
    // Another Guest is not held back by it.
    expect(requests.ask("eve", "shop", "http://localhost:9999").status).toBe("pending");
  });

  it("is allowed: the address becomes the Service's, with the switch the Sharer chose", async () => {
    const { requests, added } = setup();
    requests.ask("claudia", "shop", "http://localhost:8080");
    const [request] = requests.pending();
    expect(await requests.allow(request?.id ?? "", true)).toBe(true);
    expect(added).toEqual([{ serviceId: "shop", target: "http://localhost:8080", patch: true }]);
    expect(requests.pending()).toEqual([]);
    expect(requests.of("claudia")).toMatchObject([
      { target: "http://localhost:8080", status: "allowed" },
    ]);
    // Once only.
    expect(await requests.allow(request?.id ?? "", false)).toBe(false);
  });

  it("is declined, and a Guest declined too often is muted", () => {
    const { requests } = setup();
    for (let i = 0; i < MUTE_AFTER_DENIALS; i++) {
      requests.ask("c", "shop", `http://localhost:${9000 + i}`);
      expect(requests.deny(requests.pending()[0]?.id ?? "")).toBe(true);
    }
    expect(requests.of("c").map((r) => r.status)).toEqual(["denied", "denied", "denied"]);
    expect(requests.ask("c", "shop", "http://localhost:9100")).toEqual({ status: "muted" });
  });

  it("contacts the address only when the Sharer asks for a check", async () => {
    const { requests, checked } = setup();
    requests.ask("c", "shop", "http://localhost:8080");
    const id = requests.pending()[0]?.id ?? "";
    const done = requests.check(id);
    expect(requests.pending()[0]?.check).toEqual({ state: "checking" });
    await done;
    expect(checked).toEqual(["http://localhost:8080"]);
    expect(requests.pending()[0]?.check).toMatchObject({ answers: true, title: "Admin console" });
  });

  it("is forgotten with its Service, and the answer is kept only for a while", async () => {
    const { requests, advance } = setup();
    requests.ask("c", "shop", "http://localhost:8080");
    requests.dropService("shop");
    expect(requests.pending()).toEqual([]);

    requests.ask("c", "shop", "http://localhost:8081");
    requests.deny(requests.pending()[0]?.id ?? "");
    expect(requests.of("c")).toHaveLength(1);
    advance(ANSWER_KEPT_MS + 1);
    expect(requests.of("c")).toEqual([]);
  });
});

describe("the route Guests call", () => {
  it("answers members only: a request with no proven peer is refused", async () => {
    const { SharerManager } = await import("../src/internal/sharer.manager.js");
    const sharer = new SharerManager(
      { load: async () => undefined, save: async () => {} },
      () => new Map(),
    );
    await sharer.ready;
    const mount = sharer.mount();
    for (const method of ["GET", "POST"]) {
      const response = await mount(
        new Request("http://hub/s/__requests", {
          method,
          ...(method === "POST"
            ? { body: JSON.stringify({ serviceId: "a", target: "http://x:1" }) }
            : {}),
        }),
      );
      expect(response.status).toBe(403);
    }
    expect(sharer.pendingRequests()).toEqual([]);
  });
});
