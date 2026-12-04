/**
 * Who asked for what, per host: the requests one side of a share handled, kept in a small ring so
 * that two people on a video call can read the same list and find out where a page breaks.
 *
 * The Guest's page keeps one for what its session sent (`guest-app.tsx`), the Sharer's page one for
 * what reached the app (`sharer.manager.ts`). They are the two ends of one request: the Guest's
 * log says "asked for `/x` at `auth.x.localhost`, got 403", the Sharer's says what the app said.
 *
 * What goes in: the address as asked, query included (a login that fails on its `state` or `code`
 * is read from them), the status, the times. What does not: headers, bodies, cookie values (names
 * only), names of guests. A query can carry a code or a token: the list is the Sharer's and the
 * Guest's own, and is shown or copied only when one of them asks for it.
 */

/** What a request was for: the symbol it gets in the list. */
export type TrafficKind =
  | "page"
  | "script"
  | "style"
  | "image"
  | "font"
  | "media"
  | "data"
  | "socket"
  | "other";

const BY_EXTENSION: Record<string, TrafficKind> = {
  html: "page",
  htm: "page",
  js: "script",
  mjs: "script",
  cjs: "script",
  css: "style",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  svg: "image",
  ico: "image",
  woff: "font",
  woff2: "font",
  ttf: "font",
  otf: "font",
  mp3: "media",
  mp4: "media",
  webm: "media",
  ogg: "media",
  wav: "media",
  json: "data",
  map: "data",
  wasm: "other",
};

/**
 * What a request was for, from what is known on both sides: the method (a socket), the content type
 * of the answer, the file's extension, and what the caller said it accepts. Never exact: a guess
 * good enough for a symbol.
 */
export function kindOf(input: {
  method: string;
  path: string;
  contentType?: string | null;
  accept?: string | null;
}): TrafficKind {
  if (input.method === "WS") return "socket";
  const type = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "text/html" || type === "application/xhtml+xml") return "page";
  if (/javascript|ecmascript/.test(type)) return "script";
  if (type === "text/css") return "style";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("font/") || /font/.test(type)) return "font";
  if (type.startsWith("audio/") || type.startsWith("video/")) return "media";
  if (/json|xml|event-stream|x-www-form-urlencoded|text\/plain/.test(type)) return "data";
  const ext = /\.([a-z0-9]+)$/i.exec(input.path)?.[1]?.toLowerCase();
  const byExt = ext != null ? BY_EXTENSION[ext] : undefined;
  if (byExt != null) return byExt;
  if ((input.accept ?? "").includes("text/html")) return "page";
  return "other";
}

/** The short form of a content type for the list: `text/html; charset=utf-8` → `html`. */
export function shortType(contentType: string | null | undefined): string | undefined {
  const type = contentType?.split(";")[0]?.trim().toLowerCase();
  if (type == null || type === "") return undefined;
  return type.split("/").pop()?.replace(/^x-/, "").replace(/\+.*/, "");
}

export interface TrafficEntry {
  /** Milliseconds since the epoch. */
  at: number;
  /** The Service's name. */
  service: string;
  /** The host the request is for: `shop.x.localhost` (with a port when it has one). */
  host: string;
  method: string;
  /** What it was for (the symbol), see `kindOf`. */
  kind?: TrafficKind;
  /** The answer's size in bytes, when it said (`content-length`). */
  size?: number;
  /** The answer's content type, short (`html`, `json`, `png`). */
  type?: string;
  /** Where a redirect led: host, path and query. */
  redirect?: string;
  /** The address as asked: path and query. */
  path: string;
  /** The status, or 0 when the request failed before an answer. */
  status: number;
  /** How long it took, in milliseconds. */
  ms: number;
  /** What went wrong, when nothing answered (`Failed to fetch`, a timeout); or the kind of request. */
  note?: string;
  /**
   * What happened to cookies for this request, by cookie NAME only, never a value: what the proxy
   * sent to the app and what it kept or refused (`sent A, B; kept C; refused: Domain=… D`).
   */
  cookies?: string;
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
  /** Every entry kept, oldest first: the list the dialog shows. */
  entries: TrafficEntry[];
  /** How many entries are kept at most right now (500; more while someone looks at the list). */
  capacity: number;
  /** Where this list comes from: the browser, the proxy, the page's build. Facts, not secrets. */
  info: Record<string, string>;
  hosts: HostTraffic[];
  /** The same as text, to paste into a message. */
  text: string;
}

export interface TrafficLog {
  record(entry: Omit<TrafficEntry, "at"> & { at?: number }): void;
  entries(): TrafficEntry[];
  snapshot(header?: string): TrafficSnapshot;
  /** Something to say about where this list comes from (`proxy`, `route`…); the latest wins. */
  setInfo(key: string, value: string): void;
  /** More room while the list is open (2000), the usual (500) otherwise; the oldest go first. */
  setCapacity(capacity: number): void;
  clear(): void;
}

export const USUAL_CAPACITY = 500;
export const OPEN_CAPACITY = 2000;

const MAX_PATH = 400;
const RECENT_PER_HOST = 25;

export const failed = (status: number): boolean => status === 0 || status >= 400;

