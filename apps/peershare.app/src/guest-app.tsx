/**
 * A Guest's page: `/invite#join=…&from=Dirk` (or `/peer-share/invite#…`). Each Service opens
 * in its own isolated session origin (ADR 0003), answered over the mesh
 * through PeerShare's `guest-fetch`.
 */

import { decodeInvite } from "@statewalker/httpeers-share";
import {
  createRuntime,
  createTraffic,
  describeBrowser,
  type GuestFetch,
  type GuestSocket,
  guestFetchSlot,
  guestSocketSlot,
  type HouseRules,
  hostSessionName,
  Join,
  kindOf,
  ListSharedServices,
  OPEN_CAPACITY,
  pathWithQuery,
  peershare,
  Resume,
  shortType,
  splitHostPath,
  type TrafficLog,
  USUAL_CAPACITY,
} from "@statewalker/peershare.share";
import { browserMesh, idbSharerStore } from "@statewalker/peershare.share/browser";
import { GuestScreen, PeerShareProvider, usePeerShare } from "@statewalker/peershare.share-react";
import { useEffect, useRef, useState } from "react";
import { BUILD } from "./build.js";
import type { PeerShareConfig } from "./config.js";
import { pageLog } from "./diagnostics.js";
import { jarFor, keepCookies, withCookie } from "./guest-cookies.js";
import { followHosts, originPairs, toHost, withAppOrigins } from "./host-sessions.js";
import { loadInvitations, rememberInvitation } from "./invitations.js";
import { withPageConfig } from "./page-rewrite.js";
import { listenForMissingHosts, listenForSockets, type SessionFrame } from "./socket-channel.js";
import { APP_SERVICE_KEY, openSession, randomSessionName } from "./vendor/session-shell/client.js";

/** What this page's sessions asked of the Sharer, one list per share: read from "Show request logs". */
const logs = new Map<string, TrafficLog>();

function trafficFor(serviceId: string): TrafficLog {
  let log = logs.get(serviceId);
  if (log == null) {
    log = createTraffic(USUAL_CAPACITY, Date.now, () => ({
      browser: describeBrowser(),
      "PeerShare page": `${BUILD.version} (${BUILD.commit})`,
      side: "receiver (what this browser's session asked the Sharer for)",
    }));
    logs.set(serviceId, log);
  }
  return log;
}

