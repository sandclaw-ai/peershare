/**
 * The app's own absolute addresses, in what it sends for the page to LOAD: stylesheets, images,
 * fonts, scripts. In a Guest's browser `http://shop.x.localhost/fonts/fonts.css` is the Guest's
 * computer (refused), or, from an https page, mixed content (blocked). The same file asked of the
 * page's own origin with the host's prefix (`/__peershare/h0/fonts/fonts.css`) is carried to the
 * Sharer like any request.
 *
 * THIS REWRITES SUBRESOURCES ONLY: `url(…)` and `@import` in CSS, and the `src`, `srcset`,
 * `poster` of media tags, `<script src>` and `<link href>` of stylesheets and icons in HTML.
 * A link (`<a href>`) or a form is a NAVIGATION: it should reach the other host's own page, which
 * the URL patch does in the browser (`url-patch.ts`). Only done with the patch on, and a text a
 * rewrite does not understand is left as it is.
 *
 * It cannot reach what the browser has already asked for before any script ran, which is why
 * it is done here, on the way to the Guest, and not by the patch alone.
 */

/** The prefix that asks the Sharer for host `index`; the page's own host needs none. */
export function prefixFor(index: number, self: number): string {
  return index === self ? "" : `/__peershare/h${index}`;
}

/** `text` with each of the hosts' origins, where a path follows, replaced by its prefix. */
export function replaceOrigins(text: string, hosts: readonly string[], self: number): string {
  let out = text;
  hosts.forEach((origin, index) => {
    if (origin === "") return;
    // Only where a path follows: a bare origin is an address to navigate to, not a file.
    out = out.split(`${origin}/`).join(`${prefixFor(index, self)}/`);
  });
  return out;
}

/** CSS: every `url(…)` and `@import` is a subresource, so every occurrence of an origin is one. */
export function rewriteCss(css: string, hosts: readonly string[], self: number): string {
  return replaceOrigins(css, hosts, self);
}

const SUBRESOURCE_TAG = /<(img|source|video|audio|track|embed|script|link|input)\b[^>]*>/gi;
const ATTRIBUTE = /\b(src|srcset|poster|data-src|href)(\s*=\s*)("([^"]*)"|'([^']*)')/gi;
const STYLESHEET_LINK =
  /\brel\s*=\s*["']?[^"'>]*\b(stylesheet|icon|preload|prefetch|modulepreload|manifest)\b/i;
const STYLE_BLOCK = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;
const STYLE_ATTRIBUTE = /(\bstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi;

/** HTML: the subresource references of its tags, its `<style>` blocks and its `style` attributes. */
export function rewriteHtml(html: string, hosts: readonly string[], self: number): string {
  const rewrite = (value: string) => replaceOrigins(value, hosts, self);
  return html
    .replace(SUBRESOURCE_TAG, (tag, name: string) =>
      tag.replace(ATTRIBUTE, (whole, attribute: string, equals: string, quoted: string) => {
        // `<link href>` is a subresource only for a stylesheet, an icon, a preload and the like:
        // a canonical or alternate link names a page.
        if (
          attribute.toLowerCase() === "href" &&
          !(name.toLowerCase() === "link" && STYLESHEET_LINK.test(tag))
        )
          return whole;
        const quote = quoted[0] ?? '"';
        return `${attribute}${equals}${quote}${rewrite(quoted.slice(1, -1))}${quote}`;
      }),
    )
    .replace(
      STYLE_BLOCK,
      (_, open: string, css: string, close: string) => open + rewriteCss(css, hosts, self) + close,
    )
    .replace(STYLE_ATTRIBUTE, (_, name: string, quoted: string) => {
      const quote = quoted[0] ?? '"';
      return `${name}${quote}${rewriteCss(quoted.slice(1, -1), hosts, self)}${quote}`;
    });
}

/** `response` with its CSS or HTML rewritten, or as it is for any other kind of body. */
export async function rewriteResponse(
  response: Response,
  hosts: readonly string[],
  self: number,
): Promise<Response> {
  if (response.body == null || hosts.length === 0) return response;
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  const rewrite = type.includes("text/css")
    ? rewriteCss
    : type.includes("text/html")
      ? rewriteHtml
      : undefined;
  if (rewrite == null) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(rewrite(text, hosts, self), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
