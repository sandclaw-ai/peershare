/**
 * PeerShare as `local/peershare.sh` runs it (`local/serve.mjs` as its own process), for the
 * tests that need the whole thing: the page, the session shell, the relay, and a Bridge with
 * cookie jars.
 */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { freePorts } from "./free-ports.js";

const local = resolve(dirname(fileURLToPath(import.meta.url)), "../local");

export interface LocalPeerShare {
  /** The Sharer's page, already paired with the Bridge. */
  sharerUrl: URL;
  /** The page's port; Guests' session origins are on `port + 1`. */
  port: number;
  /** Matches a Guest's session origin (`<name>.localhost`, `<name>-h1.localhost`…). */
  sessionUrl: RegExp;
  stop(): void;
}

export async function startLocalPeerShare(extraArgs: string[] = []): Promise<LocalPeerShare> {
  await promisify(execFile)("node", [resolve(local, "build.mjs")]);
  const port = await freePorts(3);
  const server: ChildProcess = spawn(
    "node",
    [resolve(local, "serve.mjs"), "--port", `${port}`, "--bridge-port", "0", ...extraArgs],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const sharerUrl = await new Promise<URL>((ok, fail) => {
    let out = "";
    server.stdout?.on("data", (chunk) => {
      out += chunk;
      const link = /http:\/\/localhost:\d+\/#\S+/.exec(out)?.[0];
      if (link != null) ok(new URL(link));
    });
    server.on("exit", (code) => fail(new Error(`serve.mjs exited with ${code}:\n${out}`)));
  });
  return {
    sharerUrl,
    port,
    sessionUrl: new RegExp(`^http://[a-z0-9-]+\\.localhost:${port + 1}/`),
    stop: () => void server.kill("SIGINT"),
  };
}
