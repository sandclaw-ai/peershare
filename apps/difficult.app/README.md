# Difficult App

A web app that is hard to host anywhere but on its own machine, **on purpose**. It is PeerShare's
test for what can be shared with a Guest, and with which of the Sharer's flags. Every feature
that makes a site awkward to put behind another address is here, and each can be switched on and
off while the app runs.

Three hosts (the third is a backend), all on `127.0.0.1` (`*.localhost` names resolve to the loopback):

| Host | What |
|---|---|
| `shop.difficult.localhost:<port>` | the app: its page, its API, its WebSocket |
| `auth.difficult.localhost:<port>` | its login host: another address of the same app |
| `api.difficult.localhost:<port>` | a backend the Sharer may not have shared |

## The features

| Feature | What is hard about it | Needs |
|---|---|---|
| `ws-own` | a WebSocket to the app's own host | – |
| `sse` | a streamed response (server-sent events) | – |
| `gzip` | compressed responses | – |
| `range` | `Range` requests, `206 Partial Content` | – |
| `upload` | a 1 MB POST | – |
| `frame-deny` | `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'` | *Show it even if it forbids embedding* |
| `login` | login on the other host: redirects there and back, a `Domain` cookie, two cookies called `session` | *Other addresses of this app* |
| `fetch-other` | the page calls the login host with `fetch` and cookies | other address + *Fix links and live connections* |
| `ws-other` | a WebSocket to the login host | other address + *Fix links and live connections* |
| `csp-self` | a strict CSP: everything from `'self'` | – (use with `fetch-other`: the fix makes the call same-origin) |
| `keycloak-like` | a login page that says no for several labelled reasons: cookie, `Origin`, `Referer`, `Sec-Fetch-Site` | other address + *Fix links and live connections* (in `login-diagnosis.test.ts`, run through each route) |
| `no-referrer` | a page that sends `Referrer-Policy: no-referrer` (Keycloak does), with a link and a form inside it | – |
| `ws-subprotocol`, `ws-binary`, `ws-order`, `ws-server-first`, `ws-close-code`, `ws-http-scheme`, `ws-concurrent` | WebSockets to another host in the ways a socket is hard to carry: a chosen subprotocol, a 256 KB binary frame, 200 messages in order, a server that speaks first, a close code and reason, an `http://` URL, six sockets at once | other address + *Fix links and live connections* |
| `ws-worker`, `ws-cookie`, `ws-origin-check` | a socket opened in a Web Worker; a handshake that needs a login cookie; a handshake that checks `Origin` | **gaps**: a worker has its own `WebSocket`, and the proxy's own socket client sends no cookie and no `Origin` |
| `abs-assets` | stylesheets, images and fonts at the app's own absolute address: in its HTML, in its CSS (`@import`, `url()`), and made by a script | *Fix links and live connections* |
| `oidc-redirect` | a login that builds its `redirect_uri` from `location`, which the login server checks | other address + *Fix links and live connections* |
| `api-host` | a backend on a third host that was not shared: the Guest asks the Sharer for it | other address + *Fix links and live connections* (in `requests.test.ts`, the Sharer allows a Guest's request) |
| `abs-nav` | links and `location` changes to the app's own absolute address | *Fix links and live connections* |
| `origin-check` | refuses a POST whose `Origin` is not its own (the CSRF check) | – (the proxy rewrites `Origin`) |
| `referer-check` | refuses a request whose `Referer` is not its own page | – (the proxy rewrites it) |
| `sec-fetch-check` | refuses a request that is not `Sec-Fetch-Site: same-origin` | – (the proxy rewrites it) |
| `sw-register` | registers a ServiceWorker of its own, and fails if it cannot | *Pretend its service worker is installed* |
| `sw-needs-worker` | needs its worker to do something (answer a message) | **unsupported**: its worker never runs |

`src/features.ts` is the one place this table is written; the test below reads it.

## Run it by hand

```sh
pnpm --filter @statewalker/difficult.app start --features all
```

It prints the two addresses. Share the shop's in PeerShare, list the auth address under *Other
addresses of this app*, and switch features at `http://shop.difficult.localhost:<port>/__difficult`.
Open the shared page as a Guest: it lists each enabled feature as `pass` or `fail`.

## The test

`apps/peershare.app/e2e-browser/difficult.test.ts` shares the app through a local PeerShare
(`local/serve.mjs`: page, session shell, relay, Bridge with cookie jars) to a Guest in Chromium,
and walks a matrix of feature and flag combinations. It holds PeerShare to the table:

- without a flag a feature needs, it **must fail** (else the flag is not needed, and the table is wrong);
- with every flag it needs, it **must pass**;
- a `gap` or `unsupported` feature must fail; a `gap` that starts to pass is reported, so it can be moved out of `gap`.

The browser cannot resolve `shop.difficult.localhost` or `auth.difficult.localhost` (as on a real
Guest's computer), so a call that PeerShare does not carry has nowhere to go and fails.

```sh
cd apps/peershare.app && pnpm exec vitest run e2e-browser/difficult.test.ts
```

## Adding a difficulty

1. Add it to `FEATURES` in `src/features.ts`, with what it `needs`.
2. Add its server side to `src/app.ts` (a route, a header, a redirect) and its check to
   `public/client.js` (it throws when the feature does not work).
3. Add it to a configuration in the test.

If PeerShare cannot make it work with any flag yet, mark it `gap: true`: the test keeps it honest
until someone closes it. If no flag ever could, mark it `unsupported: true`.
