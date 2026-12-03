/**
 * Everything done to a page on its way to the Guest's browser, in ONE place, on the Guest's side:
 * the session's own worker (`vendor/session-shell/sw.ts`) calls `processPage` on each answer the
 * Guest's page relays, with the Service's settings in a header the Guest's page sets
 * (`x-peershare-page`, see `encodePageConfig`).
 *
 *   - the WebSocket shim is put first in every HTML page (`ws-shim.ts`);
 *   - with "Fix links and live connections": the URL patch's script, and the app's own absolute
 *     addresses in what the page loads (`url()`, `@import`, `src`, `srcset`: see below);
 *   - with "Pretend its service worker is installed": that script;
 *   - with "Show it even if it forbids embedding": the frame rules are taken off its headers;
 *   - a page's no-referrer policy is made one the session can recognise (`policy.ts`).
 *
 * WHY HERE AND NOT ON THE SHARER'S SIDE. The Sharer's tab is the hub of every Guest; it used to
 * read and rewrite each HTML and CSS body of every Guest, and to add script tags, which is work for
 * all Guests done by one tab, and a parser of untrusted markup in the tab that holds the Sharer's
 * key. Now the Sharer's side only decides who may reach what, and passes bodies through unread.
 * Each Guest does their own page's work, in the isolated worker of that page's origin: a hostile
 * page's markup can only slow down its own session.
 *
 * ABOUT THAT MARKUP. It is untrusted. Nothing here may take longer than a pass over the text: every
 * pattern is bounded (a tag or an attribute of more than a few KB is left alone), the `<style>`
 * blocks are found by scanning, not by a lazy pattern, and a page larger than `MAX_PAGE_BYTES` is
 * passed through as it is.
 *
 * THE REWRITE OF ADDRESSES IS FOR SUBRESOURCES ONLY: `url(…)` and `@import` in CSS, and the `src`,
 * `srcset`, `poster` of media tags, `<script src>` and `<link href>` of stylesheets and icons in
 * HTML. A link or a form is a NAVIGATION: it should reach the other host's own page, which the URL
 * patch does in the browser (`url-patch.ts`). In a Guest's browser `http://shop.x.localhost/a.css`
 * is the Guest's own computer (refused), or mixed content (blocked); asked of the page's own
 * origin with the host's prefix (`/__peershare/h0/a.css`) it is carried to the Sharer like any
 * request. It must be done to the text, before the browser asks: the preload scanner fetches what
 * it finds before any script runs.
 */

import { withoutFramingRules } from "@statewalker/peershare.share/framing";
import { withOriginReferrers } from "./vendor/session-shell/policy.js";

/** The settings of the Service a page belongs to, set by the Guest's page on each answer. */
export interface PageConfig {
  /** Which host this page comes from (0 is the Service's own address). */
  self: number;
  /** The origins the app knows its hosts by, in order. */
  hosts: string[];
  /** "Fix links and live connections". */
  patch: boolean;
  /** "Pretend its service worker is installed". */
  stub: boolean;
  /** "Show it even if it forbids embedding". */
  framing: boolean;
}

/** The header the Guest's page puts the settings in, and the worker takes off again. */
export const PAGE_HEADER = "x-peershare-page";

/** Pages larger than this are passed through: reading them whole would cost more than it gives. */
export const MAX_PAGE_BYTES = 8 * 1024 * 1024;

export const SHIM_SCRIPT_PATH = "/_shell/ws-shim.js";
export const PATCH_SCRIPT_PATH = "/_shell/url-patch.js";
export const STUB_SCRIPT_PATH = "/_shell/sw-stub.js";
export const WORKER_SHIM_PATH = "/_shell/worker-shim.js";

export function encodePageConfig(config: PageConfig): string {
  return encodeURIComponent(JSON.stringify(config));
}

