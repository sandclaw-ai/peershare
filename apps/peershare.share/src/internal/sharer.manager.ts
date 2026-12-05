/**
 * The Sharer's Services: the one place they change. Commands call it; the
 * mesh reads it through `mount()`; the store keeps it across reloads.
 */

import { ANONYMOUS, lookupPeer } from "@statewalker/httpeers-core";
import {
  BRIDGE_GUEST_HEADER,
  BRIDGE_MARKER,
  type CatalogEntry,
  PROBE_GUEST,
  type ProbeReport,
  probe,
  type ServiceEntry,
  SOCKET_HEADER,
  serviceTable,
} from "@statewalker/httpeers-share";
import type { Upstream } from "@statewalker/webrun-http-proxy";
import type { SharedCatalogEntry } from "../public/bookmarks.js";
import { type DiagnosticsLog, noLog } from "../public/diagnostics.js";
import type { UpstreamKind } from "../public/extension-points.js";
import { refusesFraming } from "../public/framing.js";
import { hostOrigins, splitHostPath } from "../public/hosts.js";
import {
  createTraffic,
  kindOf,
  pathWithQuery,
  shortType,
  type TrafficLog,
} from "../public/traffic.js";
import {
  type HostCheck,
  type HostRequest,
  houseRulesOf,
  type LocalNetworkPermission,
  type Result,
  type ServiceDraft,
  type SharedService,
  type SharerState,
  type SharerStore,
} from "../public/types.js";
import { HostRequests } from "./host-requests.js";
import { registersServiceWorker } from "./service-worker.js";

export class SharerManager {
  private state: SharerState = { name: "", services: [] };
  private readonly upstreams = new Map<string, Upstream>();
  /** Every operation waits for the stored state: nothing acts on an empty Sharer during a reload. */
  readonly ready: Promise<void>;
  /** What reached the apps, per host: read on a call to find where a page breaks. */
  private readonly logs = new Map<string, TrafficLog>();

  /** One Service's list of what reached its app: each share has its own, to tell them apart. */
  traffic(serviceId: string): TrafficLog {
    let log = this.logs.get(serviceId);
    if (log == null) {
      log = createTraffic();
      this.logs.set(serviceId, log);
    }
    return log;
  }
  /** What Guests ask the Sharer to also share, and the answers. */
  readonly requests: HostRequests;

  constructor(
    private readonly store: SharerStore,
    private readonly kinds: () => ReadonlyMap<string, UpstreamKind>,
    private readonly notify: () => void = () => {},
    /** The browser's Local Network Access permission for the address a Service's Probe reaches. */
    private readonly permissionFor: (
      service: SharedService,
    ) => Promise<LocalNetworkPermission> = async () => "unsupported",
    private readonly log: DiagnosticsLog = noLog,
  ) {
    this.requests = new HostRequests({
      notify: () => this.notify(),
      service: (id) => {
        const s = this.state.services.find((x) => x.id === id && x.enabled);
        const kind = s == null ? undefined : this.kinds().get(s.kind);
        if (s == null || kind == null) return undefined;
        return {
          name: s.name,
          targets: [s.target, ...(s.extraTargets ?? [])],
          accepts: (target) => {
            const accepted = kind.check(target);
            return accepted.ok ? undefined : accepted.reason;
          },
        };
      },
      add: async (id, target, patch) => {
        const s = this.state.services.find((x) => x.id === id);
        if (s == null) return;
        const extra = s.extraTargets ?? [];
        await this.update(id, {
          extraTargets: extra.includes(target) ? extra : [...extra, target],
          ...(patch ? { patch: true } : {}),
        });
      },
      check: (id, target) => this.checkTarget(id, target),
    });
    this.ready = store.load().then((saved) => {
      if (saved != null) this.state = saved;
      notify();
    });
  }

