/**
 * The PeerShare browser extension: the local proxy's alternative. It relays
 * the page's Bridged requests from its own background worker, which neither
 * CORS nor Local Network Access stand in the way of, under the Bridge's rules
 * (only this computer and private networks) and the Bridge's wire contract
 * (`x-peershare-target`, the `x-peershare-bridge` markers). So PeerShare treats
 * it as one more way to reach the Bridge.
 *
 * The page and the extension's content script meet on `window.postMessage`:
 *
 *   page    → { channel, type: "connect", id }
 *   content → { channel, type: "connected", id, version, commit, protocol }  + a MessagePort
 *   content → { channel, type: "ready", version, protocol }          (when it loads late)
 *
 * On the port, one message per request and one per answer, matched by `id`:
 *
 *   page    → { id, request: WireRequest }
 *   content → { id, response: WireResponse } | { id, error }
 */

import { MESH_CREDENTIAL_HEADERS } from "@statewalker/httpeers-core";
import {
  BRIDGE_GUEST_HEADER,
  BRIDGE_MARKER,
  BRIDGE_TARGET_HEADER,
  BRIDGE_TOKEN_HEADER,
} from "@statewalker/httpeers-share";
import { MARKER, type Upstream, urlUpstream } from "@statewalker/webrun-http-proxy";

export const EXTENSION_CHANNEL = "sandclaw-peershare-proxy";
/** Bumped when either side's messages change incompatibly. */
export const EXTENSION_PROTOCOL = 1;

export interface WireRequest {
  method: string;
  /** Path and query, relative to the Service's target. */
  path: string;
  headers: [string, string][];
  body?: ArrayBuffer;
}

export interface WireResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
}

/** A found extension: its version, and the Bridge it stands in for. */
export interface ExtensionRelay {
  version: string;
  /** The git commit it was built from (0.1.1 and later). */
  commit?: string;
  /** A Bridge request (`x-peershare-target` set) in, the Bridge's answer out. */
  fetch(request: Request): Promise<Response>;
  /**
   * A live connection to the Service at `target` + `path`, opened by the extension's worker
   * (0.5.0 and later; absent before: HTTP only). Chrome lets an extension set neither the
   * handshake's `Cookie` nor its `Origin` (request rules are not applied to WebSocket handshakes):
   * the app sees the extension's origin and no cookie. The proxy can do both.
   */
  socket?(target: string, path: string, protocols: string[]): WebSocket;
}

/** The base the page addresses the extension by; never resolved, only its path is used. */
const EXTENSION_BASE = "http://peershare-extension.invalid";

/**
 * A Bridged Service reached through the extension: the same headers stripped
 * and set as for the local proxy, and the same "the Bridge is not there" when
 * the extension does not answer, so the Probe reads it as `bridge-down`.
 */
export function viaExtension(relay: ExtensionRelay, target: string): Upstream {
  const upstream = urlUpstream({
    base: EXTENSION_BASE,
    stripRequestHeaders: [...MESH_CREDENTIAL_HEADERS, BRIDGE_TARGET_HEADER, BRIDGE_TOKEN_HEADER],
    headers: { [BRIDGE_TARGET_HEADER]: target },
    fetchImpl: (input, init) => relay.fetch(new Request(input, init)),
  });
  return async (request) => {
    const response = await upstream(request);
    if (response.headers.get(MARKER) !== "upstream-unreachable") return response;
    const headers = new Headers(response.headers);
    headers.delete(MARKER);
    headers.set(BRIDGE_MARKER, "bridge-unreachable");
    return new Response(response.body, { status: response.status, headers });
  };
}

/** The name of the `chrome.runtime` port a socket uses, between the content script and the worker. */
export const SOCKET_PORT = "peershare-socket";

/** A binary frame crosses the extension's JSON messages as base64. */
export function toBase64(bytes: ArrayBuffer): string {
  let text = "";
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000)
    text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromBase64(data: string): ArrayBuffer {
  const text = atob(data);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out.buffer;
}

/**
 * How a login's cookies cross a route that cannot keep them (the extension): the Guest's side keeps
 * the jar (`peershare.app/src/guest-cookies.ts`), and the route only carries these two headers.
 *   request  `x-peershare-cookie`:     the `Cookie` header to send to the app
 *   response `x-peershare-set-cookie`: the app's `Set-Cookie` values, as a JSON array
 */
export const COOKIE_HEADER = "x-peershare-cookie";
export const SET_COOKIE_HEADER = "x-peershare-set-cookie";

/** The Bridge's own request headers: what the extension consumes and never passes on. */
export const EXTENSION_CONSUMED_HEADERS = [
  BRIDGE_TARGET_HEADER,
  BRIDGE_TOKEN_HEADER,
  BRIDGE_GUEST_HEADER,
  COOKIE_HEADER,
];

/** A `Request` as the port carries it (structured clone: no streams). */
export async function toWireRequest(request: Request): Promise<WireRequest> {
  const url = new URL(request.url);
  const bodyless = request.method === "GET" || request.method === "HEAD";
  const body = bodyless ? undefined : await request.arrayBuffer();
  return {
    method: request.method,
    path: `${url.pathname}${url.search}`,
    headers: [...request.headers],
    ...(body != null && body.byteLength > 0 ? { body } : {}),
  };
}

/** Statuses a `Response` must have no body for. */
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

export function fromWireResponse(wire: WireResponse): Response {
  return new Response(NULL_BODY.has(wire.status) ? null : wire.body, {
    status: wire.status,
    statusText: wire.statusText,
    headers: wire.headers,
  });
}
