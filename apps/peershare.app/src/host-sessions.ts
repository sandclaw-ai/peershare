/**
 * A Service with several hosts, in a Guest's page: one session origin per host, and the two
 * translations that make them one app (see `@statewalker/peershare.share`'s `hosts.ts`).
 *
 * 1. A request on host N's origin is sent to the Sharer with `/__peershare/hN` before its path.
 * 2. A redirect to one of the app's own addresses (`Location: http://auth.x.localhost/login`)
 *    becomes the address of that host's session origin, so the Guest's browser follows it.
 */

import { withHostPrefix } from "@statewalker/peershare.share";

/** `request` for host `index`: its path carries the host's prefix; host 0 is left alone. */
export async function toHost(request: Request, index: number): Promise<Request> {
  const url = new URL(request.url);
  const path = withHostPrefix(index, url.pathname);
  if (path === url.pathname) return request;
  const body =
    request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();
  return new Request(new URL(`${path}${url.search}`, url.origin), {
    method: request.method,
    headers: request.headers,
    body,
    signal: request.signal,
  });
}

/**
 * `response` with a redirect to one of the app's addresses turned into the same page on that
 * host's session origin (`roots[k]`). A redirect to the host's own address is just a path.
 * Anything else, and every response that is not a redirect, is returned as it is.
 */
export function followHosts(
  response: Response,
  requestUrl: string,
  self: number,
  origins: readonly string[],
  roots: readonly (string | undefined)[],
): Response {
  const location = response.headers.get("location");
  if (location == null || response.status < 300 || response.status >= 400) return response;
  const at = (() => {
    try {
      return new URL(location, requestUrl);
    } catch {
      return undefined;
    }
  })();
  if (at == null || at.origin === new URL(requestUrl).origin) return response;
  const host = origins.indexOf(at.origin);
  if (host < 0) return response;
  const path = `${at.pathname}${at.search}${at.hash}`;
  const root = roots[host];
  // A host whose session is not open yet cannot be followed to: left as the app wrote it.
  const next = host === self ? path : root == null ? undefined : new URL(path, root).href;
  if (next == null) return response;
  const headers = new Headers(response.headers);
  headers.set("location", next);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * The pairs to translate by: this Guest's session origin of each host, and the origin the app
 * itself knows that host by. `roots` are the sessions' root URLs, `origins` the app's.
 */
export function originPairs(
  roots: readonly (string | undefined)[],
  origins: readonly string[],
): [session: string, app: string][] {
  const pairs: [string, string][] = [];
  roots.forEach((root, index) => {
    const app = origins[index];
    if (root != null && app != null && app !== "") pairs.push([new URL(root).origin, app]);
  });
  return pairs;
}

/** `text` with each session origin, raw or percent-encoded, replaced by the app's own. */
export function toAppOrigins(text: string, pairs: readonly [string, string][]): string {
  let out = text;
  for (const [session, app] of pairs) {
    out = out.split(session).join(app);
    out = out.split(encodeURIComponent(session)).join(encodeURIComponent(app));
  }
  return out;
}

/**
 * `request` as the app should read it: where it names one of this Guest's session origins, in
 * its query or in a form body, it names the app's own address instead.
 *
 * WHY. An app that builds an address from `location` (an OpenID Connect `redirect_uri`, an
 * absolute link it sends to the server) puts the Guest's random session origin in it, and a login
 * server checks it against the addresses it knows: the app's. The way back is already handled
 * (`followHosts` turns the app's address in a redirect into the session's).
 */
export async function withAppOrigins(
  request: Request,
  pairs: readonly [string, string][],
): Promise<Request> {
  if (pairs.length === 0) return request;
  const url = new URL(request.url);
  const search = toAppOrigins(url.search, pairs);
  const form = (request.headers.get("content-type") ?? "").includes(
    "application/x-www-form-urlencoded",
  );
  const bodyless = request.method === "GET" || request.method === "HEAD";
  if (search === url.search && (bodyless || !form)) return request;
  const headers = new Headers(request.headers);
  let body: BodyInit | null = null;
  if (!bodyless) {
    if (form) {
      body = toAppOrigins(await request.text(), pairs);
      headers.delete("content-length");
    } else body = await request.arrayBuffer();
  }
  url.search = search;
  return new Request(url, {
    method: request.method,
    headers,
    body,
    signal: request.signal,
  });
}
