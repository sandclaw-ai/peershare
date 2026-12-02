import { describe, expect, it } from "vitest";
import {
  forgetInvitation,
  INVITATIONS_KEY,
  isInviteLink,
  loadInvitations,
  MAX_INVITATIONS,
  rememberInvitation,
} from "../src/invitations.ts";

const ORIGIN = "https://peershare.sandclaw.ai";

function storage(initial?: string) {
  const data = new Map<string, string>(initial == null ? [] : [[INVITATIONS_KEY, initial]]);
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const entry = (id: string, name = "Dirk", link?: string) => ({
  sharerPeerId: id,
  sharerName: name,
  ...(link != null ? { link } : {}),
});

describe("accepted invitations", () => {
  it("lists them newest first, one per Sharer", () => {
    const s = storage();
    rememberInvitation(s, entry("A", "Dirk", `${ORIGIN}/invite#join=a`), 1_000, ORIGIN);
    rememberInvitation(s, entry("B", "Eve", `${ORIGIN}/invite#join=b`), 2_000, ORIGIN);
    expect(loadInvitations(s, ORIGIN).map((i) => i.sharerName)).toEqual(["Eve", "Dirk"]);
    // Opened again: back on top, still one entry, accepted when it was.
    rememberInvitation(s, entry("A", "Dirk"), 3_000, ORIGIN);
    const list = loadInvitations(s, ORIGIN);
    expect(list.map((i) => i.sharerPeerId)).toEqual(["A", "B"]);
    expect(list[0]).toMatchObject({ acceptedAt: 1_000, lastOpenedAt: 3_000 });
  });

  it("keeps the link it had when it is opened without one, and uses the invite page when it never had one", () => {
    const s = storage();
    rememberInvitation(s, entry("A", "Dirk", `${ORIGIN}/invite#join=a`), 1, ORIGIN);
    rememberInvitation(s, entry("A", "Dirk"), 2, ORIGIN);
    rememberInvitation(s, entry("B", "Eve"), 3, ORIGIN);
    const list = loadInvitations(s, ORIGIN);
    expect(list.find((i) => i.sharerPeerId === "A")?.link).toBe(`${ORIGIN}/invite#join=a`);
    expect(list.find((i) => i.sharerPeerId === "B")?.link).toBe(`${ORIGIN}/invite`);
  });

  it("takes a newer link of the same Sharer", () => {
    const s = storage();
    rememberInvitation(s, entry("A", "Dirk", `${ORIGIN}/invite#join=old`), 1, ORIGIN);
    rememberInvitation(s, entry("A", "Dirk", `${ORIGIN}/invite#join=new`), 2, ORIGIN);
    expect(loadInvitations(s, ORIGIN)[0]?.link).toBe(`${ORIGIN}/invite#join=new`);
  });

  it("deletes one for good, and leaves the others", () => {
    const s = storage();
    rememberInvitation(s, entry("A"), 1, ORIGIN);
    rememberInvitation(s, entry("B", "Eve"), 2, ORIGIN);
    forgetInvitation(s, "A", ORIGIN);
    expect(loadInvitations(s, ORIGIN).map((i) => i.sharerPeerId)).toEqual(["B"]);
    forgetInvitation(s, "B", ORIGIN);
    expect(JSON.parse(s.getItem(INVITATIONS_KEY) ?? "null")).toEqual([]);
  });

  it("keeps no more than a limit, the oldest going first", () => {
    const s = storage();
    for (let i = 0; i < MAX_INVITATIONS + 5; i++)
      rememberInvitation(s, entry(`P${i}`), i + 1, ORIGIN);
    const list = loadInvitations(s, ORIGIN);
    expect(list).toHaveLength(MAX_INVITATIONS);
    expect(list.some((i) => i.sharerPeerId === "P0")).toBe(false);
    expect(list[0]?.sharerPeerId).toBe(`P${MAX_INVITATIONS + 4}`);
  });

  it("reads nothing it did not write: damaged JSON, wrong shapes, links to other sites", () => {
    expect(loadInvitations(storage("not json"), ORIGIN)).toEqual([]);
    expect(loadInvitations(storage('{"a":1}'), ORIGIN)).toEqual([]);
    const bad = JSON.stringify([
      {
        sharerPeerId: "A",
        sharerName: "x",
        link: "https://evil.example/invite",
        acceptedAt: 1,
        lastOpenedAt: 1,
      },
      {
        sharerPeerId: "B",
        sharerName: "x",
        link: `${ORIGIN}/other`,
        acceptedAt: 1,
        lastOpenedAt: 1,
      },
      {
        sharerPeerId: "C",
        sharerName: 5,
        link: `${ORIGIN}/invite`,
        acceptedAt: 1,
        lastOpenedAt: 1,
      },
      {
        sharerPeerId: "D",
        sharerName: "ok",
        link: `${ORIGIN}/invite#x`,
        acceptedAt: 1,
        lastOpenedAt: 1,
      },
    ]);
    expect(loadInvitations(storage(bad), ORIGIN).map((i) => i.sharerPeerId)).toEqual(["D"]);
  });

  it("opens only this site's invite page", () => {
    expect(isInviteLink(`${ORIGIN}/invite#join=x`, ORIGIN)).toBe(true);
    expect(isInviteLink(`${ORIGIN}/peer-share/invite#join=x`, ORIGIN)).toBe(true);
    expect(isInviteLink("javascript:alert(1)", ORIGIN)).toBe(false);
    expect(isInviteLink("https://evil.example/invite", ORIGIN)).toBe(false);
    expect(isInviteLink(`${ORIGIN}/`, ORIGIN)).toBe(false);
  });

  it("survives a store that refuses writes", () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(rememberInvitation(refusing, entry("A"), 1, ORIGIN)).toHaveLength(1);
  });
});
