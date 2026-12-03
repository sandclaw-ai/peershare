/**
 * What makes the Difficult App difficult: each feature is one thing that breaks a website when
 * it is not served from its own address, switched on and off while the app runs.
 *
 * `needs` says which of the Sharer's flags the feature takes to work for a Guest. It is the
 * claim the end-to-end test (`apps/peershare.app/e2e-browser/difficult.test.ts`) holds
 * PeerShare to: without a needed flag the feature must fail, with all of them it must pass.
 * A `gap` is a feature PeerShare cannot yet make work with any flag: the test expects it to
 * fail, and says so when it starts to pass, so the table here is updated and the gap closed.
 * An `unsupported` feature is one no flag could fix, and is expected to fail for good.
 */

export interface Needs {
  /** The login host is listed under "Other addresses of this app". */
  extraHost?: boolean;
  /** "Fix links and live connections" is on. */
  patch?: boolean;
  /** "Show it even if it forbids embedding" is on. */
  allowFraming?: boolean;
  /** "Pretend its service worker is installed" is on. */
  stubWorker?: boolean;
}

export interface FeatureInfo {
  title: string;
  /** What fails for a Guest, in a sentence, when it is left unfixed. */
  why: string;
  needs: Needs;
  /** No flag makes it work yet: PeerShare could, and has not. */
  gap?: boolean;
  /** No flag will: it needs something PeerShare cannot give a Guest. */
  unsupported?: boolean;
}

export const FEATURES = {
  "ws-own": {
    title: "WebSocket to the app's own host",
    why: "A browser socket cannot go through a ServiceWorker; PeerShare's shim carries it.",
    needs: {},
  },
  sse: {
    title: "Server-sent events (a streamed response)",
    why: "The response never ends; it must be relayed as it comes.",
    needs: {},
  },
  gzip: {
    title: "Compressed responses",
    why: "A body the Bridge decoded must not keep its Content-Encoding.",
    needs: {},
  },
  range: {
    title: "Range requests (206 Partial Content)",
    why: "Media players and downloads ask for pieces.",
    needs: {},
  },
  upload: {
    title: "A 1 MB upload",
    why: "A request body is carried over the mesh.",
    needs: {},
  },
  "frame-deny": {
    title: "Refuses to be shown in a frame (X-Frame-Options, frame-ancestors)",
    why: "Guests see every app inside the PeerShare page, so the browser shows an error.",
    needs: { allowFraming: true },
  },
  "csp-self": {
    title: "A strict Content-Security-Policy (everything from 'self')",
    why: "The app's own policy blocks any call to another origin: with the patch, the call goes to the page's own origin instead (try it together with fetch-other and ws-other).",
    needs: {},
  },
  login: {
    title: "Login on another host (redirects there and back, a Domain cookie)",
    why: "The redirect names the login host, which on a Guest's computer is not the app's.",
    needs: { extraHost: true },
  },
  "fetch-other": {
    title: "The page calls the login host (fetch, with cookies)",
    why: "The call names the login host and the browser blocks it (CORS).",
    needs: { extraHost: true, patch: true },
  },
  "ws-other": {
    title: "WebSocket to the login host",
    why: "The socket names the login host: on a Guest's computer, not the app's.",
    needs: { extraHost: true, patch: true },
  },
  "api-host": {
    title: "A backend on a third host that the Sharer has not shared (until a Guest asks)",
    why: "The page calls it, and it is nowhere for the Guest: the Guest asks the Sharer to share it.",
    needs: { extraHost: true, patch: true },
  },
  "keycloak-like": {
    title:
      "A login page that says no for several different reasons, each labelled (cookie, Origin, Referer, Sec-Fetch-Site)",
    why: "Any of those gates can answer 403: which one it was tells which part of the route fails (the diagnosis in login-diagnosis.test.ts).",
    needs: { extraHost: true, patch: true },
  },
  "no-referrer": {
    title:
      "Pages that send Referrer-Policy: no-referrer (Keycloak does), with links and forms inside them",
    why: "A click or a submit inside such a page is a navigation with no Referer, and the session worker refuses navigations it cannot tell came from its own app.",
    needs: {},
  },
  "abs-assets": {
    title: "Stylesheets, images and fonts at the app's own absolute address (HTML, CSS and script)",
    why: "The browser asks the Guest's own computer for them (refused), or blocks them as mixed content.",
    needs: { patch: true },
  },
  "oidc-redirect": {
    title: "Login that builds its redirect_uri from location (OpenID Connect)",
    why: "The page's address is the Guest's session origin, which the login server does not know.",
    needs: { extraHost: true, patch: true },
  },
  "abs-nav": {
    title: "Links and location changes to the app's own absolute address",
    why: "An absolute address leaves the Guest's session for their own computer.",
    needs: { patch: true },
  },
  "origin-check": {
    title: "Refuses a POST whose Origin is not its own (CSRF check)",
    why: "Without the proxy's rewrite the app sees the Sharer's PeerShare page as the Origin.",
    needs: {},
  },
  "referer-check": {
    title: "Refuses a request whose Referer is not its own page",
    why: "Without the proxy's rewrite the app sees the Sharer's PeerShare page as the Referer.",
    needs: {},
  },
  "sec-fetch-check": {
    title: "Refuses a request that is not Sec-Fetch-Site: same-origin",
    why: "Without the proxy's rewrite the app sees a cross-site request.",
    needs: {},
  },
  "sw-register": {
    title: "Registers a ServiceWorker of its own, and fails if it cannot",
    why: "A page cannot register a worker for a Guest: the call is rejected. (Waiting for `ready` or reading `controller` works: PeerShare's own worker answers.)",
    needs: { stubWorker: true },
  },
  "sw-needs-worker": {
    title: "Needs its ServiceWorker to do something (here: answer a message)",
    why: "The page's worker is PeerShare's own: the app's never runs, so nothing answers.",
    needs: {},
    unsupported: true,
  },
} as const satisfies Record<string, FeatureInfo>;

export type FeatureName = keyof typeof FEATURES;

export const FEATURE_NAMES = Object.keys(FEATURES) as FeatureName[];

export function isFeature(name: string): name is FeatureName {
  return name in FEATURES;
}
