import { checkServiceTarget, type TargetRefusal } from "@statewalker/httpeers-share";
import type { Bookmark } from "@statewalker/peershare.share";
/**
 * PeerShare's domain, as the screens see it. No React here.
 * Words as in `apps/peershare-protos/GLOSSARY.md`.
 */

export type UpstreamKind = "bridged" | "direct" | "anywhere";
export type Health = "ok" | "slow" | "down" | "disabled" | "checking";
export type Warning =
  | "ws-needed"
  | "cookies-set"
  | "cors-missing"
  | "permission-needed"
  | "permission-unanswered"
  | "framing-refused"
  /** Its page registers a ServiceWorker of its own: it cannot run in a Guest's session. */
  | "service-worker"
  /** The browser extension refused the target: its "Allow any website" switch is off. */
  | "extension-refused";

export interface Service {
  id: string;
  name: string;
  kind: UpstreamKind;
  target: string;
  enabled: boolean;
  isDefault: boolean;
  health: Health;
  warnings: Warning[];
  /** Shown to guests although it forbids being framed (`ServiceDraft.allowFraming`). */
  allowFraming?: boolean;
  /** Pages proposed to guests (`ServiceDraft.bookmarks`). */
  bookmarks?: Bookmark[];
  /** The page guests land on first (`ServiceDraft.launch`). */
  launch?: string;
  /** The app's other addresses (`ServiceDraft.extraTargets`). */
  extraTargets?: string[];
  /** The URL patch is on (`ServiceDraft.patch`). */
  patch?: boolean;
  /** The service worker stand-in is on (`ServiceDraft.stubServiceWorker`). */
  stubServiceWorker?: boolean;
}

export interface Guest {
  peerId: string;
  name: string;
  joinedAt: Date;
  /**
   * Where the Guest stands, as the hub sees it; absent where that is not known:
   * `online` (heartbeats arrive), `away` (a member, but quiet: tab closed or offline),
   * `left` (closed their session), `revoked` (you revoked them).
   */
  status?: GuestStatus;
  /** When they left or were revoked. */
  endedAt?: Date;
}

export type GuestStatus = "online" | "away" | "left" | "revoked";

/** A Guest who is still a member: online or away. */
export function isMember(guest: Guest): boolean {
  return guest.status !== "left" && guest.status !== "revoked";
}

/** One link, for one Guest, once, within 24 hours. */
export interface Invite {
  url: string;
  expiresAt: Date;
  used: boolean;
}

export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

/** What the page learns about its Bridge (rung 03's `diagnoseBridge`). */
export type BridgeDiagnosis = "ok" | "permission-needed" | "bridge-not-running" | "token-rejected";

/** How the Sharer answers a Guest's Join or Decline. */
export type JoinOutcome =
  | "joined"
  | "machine-offline"
  | "invite-used"
  | "invite-expired"
  | "declined";

export interface ServiceDraft {
  name: string;
  target: string;
  isDefault: boolean;
  /** Show it to guests although it forbids being framed (off by default: see the help's security#framing). */
  allowFraming?: boolean;
  /** Pages inside the service, proposed to guests. */
  bookmarks?: Bookmark[];
  /** The page guests land on first, instead of the start page: usually one of the bookmarks. */
  launch?: string;
  /**
   * Other addresses of the same app, one origin each for guests: a login host it redirects to.
   * Reached the same way as the first (`validateDraft`'s kind).
   */
  extraTargets?: string[];
  /**
   * Put a script into the app's pages that sends their calls, links and WebSockets to the
   * other addresses where they belong. Can be changed while sharing.
   */
  patch?: boolean;
  /**
   * Pretend the app's service worker is installed: its `register()` succeeds and `ready`
   * resolves, though the worker never runs. For apps that fail without them. Off by default.
   */
  stubServiceWorker?: boolean;
  /**
   * Any http(s) URL, public sites included, relayed by the browser extension (kind
   * `anywhere`). Off by default; the extension must allow it too, in its popup.
   */
  anyUrl?: boolean;
}

export type DraftCheck =
  | { ok: true; kind: UpstreamKind; target: string }
  | { ok: false; errors: { name?: string; target?: string } };

/**
 * The v1 target policy, and which way the Service will be reached:
 * - **bridged** — this machine or its LAN (loopback, private and Tailscale
 *   addresses, `.local` and `*.localhost` names), through the Bridge, the CORS
 *   proxy on localhost;
 * - **direct** — a remote service on `https://` and a domain name, which must
 *   send CORS headers itself (only the Probe can tell whether it does).
 * The same addresses the Bridge accepts (rung 02), so the form never offers
 * what the Bridge would refuse.
 */
export function validateDraft(
  draft: ServiceDraft,
  services: readonly Service[],
  selfId?: string,
): DraftCheck {
  const name = draft.name.trim();
  if (name === "") return { ok: false, errors: { name: "Give it a name guests will recognise." } };
  const clash = services.some(
    (s) => s.id !== selfId && s.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (clash) return { ok: false, errors: { name: "Another service is already called that." } };

  const target = draft.target.trim();
  const refuse = (message: string): DraftCheck => ({ ok: false, errors: { target: message } });
  if (target === "") return refuse("Enter the service's address.");
  if (!/^https?:\/\//i.test(target) || !URL.canParse(target)) {
    return refuse("Start the address with http:// or https://.");
  }

  const host = new URL(target).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "0.0.0.0") return refuse("Use localhost or the machine's own address, not 0.0.0.0.");
  // Chosen by the Sharer: any http(s) address, through the extension.
  if (draft.anyUrl === true) return { ok: true, kind: "anywhere", target };
  // The rule itself is httpeers-share's (decision 4.1), the one the logic applies.
  if (checkServiceTarget("bridged", target).ok) return { ok: true, kind: "bridged", target };
  const direct = checkServiceTarget("direct", target);
  if (direct.ok) return { ok: true, kind: "direct", target };
  return refuse(TARGET_REFUSALS[direct.reason] ?? "PeerShare cannot share this address.");
}

/**
 * The app's other addresses, one per line. `invalid` holds the lines that are not an address
 * reached the way the first one is: a guest's page could not tell them apart from it.
 */
export function parseExtraTargets(
  text: string,
  draft: ServiceDraft,
): { targets: string[]; invalid: string[] } {
  const first = validateDraft({ ...draft, name: "x" }, []);
  const targets: string[] = [];
  const invalid: string[] = [];
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (line === "") continue;
    const check = validateDraft({ ...draft, name: "x", target: line }, []);
    if (!check.ok || !first.ok || check.kind !== first.kind) invalid.push(line);
    else if (line !== draft.target.trim() && !targets.includes(line)) targets.push(line);
  }
  return { targets, invalid };
}

const TARGET_REFUSALS: Partial<Record<TargetRefusal, string>> = {
  "needs-domain-name": "Use the service's domain name, not an IP address.",
  "needs-https": "A remote service must use https://.",
  "not-http": "Start the address with http:// or https://.",
  "not-a-url": "Start the address with http:// or https://.",
};

/**
 * Where a Chromium user changes this site's permissions (Local Network Access
 * among them). Pasted into the address bar: pages cannot link to `chrome://`.
 */
export function siteSettingsUrl(origin: string): string {
  return `chrome://settings/content/siteDetails?site=${encodeURIComponent(origin)}`;
}
