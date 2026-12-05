import { describe, expect, it } from "vitest";
import { watchSocket } from "../src/internal/sharer.manager.js";

type Handler = ((e: unknown) => void) | null;
function fake() {
  return { onopen: null as Handler, onclose: null as Handler, onerror: null as Handler, send() {} };
}

describe("watchSocket", () => {
  it("tells that a socket opened, and still runs the table's own handlers", () => {
    const seen: [number, string][] = [];
    const raw = fake();
    const socket = watchSocket(raw as unknown as WebSocket, (s, t) => seen.push([s, t]));
    let table = 0;
    socket.onopen = () => table++;
    raw.onopen?.({});
    raw.onclose?.({ code: 1000 });
    expect(table).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toBe(101);
  });

  it("tells that a socket closed before it opened, with the code", () => {
    const seen: [number, string][] = [];
    const raw = fake();
    watchSocket(raw as unknown as WebSocket, (s, t) => seen.push([s, t]));
    raw.onerror?.({});
    raw.onclose?.({ code: 1006, reason: "" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toBe(0);
    expect(seen[0]?.[1]).toContain("before it opened");
  });

  it("tells an abnormal close after opening", () => {
    const seen: [number, string][] = [];
    const raw = fake();
    watchSocket(raw as unknown as WebSocket, (s, t) => seen.push([s, t]));
    raw.onopen?.({});
    raw.onclose?.({ code: 1011, reason: "boom" });
    expect(seen.map((x) => x[0])).toEqual([101, 0]);
    expect(seen[1]?.[1]).toContain("1011, boom");
  });
});
