/**
 * Served by the session zone as `/_shell/url-patch.js`, and put first in the HTML pages of a
 * Service whose Sharer switched "Fix links and live connections" on. The Sharer's side adds the
 * tag (`data-peershare` carries which host this page is and the app's origins); this file is
 * the same for every Service.
 *
 * WHAT IT FIXES. An app that knows several addresses of itself (`shop.x.localhost` and
 * `auth.x.localhost`) writes them into its code: a `fetch` to the auth host, a link, a form, a
 * WebSocket, a `location.href`. In a Guest's browser those names mean the Guest's own computer.
 * Two ways to reach another of the app's hosts, from the page of host `self`:
 *
 *   - a CALL (fetch, XMLHttpRequest, EventSource, WebSocket) goes to this origin with the
 *     host's prefix, `/__peershare/h1/…`: the same origin, so no CORS, and the Sharer's side
 *     knows where it is meant for;
 *   - a NAVIGATION (link, form, window.open, location) goes to the host's own session origin,
 *     which a page finds from its own name (`<name>`, `<name>-h1`… in one zone).
 *
 * It runs after the WebSocket shim (`ws-shim.ts`), which handles sockets to this origin.
 * What it cannot catch: a navigation the browser does not announce (a `<meta refresh>`), and
 * `location.href = …` in a browser without the Navigation API (Firefox): links, forms and the
 * server's own redirects still work there.
 */

const PREFIX = "/__peershare/h";

interface Config {
  self: number;
  hosts: string[];
}

const script = document.currentScript as HTMLScriptElement | null;
let config: Config | undefined;
try {
  config = JSON.parse(decodeURIComponent(script?.dataset.peershare ?? "")) as Config;
} catch {
  // Not put there by a Sharer: nothing to patch.
}

if (config != null && Array.isArray(config.hosts)) {
  const { self, hosts } = config;
  const here = new URL(location.href);
  const [label = "", ...zone] = here.hostname.split(".");
  const base =
    self > 0 && label.endsWith(`-h${self}`) ? label.slice(0, -`-h${self}`.length) : label;
  const originOf = (index: number) =>
    `${here.protocol}//${index === 0 ? base : `${base}-h${index}`}.${zone.join(".")}${here.port ? `:${here.port}` : ""}`;

  /** Which of the app's hosts `url` names, if any (its own origin among them). */
  const hostOf = (url: URL): number => hosts.indexOf(url.origin === "null" ? "" : url.origin);
  const parse = (input: string | URL): URL | undefined => {
    try {
      return new URL(input, location.href);
    } catch {
      return undefined;
    }
  };
  const tail = (url: URL) => `${url.pathname}${url.search}${url.hash}`;

  /** For a call: this origin, with the host's prefix unless it is this page's own host. */
  const forCall = (input: string | URL): string | undefined => {
    const url = parse(input);
    if (url == null || url.origin === location.origin) return undefined;
    const host = hostOf(url);
    if (host < 0) return undefined;
    return `${location.origin}${host === self ? "" : `${PREFIX}${host}`}${tail(url)}`;
  };
  /** For a navigation: the host's own session origin. */
  const forPage = (input: string | URL): string | undefined => {
    const url = parse(input);
    if (url == null || url.origin === location.origin) return undefined;
    const host = hostOf(url);
    return host < 0 ? undefined : `${originOf(host)}${tail(url)}`;
  };
  /** The same for a ws(s) URL, which names its host by the http(s) scheme's origin. */
  const forSocket = (input: string | URL): string | undefined => {
    const url = parse(input);
    if (url == null || (url.protocol !== "ws:" && url.protocol !== "wss:")) return undefined;
    const http = new URL(url.href.replace(/^ws/, "http"));
    const host = hostOf(http);
    if (host < 0) return undefined;
    return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${host === self ? "" : `${PREFIX}${host}`}${tail(url)}`;
  };

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === "string" || input instanceof URL) {
      const to = forCall(input);
      return nativeFetch(to ?? input, init);
    }
    const to = forCall(input.url);
    return nativeFetch(to == null ? input : new Request(to, input), init);
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    return (open as (...args: unknown[]) => void).call(this, method, forCall(url) ?? url, ...rest);
  } as typeof open;

  // A Proxy keeps what a page expects of the class (statics, `prototype`, `instanceof`), and
  // stays constructible however a build rewrites function expressions.
  const NativeEventSource = window.EventSource;
  if (NativeEventSource != null) {
    window.EventSource = new Proxy(NativeEventSource, {
      construct: (target, [url, init], newTarget) =>
        Reflect.construct(target, [forCall(url) ?? url, init], newTarget),
    });
  }

  // The shim has already put its own WebSocket in place: this one hands it the right URL.
  window.WebSocket = new Proxy(window.WebSocket, {
    construct: (target, [url, protocols], newTarget) =>
      Reflect.construct(target, [forSocket(url) ?? url, protocols], newTarget),
  });

  const nativeOpen = window.open.bind(window);
  window.open = (url?: string | URL, ...rest: [string?, string?]) =>
    nativeOpen(url == null ? url : (forPage(url) ?? url), ...rest);

  // Links and forms: the address is changed when the click or the submit happens.
  document.addEventListener(
    "click",
    (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const to = forPage(anchor.href);
      if (to != null) anchor.href = to;
    },
    true,
  );
  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      const to = forPage(form.action);
      if (to != null) form.action = to;
    },
    true,
  );

  // `location.href = …`, `location.assign`, and whatever else navigates: announced here (Chromium).
  const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
  navigation?.addEventListener("navigate", (raw) => {
    const event = raw as Event & {
      cancelable: boolean;
      navigationType: string;
      destination: { url: string };
    };
    if (!event.cancelable || event.navigationType === "traverse") return;
    const to = forPage(event.destination.url);
    if (to == null) return;
    event.preventDefault();
    location.assign(to);
  });
}
