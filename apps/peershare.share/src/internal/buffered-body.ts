/**
 * A request whose body the upstream reads whole instead of streaming.
 *
 * WHY. `urlUpstream` (`@statewalker/webrun-http-proxy`) streams a request body when
 * `request.body` exists, which it does in Chromium. A streamed body in `fetch` needs HTTP/2, and
 * the Bridge is a plain HTTP/1.1 server on loopback, so Chromium answers `Failed to fetch` to
 * EVERY POST with a body: a login form, an upload, an API call. Firefox has no `Request.body`,
 * and `urlUpstream` buffers there. This hands it the Firefox view of the request: the same
 * request, with `body` unreadable, so it takes the buffering path it already has.
 *
 * COST. The whole body is held in the Sharer's tab for the time of the request.
 */
export function withBufferedBody(request: Request): Request {
  if (request.method === "GET" || request.method === "HEAD") return request;
  return new Proxy(request, {
    get(target, property) {
      if (property === "body") return undefined;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
