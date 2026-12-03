// The Difficult App's page script: runs the checks for the features that are on, and writes the
// outcome into #results as <li data-feature data-status data-detail>, then marks it data-done.
// Plain JS, no build, served as /client.js: it must work under a strict script-src 'self'.

const cfg = JSON.parse(document.getElementById("cfg").textContent);
const results = document.getElementById("results");

function report(feature, status, detail) {
  const li = document.createElement("li");
  li.dataset.feature = feature;
  li.dataset.status = status;
  li.dataset.detail = String(detail ?? "");
  li.textContent = `${feature}: ${status}${detail ? ` (${detail})` : ""}`;
  results.append(li);
}

const timeout = (ms, what) =>
  new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms),
  );

/** A socket that answers "pong" to "ping". */
function pingSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => ws.send("ping");
    ws.onmessage = (e) => {
      ws.close();
      resolve(String(e.data));
    };
    ws.onerror = () => reject(new Error("socket error"));
    ws.onclose = (e) => {
      if (!e.wasClean && e.code !== 1000) reject(new Error(`socket closed ${e.code}`));
    };
  });
}

async function protectedPost() {
  const response = await fetch("/api/protected", { method: "POST", body: "x" });
  if (!response.ok) throw new Error(`refused: ${response.status} ${await response.text()}`);
  return "accepted";
}

const checks = {
  // Always: the page itself must still be inside the session.
  origin: async () => {
    if (location.host === cfg.shopHost || location.host === cfg.authHost)
      throw new Error(`left the session for ${location.host}`);
    return location.host;
  },
  "ws-own": async () => {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    return await pingSocket(`${scheme}//${location.host}/ws`);
  },
  sse: () =>
    new Promise((resolve, reject) => {
      const source = new EventSource("/api/sse");
      let ticks = 0;
      source.onmessage = () => {
        if (++ticks === 3) {
          source.close();
          resolve("3 events");
        }
      };
      source.onerror = () => {
        source.close();
        if (ticks < 3) reject(new Error(`stream ended after ${ticks} events`));
      };
    }),
  gzip: async () => {
    const data = await (await fetch("/api/gzip")).json();
    if (data.items?.length !== 2000) throw new Error("body damaged");
    return `${data.items.length} items`;
  },
  range: async () => {
    const response = await fetch("/api/range", { headers: { range: "bytes=10-19" } });
    const body = await response.text();
    if (response.status !== 206 || body !== "0123456789")
      throw new Error(`status ${response.status}, body ${JSON.stringify(body)}`);
    return response.headers.get("content-range");
  },
  upload: async () => {
    const response = await fetch("/api/upload", {
      method: "POST",
      body: new Blob([new Uint8Array(1 << 20)]),
    });
    const text = await response.text();
    let size;
    try {
      ({ size } = JSON.parse(text));
    } catch {
      throw new Error(`status ${response.status}: ${text.slice(0, 300)}`);
    }
    if (size !== 1 << 20) throw new Error(`the app got ${size} bytes`);
    return `${size} bytes`;
  },
  login: async () => {
    const me = await (await fetch("/api/me")).json();
    if (!me.user || !me.sso) throw new Error(`not logged in: ${JSON.stringify(me)}`);
    return JSON.stringify(me);
  },
  "csp-self": async () => {
    // The policy is on the page; this proves it is: a call to the login host is the test.
    const policy = (await fetch("/api/ping")).headers.get("content-security-policy");
    if (!policy) throw new Error("no policy on the page");
    return policy;
  },
  "fetch-other": async () => {
    const text = await (
      await fetch(`${cfg.authOrigin}/api/whoami`, { credentials: "include" })
    ).text();
    if (!/session=auth/.test(text))
      throw new Error(`the login host did not see its cookie: ${text}`);
    return text;
  },
  "ws-other": () => pingSocket(`${cfg.authOrigin.replace(/^http/, "ws")}/live`),
  // The three ask the app to refuse a request that does not look like its own page's.
  "origin-check": () => protectedPost(),
  "referer-check": () => protectedPost(),
  "sec-fetch-check": () => protectedPost(),
  "sw-register": async () => {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    return `registered at ${registration.scope}`;
  },
  "sw-needs-worker": async () => {
    await navigator.serviceWorker.register("/sw.js").catch(() => {});
    await navigator.serviceWorker.ready;
    const answer = new Promise((resolve) => {
      navigator.serviceWorker.addEventListener("message", (e) => resolve(e.data), { once: true });
    });
    navigator.serviceWorker.controller?.postMessage("hello worker");
    const reply = await Promise.race([answer, timeout(3000, "the worker's answer")]);
    return String(reply);
  },
  "api-host": async () => {
    const data = await (await fetch(`${cfg.apiOrigin}/api/data`)).json();
    if (data.backend !== "api") throw new Error(`not the backend: ${JSON.stringify(data)}`);
    const answer = await pingSocket(`${cfg.apiOrigin.replace(/^http/, "ws")}/live`);
    return `backend answered, socket ${answer}`;
  },
  "no-referrer": async () => {
    // Only arranged here: the test clicks the link and submits the form, then looks where it landed.
    if (!document.getElementById("rel-link")) throw new Error("no link");
    return "link and form ready";
  },
  "abs-assets": async () => {
    // The image from the HTML, the stylesheet (and its @import) from the HTML, and one made here.
    const img = document.getElementById("abs-img");
    if (img != null) {
      if (!img.complete)
        await new Promise((r) => {
          img.onload = r;
          img.onerror = r;
        });
      if (img.naturalWidth === 0) throw new Error("the image did not load");
    }
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `${cfg.shopOrigin}/assets/dynamic.css`;
    const loaded = new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = () => reject(new Error("the stylesheet made by a script did not load"));
    });
    document.head.append(link);
    await loaded;
    const imported = getComputedStyle(document.documentElement).getPropertyValue("--ok").trim();
    if (imported !== "1") throw new Error("the @import of a stylesheet did not load");
    return "image, stylesheet, @import and a script-made link";
  },
  "oidc-redirect": async () => {
    // The login server knows one redirect address for this client: the app's own. The page builds
    // it from where it is, as OpenID Connect libraries do.
    if (!new URLSearchParams(location.search).has("code")) {
      location.assign(
        `${cfg.authOrigin}/oidc/auth?redirect_uri=${encodeURIComponent(`${location.origin}/oidc/cb`)}`,
      );
      await new Promise(() => {});
    }
    return `code received at ${location.pathname}`;
  },
  "abs-nav": async () => {
    // Only arranged here: the test clicks the link, then looks at where it landed.
    if (!document.getElementById("abs-link")) throw new Error("no link");
    return "link ready";
  },
};

async function run(name) {
  try {
    const detail = await Promise.race([checks[name](), timeout(10_000, name)]);
    report(name, "pass", detail);
  } catch (error) {
    report(name, "fail", error?.message ?? error);
  }
}

await run("origin");
for (const name of cfg.features) if (name in checks) await run(name);
results.dataset.done = "true";
document.documentElement.dataset.done = "true";
