/**
 * The invitations this browser accepted, kept in `localStorage` so the home page can list them:
 * who invited, and the link to open them again. NOT the key: that stays in IndexedDB, with the
 * Guest's identity (`idbGuestStore`), which is what lets the link work once its invite is spent.
 * Deleting an entry deletes both (`ForgetInvitation`).
 *
 * The tabs of one browser share it (`storage` events), as they share the proxy settings.
 */

/** Where the list lives. */
export const INVITATIONS_KEY = "peershare:invitations";

/** More than this many are not kept: the oldest go first. */
export const MAX_INVITATIONS = 50;

export interface AcceptedInvitation {
  /** The Sharer's peer id: one entry for each. */
  sharerPeerId: string;
  sharerName: string;
  /** This site's invite page, with the invite in its fragment when there was one. */
  link: string;
  acceptedAt: number;
  lastOpenedAt: number;
}

type Store = Pick<Storage, "getItem" | "setItem">;

/** A link this page may open: this site's invite page, nothing else. */
export function isInviteLink(link: string, origin: string): boolean {
  try {
    const url = new URL(link, origin);
    return url.origin === origin && /\/invite\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

/** The list, newest first. What this page did not write, or cannot read, is left out. */
export function loadInvitations(storage: Store, origin = location.origin): AcceptedInvitation[] {
  let raw: unknown;
  try {
    raw = JSON.parse(storage.getItem(INVITATIONS_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const list: AcceptedInvitation[] = [];
  for (const item of raw) {
    if (
      typeof item?.sharerPeerId === "string" &&
      item.sharerPeerId !== "" &&
      typeof item.sharerName === "string" &&
      typeof item.link === "string" &&
      isInviteLink(item.link, origin) &&
      Number.isFinite(item.acceptedAt) &&
      Number.isFinite(item.lastOpenedAt) &&
      !list.some((l) => l.sharerPeerId === item.sharerPeerId)
    )
      list.push({
        sharerPeerId: item.sharerPeerId,
        sharerName: item.sharerName,
        link: item.link,
        acceptedAt: item.acceptedAt,
        lastOpenedAt: item.lastOpenedAt,
      });
  }
  return list.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, MAX_INVITATIONS);
}

function save(storage: Store, list: AcceptedInvitation[]): AcceptedInvitation[] {
  try {
    storage.setItem(INVITATIONS_KEY, JSON.stringify(list));
  } catch {
    // Storage full or switched off: the list is for this visit only.
  }
  return list;
}

/**
 * Notes that an invitation was accepted or opened again. The link is kept from the first time
 * unless a newer one for the same Sharer comes; with none, the invite page itself (which resumes
 * the session in use).
 */
export function rememberInvitation(
  storage: Store,
  entry: { sharerPeerId: string; sharerName: string; link?: string },
  now = Date.now(),
  origin = location.origin,
): AcceptedInvitation[] {
  const list = loadInvitations(storage, origin);
  const before = list.find((i) => i.sharerPeerId === entry.sharerPeerId);
  const link =
    entry.link != null && isInviteLink(entry.link, origin)
      ? entry.link
      : (before?.link ?? `${origin}/invite`);
  const next: AcceptedInvitation = {
    sharerPeerId: entry.sharerPeerId,
    sharerName: entry.sharerName || before?.sharerName || "Someone",
    link,
    acceptedAt: before?.acceptedAt ?? now,
    lastOpenedAt: now,
  };
  const rest = list.filter((i) => i.sharerPeerId !== entry.sharerPeerId);
  return save(storage, [next, ...rest].slice(0, MAX_INVITATIONS));
}

/** Deletes one entry for good, from this list. */
export function forgetInvitation(
  storage: Store,
  sharerPeerId: string,
  origin = location.origin,
): AcceptedInvitation[] {
  return save(
    storage,
    loadInvitations(storage, origin).filter((i) => i.sharerPeerId !== sharerPeerId),
  );
}
