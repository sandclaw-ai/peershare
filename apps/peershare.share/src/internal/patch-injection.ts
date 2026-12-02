/**
 * The Sharer's side of the scripts PeerShare can add to an app's pages (the URL patch, the
 * service worker stand-in): script tags put into its HTML, on their way to Guests. The script itself (`apps/peershare.app/src/url-patch.ts`) is a file of the session
 * shell, so an app's own Content-Security-Policy (`script-src 'self'`) lets it run; what differs
 * per page is only the tag's attribute.
 */

/** Where the session shell serves the URL patch. */
export const PATCH_SCRIPT_PATH = "/_shell/url-patch.js";
/** Where it serves the service worker stand-in. */
export const STUB_SCRIPT_PATH = "/_shell/sw-stub.js";

export interface PatchConfig {
  /** Which host this page comes from (0 is the Service's own address). */
  self: number;
  /** The origins of all the Service's hosts, as the app knows them. */
  hosts: string[];
}

/** One script tag for the shell's file at `src`, with what differs per page as `data-peershare`. */
export function scriptTag(src: string, data?: PatchConfig): string {
  const attribute =
    data == null ? "" : ` data-peershare="${encodeURIComponent(JSON.stringify(data))}"`;
  return `<script src="${src}"${attribute}></script>`;
}

/** `response` with `tags` first in its `<head>`, when it is an HTML page; else as it is. */
export async function withScripts(response: Response, tags: readonly string[]): Promise<Response> {
  if (tags.length === 0 || response.body == null) return response;
  if (!(response.headers.get("content-type") ?? "").toLowerCase().includes("text/html"))
    return response;
  const html = await response.text();
  const all = tags.join("");
  const patched = /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (head) => head + all)
    : all + html;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(patched, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
