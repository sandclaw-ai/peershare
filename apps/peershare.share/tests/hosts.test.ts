import { describe, expect, it } from "vitest";
import {
  hostOrigins,
  hostSessionName,
  sessionBaseName,
  splitHostPath,
  withHostPrefix,
} from "../src/public/hosts.js";

describe("hosts", () => {
  it("prefixes a path for host N, once", () => {
    expect(withHostPrefix(0, "/a")).toBe("/a");
    expect(withHostPrefix(2, "/a?b=1")).toBe("/__peershare/h2/a?b=1");
    expect(withHostPrefix(1, "/__peershare/h2/a")).toBe("/__peershare/h2/a");
  });

  it("splits the prefix off again", () => {
    expect(splitHostPath("/__peershare/h12/a/b")).toEqual({ index: 12, path: "/a/b" });
    expect(splitHostPath("/__peershare/h1")).toEqual({ index: 1, path: "/" });
    expect(splitHostPath("/plain")).toEqual({ index: 0, path: "/plain" });
    expect(splitHostPath("/__peershare/hx/a")).toEqual({ index: 0, path: "/__peershare/hx/a" });
  });

  it("names the sessions of one service after one base", () => {
    expect(hostSessionName("abc", 0)).toBe("abc");
    expect(hostSessionName("abc", 2)).toBe("abc-h2");
    expect(sessionBaseName("abc-h2", 2)).toBe("abc");
    expect(sessionBaseName("abc", 0)).toBe("abc");
  });

  it("lists the origins of the targets", () => {
    expect(
      hostOrigins(["http://shop.x.localhost/tenant/a", "http://auth.x.localhost:81", "no"]),
    ).toEqual(["http://shop.x.localhost", "http://auth.x.localhost:81", ""]);
  });
});
