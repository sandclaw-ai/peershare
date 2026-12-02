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
