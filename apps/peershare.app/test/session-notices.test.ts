import { describe, expect, it } from "vitest";
import { framingRefusedPage, unreachablePage } from "../src/vendor/session-shell/errors.js";

const request = (destination: string) => ({ destination }) as unknown as Request;

describe("a frame that would be white says why", () => {
  it("the app is down: a page for a frame's navigation, the status kept", async () => {
    const down = new Response(null, {
      status: 502,
      headers: { "x-peershare-bridge": "target-unreachable" },
    });
    const page = unreachablePage(down, request("iframe"));
    expect(page?.status).toBe(502);
    expect(page?.headers.get("x-peershare-notice")).toBe("target-unreachable");
    expect(await page?.text()).toContain("did not answer");
  });

  it("not for a script's request, and not for another 502", () => {
    const down = new Response(null, {
      status: 502,
      headers: { "x-peershare-bridge": "target-unreachable" },
    });
    expect(unreachablePage(down, request("empty"))).toBeNull();
    expect(unreachablePage(new Response("x", { status: 502 }), request("iframe"))).toBeNull();
  });

  it("an app that forbids framing: a page that names the switch to ask for", async () => {
    const html = new Response("<p>hi</p>", { headers: { "content-type": "text/html" } });
    const page = framingRefusedPage(html, request("iframe"), true);
    expect(page?.status).toBe(403);
    expect(page?.headers.get("x-peershare-notice")).toBe("framing-refused");
    expect(await page?.text()).toContain("Show it even if it forbids embedding");
  });

  it("not when the rules were lifted, for a script, or for something that is not a page", () => {
    const html = () => new Response("<p>hi</p>", { headers: { "content-type": "text/html" } });
    expect(framingRefusedPage(html(), request("iframe"), false)).toBeNull();
    expect(framingRefusedPage(html(), request("script"), true)).toBeNull();
    const png = new Response("x", { headers: { "content-type": "image/png" } });
    expect(framingRefusedPage(png, request("iframe"), true)).toBeNull();
  });
});
