/**
 * Served by the session zone as `/_shell/worker-shim.js`, and put first in a Web Worker's script by
 * the session's worker (`page-rewrite.ts`, `withWorkerShim`) or, for a blob worker, by the page's
 * shim (`ws-shim.ts`). A Web Worker has its own `WebSocket`, which the page's shim does not replace:
 * a socket to the app's own host, or to another of its hosts, would reach the session host and
 * nothing else (nor does a worker's socket to another host name a host the Guest can reach).
 *
 * This replaces the worker's `WebSocket` with the one the page's shim has (`socket-class.ts`),
 * asking the page that made the worker (`postMessage`) for the connection. The page knows the
 * Service's hosts, so it decides the path, and hands the worker's request on to the Viewer. Sockets
 * to a host that means the Guest's own computer are the ones carried; a socket to a public address
 * stays native, as it does in a page.
 *
 * NOT FOR `SharedWorker` OR A ServiceWorker: they have no one page to ask.
 */

import { looksLocal } from "./local-host.ts";
import { createSocketClass } from "./socket-class.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope & { WebSocket: typeof WebSocket };
const Native = scope.WebSocket;

const PeerShareSocket = createSocketClass((port, url, protocols) => {
  scope.postMessage({ peershare: "worker-socket", url: url.href, protocols }, [port]);
});

/** A blob worker's `location` is `blob:…`, not a base to resolve a path against: its origin is. */
const base = () => (location.protocol === "blob:" ? location.origin : location.href);

if (Native != null) {
  scope.WebSocket = new Proxy(Native, {
    construct(target, [url, protocols], newTarget) {
      let at: URL;
      try {
        at = new URL(String(url), base());
      } catch {
        return Reflect.construct(target, [url, protocols], newTarget);
      }
      const http = new URL(at.href.replace(/^ws/, "http"));
      const carried = http.origin === location.origin || looksLocal(http.hostname);
      return carried
        ? new PeerShareSocket(at, protocols)
        : Reflect.construct(target, [url, protocols], newTarget);
    },
  });
}
