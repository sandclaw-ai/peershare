/**
 * Makes a request look like the one the app's own page would have sent.
 *
 * WHY. The Sharer's browser calls the proxy from the PeerShare page, so the request the app
 * gets carries that page's `Origin`, `Referer` and `Sec-Fetch-Site: cross-site`. An app that
 * guards against cross-site requests (the CSRF check many frameworks make: "the `Origin` must be
 * mine") refuses every one of them, and the Guest sees a page that cannot save, log in or post.
 *
 * WHAT IT DOES, to the request on its way to the app:
 *   - `Origin`: the app's own origin on requests with a body, as a browser sends from a page
 *     of the same origin; removed from GET and HEAD, which a same-origin page sends without.
 *   - `Referer`: the app's own origin and `/`, where there was one.
 *   - `Sec-Fetch-Site`: `same-origin`, where there was one.
 * Anything else the browser added (`Sec-Fetch-Mode`, `Sec-Fetch-Dest`, the user agent) stays.
 *
 * WHAT IT MEANS FOR SECURITY: `apps/peershare.help/src/pages/security.astro`, "What the app can
 * no longer tell". Short: after this, a request that carries the proxy's key looks to the app
 * like its own page's, so the app's cross-site defence no longer stands between that key and the
 * app. `--keep-origin` turns it off; `--rewrite-only` limits it to the apps being shared.
 */

export function asOwnPage(headers: Headers, url: URL, method: string): void {
  const own = url.origin;
  if (method === "GET" || method === "HEAD") headers.delete("origin");
  else headers.set("origin", own);
  if (headers.has("referer")) headers.set("referer", `${own}/`);
  if (headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
}

/** Whether the Origin of a request to `origin` is rewritten: for every target, or only for those listed. */
export function rewritesOriginFor(origin: string, only: readonly string[] = []): boolean {
  return only.length === 0 || only.includes(origin);
}

export interface OwnPageOptions {
  /** Only requests to these origins are rewritten. Empty or absent: all of them. */
  only?: readonly string[];
}

/**
 * A `fetch` for `createBridge({ fetchImpl })`. The Bridge has already checked the caller (its
 * page's origin and its key) by the time it calls this, so only a caller that is let in is
 * ever made to look like the app's own page.
 */
export function ownPageFetch(options: OwnPageOptions = {}): typeof fetch {
  const only = options.only ?? [];
  return (input, init) => {
    if (input instanceof Request) {
      const url = new URL(input.url);
      if (rewritesOriginFor(url.origin, only)) asOwnPage(input.headers, url, input.method);
    }
    return fetch(input, init);
  };
}
