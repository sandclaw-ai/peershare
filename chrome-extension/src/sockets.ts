/**
 * Live connections (WebSockets) for a PeerShare page, opened by the background worker: the one
 * place that can open one for a page that cannot reach the Service itself. Chrome allows the
 * extension no `Cookie` and no `Origin` of its own on the handshake (`chromeSocket`).
 *
 * The content script connects one `chrome.runtime` port per socket; messages are plain JSON, so a
 * binary frame travels as base64 (`binary`), a text frame as `text`:
 *
 *   page → { open: { target, path, protocols, cookie } } | { text } | { binary } | { close: { code, reason } }
 *   page ← { event: "open", protocol } | { event: "text", data } | { event: "binary", data }
 *        | { event: "close", code, reason } | { event: "error", reason }
 *
 * The same rules as a request: only this computer and private networks (`targetAllowed`), and only
 * for the pages the extension serves (`pageAllowed`).
 */

import { fromBase64, SOCKET_PORT, toBase64 } from "@statewalker/peershare.share/extension";
import { chromeSocket } from "./exchange.js";
import { pageAllowed, targetAllowed } from "./relay.js";
import { anyWebsite } from "./settings.js";

/** A client may close with 1000 or 3000–4999 only: anything else (1005, 1006, 1011) is mapped. */
const closeCode = (code: number) => (code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000);

export function serveSockets(): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SOCKET_PORT) return;
    if (port.sender?.id !== chrome.runtime.id || !pageAllowed(port.sender?.url)) {
      port.postMessage({
        event: "error",
        reason: "This page may not use the PeerShare extension.",
      });
      port.disconnect();
      return;
    }
    let ws: WebSocket | undefined;
    // A close that comes before the socket exists is carried out when it does.
    let closing: { code: number; reason: string } | undefined;
    const held: (string | ArrayBuffer)[] = [];
    const say = (message: unknown) => {
      try {
        port.postMessage(message);
      } catch {
        // The page went away: the socket is closed below.
      }
    };
    port.onDisconnect.addListener(() => ws?.close(1000, "the page went away"));
    port.onMessage.addListener(async (message) => {
      if (message.open != null) {
        const { target, path, protocols } = message.open as {
          target: string;
          path: string;
          protocols: string[];
        };
        if (!targetAllowed(target, await anyWebsite()))
          return say({ event: "error", reason: `The extension does not relay to ${target}.` });
        const url = `${target.replace(/\/$/, "")}${path}`.replace(/^http/, "ws");
        try {
          new URL(url);
        } catch {
          return say({ event: "error", reason: "Not an address." });
        }
        try {
          await chromeSocket(url, protocols, (socket) => {
            ws = socket;
            if (closing != null) socket.close(closing.code, closing.reason);
            socket.onopen = () => {
              say({ event: "open", protocol: socket.protocol });
              for (const frame of held.splice(0)) socket.send(frame);
            };
            socket.onmessage = (e) =>
              say(
                typeof e.data === "string"
                  ? { event: "text", data: e.data }
                  : { event: "binary", data: toBase64(e.data as ArrayBuffer) },
              );
            socket.onclose = (e) => {
              say({ event: "close", code: e.code, reason: e.reason });
              port.disconnect();
            };
          });
        } catch (error) {
          say({ event: "error", reason: String(error) });
          port.disconnect();
        }
      } else if (message.text != null || message.binary != null) {
        const data = message.text ?? fromBase64(message.binary);
        if (ws?.readyState === WebSocket.OPEN) ws.send(data);
        else held.push(data);
      } else if (message.close != null) {
        const code = closeCode(Number(message.close.code));
        const reason = String(message.close.reason ?? "");
        if (ws != null) ws.close(code, reason);
        else closing = { code, reason };
      }
    });
  });
}
