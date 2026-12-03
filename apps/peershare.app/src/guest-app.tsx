/**
 * A Guest's page: `/invite#join=…&from=Dirk` (or `/peer-share/invite#…`). Each Service opens
 * in its own isolated session origin (ADR 0003), answered over the mesh
 * through PeerShare's `guest-fetch`.
 */

import { decodeInvite } from "@statewalker/httpeers-share";
import {
  createRuntime,
  type GuestFetch,
  type GuestSocket,
  guestFetchSlot,
  guestSocketSlot,
  hostSessionName,
  Join,
  peershare,
  Resume,
} from "@statewalker/peershare.share";
import { browserMesh, idbSharerStore } from "@statewalker/peershare.share/browser";
import { GuestScreen, PeerShareProvider, usePeerShare } from "@statewalker/peershare.share-react";
import { useEffect, useRef, useState } from "react";
import type { PeerShareConfig } from "./config.js";
import { pageLog } from "./diagnostics.js";
import { followHosts, originPairs, toHost, withAppOrigins } from "./host-sessions.js";
import { loadInvitations, rememberInvitation } from "./invitations.js";
import {
  listenForMissingHosts,
  listenForSockets,
  type SessionFrame,
  withSocketShim,
} from "./socket-channel.js";
import { APP_SERVICE_KEY, openSession, randomSessionName } from "./vendor/session-shell/client.js";