/** The settings in a header, or `undefined` for a value that is not exactly what the Guest's page writes. */
export function decodePageConfig(value: string | null): PageConfig | undefined {
  if (value == null) return undefined;
  try {
    const c = JSON.parse(decodeURIComponent(value));
    if (
      Number.isInteger(c?.self) &&
      Array.isArray(c.hosts) &&
      c.hosts.every((h: unknown) => typeof h === "string") &&
      typeof c.patch === "boolean" &&
      typeof c.stub === "boolean" &&
      typeof c.framing === "boolean"
    )
      return c as PageConfig;
  } catch {
    // Not ours.
  }
  return undefined;
}

/** The answer with the Service's settings in the header the worker reads: set over anything the app sent. */
export function withPageConfig(response: Response, config: PageConfig): Response {
  const headers = new Headers(response.headers);
  headers.set(PAGE_HEADER, encodePageConfig(config));
  const nullBody = [101, 204, 205, 304].includes(response.status);
  return new Response(nullBody ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The answer without the settings header: it is the Guest's page's note to the worker, and goes no further. */
export function withoutPageHeader(response: Response): Response {
  if (!response.headers.has(PAGE_HEADER)) return response;
  const headers = new Headers(response.headers);
  headers.delete(PAGE_HEADER);
  const nullBody = [101, 204, 205, 304].includes(response.status);
  return new Response(nullBody ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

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

const SUBRESOURCE_TAG = /<(img|source|video|audio|track|embed|script|link|input)\b[^>]{0,4096}>/gi;
const ATTRIBUTE =
  /\b(src|srcset|poster|data-src|href)(\s*=\s*)("([^"]{0,4096})"|'([^']{0,4096})')/gi;
const STYLESHEET_LINK =
  /\brel\s*=\s*["']?[^"'>]{0,256}\b(stylesheet|icon|preload|prefetch|modulepreload|manifest)\b/i;
const STYLE_ATTRIBUTE = /(\bstyle\s*=\s*)("([^"]{0,4096})"|'([^']{0,4096})')/gi;

/** The `<style>` blocks of `html` rewritten, found by scanning forward: never more than one pass. */
function rewriteStyleBlocks(html: string, rewrite: (css: string) => string): string {
  const lower = html.toLowerCase();
  let out = "";
  let at = 0;
  for (;;) {
    const open = lower.indexOf("<style", at);
    if (open < 0) break;
    // `<style>` or `<style type=…>`, not `<styles>`.
    const next = lower[open + 6];
    if (next != null && !/[\s>/]/.test(next)) {
      out += html.slice(at, open + 6);
      at = open + 6;
      continue;
    }
    const openEnd = html.indexOf(">", open);
    if (openEnd < 0) break;
    const close = lower.indexOf("</style", openEnd);
    if (close < 0) break;
    out += html.slice(at, openEnd + 1) + rewrite(html.slice(openEnd + 1, close));
    at = close;
  }
  return out + html.slice(at);
}

/** HTML: the subresource references of its tags, its `<style>` blocks and its `style` attributes. */
export function rewriteHtml(html: string, hosts: readonly string[], self: number): string {
  const rewrite = (value: string) => replaceOrigins(value, hosts, self);
  const tags = html.replace(SUBRESOURCE_TAG, (tag, name: string) =>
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
  );
  return rewriteStyleBlocks(tags, (css) => rewriteCss(css, hosts, self)).replace(
    STYLE_ATTRIBUTE,
    (_, name: string, quoted: string) => {
      const quote = quoted[0] ?? '"';
      return `${name}${quote}${rewriteCss(quoted.slice(1, -1), hosts, self)}${quote}`;
    },
  );
}

/** One script tag for the shell's file at `src`; `data` is what differs per page, in `data-peershare`. */
export function scriptTag(src: string, data?: { self: number; hosts: string[] }): string {
  const attribute =
    data == null ? "" : ` data-peershare="${encodeURIComponent(JSON.stringify(data))}"`;
  return `<script src="${src}"${attribute}></script>`;
}

/** `html` with `tags` first in its `<head>` (or first of all, without one). */
function injectScripts(html: string, tags: readonly string[]): string {
  const all = tags.join("");
  const head = /<head\b[^>]{0,2048}>/i.exec(html);
  return head == null
    ? all + html
    : html.slice(0, head.index + head[0].length) + all + html.slice(head.index + head[0].length);
}

/** An HTML page as the Guest's browser should get it. */
export function transformHtml(html: string, config: PageConfig): string {
  const text = withOriginReferrers(
    config.patch ? rewriteHtml(html, config.hosts, config.self) : html,
  );
  // A script already there (an older Sharer put it) is not put twice.
  const tags = [
    ...(text.includes(SHIM_SCRIPT_PATH) ? [] : [scriptTag(SHIM_SCRIPT_PATH)]),
    ...(config.stub && !text.includes(STUB_SCRIPT_PATH) ? [scriptTag(STUB_SCRIPT_PATH)] : []),
    ...(config.patch && !text.includes(PATCH_SCRIPT_PATH)
      ? [scriptTag(PATCH_SCRIPT_PATH, { self: config.self, hosts: config.hosts })]
      : []),
  ];
  return injectScripts(text, tags);
}

/**
 * The answer as the Guest's browser should get it: the settings applied. Synchronous, so the worker
 * can return it at once: the headers are known now, and the body of an HTML or CSS answer is
 * read and rewritten as it is asked for.
 */
export function processPage(response: Response, config: PageConfig): Response {
  const unframed = config.framing
    ? withoutFramingRules(withoutPageHeader(response))
    : withoutPageHeader(response);
  const type = (unframed.headers.get("content-type") ?? "").toLowerCase();
  const html = type.includes("text/html");
  const css = config.patch && type.includes("text/css");
  const length = Number(unframed.headers.get("content-length"));
  if ((!html && !css) || unframed.body == null || length > MAX_PAGE_BYTES) return unframed;

  const headers = new Headers(unframed.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  const transform = html
    ? (text: string) => transformHtml(text, config)
    : (text: string) => rewriteCss(text, config.hosts, config.self);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(new TextEncoder().encode(transform(await unframed.text())));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, {
    status: unframed.status,
    statusText: unframed.statusText,
    headers,
  });
}

/** Module syntax at the start of a statement: a static import, or an export. */
const MODULE_SYNTAX =
  /^\s*(?:import(?:\s+[\w{*"']|\s*[{*"'])|export\s+(?:default|const|let|var|function|class|async|\{|\*))/m;

/**
 * A Web Worker's script with the worker shim first (`worker-shim.ts`), the script itself unchanged
 * after it: its address stays its own, so what it imports or loads relative to it still resolves.
 *
 * A classic script needs `importScripts`, a module script `import`, and a worker's script is
 * fetched the same way for both, so which this is is read from the script: module syntax in its
 * first chunk means a module. A script with none is left the prelude that is harmless in either
 * kind (`importScripts` throws in a module worker, and is caught): at worst the shim is missing
 * there, and the worker still runs. A leading "use strict" stays first, so the script keeps it.
 */
export function withWorkerShim(response: Response): Response {
  if (response.body == null || !response.ok) return response;
  const reader = response.body.getReader();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const classic = `try{importScripts("${WORKER_SHIM_PATH}")}catch(e){}`;
  const module = `import "${WORKER_SHIM_PATH}";`;
  let first = true;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        if (first) controller.enqueue(encoder.encode(classic));
        controller.close();
        return;
      }
      if (!first) {
        controller.enqueue(value);
        return;
      }
      first = false;
      const text = decoder.decode(value, { stream: true });
      if (MODULE_SYNTAX.test(text)) {
        controller.enqueue(encoder.encode(module + text));
        return;
      }
      // After a leading directive, if there is one, so it stays a directive.
      const strict =
        /^(\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]{0,512}?\*\/\s*)*["']use strict["'];?)/.exec(text);
      const at = strict?.[0].length ?? 0;
      controller.enqueue(encoder.encode(text.slice(0, at) + classic + text.slice(at)));
    },
    cancel: (reason) => reader.cancel(reason),
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
