import { describe, expect, it } from "vitest";
import { asOwnPage, ownPageFetch } from "../proxy/own-page.ts";

const page = {
  origin: "http://localhost:8080",
  referer: "http://localhost:8080/",
  "sec-fetch-site": "cross-site",
  "sec-fetch-mode": "cors",
  "user-agent": "Mozilla/5.0",
};

describe("asOwnPage", () => {
  const app = new URL("http://shop.x.localhost:3000/api/save?a=1");

  it("makes a POST look like the app's own page sent it", () => {
    const headers = new Headers(page);
    asOwnPage(headers, app, "POST");
    expect(headers.get("origin")).toBe("http://shop.x.localhost:3000");
    expect(headers.get("referer")).toBe("http://shop.x.localhost:3000/");
    expect(headers.get("sec-fetch-site")).toBe("same-origin");
  });

  it("leaves what it does not know as it is", () => {
    const headers = new Headers(page);
    asOwnPage(headers, app, "POST");
    expect(headers.get("sec-fetch-mode")).toBe("cors");
    expect(headers.get("user-agent")).toBe("Mozilla/5.0");
  });

  it("sends a GET without Origin, as a same-origin page does", () => {
    const headers = new Headers(page);
    asOwnPage(headers, app, "GET");
    expect(headers.has("origin")).toBe(false);
  });

  it("invents no Referer or Sec-Fetch-Site where there was none", () => {
    const headers = new Headers({ "content-type": "text/plain" });
    asOwnPage(headers, app, "PUT");
    expect([...headers.keys()].sort()).toEqual(["content-type", "origin"]);
  });
});

describe("ownPageFetch", () => {
  // `fetch` is the real one: aimed at a server of this test.
  async function seenBy(only: string[], headers: Record<string, string>) {
    const { createServer } = await import("node:http");
    let seen: Record<string, unknown> = {};
    const server = createServer((req, res) => {
      seen = req.headers;
      res.end("ok");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const request = new Request(`${origin}/x`, { method: "POST", body: "a", headers });
      await ownPageFetch({ only: only.map((o) => (o === "self" ? origin : o)) })(request);
    } finally {
      server.closeAllConnections();
      server.close();
    }
    return { seen, origin };
  }

  it("rewrites what reaches the app", async () => {
    const { seen, origin } = await seenBy([], page);
    expect(seen.origin).toBe(origin);
    expect(seen.referer).toBe(`${origin}/`);
  });

  it("rewrites only for the origins it was limited to", async () => {
    expect((await seenBy(["self"], page)).seen.origin).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect((await seenBy(["http://other.example"], page)).seen.origin).toBe(
      "http://localhost:8080",
    );
  });
});
