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
