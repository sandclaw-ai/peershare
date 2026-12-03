/**
 * One Service, several hosts: `shop.x.localhost` and the `auth.x.localhost` it logs in at.
 *
 * The Service's own address is host 0; the Sharer may list more. A Guest's page opens one
 * session origin per host, so each app still sees itself at `/`. A request meant for host N
 * carries `/__peershare/hN` before its path, and the Sharer's side strips it and sends the
 * request to that host. The prefix is also how a page asks, from its own origin, for
 * another host without CORS: `fetch("/__peershare/h1/api/me")`.
 */

export const HOST_PREFIX = "/__peershare/h";

const PREFIXED = /^\/__peershare\/h(\d+)(\/.*)?$/;

/** `/__peershare/h2/x` → host 2 and `/x`; anything else is host 0's own path. */
export function splitHostPath(pathname: string): { index: number; path: string } {
  const match = PREFIXED.exec(pathname);
  if (match == null) return { index: 0, path: pathname };
  return { index: Number(match[1]), path: match[2] ?? "/" };
}

/** The path a request for host `index` carries; host 0 and an already prefixed path stay as they are. */
export function withHostPrefix(index: number, pathname: string): string {
  if (index <= 0 || PREFIXED.test(pathname)) return pathname;
  return `${HOST_PREFIX}${index}${pathname}`;
}

/**
 * The session names of one Service's hosts: `base` for host 0, `base-h1`, `base-h2`… after it.
 * Derived, not stored, so a page can find its sibling origins from its own name alone.
 */
export function hostSessionName(base: string, index: number): string {
  return index <= 0 ? base : `${base}-h${index}`;
}

/** The inverse of `hostSessionName` for a name known to be host `index`'s. */
export function sessionBaseName(name: string, index: number): string {
  const suffix = `-h${index}`;
  return index > 0 && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

/** The origins of a Service's hosts, in order, as the Guest's page needs them to follow redirects. */
export function hostOrigins(targets: readonly string[]): string[] {
  return targets.map((t) => (URL.canParse(t) ? new URL(t).origin : ""));
}

/** The address as asked for: its origin. A path or a query is not part of "host and port". */
export function requestedOrigin(text: string): string | undefined {
  const trimmed = text.trim();
  if (!/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed)) return undefined;
  const url = new URL(trimmed);
  return url.username === "" && url.password === "" ? url.origin : undefined;
}

/** Host and effective port of an origin, the scheme only filling in a default: `http://a` is `a:80`. */
export function addressKey(origin: string): string {
  if (!URL.canParse(origin)) return origin;
  const url = new URL(origin);
  const port = url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
  return `${url.hostname.toLowerCase()}:${port}`;
}

/** What the address bar needs of a share to find which one answers an address. */
export interface AddressableShare {
  id: string;
  /** The origins of the share's hosts, the first its own. */
  origins?: string[];
}

/**
 * Which share can answer a typed address, and the path to open in it. A full http(s) URL goes to
 * the share that has its host (the same host and port, whatever the scheme says; a host that is
 * not the share's first opens on its own session, `withHostPrefix`). A path, or anything that
 * is not a full URL, belongs to `current`. `undefined`: no share has that host, or it is not an
 * address (another scheme, or nothing).
 */
export function resolveAddress(
  input: string,
  shares: readonly AddressableShare[],
  current?: string,
): { serviceId: string; path: string } | undefined {
  const text = input.trim();
  if (text === "") return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme == null) {
    if (current == null) return undefined;
    const path = pathOf(text);
    return path == null ? undefined : { serviceId: current, path };
  }
  if (scheme !== "http" && scheme !== "https") return undefined;
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  const wanted = addressKey(url.origin);
  // The current share first: two shares of one app may list the same host.
  const ordered = [...shares].sort((a, b) => Number(b.id === current) - Number(a.id === current));
  for (const share of ordered) {
    const at = (share.origins ?? []).findIndex((o) => o !== "" && addressKey(o) === wanted);
    if (at < 0) continue;
    const path = `${url.pathname.replace(/^\/+/, "/")}${url.search}${url.hash}`;
    return { serviceId: share.id, path: withHostPrefix(at, path) };
  }
  // A Sharer whose catalog does not say its hosts (an older PeerShare): the open share takes it,
  // as a pasted address always did, its host dropped.
  const open = shares.find((s) => s.id === current);
  if (open != null && (open.origins ?? []).length === 0)
    return {
      serviceId: open.id,
      path: `${url.pathname.replace(/^\/+/, "/")}${url.search}${url.hash}`,
    };
  return undefined;
}

function pathOf(text: string): string | undefined {
  try {
    const url = new URL(`http://share.invalid/${text.replace(/^[/\\]+/, "")}`);
    return `${url.pathname.replace(/^\/+/, "/")}${url.search}${url.hash}`;
  } catch {
    return undefined;
  }
}

/** The address bar's text for a page of a share: its full address when its origin is known. */
export function addressOf(share: AddressableShare, path: string): string {
  const { index, path: rest } = splitHostPath(path);
  const origin = share.origins?.[index];
  return origin != null && origin !== "" ? `${origin}${rest}` : rest;
}
