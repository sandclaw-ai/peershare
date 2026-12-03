/** PeerShare's domain, as views and other Features see it (GLOSSARY.md). */

import type { Health, ProbeCause, ProbeWarning } from "@statewalker/httpeers-share";
import type { Bookmark } from "./bookmarks.js";

export interface ServiceDraft {
  name: string;
  /** An id of the `peershare:upstream-kinds` extension point: "bridged", "direct", or another Feature's. */
  kind: string;
  target: string;
  isDefault?: boolean;
  /**
   * Show it to Guests although it forbids being framed: the hub removes its
   * `X-Frame-Options` and CSP `frame-ancestors` from what Guests get. Off by
   * default; see `framing.ts` and the help's "security#framing".
   */
  allowFraming?: boolean;
  /** Pages the Sharer proposes to Guests. */
  bookmarks?: Bookmark[];
  /**
   * The page a Guest lands on first (path, query and fragment from the Service's root), instead of
   * its start page. Usually one of the Bookmarks; any path inside the Service will do.
   */
  launch?: string;
  /**
   * More addresses of the same app, which it sends its pages to (a login host). Guests get one
   * origin for each, and redirects between them are followed; see `hosts.ts`.
   */
  extraTargets?: string[];
  /**
   * Put a script into the app's HTML pages that sends its own calls to the other hosts
   * (`fetch`, WebSocket, links) where they belong. Can be switched while sharing.
   */
  patch?: boolean;
  /**
   * Put a stand-in for `navigator.serviceWorker` into the app's pages: `register()` succeeds and
   * `ready` resolves, but the app's worker never runs. For apps that fail without them.
   */
  stubServiceWorker?: boolean;
}

export interface SharedService {
  id: string;
  name: string;
  kind: string;
  target: string;
  enabled: boolean;
  isDefault: boolean;
  /** See `ServiceDraft.allowFraming`. */
  allowFraming?: boolean;
  /** See `ServiceDraft.bookmarks`. */
  bookmarks?: Bookmark[];
  /** See `ServiceDraft.launch`. */
  launch?: string;
  /** See `ServiceDraft.extraTargets`. */
  extraTargets?: string[];
  /** See `ServiceDraft.patch`. */
  patch?: boolean;
  /** See `ServiceDraft.stubServiceWorker`. */
  stubServiceWorker?: boolean;
  /** The last Probe, or `checking` while one runs. */
  health?: Health | "checking" | "disabled";
  /**
   * Chromium's Local Network Access, for the address the Probe reached:
   * `permission-needed` it was refused; `permission-unanswered` the browser's
   * question is still open (dismissed, or never asked because nothing answered).
   * `extension-refused`: the browser extension refused the target: for a public
   * URL, its "Allow any website" switch is off.
   */
  cause?: ProbeCause | "permission-needed" | "permission-unanswered" | "extension-refused";
  /**
   * `framing-refused`: it forbids being framed, so Guests' browsers will not show it (see `allowFraming`).
   * `service-worker`: its page registers a ServiceWorker of its own, which cannot run for Guests.
   */
  warnings?: (ProbeWarning | "framing-refused" | "service-worker")[];
}

/** The browser's Local Network Access permission; `unsupported` where there is no such check. */
export type LocalNetworkPermission = PermissionState | "unsupported";

export interface SharerState {
  name: string;
  services: SharedService[];
}

export type Refusal = { ok: false; reason: string };
export type Result<T extends object = object> = ({ ok: true } & T) | Refusal;

/** Where the Sharer's state survives a reload (IndexedDB in the page, memory in tests). */
export interface SharerStore {
  load(): Promise<SharerState | undefined>;
  save(state: SharerState): Promise<void>;
}

/** What the Sharer's own check of an address found: it answers HTTP, with what, or it does not. */
export type HostCheck =
  | { state: "checking" }
  | { state: "done"; answers: boolean; status?: number; title?: string; ms: number };

/** A Guest's request that one more address of a Service be shared (see `host-requests.ts`). */
export interface HostRequest {
  id: string;
  serviceId: string;
  serviceName: string;
  /** The address asked for, as an origin (`http://localhost:8080`). */
  target: string;
  at: number;
  /** Who asked: one or more Guests (peer ids). */
  peerIds: string[];
  /** The Sharer's check of it, once asked for. */
  check?: HostCheck;
}

export type HostRequestStatus = "pending" | "allowed" | "denied" | "muted";

/** What a Guest sees of its own request. */
export interface GuestHostRequest {
  serviceId: string;
  target: string;
  status: HostRequestStatus;
  at: number;
}

/**
 * HOW THE SHARER INTENDS A SERVICE TO BE USED, as opposed to WHAT IS SHARED.
 *
 * What is shared (a Service's address, its other addresses, what the Sharer allowed a Guest to ask
 * for) is the boundary: the Sharer's side enforces it, and a Guest cannot go past it whatever their
 * browser does. A house rule is a request to the Guest's PeerShare, which follows it by default and
 * which a Guest's browser can ignore: the Guest's side is the one that acts on a page, so it always
 * could. They protect no one from the Guest. They are the Sharer's intention, and the Guest's
 * PeerShare is courteous.
 *
 *   allowFraming       show the app inside PeerShare's frame although it forbids being framed
 *   patch              send the app's calls, sockets, links and assets that name its other addresses
 *                      to where the Guest can reach them
 *   stubServiceWorker  let the app's attempt to register a service worker succeed
 */
export interface HouseRules {
  allowFraming?: boolean;
  patch?: boolean;
  stubServiceWorker?: boolean;
}

/** The house rules of a Service that are on, or `undefined` when none are. */
export function houseRulesOf(service: HouseRules): HouseRules | undefined {
  const rules: HouseRules = {
    ...(service.allowFraming === true ? { allowFraming: true } : {}),
    ...(service.patch === true ? { patch: true } : {}),
    ...(service.stubServiceWorker === true ? { stubServiceWorker: true } : {}),
  };
  return Object.keys(rules).length > 0 ? rules : undefined;
}