  /** "Test again": one request through the Upstream Guests use (httpeers-share `probe`). */
  async probe(id: string): Promise<void> {
    const service = this.state.services.find((s) => s.id === id);
    if (service == null) return;
    if (!service.enabled)
      return this.update(id, { health: "disabled", cause: undefined, warnings: [] });
    await this.update(id, { health: "checking" });
    const direct = service.kind === "direct" ? { direct: service.target } : {};
    // The Service's own answer, as it comes: does it forbid being framed?
    let framingRefused = false;
    // A Bridge that refuses the target answers 403, which the Probe counts as an app that answers.
    let targetRefused = false;
    // Its page, when it is one: does it register a ServiceWorker of its own?
    let page: Promise<string> | undefined;
    const upstream = this.upstreamOf(service);
    const tapped: Upstream = async (request) => {
      const response = await upstream(request);
      framingRefused = refusesFraming(response.headers);
      targetRefused = response.headers.get(BRIDGE_MARKER) === "target-forbidden";
      if ((response.headers.get("content-type") ?? "").includes("text/html"))
        page = response.clone().text();
      return response;
    };
    const report = await probe(tapped, direct).catch(
      // An Upstream that throws instead of answering: never left "checking".
      (error): ProbeReport => {
        this.log.error("probe: threw", error, service.id);
        return {
          health: "down",
          cause: service.kind === "direct" ? "service-down" : "bridge-down",
          warnings: [],
          ms: 0,
        };
      },
    );
    if (targetRefused) {
      this.log.warn(
        "probe",
        `${service.id} (${service.kind} ${service.target}) → refused by the Bridge`,
      );
      return this.update(id, { health: "down", cause: "extension-refused", warnings: [] });
    }
    const ownWorker =
      report.health !== "down" && page != null && (await this.registersWorker(upstream, page));
    // A kind that carries live connections (M9) makes "ws-needed" moot.
    const live = this.kinds().get(service.kind)?.socket != null;
    const cause = await this.causeOf(service, report);
    this.log[report.health === "down" ? "warn" : "info"](
      "probe",
      `${service.id} (${service.kind} ${service.target}) → ${report.health}${
        cause != null ? `, ${cause}` : ""
      } in ${report.ms} ms${
        framingRefused
          ? `; forbids framing (${service.allowFraming === true ? "allowed for Guests" : "Guests' browsers will refuse it"})`
          : ""
      }`,
    );
    await this.update(id, {
      health: report.health,
      cause,
      warnings: [
        ...(live ? report.warnings.filter((w) => w !== "ws-needed") : report.warnings),
        // Allowed by the Sharer, it is shown anyway: nothing to warn about.
        ...(framingRefused && service.allowFraming !== true ? ["framing-refused" as const] : []),
        ...(ownWorker ? ["service-worker" as const] : []),
      ],
    });
  }

  /** The page's scripts, read as the Probe reads the page: through the Upstream Guests use. */
  private async registersWorker(upstream: Upstream, page: Promise<string>): Promise<boolean> {
    const html = await page.catch(() => "");
    return registersServiceWorker(html, async (path) => {
      const res = await upstream(
        new Request(`http://probe.peershare${path}`, {
          headers: { [BRIDGE_GUEST_HEADER]: PROBE_GUEST },
        }),
      );
      return res.ok ? res.text() : undefined;
    }).catch(() => false);
  }

  /**
   * Chromium's Local Network Access check fails a refused call exactly like a
   * stopped Bridge or Service: the proxy may even answer, but the page never
   * sees it. Only the permission tells them apart. A failure that could be
   * the browser's — the Bridge, or a Direct Service — is restated when the
   * permission for the address it reached is refused or still unanswered.
   */
  private async causeOf(
    service: SharedService,
    report: ProbeReport,
  ): Promise<SharedService["cause"]> {
    const browsersDoing =
      report.cause === "bridge-down" ||
      (service.kind === "direct" &&
        (report.cause === "service-down" || report.cause === "cors-missing"));
    if (!browsersDoing) return report.cause;
    const permission = await this.permissionFor(service);
    if (permission === "denied") return "permission-needed";
    if (permission === "prompt") return "permission-unanswered";
    return report.cause;
  }

  private async update(id: string, patch: Partial<SharedService>): Promise<void> {
    this.state.services = this.state.services.map((s) => (s.id === id ? { ...s, ...patch } : s));
    await this.save();
  }

  /** The requests no one has answered, for the Sharer's page. */
  pendingRequests(): HostRequest[] {
    return this.requests.pending();
  }

