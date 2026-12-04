/**
 * Finding the PeerShare browser extension from the page (see
 * `../public/extension.ts` for the messages).
 */

import {
  EXTENSION_CHANNEL,
  EXTENSION_PROTOCOL,
  type ExtensionRelay,
  fromBase64,
  fromWireResponse,
  toBase64,
  toWireRequest,
  type WireResponse,
} from "../public/extension.js";

/** Long enough for a Service that is slow; a dead extension must not hang a Guest forever. */
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * The extension, if it is installed and its content script runs on this page;
 * `undefined` after `timeoutMs` without an answer.
 */
export function findExtension(
  init: { timeoutMs?: number; win?: Window } = {},
): Promise<ExtensionRelay | undefined> {
  const win = init.win ?? window;
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const connect = () =>
      win.postMessage({ channel: EXTENSION_CHANNEL, type: "connect", id }, win.location.origin);
    const done = (relay: ExtensionRelay | undefined) => {
      clearTimeout(timer);
      win.removeEventListener("message", onMessage);
      resolve(relay);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== win) return;
      const data = event.data;
      if (data?.channel !== EXTENSION_CHANNEL) return;
      if (data.protocol !== EXTENSION_PROTOCOL) return;
      // A content script that loaded after the page asked: ask again.
      if (data.type === "ready") return connect();
      const port = event.ports[0];
      if (data.type === "connected" && data.id === id && port != null) {
        done(
          relayOver(
            port,
            String(data.version),
            data.commit != null ? String(data.commit) : undefined,
            data.sockets === true,
          ),
        );
      }
    };
    const timer = setTimeout(() => done(undefined), init.timeoutMs ?? 500);
    win.addEventListener("message", onMessage);
    connect();
  });
}

/**
 * Calls `onFound` whenever an extension announces itself after the page has loaded: installed
 * while the page is open, updated, or restarted. `findExtension` looks once, at the start, and
 * would leave the page without it until a reload. Returns what stops the watching.
 */
export function watchForExtension(
  onFound: (relay: ExtensionRelay) => void,
  init: { win?: Window } = {},
): () => void {
  const win = init.win ?? window;
  const onMessage = (event: MessageEvent) => {
    if (event.source !== win) return;
    const data = event.data;
    if (data?.channel !== EXTENSION_CHANNEL || data.protocol !== EXTENSION_PROTOCOL) return;
    if (data.type !== "ready") return;
    void findExtension({ win, timeoutMs: 2_000 }).then((relay) => {
      if (relay != null) onFound(relay);
    });
  };
  win.addEventListener("message", onMessage);
  return () => win.removeEventListener("message", onMessage);
}

/**
 * The extension's live connection, as the Sharer's side uses a `WebSocket`: the members
 * `sharerSocket` touches, over the port (the worker opens the real one).
 */
class ExtensionSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = ExtensionSocket.CONNECTING;
  protocol = "";
  binaryType: "arraybuffer" | "blob" = "arraybuffer";
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string | ArrayBuffer }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;

  constructor(
    private readonly port: MessagePort,
    private readonly id: number,
    private readonly forget: () => void,
    open: { target: string; path: string; protocols: string[] },
  ) {
    port.postMessage({ socket: id, open });
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== ExtensionSocket.OPEN) throw new Error("the socket is not open");
    if (typeof data === "string") this.port.postMessage({ socket: this.id, text: data });
    else {
      const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
      const copy = new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
      this.port.postMessage({ socket: this.id, binary: toBase64(copy.buffer) });
    }
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= ExtensionSocket.CLOSING) return;
    this.readyState = ExtensionSocket.CLOSING;
    this.port.postMessage({ socket: this.id, close: { code, reason } });
  }

  /** What the worker says of the real socket. */
  handle(event: Record<string, unknown>): void {
    if (event.event === "open") {
      this.protocol = String(event.protocol ?? "");
      this.readyState = ExtensionSocket.OPEN;
      this.onopen?.({ type: "open" });
    } else if (event.event === "text") this.onmessage?.({ data: String(event.data) });
    else if (event.event === "binary") this.onmessage?.({ data: fromBase64(String(event.data)) });
    else if (event.event === "error") {
      this.readyState = ExtensionSocket.CLOSED;
      this.forget();
      this.onerror?.({ type: "error", reason: event.reason });
    } else if (event.event === "close") {
      this.readyState = ExtensionSocket.CLOSED;
      this.forget();
      this.onclose?.({ code: Number(event.code ?? 1006), reason: String(event.reason ?? "") });
    }
  }
}

function relayOver(
  port: MessagePort,
  version: string,
  commit?: string,
  sockets = false,
): ExtensionRelay {
  let next = 0;
  let nextSocket = 0;
  const open = new Map<number, ExtensionSocket>();
  const pending = new Map<
    number,
    { resolve: (r: WireResponse) => void; reject: (e: Error) => void }
  >();
  port.onmessage = ({ data }) => {
    if (data?.socket != null) return open.get(data.socket)?.handle(data);
    const call = pending.get(data?.id);
    if (call == null) return;
    pending.delete(data.id);
    if (data.response != null) call.resolve(data.response);
    else call.reject(new Error(String(data.error ?? "The extension did not answer.")));
  };
  return {
    version,
    ...(commit != null ? { commit } : {}),
    ...(sockets
      ? {
          socket: (target: string, path: string, protocols: string[]) => {
            const id = nextSocket++;
            const socket = new ExtensionSocket(port, id, () => open.delete(id), {
              target,
              path,
              protocols,
            });
            open.set(id, socket);
            return socket as unknown as WebSocket;
          },
        }
      : {}),
    async fetch(request) {
      const id = next++;
      const wire = await toWireRequest(request);
      const response = await new Promise<WireResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("The extension did not answer in time."));
        }, REQUEST_TIMEOUT_MS);
        pending.set(id, {
          resolve: (r) => {
            clearTimeout(timer);
            resolve(r);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        port.postMessage({ id, request: wire }, wire.body != null ? [wire.body] : []);
      });
      return fromWireResponse(response);
    },
  };
}
