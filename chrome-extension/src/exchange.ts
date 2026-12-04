/**
 * One request to a Service, as the relay makes it: the part that differs between the extension in
 * Chrome and a test in Node.
 *
 * A `fetch` of a page or an extension cannot set `Cookie` or `Origin`, cannot read `Set-Cookie`,
 * and cannot see a redirect (it gets an opaque one). The extension has no jar of its own: the
 * Guest's side keeps it (`peershare.app/src/guest-cookies.ts`) and only hands this the values.
 */

export interface Rewrite {
  /** The `Cookie` header to send; none to send none. */
  cookie?: string;
  /** The `Origin` to send; `null` to send none (a browser sends none on a same-origin GET). */
  origin: string | null;
}

export interface Exchanged {
  /** A redirect is returned as it is, `Location` and all: the Guest's side follows it. */
  response: Response;
  /** The answer's `Set-Cookie` values, one per cookie. */
  setCookies: string[];
}

export type Exchange = (url: string, init: RequestInit, rewrite: Rewrite) => Promise<Exchanged>;

/** Where plain `fetch` can do it all (Node, tests): the headers are simply set. */
export function directExchange(fetchImpl: typeof fetch = fetch): Exchange {
  return async (url, init, rewrite) => {
    const headers = new Headers(init.headers);
    if (rewrite.cookie != null) headers.set("cookie", rewrite.cookie);
    if (rewrite.origin != null) headers.set("origin", rewrite.origin);
    else headers.delete("origin");
    const response = await fetchImpl(url, { ...init, headers, redirect: "manual" });
    return { response, setCookies: response.headers.getSetCookie() };
  };
}

/** What Chrome's `webRequest` saw of an answer: `fetch` hides the status of a redirect and `Set-Cookie`. */
interface Seen {
  status: number;
  headers: [string, string][];
}

const seen = new Map<string, Seen>();
const queues = new Map<string, Promise<unknown>>();
let nextRule = 1;

/**
 * Listens for the answers' headers. Called once, at the top level of the background script: Chrome
 * wakes the worker for these only if the listener is registered when it starts.
 */
export function watchAnswers(): void {
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (!pending.has(details.url)) return undefined;
      seen.set(details.url, {
        status: details.statusCode,
        headers: (details.responseHeaders ?? []).map((h) => [h.name, h.value ?? ""]),
      });
      return undefined;
    },
    // `tabId: -1`: the extension's own requests, never a page's.
    { urls: ["<all_urls>"], tabId: -1 },
    ["responseHeaders", "extraHeaders"],
  );
}

/** The URLs being asked for now. */
const pending = new Set<string>();

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Runs `run` while a rule sets the headers of exactly this URL (`declarativeNetRequest`). Two runs
 * for one URL wait for each other, so a rule is never taken for another's.
 */
async function withRewrite<T>(
  url: string,
  rewrite: Rewrite,
  types: string[],
  run: () => Promise<T>,
): Promise<T> {
  const task = async (): Promise<T> => {
    const regexFilter = `^${escapeRegex(url)}$`;
    // RE2 allows 2 KB of expression: a longer address is asked for without the rewrite.
    const rewritten = regexFilter.length <= 2000;
    const id = nextRule++;
    type Op = chrome.declarativeNetRequest.HeaderOperation;
    const op = (name: string, value: string | null | undefined) => ({
      header: name,
      operation: (value != null ? "set" : "remove") as Op,
      ...(value != null ? { value } : {}),
    });
    try {
      if (rewritten) {
        await chrome.declarativeNetRequest.updateSessionRules({
          addRules: [
            {
              id,
              priority: 1,
              action: {
                type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
                requestHeaders: [op("cookie", rewrite.cookie), op("origin", rewrite.origin)],
              },
              condition: {
                regexFilter,
                isUrlFilterCaseSensitive: true,
                tabIds: [-1],
                resourceTypes: types as chrome.declarativeNetRequest.ResourceType[],
              },
            },
          ],
        });
      }
      return await run();
    } finally {
      if (rewritten)
        await chrome.declarativeNetRequest
          .updateSessionRules({ removeRuleIds: [id] })
          .catch(() => {});
    }
  };
  const before = queues.get(url) ?? Promise.resolve();
  const result = before.then(task, task);
  const tail = result.catch(() => {});
  queues.set(url, tail);
  void tail.then(() => queues.get(url) === tail && queues.delete(url));
  return result;
}

/**
 * In Chrome: the headers of exactly this request set by a rule, and the answer's own headers from
 * `webRequest` (`fetch` hides a redirect and `Set-Cookie`).
 */
export function chromeExchange(): Exchange {
  return (url, init, rewrite) =>
    withRewrite(url, rewrite, ["xmlhttprequest", "other"], async () => {
      pending.add(url);
      seen.delete(url);
      try {
        const got = await fetch(url, { ...init, redirect: "manual", credentials: "omit" });
        const answered = seen.get(url);
        const setCookies = (answered?.headers ?? [])
          .filter(([name]) => name.toLowerCase() === "set-cookie")
          .map(([, value]) => value);
        // A redirect is opaque to `fetch`: its status and `Location` are what `webRequest` saw.
        if (got.type === "opaqueredirect" && answered != null) {
          const headers = new Headers();
          for (const [name, value] of answered.headers)
            if (name.toLowerCase() !== "set-cookie") headers.append(name, value);
          return { response: new Response(null, { status: answered.status, headers }), setCookies };
        }
        return { response: got, setCookies };
      } finally {
        pending.delete(url);
        seen.delete(url);
      }
    });
}

/**
 * A WebSocket to `url`, opened by the worker. Its handshake carries the extension's own origin and
 * no cookie: Chrome applies no request rule to a WebSocket handshake (tried: `declarativeNetRequest`
 * with every kind of condition), and the browser's own cookie jar is the Sharer's, not the Guest's.
 *
 * `attach` runs at once, before anything can arrive. Settles when the socket is open, or rejects
 * if it could not be.
 */
export function chromeSocket(
  url: string,
  protocols: string[],
  attach: (ws: WebSocket) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    ws.binaryType = "arraybuffer";
    attach(ws);
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("The socket could not be opened.")), {
      once: true,
    });
  });
}