/** The host a request is for, as the app knows it; the session's own host when the app's is not listed. */
function hostLabel(appOrigin: string | undefined, requestUrl: string): string {
  const origin = appOrigin != null && URL.canParse(appOrigin) ? appOrigin : requestUrl;
  return new URL(origin).host;
}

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
  // A link with an invite in it that cannot be read: cut off, or damaged on its way.
  const linkBroken = (() => {
    if (!/[#&]join=/.test(link)) return false;
    try {
      decodeInvite(link);
      return false;
    } catch {
      return true;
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
  // Each Service's house rules as the Sharer has them now: read when a page is answered.
  const latest = useRef<Record<string, HouseRules>>({});
  // The catalog again, for the settings: one at a time, however many pages ask.
  const refreshing = useRef<Promise<void> | undefined>(undefined);
  const refreshSettings = () => {
    refreshing.current ??= rt.commands
      .call(ListSharedServices, undefined)
      .promise.then((entries) => {
        for (const entry of entries) latest.current[entry.id] = entry.rules ?? {};
      })
      .catch(() => {})
      .finally(() => {
        refreshing.current = undefined;
      });
    return refreshing.current;
  };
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
    service: { id: string; origins?: string[]; rules?: HouseRules },
    path?: string,
  ): { src?: string; srcDoc?: string } => {
    latest.current[service.id] = service.rules ?? {};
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
                // What the session's worker does to the pages: `page-rewrite.ts`. Its settings are
                // the Sharer's, as the catalog has them NOW: a switch turned while sharing counts.
                handler: async (request: Request) => {
                  // A page load asks for the settings first: a switch the Sharer turned a moment
                  // ago applies to the next page, not to the next poll of the catalog.
                  if ((request.headers.get("accept") ?? "").includes("text/html"))
                    await refreshSettings();
                  const flags = latest.current[service.id];
                  const started = Date.now();
                  const seen = {
                    service: service.id,
                    host: hostLabel(origins[index], request.url),
                    method: request.method,
                    path: pathWithQuery(
                      `${new URL(request.url).pathname}${new URL(request.url).search}`,
                    ),
                  };
                  const accept = request.headers.get("accept");
                  let answer: Response;
                  // The app's own address, for the cookies: the page runs on an isolated origin.
                  const appUrl = new URL(
                    `${new URL(request.url).pathname}${new URL(request.url).search}`,
                    origins[index] ?? "http://share.invalid",
                  );
                  const jar = jarFor(service.id);
                  let cookieNote: string | undefined;
                  try {
                    const { request: asked, cookie } = await withCookie(request, jar, appUrl);
                    answer = await guestFetch()(
                      service.id,
                      await toHost(await withAppOrigins(asked, originPairs(roots, origins)), index),
                    );
                    const kept = keepCookies(answer, jar, appUrl, cookie);
                    answer = kept.response;
                    cookieNote = kept.note;
                  } catch (error) {
                    trafficFor(service.id).record({
                      ...seen,
                      kind: kindOf({ method: request.method, path: seen.path, accept }),
                      status: 0,
                      ms: Date.now() - started,
                      note: error instanceof Error ? error.message : String(error),
                    });
                    throw error;
                  }
                  trafficFor(service.id).record({
                    ...seen,
                    kind: kindOf({
                      method: request.method,
                      path: seen.path,
                      contentType: answer.headers.get("content-type"),
                      accept,
                    }),
                    status: answer.status,
                    ms: Date.now() - started,
                    ...(answer.headers.has("content-length") &&
                    Number.isFinite(Number(answer.headers.get("content-length")))
                      ? { size: Number(answer.headers.get("content-length")) }
                      : {}),
                    ...(shortType(answer.headers.get("content-type")) != null
                      ? { type: shortType(answer.headers.get("content-type")) as string }
                      : {}),
                    ...(answer.status >= 300 &&
                    answer.status < 400 &&
                    answer.headers.has("location")
                      ? { redirect: pathWithQuery(answer.headers.get("location") as string) }
                      : {}),
                    ...(answer.headers.get("x-peershare-refusal") != null
                      ? { note: answer.headers.get("x-peershare-refusal") as string }
                      : {}),
                    // The cookies themselves live at the Sharer's proxy, never in this browser:
                    // all that is known here is that the proxy kept some from this answer.
                    ...(cookieNote != null ? { cookies: cookieNote } : {}),
                    ...(cookieNote == null && answer.headers.get("x-peershare-cookies") === "kept"
                      ? {
                          cookies:
                            "the proxy kept cookies from this answer (names: see the Sharer's list)",
                        }
                      : {}),
                  });
                  return withPageConfig(followHosts(answer, request.url, index, origins, roots), {
                    self: index,
                    hosts: origins,
                    patch: flags?.patch === true,
                    stub: flags?.stubServiceWorker === true,
                    framing: flags?.allowFraming === true,
                  });
                },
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
    // A path may be for another of the share's hosts (`/__peershare/h1/login`): it opens on that
    // host's own session, as the page there would be.
    const { index: at, path: rest } =
      path != null ? splitHostPath(path) : { index: 0, path: undefined };
    const url = current?.urls[at] ?? current?.urls[0];
    if (url == null) return { srcDoc: "<p style='font-family:system-ui;margin:2rem'>Opening…</p>" };
    return { src: rest != null ? new URL(rest, url).href : url };
  };

  return (
    <PeerShareProvider rt={rt}>
      <RememberInvitation link={link} />
      <GuestScreen
        link={link}
        linkBroken={linkBroken}
        sharerName={sharerName}
        frameFor={frameFor}
        detected={detected}
        traffic={(serviceId, open) => {
          const list = trafficFor(serviceId);
          list.setCapacity(open ? OPEN_CAPACITY : USUAL_CAPACITY);
          return list.snapshot("What this browser's session asked the Sharer for, for this share");
        }}
        onClearTraffic={(serviceId) => trafficFor(serviceId).clear()}
      />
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
