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
 * FRAMES AND MESSAGES. A frame a script makes for another of the app's hosts (keycloak-js's login
 * status check) is set to that host's own session origin, like a link. What the two pages say to
 * each other by `postMessage` names origins: the app's own addresses. Here, a message TO an app
 * address is sent to that host's session origin, and a message FROM another host's session
 * origin says it comes from the app's address, as the app expects. A message from this page's
 * own origin keeps it (`location.origin`, which is what a page compares it with).
 *
 * It runs after the WebSocket shim (`ws-shim.ts`), which handles sockets to this origin.
 * Elements a script makes (a stylesheet link, an image) get their address changed as it is set;
 * the app's CSS and HTML are rewritten on the Sharer's side (`rewrite-hosts.ts`).
 *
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
  /**
   * The same for a socket's URL: `ws:` or `wss:`, or `http:` or `https:`, which browsers accept for
   * a WebSocket too. The host is named by the http(s) scheme's origin.
   */
  const forSocket = (input: string | URL): string | undefined => {
    const url = parse(input);
    if (url == null) return undefined;
    const socket = url.protocol === "ws:" || url.protocol === "wss:";
    if (!socket && url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    const http = socket ? new URL(url.href.replace(/^ws/, "http")) : url;
    const host = hostOf(http);
    if (host < 0) return undefined;
    return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${host === self ? "" : `${PREFIX}${host}`}${tail(url)}`;
  };

  // A worker's socket to another of the app's hosts: the page's shim asks which path on this
  // session carries it (`ws-shim.ts`, "Web Workers").
  window.__peershareSocketPath = (url: URL) => {
    const mapped = forSocket(url.href);
    if (mapped == null) return undefined;
    const at = new URL(mapped);
    return `${at.pathname}${at.search}`;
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

  // Elements a script makes (a theme that appends its stylesheet, an image): the address is changed
  // as it is set, before the element is in the page. What the server sends in its HTML and CSS is
  // done on the Sharer's side (`rewrite-hosts.ts`): it must be, to be before the browser asks.
  const subresource: Record<string, string[]> = {
    img: ["src"],
    script: ["src"],
    link: ["href"],
    source: ["src"],
    video: ["src", "poster"],
    audio: ["src"],
    track: ["src"],
    embed: ["src"],
  };
  const wrapSetter = (proto: object, property: string) => {
    const descriptor = Object.getOwnPropertyDescriptor(proto, property);
    if (descriptor?.set == null) return;
    const set = descriptor.set;
    Object.defineProperty(proto, property, {
      ...descriptor,
      set(this: unknown, value: string) {
        set.call(this, forCall(String(value)) ?? value);
      },
    });
  };
  /** The same for an address the page NAVIGATES to (a frame), not one it calls. */
  function wrapNavigationSetter(proto: object, property: string) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, property);
    if (descriptor?.set == null) return;
    const set = descriptor.set;
    Object.defineProperty(proto, property, {
      ...descriptor,
      set(this: unknown, value: string) {
        set.call(this, forPage(String(value)) ?? value);
      },
    });
  }
  wrapSetter(HTMLImageElement.prototype, "src");
  wrapSetter(HTMLScriptElement.prototype, "src");
  wrapSetter(HTMLLinkElement.prototype, "href");
  wrapSetter(HTMLSourceElement.prototype, "src");
  wrapSetter(HTMLMediaElement.prototype, "src");
  wrapSetter(HTMLVideoElement.prototype, "poster");
  wrapSetter(HTMLTrackElement.prototype, "src");
  wrapSetter(HTMLEmbedElement.prototype, "src");
  // Frames: the address of an iframe a script makes is set to its host's session origin, before
  // the frame is in the page (it starts loading as soon as it has an address).
  wrapNavigationSetter(HTMLIFrameElement.prototype, "src");
  const FRAMES = new Set(["iframe", "frame"]);
  const nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    const attribute = name.toLowerCase();
    let text = value;
    if (FRAMES.has(this.localName) && attribute === "src") text = forPage(String(value)) ?? value;
    else if (subresource[this.localName]?.includes(attribute))
      text = forCall(String(value)) ?? value;
    return nativeSetAttribute.call(this, name, text);
  };

  // Messages between frames of the app's hosts (see the top of this file).
  const sessionToApp = new Map<string, string>();
  hosts.forEach((app, index) => {
    if (index !== self && app !== "") sessionToApp.set(originOf(index), app);
  });
  const appToSession = (origin: unknown): string | undefined => {
    if (typeof origin !== "string") return undefined;
    const host = hosts.indexOf(origin);
    return host < 0 ? undefined : originOf(host);
  };
  /** The second argument of `postMessage` (a target origin, or options with one), mapped. */
  const targetFor = (second: unknown): unknown => {
    if (typeof second === "string") return appToSession(second) ?? second;
    if (second != null && typeof second === "object" && "targetOrigin" in second) {
      const options = second as { targetOrigin?: unknown };
      const mapped = appToSession(options.targetOrigin);
      if (mapped != null) return { ...options, targetOrigin: mapped };
    }
    return second;
  };
  // A window of this page's own origin has the prototype's method...
  const nativePostMessage = Window.prototype.postMessage;
  Window.prototype.postMessage = function (
    this: Window,
    message: unknown,
    second?: unknown,
    ...rest: unknown[]
  ) {
    return (nativePostMessage as (...a: unknown[]) => void).call(
      this,
      message,
      targetFor(second),
      ...rest,
    );
  } as typeof Window.prototype.postMessage;

  // ...but a window of ANOTHER origin (a login host's frame, which is another session) answers with
  // a function of its own that no prototype reaches. So the references a page gets to such windows
  // (a frame's `contentWindow`, `parent`, `opener`, a message's `source`) are one wrapper per window,
  // the same each time (so `event.source === frame.contentWindow` still holds), that maps the target.
  const wrappers = new WeakMap<object, Window>();
  const crossOrigin = (win: Window): boolean => {
    try {
      void win.document;
      return false;
    } catch {
      return true;
    }
  };
  const wrapWindow = <T extends Window | null>(win: T): T => {
    if (win == null || !crossOrigin(win)) return win;
    let wrapper = wrappers.get(win);
    if (wrapper == null) {
      const made: Window = new Proxy(win, {
        get(target, property) {
          if (property === "postMessage")
            return (message: unknown, second?: unknown, ...rest: unknown[]) =>
              (target.postMessage as (...a: unknown[]) => void).call(
                target,
                message,
                targetFor(second),
                ...rest,
              );
          if (property === "window" || property === "self" || property === "frames") return made;
          const value = Reflect.get(target, property);
          if (property === "parent" || property === "top" || property === "opener")
            return wrapWindow(value as Window | null);
          return typeof value === "function" ? value.bind(target) : value;
        },
        set(target, property, value) {
          return Reflect.set(target, property, value);
        },
      });
      wrappers.set(win, made);
      wrapper = made;
    }
    return wrapper as T;
  };
  const wrapGetter = (proto: object, property: string) => {
    const get = Object.getOwnPropertyDescriptor(proto, property)?.get;
    if (get == null) return;
    Object.defineProperty(proto, property, {
      ...Object.getOwnPropertyDescriptor(proto, property),
      get(this: unknown) {
        return wrapWindow(get.call(this) as Window | null);
      },
    });
  };
  wrapGetter(HTMLIFrameElement.prototype, "contentWindow");
  wrapGetter(MessageEvent.prototype, "source");
  for (const property of ["parent", "opener"]) {
    try {
      const own = Object.getOwnPropertyDescriptor(window, property);
      if (own?.get != null && own.configurable) wrapGetter(window, property);
    } catch {
      // Not redefinable in this browser: a page that uses it keeps the unwrapped window.
    }
  }
  const originGetter = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "origin")?.get;
  if (originGetter != null) {
    Object.defineProperty(MessageEvent.prototype, "origin", {
      configurable: true,
      enumerable: true,
      get(this: MessageEvent) {
        const real = originGetter.call(this) as string;
        return sessionToApp.get(real) ?? real;
      },
    });
  }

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

  // The same, in the page's markup: a link or a form that names another of the app's hosts is
  // set to that host's own page as it appears, so a middle-click, "open in a new tab", "copy link"
  // and a script's `form.submit()` go there too, not only a click this script sees. (The server's
  // text cannot be rewritten for this: a Guest's session origins are not known to the Sharer.)
  const rewriteNavigation = (element: Element) => {
    if (element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement) {
      const to = forPage(element.href);
      if (to != null) element.href = to;
    } else if (element instanceof HTMLFormElement) {
      const to = forPage(element.action);
      if (to != null) element.action = to;
    } else if (element instanceof HTMLIFrameElement) {
      // A frame written in the page's markup (one a script makes is done as its address is set).
      const to = forPage(element.src);
      if (to != null) element.src = to;
    }
  };
  const NAVIGATIONS = "a[href], area[href], form[action], iframe[src]";
  const scan = (root: Element | Document) => {
    if (root instanceof Element && root.matches(NAVIGATIONS)) rewriteNavigation(root);
    for (const found of root.querySelectorAll(NAVIGATIONS)) rewriteNavigation(found);
  };
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes") rewriteNavigation(change.target as Element);
      else for (const node of change.addedNodes) if (node instanceof Element) scan(node);
    }
  }).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href", "action", "src"],
  });
  document.addEventListener("DOMContentLoaded", () => scan(document), { once: true });
  const nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
    rewriteNavigation(this);
    return nativeSubmit.call(this);
  };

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
