import { describe, expect, it } from "vitest";
import { followHosts, toHost } from "../src/host-sessions.ts";
import { isSiblingSession, navigationAllowed } from "../src/vendor/session-shell/policy.ts";

const ORIGINS = ["http://shop.x.localhost", "http://auth.x.localhost:8443"];
const ROOTS = ["https://abc.s.sandclaw.ai/", "https://abc-h1.s.sandclaw.ai/"];

describe("toHost", () => {
  it("leaves host 0, and an already prefixed path, alone", async () => {
    const request = new Request("https://abc.s.sandclaw.ai/orders?x=1");
    expect(await toHost(request, 0)).toBe(request);
    const prefixed = new Request("https://abc-h1.s.sandclaw.ai/__peershare/h2/api");
    expect(await toHost(prefixed, 1)).toBe(prefixed);
  });

  it("puts the host's prefix before the path and keeps method, query and body", async () => {
    const request = new Request("https://abc-h1.s.sandclaw.ai/login?next=%2F", {
      method: "POST",
      body: "user=a",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const to = await toHost(request, 1);
    expect(new URL(to.url).pathname + new URL(to.url).search).toBe(
      "/__peershare/h1/login?next=%2F",
    );
    expect(to.method).toBe("POST");
    expect(await to.text()).toBe("user=a");
  });
});

describe("followHosts", () => {
  const redirect = (location: string, status = 302) =>
    new Response(null, { status, headers: { location } });

  it("sends a redirect to another of the app's hosts to that host's session origin", () => {
    const out = followHosts(
      redirect("http://auth.x.localhost:8443/login?next=%2Fcb#a"),
      "https://abc.s.sandclaw.ai/",
      0,
      ORIGINS,
      ROOTS,
    );
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe("https://abc-h1.s.sandclaw.ai/login?next=%2Fcb#a");
  });

  it("and back again, from the second host", () => {
    const out = followHosts(
      redirect("http://shop.x.localhost/cb?code=1", 303),
      "https://abc-h1.s.sandclaw.ai/token",
      1,
      ORIGINS,
      ROOTS,
    );
    expect(out.headers.get("location")).toBe("https://abc.s.sandclaw.ai/cb?code=1");
  });

  it("makes a redirect to the host's own address a path", () => {
    const out = followHosts(
      redirect("http://shop.x.localhost/inside"),
      "https://abc.s.sandclaw.ai/",
      0,
      ORIGINS,
      ROOTS,
    );
    expect(out.headers.get("location")).toBe("/inside");
  });

  it("leaves other redirects, other statuses and unopened hosts as they are", () => {
    const external = redirect("https://elsewhere.example/x");
    expect(followHosts(external, "https://abc.s.sandclaw.ai/", 0, ORIGINS, ROOTS)).toBe(external);
    const ok = new Response("hi", { headers: { location: "http://auth.x.localhost:8443/" } });
    expect(followHosts(ok, "https://abc.s.sandclaw.ai/", 0, ORIGINS, ROOTS)).toBe(ok);
    const unopened = redirect("http://auth.x.localhost:8443/");
    expect(followHosts(unopened, "https://abc.s.sandclaw.ai/", 0, ORIGINS, [ROOTS[0]])).toBe(
      unopened,
    );
  });
});

describe("sibling sessions", () => {
  // The shell under test is built for the default zones: p.httpeers.net.
  const zone = "p.httpeers.net";
  it("are the same name up to -h<N>, in one zone, scheme and port", () => {
    expect(isSiblingSession(`https://abc.${zone}`, `https://abc-h1.${zone}`)).toBe(true);
    expect(isSiblingSession(`https://abc-h2.${zone}`, `https://abc-h1.${zone}`)).toBe(true);
    expect(isSiblingSession(`https://abc.${zone}`, `https://abd-h1.${zone}`)).toBe(false);
    expect(isSiblingSession(`https://abc.${zone}`, `http://abc-h1.${zone}`)).toBe(false);
    expect(isSiblingSession(`https://abc.${zone}`, `https://abc-h1.${zone}:8443`)).toBe(false);
    expect(isSiblingSession("https://abc.evil.example", "https://abc-h1.evil.example")).toBe(false);
  });

  it("may send a navigation to each other, and not to a stranger", () => {
    const self = `https://abc-h1.${zone}`;
    expect(navigationAllowed(`https://abc.${zone}/login`, self)).toBe(true);
    expect(navigationAllowed(`https://other.${zone}/`, self)).toBe(false);
    expect(navigationAllowed("", self)).toBe(false);
  });

  it("works between local session origins too", () => {
    expect(isSiblingSession("http://abc.localhost:8081", "http://abc-h1.localhost:8081")).toBe(
      true,
    );
    expect(isSiblingSession("http://abc.localhost:8081", "http://zzz.localhost:8081")).toBe(false);
  });
});
