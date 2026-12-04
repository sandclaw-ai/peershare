/**
 * A cookie jar that behaves like a browser's, for the Bridge's Guests.
 *
 * WHY. The Bridge's own jar (`createBridge({ cookieJars: true })`) is "a spike's cookie
 * jar: name and value only". Two hosts of one service (`shop.x.localhost`, `auth.x.localhost`)
 * that both set `session` overwrote each other, and a cookie went to every host whatever its
 * `Domain` and `Path`. This keeps cookies the way RFC 6265 does: by (name, domain, path),
 * host-only unless a `Domain` was given, sent only where the domain and path match.
 *
 * One jar per Guest, so Guests still never share a login.
 *
 * Not done, on purpose: `SameSite` (nothing here is a browser's cross-site request), the public
 * suffix list (a `Domain` with no dot, other than the host itself, is refused instead),
 * `HttpOnly` (the page never sees these cookies at all).
 */

interface Cookie {
  name: string;
  value: string;
  /** Lowercase, no leading dot. */
  domain: string;
  /** No `Domain` attribute: sent to that exact host only. */
  hostOnly: boolean;
  path: string;
  secure: boolean;
  /** ms since epoch; `undefined` is a session cookie (kept until the Guest's jar is dropped). */
  expires?: number;
  /** Insertion order, to break ties as browsers do. */
  created: number;
}

const IP = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])$/i;

/** The path a cookie gets without a `Path` attribute (RFC 6265 §5.1.4). */
function defaultPath(pathname: string): string {
  if (!pathname.startsWith("/")) return "/";
  const last = pathname.lastIndexOf("/");
  return last <= 0 ? "/" : pathname.slice(0, last);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

function domainMatches(host: string, cookie: Cookie): boolean {
  if (cookie.hostOnly) return host === cookie.domain;
  return host === cookie.domain || (!IP.test(host) && host.endsWith(`.${cookie.domain}`));
}

/** http is "secure enough" on loopback names: browsers send `Secure` cookies there. */
function isSecureContext(url: URL): boolean {
  if (url.protocol === "https:") return true;
  const host = url.hostname;
  return (
    host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]"
  );
}

export class CookieJar {
  private readonly cookies = new Map<string, Cookie>();
  private counter = 0;

  /**
   * Keeps what `setCookie` (a `Set-Cookie` value) says, for a response from `url`. Says what it did,
   * for the sharer's list of requests: the cookie's name and `kept`, `deleted`, or why it was refused.
   */
  store(url: URL, setCookie: string, now = Date.now()): { name: string; result: string } {
    const [pair = "", ...attributes] = setCookie.split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, at).trim();
    if (at <= 0) return { name: pair.trim(), result: "refused: no name" };
    const value = pair.slice(at + 1).trim();
    const host = url.hostname.toLowerCase();

