/**
 * The proxy on a port: the library's HTTP glue (`@hono/node-server`, bound to 127.0.0.1 only, as
 * `listenLoopback` is) with this proxy's own WebSockets (`sockets.ts`) in place of the library's.
 */

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import type { Listening, SocketGate } from "@statewalker/httpeers-share/bridge";
import { attachSockets, type SocketOptions } from "./sockets.ts";

export function listenWithSockets(
  handler: ((request: Request) => Promise<Response>) & { sockets?: SocketGate },
  options: Omit<SocketOptions, "gate"> & { port?: number },
): Promise<Listening> {
  return new Promise((resolve) => {
    let stopSockets = () => {};
    // `overrideGlobalObjects: false`: by default @hono/node-server swaps the process's global
    // Request and Response for its own, which breaks streaming request bodies for everything else.
    const server = serve(
      {
        fetch: handler,
        port: options.port ?? 0,
        hostname: "127.0.0.1",
        overrideGlobalObjects: false,
      },
      (info: AddressInfo) => {
        resolve({
          origin: `http://127.0.0.1:${info.port}`,
          address: info.address,
          close: () =>
            new Promise<void>((done) => {
              stopSockets();
              if ("closeAllConnections" in server) server.closeAllConnections();
              server.close(() => done());
            }),
        });
      },
    );
    // Without a gate nothing may open a socket: every upgrade is refused.
    const gate: SocketGate = handler.sockets ?? (async () => ({ ok: false, status: 400 }));
    stopSockets = attachSockets(server as Server, { ...options, gate });
  });
}
