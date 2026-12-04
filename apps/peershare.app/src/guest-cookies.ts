/**
 * The Guest's cookies for a share, kept in the Guest's own browser tab, for routes that cannot keep
 * them (the browser extension: a `fetch` there can neither send a `Cookie` nor read a `Set-Cookie`).
 *
 * WHY HERE. This is the side that already rewrites what the app's pages see, it speaks to one Guest
 * only (so no guest id, and no other Guest's login can ever be in reach), and it needs no new
 * permission in the extension. The route carries two headers, and nothing else is its business:
 *
 *   request  `x-peershare-cookie`:      the `Cookie` header this jar has for the address
 *   response `x-peershare-set-cookie`:  the answer's `Set-Cookie` values, as a JSON array
 *
 * The proxy keeps its own jar at the Sharer and sends neither: with it, these stay unused.
 * Cookies are matched the way a browser does (`CookieJar`, RFC 6265), against the app's real
 * address, not the isolated origin the page runs on. They live until this tab is closed.
 */

import { COOKIE_HEADER, SET_COOKIE_HEADER } from "@statewalker/peershare.share";
import { CookieJar, noteCookies } from "../proxy/cookie-jar.ts";

export { COOKIE_HEADER, SET_COOKIE_HEADER };

const jars = new Map<string, CookieJar>();

/** One jar per share (its hosts share it: a `Domain=` cookie reaches its sibling hosts). */
export function jarFor(serviceId: string): CookieJar {
  let jar = jars.get(serviceId);
  if (jar == null) {
    jar = new CookieJar();
    jars.set(serviceId, jar);
  }
  return jar;
}

/** Forgets a share's cookies (the Guest signs out of it, or the share goes away). */
export function dropJar(serviceId: string): void {
  jars.delete(serviceId);
}

/** The request with the jar's `Cookie` for `url` added; the same request when there is none. */
export async function withCookie(
  request: Request,
  jar: CookieJar,
  url: URL,
): Promise<{ request: Request; cookie: string | undefined }> {
  const cookie = jar.header(url);
  if (cookie == null) return { request, cookie };
  const headers = new Headers(request.headers);
  headers.set(COOKIE_HEADER, cookie);
  const bodyless = request.method === "GET" || request.method === "HEAD";
  const body = bodyless ? undefined : await request.arrayBuffer();
  return {
    cookie,
    request: new Request(request.url, {
      method: request.method,
      headers,
      ...(body != null && body.byteLength > 0 ? { body } : {}),
      signal: request.signal,
    }),
  };
}

/**
 * Keeps the cookies an answer carries, and gives the answer without the header. `note` is for the
 * Guest's request log: names only (`sent a; kept b; deleted c; refused: Domain=…`).
 */
export function keepCookies(
  response: Response,
  jar: CookieJar,
  url: URL,
  sent: string | undefined,
): { response: Response; note: string | undefined } {
  const raw = response.headers.get(SET_COOKIE_HEADER);
  let list: string[] = [];
  if (raw != null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed.filter((c): c is string => typeof c === "string");
    } catch {
      // Not ours to read: dropped below with the header.
    }
  }
  const note = noteCookies(jar, url, sent, list);
  if (raw == null) return { response, note: note === "" ? undefined : note };
  const headers = new Headers(response.headers);
  headers.delete(SET_COOKIE_HEADER);
  const nullBody = [101, 204, 205, 304].includes(response.status);
  return {
    note: note === "" ? undefined : note,
    response: new Response(nullBody ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
  };
}
