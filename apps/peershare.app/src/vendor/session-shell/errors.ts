/**
 * What a session shows when THE RELAY ITSELF has to answer.
 *
 * The library's relay worker answers a failure with a JSON envelope, which is
 * right for a `fetch()` caller and useless in a visible iframe -- a session's
 * `index.html` IS a navigation, and a viewer reading raw JSON has been told
 * nothing. So a failure a human will look at becomes a page, and everything
 * else is left exactly as the library made it.
 *
 * "THE RELAY ITSELF" IS THE WHOLE DIFFICULTY. `decorateResponse` runs on every
 * answer the relay carries, and most of them are the APP's -- the relay is a
 * pipe, not the origin of what flows through it. A rule of "not ok" would have
 * the shell overwrite an app's own 404 page with its own words, and, because a
 * rewrite builds a new `Response`, silently drop the `Location` off a 302 and
 * break every app-level redirect. So this rewrites only what carries the
 * envelope's own content type, and never a 3xx at all.
 *
 * THE STATUS IS NOT REWRITTEN. The library decides what went wrong; this only
 * decides how it reads.
 */

/** Statuses a viewer can do something about, and what to tell them. */
const EXPLAINED: Record<number, { title: string; text: string }> = {
  403: {
    title: "Refused",
    text: "The app declined this request.",
  },
  410: {
    title: "No app is connected",
    text: "Nothing is serving this session right now. Reopen it from the app that created it.",
  },
};

/**
 * The content type the relay's own envelope carries -- `serve()`'s catch
 * builds it as `JSON.stringify(errorOptions)` with `Content-Type:
 * application/json`. It is the only signal available here that tells the
 * relay's failure from the app's answer, because both arrive as a plain
 * `Response` through the same `decorateResponse` hook.
 */
const ENVELOPE_TYPE = "application/json";

function isRelayEnvelope(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").includes(ENVELOPE_TYPE);
}

function wantsHtml(request: Request): boolean {
  if (request.mode === "navigate") return true;
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );
}

/**
 * The shell's page for `response`, or `null` to leave `response` exactly as it
 * is -- which is the answer for everything except the relay's own envelope.
 *
 * THE RESIDUAL, STATED PLAINLY. An app that answers a NAVIGATION with a JSON
 * error body is indistinguishable here from the relay's envelope, and gets the
 * shell's page instead of its JSON. That is a deliberate trade: a JSON body is
 * not something a viewer can read either way, and the alternative -- a private
 * marker header the relay does not send -- would mean the relay's own failures
 * stayed raw JSON in an iframe, which is the whole problem this file exists
 * for. An app that wants its own error rendered should answer with HTML.
 */
export function sessionErrorPage(response: Response, request: Request): Response | null {
  // FIRST AND UNCONDITIONAL. A redirect is not an error to re-render, and
  // rebuilding the response is exactly what would drop its `Location`.
  if (response.status >= 300 && response.status < 400) return null;
  // AND THIS IS THE NULL-BODY GUARD TOO. Every status that may not carry a
  // body is either 2xx or 3xx -- 204 and 205 are `ok`, 304 is caught above --
  // so an explicit list of them next to these two lines is unreachable by
  // construction, whichever order it is written in. There was one; removing it
  // changed no behaviour and no test. `tests/errors.test.ts` pins 204 and 205
  // here so that a later narrowing of this line cannot quietly start giving a
  // null-body status a body.
  if (response.ok) return null;
  // Only what the relay made. The app's own error keeps its own body.
  if (!isRelayEnvelope(response)) return null;
  if (!wantsHtml(request)) return null;

  const known = EXPLAINED[response.status];
  const title = known?.title ?? (response.statusText || "This session could not answer");
  const text = known?.text ?? "The session's app did not answer this request.";

  const body =
    `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<body style="font:15px/1.6 system-ui,sans-serif;margin:2rem">` +
    `<h1 style="font-size:1.2rem">${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`;

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-httpeers-session": "shell",
    },
  });
}

// ——— PEERSHARE EDIT: two answers a Guest would otherwise see as a blank frame ——————————————
//
// The app being down answers 502 with an empty body (the Bridge's `x-peershare-bridge:
// target-unreachable`), and an app that forbids being framed is refused by the browser itself:
// either way the Guest's frame is white and says nothing. A navigation into a frame gets a page
// that says what happened and what to ask the Sharer. Only navigations: a script's request keeps
// its status and body exactly.

const FRAME_DESTINATIONS = new Set(["iframe", "frame", "document"]);

function noticePage(title: string, text: string, status: number, notice: string): Response {
  const body =
    `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<body style="font:15px/1.6 system-ui,sans-serif;margin:2rem;max-width:34rem;color:#222">` +
    `<h1 style="font-size:1.2rem">${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`;
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-httpeers-session": "shell",
      "x-peershare-notice": notice,
    },
  });
}

/** The app is not answering: the Bridge could not reach it. `null` for anything else. */
export function unreachablePage(response: Response, request: Request): Response | null {
  if (!FRAME_DESTINATIONS.has(request.destination)) return null;
  if (response.headers.get("x-peershare-bridge") !== "target-unreachable") return null;
  return noticePage(
    "The app is not answering",
    "The person who shares it is online, but the app on their computer did not answer. Ask them to check that it is running.",
    response.status,
    "target-unreachable",
  );
}

/**
 * The app forbids being shown inside another page (X-Frame-Options, or a CSP frame-ancestors that
 * names no one who frames it), and the Sharer has not allowed that: the answer reaches this point
 * with its rules still on it. `refuses` is `refusesFraming` of its headers.
 */
export function framingRefusedPage(
  response: Response,
  request: Request,
  refuses: boolean,
): Response | null {
  if (!refuses || !FRAME_DESTINATIONS.has(request.destination) || !response.ok) return null;
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) return null;
  return noticePage(
    "This app does not allow being shown here",
    "It asks browsers never to show it inside another page, and PeerShare shows every app inside its own page. The person who shares it can turn on “Show it even if it forbids embedding” for this service, in its settings.",
    403,
    "framing-refused",
  );
}