/**
 * An address as it is kept in the list: path, query and fragment, as a request had them (a login
 * that fails on its `state` or `code` is read from them), not longer than a line. The list holds
 * what the Sharer's side served and is never sent anywhere by itself, but "Copy log" puts it on the
 * clipboard: a one-time code in it is spent, and a long-lived token in a query is not the list's to hide.
 */
export function pathWithQuery(raw: string): string {
  return raw.length > MAX_PATH ? `${raw.slice(0, MAX_PATH)}…` : raw;
}

/**
 * The browser, as a person on a call would say it: "Firefox 133 on macOS", from what the browser
 * says about itself. User-agent client hints when there are any, the user-agent string otherwise.
 */
interface BrowserLike {
  userAgent?: string;
  userAgentData?: { brands?: { brand: string; version: string }[]; platform?: string };
}

export function describeBrowser(
  nav: BrowserLike | undefined = (globalThis as { navigator?: unknown }).navigator as
    | BrowserLike
    | undefined,
): string {
  if (nav == null) return "unknown";
  const brands = (nav.userAgentData?.brands ?? []).filter((b) => !/not.?a.?brand/i.test(b.brand));
  const chromium = brands.find((b) =>
    /^(google chrome|microsoft edge|brave|opera)$/i.test(b.brand),
  );
  if (chromium != null) {
    return `${chromium.brand} ${chromium.version}${nav.userAgentData?.platform ? ` on ${nav.userAgentData.platform}` : ""}`;
  }
  const ua = nav.userAgent ?? "";
  const pick = (re: RegExp) => re.exec(ua)?.[1];
  const firefox = pick(/Firefox\/([\d.]+)/);
  const edge = pick(/Edg\/([\d.]+)/);
  const chrome = pick(/Chrome\/([\d.]+)/);
  const safari = pick(/Version\/([\d.]+).*Safari/);
  const name = firefox
    ? `Firefox ${firefox}`
    : edge
      ? `Edge ${edge}`
      : chrome
        ? `Chrome-based ${chrome}`
        : safari
          ? `Safari ${safari}`
          : "unknown browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Mac OS X/.test(ua)
      ? "macOS"
      : /Android/.test(ua)
        ? "Android"
        : /iPhone|iPad/.test(ua)
          ? "iOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os === "" ? name : `${name} on ${os}`;
}

export function createTraffic(
  initialCapacity = USUAL_CAPACITY,
  now: () => number = Date.now,
  /** Facts that are the same for the whole page, read when the list is made. */
  base: () => Record<string, string> = () => ({ browser: describeBrowser() }),
): TrafficLog {
  let capacity = initialCapacity;
  let items: TrafficEntry[] = [];
  const info = new Map<string, string>();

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

  const facts = (): Record<string, string> => ({ ...base(), ...Object.fromEntries(info) });

  function describe(list: HostTraffic[], header?: string): string {
    const lines: string[] = [];
    if (header != null) lines.push(header);
    for (const [k, v] of Object.entries(facts())) lines.push(`${k}: ${v}`);
    lines.push("");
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
          `  ${time} ${e.method} ${e.path} → ${e.status === 0 ? "no answer" : e.status} ${e.ms} ms${e.note != null ? ` (${e.note})` : ""}${e.cookies != null ? ` [cookies: ${e.cookies}]` : ""}`,
        );
      }
      // Cookies matter for logins, whatever the status was: the latest requests that had some.
      const withCookies = h.recent.filter((r) => r.cookies != null && !failed(r.status)).slice(-5);
      if (withCookies.length > 0) {
        lines.push("  cookies, latest ok requests:");
        for (const e of withCookies)
          lines.push(`    ${e.method} ${e.path} → ${e.status} [${e.cookies}]`);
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
      return {
        info: facts(),
        entries: [...items],
        capacity,
        hosts: list,
        text: describe(list, header),
      };
    },
    setCapacity(next) {
      capacity = next;
      if (items.length > capacity) items = items.slice(items.length - capacity);
    },
    setInfo(key, value) {
      info.set(key, value);
    },
    clear() {
      items = [];
    },
  };
}

/**
 * The detailed log as text, one line per request, oldest first, for a message or a bug report: what
 * is shown in the dialog, with the facts about where it comes from on top. Addresses with their queries,
 * cookie NAMES only.
 */
export function formatLog(
  entries: readonly TrafficEntry[],
  info: Record<string, string> = {},
  header?: string,
): string {
  const lines: string[] = [];
  if (header != null) lines.push(header);
  for (const [k, v] of Object.entries(info)) lines.push(`${k}: ${v}`);
  lines.push(`${entries.length} requests`, "");
  for (const e of entries) {
    const time = new Date(e.at).toISOString().slice(11, 23);
    const status = e.status === 0 ? "no answer" : String(e.status);
    const parts = [
      time,
      e.method.padEnd(4),
      status.padEnd(9),
      `${e.ms} ms`.padStart(7),
      (e.kind ?? "other").padEnd(6),
      e.host,
      e.path,
    ];
    if (e.type != null || e.size != null)
      parts.push(
        `[${[e.type, e.size != null ? `${e.size} B` : undefined].filter(Boolean).join(" ")}]`,
      );
    if (e.redirect != null) parts.push(`-> ${e.redirect}`);
    if (e.cookies != null) parts.push(`cookies: ${e.cookies}`);
    if (e.note != null) parts.push(`(${e.note})`);
    lines.push(parts.join("  "));
  }
  return lines.join("\n");
}
