import { describe, expect, it } from "vitest";
import { createTraffic, pathOnly } from "../src/public/traffic.js";

const e = (host: string, status: number, path = "/x") => ({
  service: "Shop",
  host,
  method: "GET",
  path,
  status,
  ms: 5,
});

describe("the traffic log", () => {
  it("counts requests and failures per host, the host with trouble first", () => {
    const log = createTraffic();
    for (const s of [200, 200, 304]) log.record(e("shop.x.localhost", s));
    for (const s of [200, 403, 0]) log.record(e("auth.x.localhost", s));
    const { hosts } = log.snapshot();
    expect(hosts.map((h) => h.host)).toEqual(["auth.x.localhost", "shop.x.localhost"]);
    expect(hosts[0]).toMatchObject({
      requests: 3,
      failures: 2,
      statuses: { "200": 1, "403": 1, "0": 1 },
    });
    expect(hosts[1]).toMatchObject({ requests: 3, failures: 0 });
  });

  it("keeps no query, fragment or very long path", () => {
    expect(pathOnly("/cb?code=secret&state=s#t")).toBe("/cb");
    expect(pathOnly(`/${"a".repeat(500)}`).length).toBeLessThan(210);
  });

  it("drops the oldest beyond its capacity, and clears", () => {
    const log = createTraffic(3);
    for (let i = 0; i < 5; i++) log.record(e("h", 200, `/${i}`));
    expect(log.entries().map((x) => x.path)).toEqual(["/2", "/3", "/4"]);
    log.clear();
    expect(log.snapshot().text).toContain("No requests yet.");
  });

  it("says in text what failed, without what succeeded", () => {
    const log = createTraffic(10, () => Date.UTC(2026, 0, 1, 12, 30, 5));
    log.record(e("auth.x.localhost", 200, "/ok"));
    log.record({ ...e("auth.x.localhost", 403, "/realms/r/auth"), note: "no referrer" });
    log.record({ ...e("auth.x.localhost", 0, "/ws"), note: "Failed to fetch" });
    const { text } = log.snapshot("Header");
    expect(text).toContain("Header");
    expect(text).toContain(
      "auth.x.localhost  3 requests, 2 failed  (no answer ×1, 200 ×1, 403 ×1)",
    );
    expect(text).toContain("12:30:05 GET /realms/r/auth → 403 5 ms (no referrer)");
    expect(text).toContain("/ws → no answer");
    expect(text).not.toContain("/ok");
  });
});
