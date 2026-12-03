/**
 * Who asked for what, per host: the requests one side of a share handled, kept in a small ring so
 * that two people on a video call can read the same list and find out where a page breaks.
 *
 * The Guest's page keeps one for what its session sent (`guest-app.tsx`), the Sharer's page one for
 * what reached the app (`sharer.manager.ts`). They are the two ends of one request: the Guest's
 * log says "asked for `/x` at `auth.x.localhost`, got 403", the Sharer's says what the app said.
 *
 * Nothing secret goes in: the path without its query (a query carries codes and tokens), no
 * headers, no bodies, no cookies, no names of guests.
 */

export interface TrafficEntry {
  /** Milliseconds since the epoch. */
  at: number;
  /** The Service's name. */
  service: string;
  /** The host the request is for: `shop.x.localhost` (with a port when it has one). */
  host: string;
  method: string;
  /** The path, without its query. */
  path: string;
  /** The status, or 0 when the request failed before an answer. */
  status: number;
  /** How long it took, in milliseconds. */
  ms: number;
  /** What went wrong, when nothing answered (`Failed to fetch`, a timeout); or the kind of request. */
  note?: string;
}

export interface HostTraffic {
  host: string;
  requests: number;
  /** 4xx, 5xx and requests nothing answered. */
  failures: number;
  /** How many answers had each status: `{ "200": 12, "403": 1, "0": 2 }`. */
  statuses: Record<string, number>;
  /** The latest few, newest last. */
  recent: TrafficEntry[];
}

export interface TrafficSnapshot {
  hosts: HostTraffic[];
  /** The same as text, to paste into a message. */
  text: string;
}

export interface TrafficLog {
  record(entry: Omit<TrafficEntry, "at"> & { at?: number }): void;
  entries(): TrafficEntry[];
  snapshot(header?: string): TrafficSnapshot;
  clear(): void;
}

const MAX_PATH = 200;
const RECENT_PER_HOST = 25;

export const failed = (status: number): boolean => status === 0 || status >= 400;

/** A path as it is kept: no query, no fragment, not longer than a line. */
export function pathOnly(raw: string): string {
  const cut = raw.search(/[?#]/);
  const path = cut < 0 ? raw : raw.slice(0, cut);
  return path.length > MAX_PATH ? `${path.slice(0, MAX_PATH)}…` : path;
}

export function createTraffic(capacity = 500, now: () => number = Date.now): TrafficLog {
  let items: TrafficEntry[] = [];

  function hosts(): HostTraffic[] {
    const by = new Map<string, HostTraffic>();
    for (const e of items) {
      let h = by.get(e.host);
      if (h == null) {
        h = { host: e.host, requests: 0, failures: 0, statuses: {}, recent: [] };
        by.set(e.host, h);
      }
      h.requests++;
      if (failed(e.status)) h.failures++;
      h.statuses[String(e.status)] = (h.statuses[String(e.status)] ?? 0) + 1;
      h.recent.push(e);
      if (h.recent.length > RECENT_PER_HOST) h.recent.shift();
    }
    // The hosts with the most trouble first: that is what the call is about.
    return [...by.values()].sort((a, b) => b.failures - a.failures || b.requests - a.requests);
  }

  function describe(list: HostTraffic[], header?: string): string {
    const lines: string[] = [];
    if (header != null) lines.push(header, "");
    if (list.length === 0) lines.push("No requests yet.");
    for (const h of list) {
      const summary = Object.entries(h.statuses)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([status, n]) => `${status === "0" ? "no answer" : status} ×${n}`)
        .join(", ");
      lines.push(`${h.host}  ${h.requests} requests, ${h.failures} failed  (${summary})`);
      for (const e of h.recent.filter((r) => failed(r.status)).slice(-8)) {
        const time = new Date(e.at).toISOString().slice(11, 19);
        lines.push(
          `  ${time} ${e.method} ${e.path} → ${e.status === 0 ? "no answer" : e.status} ${e.ms} ms${e.note != null ? ` (${e.note})` : ""}`,
        );
      }
    }
    return lines.join("\n");
  }

  return {
    record(entry) {
      items.push({ ...entry, at: entry.at ?? now() });
      if (items.length > capacity) items = items.slice(items.length - capacity);
    },
    entries: () => [...items],
    snapshot(header) {
      const list = hosts();
      return { hosts: list, text: describe(list, header) };
    },
    clear() {
      items = [];
    },
  };
}
