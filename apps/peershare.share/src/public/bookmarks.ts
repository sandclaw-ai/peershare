/**
 * Pages inside a Service: what a Guest pastes into the address field, and what the Sharer
 * proposes as Bookmarks. Both end up as a path in the Guest's own isolated origin.
 */

import type { CatalogEntry } from "@statewalker/httpeers-share";
import type { HouseRules } from "./types.js";

export interface Bookmark {
  label: string;
  /** Path, query and fragment, from the Service's root (`/orders?open=1`). */
  path: string;
}

/** A Service as a Guest's catalog lists it, with the Sharer's Bookmarks. */
export type SharedCatalogEntry = CatalogEntry & {
  bookmarks?: Bookmark[];
  /** The page a Guest lands on first (`ServiceDraft.launch`). */
  launch?: string;
  /** The origins of the Service's hosts, the first its own. */
  origins?: string[];
  /**
   * The Sharer's house rules for the Service (`HouseRules`): requests the Guest's PeerShare follows
   * by default. NOT a protection; the addresses above are what is shared.
   */
  rules?: HouseRules;
};

/**
 * The path of a pasted address: a full http(s) URL (its host is dropped) or a path.
 * `undefined` for nothing, or another scheme. The result always starts with exactly one `/`,
 * so resolved against an origin it never leaves it.
 */
export function addressPath(input: string): string | undefined {
  const text = input.trim();
  if (text === "") return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme != null && scheme !== "http" && scheme !== "https") return undefined;
  try {
    const url =
      scheme != null
        ? new URL(text)
        : new URL(`http://service.invalid/${text.replace(/^[/\\]+/, "")}`);
    return `${url.pathname.replace(/^\/+/, "/")}${url.search}${url.hash}`;
  } catch {
    return undefined;
  }
}

/**
 * The Sharer's Bookmarks, one per line: `Label | address`, or the address alone. A full URL
 * must be one of the Service at `target`; the target's own path is not repeated.
 * `invalid` holds the lines that are not.
 */
export function parseBookmarks(
  text: string,
  target: string,
): { bookmarks: Bookmark[]; invalid: string[] } {
  const bookmarks: Bookmark[] = [];
  const invalid: string[] = [];
  const base = URL.canParse(target) ? new URL(target) : undefined;
  const basePath = base?.pathname.replace(/\/+$/, "") ?? "";
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (line === "") continue;
    const bar = line.indexOf("|");
    const address = line.slice(bar + 1).trim();
    let path = addressPath(address);
    if (path != null && /^https?:\/\//i.test(address)) {
      const url = new URL(address);
      if (url.origin !== base?.origin) path = undefined;
      else if (basePath !== "" && url.pathname.startsWith(`${basePath}/`))
        path = path.slice(basePath.length);
    }
    if (path == null) invalid.push(line);
    else bookmarks.push({ label: (bar > 0 && line.slice(0, bar).trim()) || path, path });
  }
  return { bookmarks, invalid };
}

/** The lines `parseBookmarks` reads back. */
export function formatBookmarks(bookmarks: readonly Bookmark[] = []): string {
  return bookmarks.map((b) => (b.label === b.path ? b.path : `${b.label} | ${b.path}`)).join("\n");
}
