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

/** A socket that keeps what it gets from the moment it exists, so nothing sent early is lost. */
function connect(url, protocols) {
  const ws = new WebSocket(url, protocols);
  ws.binaryType = "arraybuffer";
  const got = [];
  const waiting = [];
  const closed = new Promise((resolve) => {
    ws.addEventListener("close", (e) =>
      resolve({ code: e.code, reason: e.reason, wasClean: e.wasClean }),
    );
  });
  ws.addEventListener("message", (e) => {
    const next = waiting.shift();
    if (next) next(e.data);
    else got.push(e.data);
  });
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(ws));
    ws.addEventListener("error", () => reject(new Error("socket error")));
    ws.addEventListener("close", (e) => reject(new Error(`closed ${e.code} before it opened`)));
  });
  const next = () =>
    got.length ? Promise.resolve(got.shift()) : new Promise((r) => waiting.push(r));
  return { ws, opened, next, closed };
}

/** The login host's socket lab: `mode` says what it does (see difficult.app/src/app.ts). */
const lab = (mode) => `${cfg.authOrigin.replace(/^http/, "ws")}/ws-lab?mode=${mode}`;

/** Asks a worker to open a socket to `url` and answer; what it answers is what it got. */
async function viaWorker(worker, url, expected) {
  const answer = new Promise((resolve) => {
    // The app's own handler: it must see the worker's answer and nothing of PeerShare's.
    worker.onmessage = (e) => resolve(e.data);
    // A worker that cannot even load its script says so.
    worker.onerror = (e) => resolve(`worker error: ${e.message || "its script did not load"}`);
  });
  worker.postMessage(url);
  const got = await Promise.race([answer, timeout(6000, "the worker's socket")]);
  worker.terminate();
  if (got !== expected) throw new Error(`the worker's socket: ${JSON.stringify(got)}`);
  return got;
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
  "ws-subprotocol": async () => {
    const s = connect(lab("echo"), ["v2.chat", "v1.chat"]);
    await s.opened;
    const chosen = s.ws.protocol;
    s.ws.close();
    if (chosen !== "v1.chat") throw new Error(`the page got ${JSON.stringify(chosen)}`);
    return chosen;
  },
  "ws-binary": async () => {
    const size = 256 * 1024;
    const bytes = new Uint8Array(size).map((_, i) => (i * 31 + 7) & 255);
    const s = connect(lab("echo"));
    await s.opened;
    s.ws.send(bytes);
    const back = new Uint8Array(await s.next());
    s.ws.close();
    if (back.length !== size) throw new Error(`${back.length} bytes came back`);
    for (let i = 0; i < size; i++) if (back[i] !== bytes[i]) throw new Error(`byte ${i} differs`);
    return `${size} bytes, intact`;
  },
  "ws-order": async () => {
    const s = connect(lab("echo"));
    await s.opened;
    for (let i = 0; i < 200; i++) s.ws.send(String(i));
    for (let i = 0; i < 200; i++) {
      const got = await s.next();
      if (got !== String(i)) throw new Error(`message ${i} came back as ${got}`);
    }
    s.ws.close();
    return "200 in order";
  },
  "ws-server-first": async () => {
    const s = connect(lab("greet"));
    await s.opened;
    const first = await s.next();
    s.ws.close();
    if (first !== "hello-from-server") throw new Error(`first message: ${first}`);
    return first;
  },
  "ws-close-code": async () => {
    const s = connect(lab("close"));
    await s.opened;
    s.ws.send("x");
    const end = await s.closed;
    if (end.code !== 4001 || end.reason !== "bye")
      throw new Error(`closed ${end.code} ${end.reason}`);
    return `${end.code} ${end.reason}`;
  },
  "ws-http-scheme": async () => {
    const s = connect(`${cfg.authOrigin}/live`);
    await s.opened;
    s.ws.send("ping");
    const answer = await s.next();
    s.ws.close();
    if (answer !== "pong") throw new Error(`answer: ${answer}`);
    return answer;
  },
  "ws-concurrent": async () => {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const urls = [
      lab("echo"),
      lab("echo"),
      lab("echo"),
      `${scheme}//${location.host}/ws-lab?mode=echo`,
      `${scheme}//${location.host}/ws-lab?mode=echo`,
      `${scheme}//${location.host}/ws-lab?mode=echo`,
    ];
    const sockets = urls.map((url) => connect(url));
    await Promise.all(sockets.map((s) => s.opened));
    sockets.forEach((s, i) => {
      s.ws.send(`socket-${i}`);
    });
    const answers = await Promise.all(sockets.map((s) => s.next()));
    sockets.forEach((s) => {
      s.ws.close();
    });
    answers.forEach((a, i) => {
      if (a !== `socket-${i}`) throw new Error(`socket ${i} got ${a}`);
    });
    return "6 sockets, each its own";
  },
  "ws-worker": async () => {
    // A blob worker: its script is not seen by the session's worker.
    const source = `onmessage = (e) => { const ws = new WebSocket(e.data); ws.onopen = () => ws.send("ping"); ws.onmessage = (m) => postMessage(String(m.data)); ws.onerror = () => postMessage("error"); };`;
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    return viaWorker(worker, `${cfg.authOrigin.replace(/^http/, "ws")}/live`, "pong");
  },
  "ws-worker-own": async () => {
    const source = `onmessage = (e) => { const ws = new WebSocket(e.data); ws.onopen = () => ws.send("ping"); ws.onmessage = (m) => postMessage(String(m.data)); ws.onerror = () => postMessage("error"); };`;
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    return viaWorker(worker, `${scheme}//${location.host}/ws`, "pong");
  },
  "ws-worker-url": () =>
    viaWorker(
      new Worker("/worker-classic.js"),
      `${cfg.authOrigin.replace(/^http/, "ws")}/live`,
      "lib:pong",
    ),
  "ws-worker-module": () =>
    viaWorker(
      new Worker("/worker-module.js", { type: "module" }),
      `${cfg.authOrigin.replace(/^http/, "ws")}/live`,
      "lib:pong",
    ),
  "ws-cookie": async () => {
    await fetch(`${cfg.authOrigin}/api/ws-login`, { credentials: "include" });
    const s = connect(lab("secure-cookie"));
    await s.opened;
    s.ws.close();
    return "the handshake had its cookie";
  },
  "ws-origin-check": async () => {
    const s = connect(lab("secure-origin"));
    await s.opened;
    s.ws.close();
    return "the handshake had the right Origin";
  },
  "api-host": async () => {
    const data = await (await fetch(`${cfg.apiOrigin}/api/data`)).json();
    if (data.backend !== "api") throw new Error(`not the backend: ${JSON.stringify(data)}`);
    const answer = await pingSocket(`${cfg.apiOrigin.replace(/^http/, "ws")}/live`);
    return `backend answered, socket ${answer}`;
  },
  "login-iframe": async () => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    // As keycloak-js does: the address is set from a script, to the login host's own.
    frame.setAttribute("src", `${cfg.authOrigin}/session-frame`);
    const reply = new Promise((resolve) => {
      addEventListener("message", (e) => {
        if (e.source === frame.contentWindow) resolve({ origin: e.origin, data: String(e.data) });
      });
    });
    const loaded = new Promise((resolve, reject) => {
      frame.onload = resolve;
      frame.onerror = () => reject(new Error("the frame did not load"));
    });
    document.body.append(frame);
    await loaded;
    // The message goes to the login host's origin: to any other, the browser drops it.
    frame.contentWindow.postMessage("ping", cfg.authOrigin);
    const got = await reply;
    if (got.data !== "pong") throw new Error(`the frame said: ${got.data}`);
    if (got.origin !== cfg.authOrigin)
      throw new Error(`the answer came from ${got.origin}, not ${cfg.authOrigin}`);
    return "the frame answered, from the login host's own origin";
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
