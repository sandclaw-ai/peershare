/**
 * The Sharer's side of the URL patch: a script tag put into the app's HTML pages, on their way
 * to Guests. The script itself (`apps/peershare.app/src/url-patch.ts`) is a file of the session
 * shell, so an app's own Content-Security-Policy (`script-src 'self'`) lets it run; what differs
 * per page is only the tag's attribute.
 */

/** Where the session shell serves the script. */
export const PATCH_SCRIPT_PATH = "/_shell/url-patch.js";

export interface PatchConfig {
  /** Which host this page comes from (0 is the Service's own address). */
  self: number;
  /** The origins of all the Service's hosts, as the app knows them. */
  hosts: string[];
}

/** `response` with the patch's tag first in its `<head>`, when it is an HTML page; else as it is. */
export async function withPatch(response: Response, config: PatchConfig): Promise<Response> {
  if (response.body == null) return response;
  if (!(response.headers.get("content-type") ?? "").toLowerCase().includes("text/html"))
    return response;
  const html = await response.text();
  const tag = `<script src="${PATCH_SCRIPT_PATH}" data-peershare="${encodeURIComponent(JSON.stringify(config))}"></script>`;
  const patched = /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (head) => head + tag)
    : tag + html;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(patched, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
