/**
 * Served by the session zone as `/_shell/ws-shim.js` and put first in every
 * HTML page a Service returns (M9). A ServiceWorker cannot answer WebSockets
 * (rung 15), so a socket to the session's own host would reach the session
 * host and nothing else; this one hands it to the Viewer over a
 * MessageChannel, and the Viewer carries it over the mesh. Sockets to any
 * other host stay native.
 */

import { looksLocal } from "./local-host.ts";
import { createSocketClass } from "./socket-class.ts";

const Native = window.WebSocket;

// The page asks its parent (the Viewer) for the connection, over the port.
const PeerShareSocket = createSocketClass((port, url, protocols) => {
  window.parent.postMessage(
    { peershare: "socket", path: `${url.pathname}${url.search}`, protocols },
    "*",
    [port],
  );
});

function PeerShareWebSocket(url: string | URL, protocols?: string | string[]) {
  const target = new URL(url, location.href);
  // Only the session's own host is the Service; anything else stays native.
  if (target.host !== location.host) {
    const socket = new Native(target, protocols);
    socket.addEventListener("error", () => report(target));
    return socket;
  }
  return new PeerShareSocket(target, protocols);
}
PeerShareWebSocket.prototype = PeerShareSocket.prototype;
Object.assign(PeerShareWebSocket, {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
  peershare: true,
});
(window as unknown as { WebSocket: unknown }).WebSocket = PeerShareWebSocket;

// ——— Addresses the page cannot reach ———
//
// A page that calls a backend or a login host the Sharer does not share fails in the Guest's
// browser, where such a name means the Guest's own computer. This does not change a call: it
// tells the Guest's PeerShare page about one that FAILED and names a local-looking address, once
// for each address, so that the Guest can ask the Sharer to share it (`host-requests.ts`).

const reported = new Set<string>();

function report(url: string | URL): void {
  let target: URL;
  try {
    target = new URL(String(url), location.href);
  } catch {
    return;
  }
  const scheme =
    target.protocol === "ws:" ? "http:" : target.protocol === "wss:" ? "https:" : target.protocol;
  if (scheme !== "http:" && scheme !== "https:") return;
  const origin = `${scheme}//${target.host}`;
  if (target.host === location.host || reported.has(origin) || !looksLocal(target.hostname)) return;
  reported.add(origin);
  window.parent.postMessage({ peershare: "missing-host", origin }, "*");
}

const nativeFetch = window.fetch;
window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
  const result = nativeFetch.call(this, input, init);
  const url = typeof input === "string" || input instanceof URL ? input : input.url;
  result.catch(() => report(url));
  return result;
};

const nativeOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (
  this: XMLHttpRequest,
  method: string,
  url: string | URL,
  ...rest: unknown[]
) {
  this.addEventListener("error", () => report(url));
  return (nativeOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
} as typeof nativeOpen;

if (window.EventSource != null) {
  window.EventSource = new Proxy(window.EventSource, {
    construct(target, [url, init], newTarget) {
      const source = Reflect.construct(target, [url, init], newTarget) as EventSource;
      source.addEventListener("error", () => {
        // A stream that ended is not a missing host: only one that never opened.
        if (
          source.readyState === EventSource.CONNECTING ||
          source.readyState === EventSource.CLOSED
        )
          report(url);
      });
      return source;
    },
  });
}

// ——— Web Workers ———
//
// A worker's own `WebSocket` is replaced by `worker-shim.ts`, which asks THIS page (the one that
// made the worker) for the connection. The page decides the path, because it knows the Service's
// hosts (the URL patch tells it, `__peershareSocketPath`), and hands the request to the Viewer, as
// for its own sockets. A blob worker's script is not seen by the session's worker, so the shim is
// put first in it here.

declare global {
  interface Window {
    /** Set by the URL patch: the path on this session for a socket to another of the app's hosts. */
    __peershareSocketPath?: (url: URL) => string | undefined;
  }
}

/** The path on this session's host for a worker's socket, or `undefined` when no one can carry it. */
function pathForWorkerSocket(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const http = new URL(url.href.replace(/^ws/, "http"));
  if (http.origin === location.origin) return `${url.pathname}${url.search}`;
  return window.__peershareSocketPath?.(url);
}

function relayWorkerSocket(request: { url?: unknown; protocols?: unknown }, port: MessagePort) {
  const path = pathForWorkerSocket(String(request.url));
  if (path == null) {
    // As a socket that never connected: an error, then a close.
    port.postMessage({ event: "error" });
    port.postMessage({ event: "close", code: 1006, reason: "" });
    return;
  }
  window.parent.postMessage(
    { peershare: "socket", path, protocols: (request.protocols as string[]) ?? [] },
    "*",
    [port],
  );
}

/** A blob worker's script with the shim first: the shim's address is absolute, a blob has no base. */
function withShimPrelude(blobUrl: string, module: boolean): string {
  const shim = JSON.stringify(`${location.origin}/_shell/worker-shim.js`);
  const original = JSON.stringify(blobUrl);
  const code = module
    ? `import ${shim};import ${original};`
    : `importScripts(${shim});importScripts(${original});`;
  return URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
}

const NativeWorker = window.Worker;
if (NativeWorker != null) {
  window.Worker = new Proxy(NativeWorker, {
    construct(target, [url, options], newTarget) {
      const text = String(url);
      const source = text.startsWith("blob:")
        ? withShimPrelude(text, (options as WorkerOptions | undefined)?.type === "module")
        : url;
      const worker = Reflect.construct(target, [source, options], newTarget) as Worker;
      // First in line, so the app's own listeners (added later) never see these messages.
      worker.addEventListener("message", (event) => {
        if (event.data?.peershare !== "worker-socket" || event.ports[0] == null) return;
        event.stopImmediatePropagation();
        relayWorkerSocket(event.data, event.ports[0]);
      });
      return worker;
    },
  });
}

// ——— Reload, like a browser's button ———
//
// The Viewer's Reload button asks the page inside the frame to reload itself: the frame is on
// another origin, so the Viewer cannot do it. Only the Viewer (the parent) is listened to, and it
// is told, so that it can open the frame again when a page has no shim to answer.
window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.data?.peershare !== "reload") return;
  window.parent.postMessage({ peershare: "reload-ack" }, "*");
  location.reload();
});