  /**
   * The Sharer's own look at an address a Guest asked for: one GET of its `/`, through the way the
   * Service is reached. Only ever by the Sharer's click.
   */
  private async checkTarget(serviceId: string, target: string): Promise<HostCheck> {
    const service = this.state.services.find((s) => s.id === serviceId);
    if (service == null) return { state: "done", answers: false, ms: 0 };
    const upstream = this.upstreamOf({ ...service, target });
    const started = Date.now();
    try {
      const response = await upstream(
        new Request("http://probe.peershare/", {
          headers: { [BRIDGE_GUEST_HEADER]: PROBE_GUEST },
          signal: AbortSignal.timeout(5_000),
        }),
      );
      const unreachable =
        response.headers.get(BRIDGE_MARKER) === "bridge-unreachable" ||
        response.headers.get(BRIDGE_MARKER) === "target-unreachable" ||
        response.headers.get(BRIDGE_MARKER) === "target-forbidden" ||
        response.headers.get("x-webrun-proxy") === "upstream-unreachable";
      const text = unreachable ? "" : (await response.text()).slice(0, 65_536);
      const title = /<title[^>]*>([^<]{1,120})/i.exec(text)?.[1]?.trim();
      return {
        state: "done",
        answers: !unreachable,
        ...(unreachable ? {} : { status: response.status }),
        ...(title != null && title !== "" ? { title } : {}),
        ms: Date.now() - started,
      };
    } catch {
      return { state: "done", answers: false, ms: Date.now() - started };
    }
  }

  /** `GET`/`POST /s/__requests`: a Guest's requests for more addresses (see `host-requests.ts`). */
  private async answerRequests(request: Request): Promise<Response> {
    const peer = lookupPeer(request);
    if (peer == null || peer === ANONYMOUS) return new Response("members only", { status: 403 });
    if (request.method === "GET") return Response.json(this.requests.of(peer));
    if (request.method !== "POST") return new Response("", { status: 405 });
    let body: { serviceId?: unknown; target?: unknown };
    try {
      const text = await request.text();
      if (text.length > 2_048) return new Response("too long", { status: 413 });
      body = JSON.parse(text);
    } catch {
      return new Response("not JSON", { status: 400 });
    }
    if (typeof body.serviceId !== "string" || typeof body.target !== "string")
      return new Response("serviceId and target", { status: 400 });
    return Response.json(this.requests.ask(peer, body.serviceId, body.target));
  }

  snapshot(): SharerState {
    return structuredClone(this.state);
  }

  async add(draft: ServiceDraft): Promise<Result<{ id: string }>> {
    const refused = this.check(draft);
    if (refused != null) return refused;
    const id = uniqueId(draft.name, this.state.services);
    // The first Service is the Default whatever the form says: there is always one.
    const isDefault = draft.isDefault === true || this.state.services.length === 0;
    this.state.services = [
      ...this.state.services.map((s) => (isDefault ? { ...s, isDefault: false } : s)),
      {
        id,
        name: draft.name,
        kind: draft.kind,
        target: draft.target,
        enabled: true,
        isDefault,
        ...(draft.allowFraming === true ? { allowFraming: true } : {}),
        ...(draft.bookmarks?.length ? { bookmarks: draft.bookmarks } : {}),
        ...(draft.launch != null && draft.launch !== "" ? { launch: draft.launch } : {}),
        ...(draft.extraTargets?.length ? { extraTargets: draft.extraTargets } : {}),
        ...(draft.patch === true ? { patch: true } : {}),
        ...(draft.stubServiceWorker === true ? { stubServiceWorker: true } : {}),
      },
    ];
    await this.save();
    // Tested at once, in the background: the Sharer sees Health without asking.
    void this.probe(id);
    return { ok: true, id };
  }

  async edit(id: string, draft: ServiceDraft): Promise<Result> {
    const refused = this.check(draft);
    if (refused != null) return refused;
    if (!this.state.services.some((s) => s.id === id))
      return { ok: false, reason: "unknown-service" };
    this.state.services = this.state.services.map((s) =>
      // Health belongs to the old target: dropped until the next Probe.
      s.id === id
        ? {
            id,
            name: draft.name,
            kind: draft.kind,
            target: draft.target,
            enabled: s.enabled,
            isDefault: s.isDefault,
            // The form says; a caller that does not know the field keeps what was set.
            ...((draft.allowFraming ?? s.allowFraming) === true ? { allowFraming: true } : {}),
            ...((draft.bookmarks ?? s.bookmarks)?.length
              ? { bookmarks: draft.bookmarks ?? s.bookmarks }
              : {}),
            // An empty launch clears it; a caller that does not know the field keeps it.
            ...((draft.launch ?? s.launch) != null && (draft.launch ?? s.launch) !== ""
              ? { launch: draft.launch ?? s.launch }
              : {}),
            ...((draft.extraTargets ?? s.extraTargets)?.length
              ? { extraTargets: draft.extraTargets ?? s.extraTargets }
              : {}),
            ...((draft.patch ?? s.patch) === true ? { patch: true } : {}),
            ...((draft.stubServiceWorker ?? s.stubServiceWorker) === true
              ? { stubServiceWorker: true }
              : {}),
          }
        : s,
    );
    // The form's Default switch: on takes it from every other Service, off hands it to the
    // first other one. Exactly one Default while there is anything at all.
    if (draft.isDefault === true) this.makeDefault(id);
    else if (draft.isDefault === false) {
      const next = this.state.services.find((s) => s.id !== id);
      if (next != null && this.state.services.find((s) => s.id === id)?.isDefault === true)
        this.makeDefault(next.id);
    }
    await this.save();
    void this.probe(id);
    return { ok: true };
  }