    let domain = host;
    let path = defaultPath(url.pathname);
    let secure = false;
    let expires: number | undefined;
    let maxAge: number | undefined;
    for (const attribute of attributes) {
      const eq = attribute.indexOf("=");
      const key = (eq < 0 ? attribute : attribute.slice(0, eq)).trim().toLowerCase();
      const val = eq < 0 ? "" : attribute.slice(eq + 1).trim();
      if (key === "domain" && val !== "") {
        const wanted = val.replace(/^\./, "").toLowerCase();
        // Another site's domain, or a bare suffix like "com": the whole cookie is refused.
        const ok =
          wanted === host ||
          (!IP.test(host) && wanted.includes(".") && host.endsWith(`.${wanted}`));
        if (!ok) return { name, result: `refused: Domain=${val}` };
        domain = wanted;
      } else if (key === "path" && val.startsWith("/")) path = val;
      else if (key === "secure") secure = true;
      else if (key === "max-age" && /^-?\d+$/.test(val)) maxAge = Number(val);
      else if (key === "expires") {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) expires = t;
      }
    }
    // A cookie with a Domain attribute is never host-only, whatever the domain is.
    const hostOnly = !attributes.some((a) => /^\s*domain\s*=\s*\S/i.test(a));
    if (maxAge != null) expires = maxAge <= 0 ? 0 : now + maxAge * 1000;

    const key = `${name}\n${domain}\n${path}`;
    if (expires != null && expires <= now) {
      this.cookies.delete(key);
      return { name, result: "deleted" };
    }
    const previous = this.cookies.get(key);
    this.cookies.set(key, {
      name,
      value,
      domain,
      hostOnly,
      path,
      secure,
      ...(expires != null ? { expires } : {}),
      created: previous?.created ?? this.counter++,
    });
    return { name, result: "kept" };
  }

  /** What the jar holds, as plain data: an extension's worker is stopped and started again, and keeps its jars in storage. */
  toJSON(): unknown {
    return { counter: this.counter, cookies: [...this.cookies.values()] };
  }

  /** A jar from what `toJSON` gave; anything else gives an empty one. */
  static from(data: unknown): CookieJar {
    const jar = new CookieJar();
    const d = data as { counter?: unknown; cookies?: unknown } | null;
    if (d == null || !Array.isArray(d.cookies)) return jar;
    for (const c of d.cookies as Cookie[]) {
      if (typeof c?.name !== "string" || typeof c.domain !== "string" || typeof c.path !== "string")
        continue;
      jar.cookies.set(`${c.name}\n${c.domain}\n${c.path}`, c);
    }
    jar.counter = typeof d.counter === "number" ? d.counter : jar.cookies.size;
    return jar;
  }

  /** The `Cookie` header for a request to `url`, or `undefined` when nothing applies. */
  header(url: URL, now = Date.now()): string | undefined {
    const host = url.hostname.toLowerCase();
    const matching: Cookie[] = [];
    for (const [key, cookie] of this.cookies) {
      if (cookie.expires != null && cookie.expires <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (!domainMatches(host, cookie)) continue;
      if (!pathMatches(url.pathname, cookie.path)) continue;
      if (cookie.secure && !isSecureContext(url)) continue;
      matching.push(cookie);
    }
    if (matching.length === 0) return undefined;
    // Longer paths first, then the older cookie (RFC 6265 §5.4).
    matching.sort((a, b) => b.path.length - a.path.length || a.created - b.created);
    return matching.map((c) => `${c.name}=${c.value}`).join("; ");
  }
}

/**
 * What the jar did for one request, for the Sharer's list: cookie NAMES only
 * (`sent a,b; kept c; deleted d; refused: Domain=…`). Stores the response's cookies as a side effect.
 */
export function noteCookies(
  jar: CookieJar,
  url: URL,
  sentHeader: string | undefined,
  setCookies: readonly string[],
): string {
  const names = (list: string[]) => list.map((n) => n.replace(/[^\w.\-%]/g, "")).join(",");
  const sent =
    sentHeader == null ? [] : sentHeader.split(";").map((c) => c.split("=")[0]?.trim() ?? "");
  const noted = setCookies.map((c) => jar.store(url, c));
  return [
    sent.length > 0 ? `sent ${names(sent)}` : "",
    ...noted.map((n) => `${n.result} ${names([n.name])}`),
  ]
    .filter((s) => s !== "")
    .join("; ");
}

/**
 * The jars of every Guest, by the id the Sharer's page names them with (their peer id): ONE set for
 * the proxy, so the cookies an app sets over HTTP are the ones its socket's handshake gets, and
 * the other way round. A Guest never reaches another's jar: the id comes from the Sharer's page,
 * which got it from the mesh, never from the Guest.
 */
export class GuestJars {
  private readonly jars = new Map<string, CookieJar>();

  /** The id is checked: a peer id is letters and digits; anything else gets no jar. */
  static valid(guest: string | null | undefined): guest is string {
    return guest != null && /^[A-Za-z0-9_-]{1,128}$/.test(guest);
  }

  jarFor(guest: string): CookieJar {
    let jar = this.jars.get(guest);
    if (jar == null) {
      jar = new CookieJar();
      this.jars.set(guest, jar);
    }
    return jar;
  }
}