export function GuestApp({ config }: { config: PeerShareConfig }) {
  const [link] = useState(() => location.href);
  // Another invite link opened in this tab changes only the fragment: the page would stay in
  // the session of the first. A new link is a new page.
  useEffect(() => {
    const reload = () => location.reload();
    window.addEventListener("hashchange", reload);
    return () => window.removeEventListener("hashchange", reload);
  }, []);
  const sharerName = (() => {
    try {
      return decodeInvite(link).sharerName;
    } catch {
      return "Someone";
    }
  })();
  const [rt] = useState(() => {
    const runtime = createRuntime();
    peershare({
      log: pageLog("guest"),
      store: idbSharerStore(),
      mesh: browserMesh({
        relayAddrs: config.relayAddrs,
        invitePage: config.invitePage ?? `${location.origin}/invite`,
        dev: config.dev ?? false,
      }),
    }).contribute(runtime);
    return runtime;
  });
  // Each Service's session URLs: one per host, the Service's own address first, and the hosts
  // they were opened for (a Sharer who adds a host while a Guest is in gets new sessions).
  const [sessions, setSessions] = useState<Record<string, { hosts: string; urls: string[] }>>({});
  // What `frameFor` has under way, and what it opened: it runs on every render.
  const opening = useRef(new Set<string>());
  // Addresses each Service's page tried to reach and could not, for the Guest to ask about.
  const [detected, setDetected] = useState<Record<string, string[]>>({});
  const opened = useRef(new Map<string, Array<{ close(): Promise<void> }>>());

  useEffect(() => {
    const invite = (() => {
      try {
        return decodeInvite(link);
      } catch {
        return undefined;
      }
    })();
    // The bare invite page: back into the session in use.
    if (invite == null) void rt.commands.call(Resume, undefined).promise;
    // The link of a Sharer this browser accepted before (the home page lists them): back in
    // with the key it was accepted with, without a click. The invite itself is spent.
    else if (loadInvitations(localStorage).some((i) => i.sharerPeerId === invite.sharerPeerId))
      void rt.commands.call(Join, { link }).promise;
    // A new invite: the page asks first. It never resumes another Sharer's session behind it.
  }, [rt, link]);

  // Live connections (M9): the shim in each session frame asks for sockets here.
  useEffect(() => {
    const frames = () => {
      const byWindow = new Map<MessageEventSource, SessionFrame>();
      for (const iframe of document.querySelectorAll("iframe")) {
        const origin = (() => {
          try {
            return new URL(iframe.src).origin;
          } catch {
            return "";
          }
        })();
        let hostIndex = 0;
        const serviceId = Object.keys(sessions).find((id) => {
          const at = (sessions[id]?.urls ?? []).findIndex((u) => new URL(u).origin === origin);
          hostIndex = Math.max(at, 0);
          return at >= 0;
        });
        if (serviceId != null && iframe.contentWindow != null)
          byWindow.set(iframe.contentWindow, { serviceId, origin, hostIndex });
      }
      return byWindow;
    };
    const stopSockets = listenForSockets(frames, () => slotValue<GuestSocket>(guestSocketSlot));
    // A page that called a local address nobody shares: offered to the Guest to ask for.
    const stopMissing = listenForMissingHosts(frames, (serviceId, origin) =>
      setDetected((all) =>
        all[serviceId]?.includes(origin)
          ? all
          : { ...all, [serviceId]: [...(all[serviceId] ?? []), origin] },
      ),
    );
    return () => {
      stopSockets();
      stopMissing();
    };
  }, [sessions]);

  function slotValue<T>(slot: import("@statewalker/shared-slots").SlotDeclaration<T>): T {
    let value: T | undefined;
    rt.slots.observe(slot, (v) => {
      value = v[0];
    })();
    if (value == null) throw new Error("PeerShare has no mesh");
    return value;
  }

  const guestFetch = (): GuestFetch => {
    let fetcher: GuestFetch | undefined;
    rt.slots.observe(guestFetchSlot, (v) => {
      fetcher = v[0];
    })();
    if (fetcher == null) throw new Error("PeerShare has no mesh");
    return fetcher;
  };

  /**
   * One isolated origin per Service, opened the first time it is shown: and one more for each
   * further host of the app, named after it (`<name>`, `<name>-h1`…), so a page finds its
   * siblings from its own name.
   */
  const frameFor = (
    service: { id: string; origins?: string[] },
    path?: string,
  ): { src?: string; srcDoc?: string } => {
    const origins = service.origins ?? [];
    const hosts = JSON.stringify(origins);
    const current = sessions[service.id];
    const key = `${service.id} ${hosts}`;
    if (current?.hosts !== hosts && !opening.current.has(key)) {
      opening.current.add(key);
      const base = randomSessionName();
      const roots: (string | undefined)[] = [];
      const made: Array<{ close(): Promise<void> }> = [];
      void Promise.all(
        Array.from({ length: Math.max(origins.length, 1) }, (_, index) =>
          openSession({
            name: hostSessionName(base, index),
            origin: (name) => config.sessionOrigin.replace("{name}", name),
            services: [
              {
                key: APP_SERVICE_KEY,
                path: "/",
                // The WebSocket shim goes first in every page (M9).
                handler: async (request: Request) =>
                  followHosts(
                    await withSocketShim(
                      await guestFetch()(
                        service.id,
                        await toHost(
                          await withAppOrigins(request, originPairs(roots, origins)),
                          index,
                        ),
                      ),
                    ),
                    request.url,
                    index,
                    origins,
                    roots,
                  ),
              },
            ],
          }).then((session) => {
            made.push(session);
            roots[index] = session.url("/");
            return session.url("/");
          }),
        ),
      )
        .then((urls) => {
          // The sessions of an earlier host list are done with.
          for (const old of opened.current.get(service.id) ?? []) void old.close().catch(() => {});
          opened.current.set(service.id, made);
          setSessions((s) => ({ ...s, [service.id]: { hosts, urls } }));
        })
        // Shown again next render, which tries again.
        .catch(() => opening.current.delete(key));
    }
    // What is open, until what was asked for is: a changed host list does not blank the frame.
    const url = current?.urls[0];
    if (url == null) return { srcDoc: "<p style='font-family:system-ui;margin:2rem'>Opening…</p>" };
    return { src: path != null ? new URL(path, url).href : url };
  };

  return (
    <PeerShareProvider rt={rt}>
      <RememberInvitation link={link} />
      <GuestScreen link={link} sharerName={sharerName} frameFor={frameFor} detected={detected} />
    </PeerShareProvider>
  );
}

/**
 * Notes, in this browser, each invitation that gets the Guest in: the home page lists them. The
 * link is the page's own when it is that Sharer's invite; else what was kept, or the invite page.
 */
function RememberInvitation({ link }: { link: string }) {
  const { guest } = usePeerShare();
  const { stage, sharerPeerId, sharerName } = guest;
  useEffect(() => {
    if (stage !== "joined" || sharerPeerId == null) return;
    const own = (() => {
      try {
        return decodeInvite(link).sharerPeerId === sharerPeerId ? link : undefined;
      } catch {
        return undefined;
      }
    })();
    rememberInvitation(localStorage, {
      sharerPeerId,
      sharerName: sharerName ?? "",
      ...(own != null ? { link: own } : {}),
    });
  }, [stage, sharerPeerId, sharerName, link]);
  return null;
}