  private makeDefault(id: string): void {
    this.state.services = this.state.services.map((s) => ({ ...s, isDefault: s.id === id }));
  }

  async remove(id: string): Promise<void> {
    this.requests.dropService(id);
    this.logs.delete(id);
    const removed = this.state.services.find((s) => s.id === id);
    const rest = this.state.services.filter((s) => s.id !== id);
    // There is always a Default while there is anything at all.
    if (removed?.isDefault === true && rest[0] != null) rest[0] = { ...rest[0], isDefault: true };
    this.state.services = rest;
    await this.save();
  }

  async setDefault(id: string): Promise<void> {
    if (!this.state.services.some((s) => s.id === id)) return;
    this.makeDefault(id);
    await this.save();
  }

  async toggle(id: string, enabled: boolean): Promise<void> {
    this.state.services = this.state.services.map((s) => (s.id === id ? { ...s, enabled } : s));
    await this.save();
  }

  async setName(name: string): Promise<void> {
    this.state.name = name;
    await this.save();
  }

  /** The Sharer's `/s` mount: what Guests reach over the mesh. */
  mount() {
    const options = { sharerName: () => this.state.name };
    const table = serviceTable(() => this.entries(), options);
    return async (request: Request): Promise<Response> => {
      if (new URL(request.url).pathname === "/s/__requests") return this.answerRequests(request);
      // A socket is for one Guest, whom the mesh proved: its table is made knowing who, so the
      // proxy can use their cookie jar for the handshake. Rare, so a table for it costs nothing.
      const peer = lookupPeer(request);
      const forSocket = request.headers.has(SOCKET_HEADER) && typeof peer === "string";
      const response = await (forSocket ? serviceTable(() => this.entries(peer), options) : table)(
        request,
      );
      const { pathname } = new URL(request.url);
      if (pathname !== "/s/" && pathname !== "/s") return response;
      // The table's catalog knows no Bookmarks: added here, per request as well.
      const catalog = (await response.json()) as CatalogEntry[];
      return Response.json(
        catalog.map((entry): SharedCatalogEntry => {
          const service = this.state.services.find((s) => s.id === entry.id);
          return {
            ...entry,
            ...(service?.bookmarks != null ? { bookmarks: service.bookmarks } : {}),
            ...(service?.launch != null ? { launch: service.launch } : {}),
            // The house rules: how the Sharer intends the Service to be used. The Guest's side
            // applies them to the pages (`page-rewrite.ts`) as a courtesy, not because it must.
            ...(service != null && houseRulesOf(service) != null
              ? { rules: houseRulesOf(service) }
              : {}),
            // The origins the app knows its hosts by: a Guest's page follows redirects between
            // them, and tells a host that is shared from one that is not.
            ...(service != null
              ? { origins: hostOrigins([service.target, ...(service.extraTargets ?? [])]) }
              : {}),
          };
        }),
      );
    };
  }

