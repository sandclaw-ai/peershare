import { describe, expect, it } from "vitest";
import {
  followHosts,
  originPairs,
  toAppOrigins,
  toHost,
  withAppOrigins,
} from "../src/host-sessions.ts";
import {
  isSiblingSession,
  navigationAllowed,
  referrerPolicyFor,
  withOriginReferrers,
} from "../src/vendor/session-shell/policy.ts";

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

describe("withAppOrigins", () => {
  const pairs = originPairs(
    ["https://abc.s.sandclaw.ai/", "https://abc-h1.s.sandclaw.ai/"],
    ["http://shop.x.localhost", "http://auth.x.localhost:8443"],
  );

  it("pairs each session with the origin the app knows", () => {
    expect(pairs).toEqual([
      ["https://abc.s.sandclaw.ai", "http://shop.x.localhost"],
      ["https://abc-h1.s.sandclaw.ai", "http://auth.x.localhost:8443"],
    ]);
    expect(originPairs([undefined, "https://a.s.x/"], ["http://a", ""])).toEqual([]);
  });

  it("puts the app's own address into an OpenID redirect_uri, as Keycloak knows it", async () => {
    const redirect = encodeURIComponent("https://abc.s.sandclaw.ai/tenant/maps/auth/callback");
    const request = new Request(
      `https://abc-h1.s.sandclaw.ai/realms/r/auth?client_id=c&redirect_uri=${redirect}&state=s`,
    );
    const out = await withAppOrigins(request, pairs);
    expect(new URL(out.url).searchParams.get("redirect_uri")).toBe(
      "http://shop.x.localhost/tenant/maps/auth/callback",
    );
    expect(new URL(out.url).searchParams.get("state")).toBe("s");
    expect(new URL(out.url).host).toBe("abc-h1.s.sandclaw.ai");
  });

  it("does the same in a form body, as the token request has it, and keeps the rest", async () => {
    const body = `grant_type=authorization_code&code=1&redirect_uri=${encodeURIComponent("https://abc.s.sandclaw.ai/cb")}`;
    const out = await withAppOrigins(
      new Request("https://abc-h1.s.sandclaw.ai/token", {
        method: "POST",
        body,
        headers: { "content-type": "application/x-www-form-urlencoded" },
      }),
      pairs,
    );
    const form = new URLSearchParams(await out.text());
    expect(form.get("redirect_uri")).toBe("http://shop.x.localhost/cb");
    expect(form.get("code")).toBe("1");
    expect(out.method).toBe("POST");
  });

  it("leaves a request that names no session origin, and a JSON body, exactly as it is", async () => {
    const plain = new Request("https://abc.s.sandclaw.ai/a?x=1");
    expect(await withAppOrigins(plain, pairs)).toBe(plain);
    const json = new Request("https://abc.s.sandclaw.ai/api", {
      method: "POST",
      body: '{"u":"https://abc.s.sandclaw.ai"}',
      headers: { "content-type": "application/json" },
    });
    expect(await withAppOrigins(json, pairs)).toBe(json);
    expect(toAppOrigins("nothing here", pairs)).toBe("nothing here");
  });
});

describe("a page that sends no Referer, even to itself", () => {
  it("is given an origin-only referrer across origins: its own links are recognised, and a hop between the sessions of one service", () => {
    expect(referrerPolicyFor("no-referrer")).toBe("strict-origin-when-cross-origin");
    expect(referrerPolicyFor("origin, No-Referrer")).toBe(
      "origin, strict-origin-when-cross-origin",
    );
    // Anything that sends the Referer to its own origin is left as it is.
    for (const fine of [
      "same-origin",
      "strict-origin-when-cross-origin",
      "no-referrer, origin",
      "origin",
    ])
      expect(referrerPolicyFor(fine)).toBeNull();
    expect(referrerPolicyFor(null)).toBeNull();
  });

  it("is given it in its markup too: a meta tag, a referrerpolicy attribute, rel=noreferrer", () => {
    const html = `<meta name="referrer" content="no-referrer"><meta content='no-referrer' name='referrer'>
<a href="/x" rel="noopener noreferrer">x</a><img src="/i" referrerpolicy="no-referrer"><a rel="external" href="/y">y</a>
<meta name="description" content="no-referrer is mentioned here">`;
    const out = withOriginReferrers(html);
    expect(out).toContain('<meta name="referrer" content="strict-origin-when-cross-origin">');
    expect(out).toContain("<meta content='strict-origin-when-cross-origin' name='referrer'>");
    expect(out).toContain('<a href="/x" rel="noopener">x</a>');
    expect(out).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    // What is not about the Referer stays.
    expect(out).toContain('<a rel="external" href="/y">');
    expect(out).toContain('content="no-referrer is mentioned here"');
  });
});