  /** The Services as the table needs them; `guest` is who a socket opened now is for. */
  private entries(guest?: string): ServiceEntry[] {
    return this.state.services.map((s) => {
      const targets = [s.target, ...(s.extraTargets ?? [])];
      return {
        id: s.id,
        name: s.name,
        enabled: s.enabled,
        isDefault: s.isDefault,
        upstream: this.hostRouter(s, targets),
        socket: (path: string, protocols: string[]) => {
          const kind = this.kinds().get(s.kind);
          if (kind?.socket == null) throw new Error(`${s.kind} cannot carry live connections`);
          // A socket to another of the Service's hosts carries its prefix, like a request.
          const { index, path: rest } = splitHostPath(path);
          const target = targets[index];
          if (target == null) throw new Error(`${s.name} has no host ${index}`);
          const host = URL.canParse(target) ? new URL(target).host : target;
          const traffic = {
            service: s.name,
            host,
            method: "WS",
            kind: "socket" as const,
            path: pathWithQuery(rest),
            ms: 0,
          };
          const log = this.traffic(s.id);
          try {
            return watchSocket(kind.socket(target, rest, protocols, guest), (status, note) =>
              log.record({ ...traffic, status, note }),
            );
          } catch (error) {
            log.record({
              ...traffic,
              status: 0,
              note: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        },
      };
    });
  }

  /**
   * One Service's hosts as one Upstream: a request for host N (`/__peershare/hN/…`) goes to the
   * Nth address, the others to the Service's own. Only addresses the Sharer listed can be named:
   * a Guest picks a number, never an address. Bodies go through unread.
   */
  private hostRouter(service: SharedService, targets: string[]): Upstream {
    return async (request) => {
      const url = new URL(request.url);
      const { index, path } = splitHostPath(url.pathname);
      const target = targets[index];
      if (target == null) {
        return new Response(`${service.name} has no host ${index}.`, {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      // The request as the app should get it: without the host's prefix, and with a body the
      // Sharer's browser can send. A STREAMED body (what the mesh hands over) fails in Chromium
      // unless the connection is HTTP/2, and the Bridge speaks HTTP/1.1: a POST of any size
      // would be "Failed to fetch". So the body is read whole, here, as Firefox's is anyway.
      const bodyless = request.method === "GET" || request.method === "HEAD";
      const body = bodyless ? undefined : await request.arrayBuffer();
      const forward =
        path === url.pathname && bodyless
          ? request
          : new Request(new URL(`${path}${url.search}`, url.origin), {
              method: request.method,
              headers: request.headers,
              body: body != null && body.byteLength > 0 ? body : undefined,
              signal: request.signal,
            });
      // Passed through as it comes: what the Guest's page needs done to it (the URL patch, the
      // addresses of what it loads, the frame rules) is the Guest's side's work, with the settings
      // in the catalog (`page-rewrite.ts`). This side decides who may reach what, and nothing more.
      const started = Date.now();
      const log = this.traffic(service.id);
      const entry = {
        service: service.name,
        host: URL.canParse(target) ? new URL(target).host : target,
        method: request.method,
        path: pathWithQuery(`${path}${url.search}`),
      };
      try {
        const response = await this.upstreamOf({ ...service, target })(forward);
        // What the proxy's cookie jar did for this request, by cookie name: for this list only.
        const note = response.headers.get("x-peershare-cookie-note");
        // Which proxy answered, and whether its cookie jar has spoken: the two facts that a
        // "the login loses its cookie" starts with.
        const via = response.headers.get("x-peershare-proxy");
        log.setInfo(
          "proxy",
          via ??
            "no version header (a browser extension before 0.4.1, which keeps no cookies, or a proxy older than 0.1.2)",
        );
        if (via?.startsWith("extension"))
          // The extension has no jar: the Guest's browser keeps it, and the extension carries it.
          log.setInfo(
            "cookie jar",
            via.includes("no cookies")
              ? "none: this extension (before 0.5.0) sends and keeps no cookies, so a login that needs one cannot work through it. Update the extension, or use the proxy."
              : "kept in the Guest's browser; the extension carries it (see the Guest's own request log for what was kept)",
          );
        else if (note != null) log.setInfo("cookie jar", "active: it reports cookies per request");
        else if (!log.snapshot().info["cookie jar"])
          log.setInfo(
            "cookie jar",
            "no cookie report seen yet (a proxy older than 0.4.1, --no-cookie-jars, or no cookies so far)",
          );
        const contentType = response.headers.get("content-type");
        const length = Number(response.headers.get("content-length"));
        const moved = response.headers.get("location");
        log.record({
          ...entry,
          kind: kindOf({
            method: request.method,
            path,
            contentType,
            accept: request.headers.get("accept"),
          }),
          status: response.status,
          ms: Date.now() - started,
          ...(Number.isFinite(length) && response.headers.has("content-length")
            ? { size: length }
            : {}),
          ...(shortType(contentType) != null ? { type: shortType(contentType) as string } : {}),
          ...(moved != null && response.status >= 300 && response.status < 400
            ? { redirect: redirectTo(moved, target) }
            : {}),
          ...(note != null ? { cookies: note } : {}),
        });
        if (note == null) return response;
        const headers = new Headers(response.headers);
        headers.delete("x-peershare-cookie-note");
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch (error) {
        log.record({
          ...entry,
          kind: kindOf({ method: request.method, path, accept: request.headers.get("accept") }),
          status: 0,
          ms: Date.now() - started,
          note: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    };
  }

  private upstreamOf(service: SharedService): Upstream {
    const key = `${service.kind} ${service.target}`;
    let upstream = this.upstreams.get(key);
    if (upstream == null) {
      const kind = this.kinds().get(service.kind);
      upstream =
        kind?.create(service.target) ?? (async () => new Response("unknown kind", { status: 502 }));
      this.upstreams.set(key, upstream);
    }
    return upstream;
  }

  private check(draft: ServiceDraft): { ok: false; reason: string } | undefined {
    if (draft.name.trim() === "") return { ok: false, reason: "needs-name" };
    const kind = this.kinds().get(draft.kind);
    if (kind == null) return { ok: false, reason: "unknown-kind" };
    const check = kind.check(draft.target);
    if (!check.ok) return { ok: false, reason: check.reason };
    // The other hosts are reached the same way, so the same kind must accept them.
    for (const extra of draft.extraTargets ?? []) {
      const accepted = kind.check(extra);
      if (!accepted.ok) return { ok: false, reason: `extra-target: ${accepted.reason}` };
    }
    return undefined;
  }

  private save(): Promise<void> {
    this.notify();
    return this.store.save(this.snapshot());
  }
}

/** Where a redirect leads, for the list: host and path, no query (it may carry a code). */
/**
 * A socket as the log should tell it: not "asked for" but what became of it. One line when it
 * opens (101) or when it ends without having opened (0: refused by the app, no such host, a
 * handshake the app did not like, with the close code and reason), and one when an open socket
 * ends abnormally. The table sets `onopen`/`onclose`/`onerror` on what it gets, so those are
 * wrapped here and the table's own handlers still run.
 */
export function watchSocket(
  socket: WebSocket,
  note: (status: number, text: string) => void,
): WebSocket {
  const started = Date.now();
  let opened = false;
  let told = false;
  const once = (status: number, text: string) => {
    if (told) return;
    told = true;
    note(status, text);
  };
  const reasonOf = (e: unknown): string => {
    const event = e as { code?: number; reason?: unknown } | undefined;
    const reason =
      typeof event?.reason === "string" && event.reason !== "" ? `, ${event.reason}` : "";
    return event?.code != null
      ? ` (close code ${event.code}${reason})`
      : reason
        ? ` (${reason.slice(2)})`
        : "";
  };
  const seen: Record<string, (e: unknown) => void> = {
    onopen: () => {
      opened = true;
      once(101, `websocket opened after ${Date.now() - started} ms`);
    },
    onerror: (e) => {
      if (!opened) once(0, `websocket failed before it opened${reasonOf(e)}`);
    },
    onclose: (e) => {
      const code = (e as { code?: number } | undefined)?.code;
      if (!opened) once(0, `websocket closed before it opened${reasonOf(e)}`);
      else if (code != null && ![1000, 1001, 1005].includes(code))
        note(0, `websocket closed abnormally${reasonOf(e)}`);
    },
  };
  const user: Record<string, unknown> = {};
  const target = socket as unknown as Record<string, unknown>;
  for (const name of Object.keys(seen)) {
    target[name] = (e: unknown) => {
      seen[name]?.(e);
      (user[name] as ((e: unknown) => void) | undefined)?.(e);
    };
  }
  return new Proxy(socket, {
    get(t, property) {
      if (typeof property === "string" && property in seen) return user[property] ?? null;
      const value = Reflect.get(t, property) as unknown;
      return typeof value === "function" ? value.bind(t) : value;
    },
    set(t, property, value) {
      if (typeof property === "string" && property in seen) {
        user[property] = value;
        return true;
      }
      return Reflect.set(t, property, value);
    },
  });
}

function redirectTo(location: string, base: string): string {
  try {
    const url = new URL(location, base);
    return `${url.host}${url.pathname}${url.search}${url.hash}`;
  } catch {
    return location;
  }
}

function uniqueId(name: string, services: readonly SharedService[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "service";
  let id = base;
  for (let n = 2; services.some((s) => s.id === id); n++) id = `${base}-${n}`;
  return id;
}
