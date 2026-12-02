/**
 * The Sharer's Services: the one place they change. Commands call it; the
 * mesh reads it through `mount()`; the store keeps it across reloads.
 */

import {
  BRIDGE_GUEST_HEADER,
  BRIDGE_MARKER,
  type CatalogEntry,
  PROBE_GUEST,
  type ProbeReport,
  probe,
  type ServiceEntry,
  serviceTable,
} from "@statewalker/httpeers-share";
import type { Upstream } from "@statewalker/webrun-http-proxy";
import type { SharedCatalogEntry } from "../public/bookmarks.js";
import { type DiagnosticsLog, noLog } from "../public/diagnostics.js";
import type { UpstreamKind } from "../public/extension-points.js";
import { refusesFraming, withoutFramingRules } from "../public/framing.js";
import type {
  LocalNetworkPermission,
  Result,
  ServiceDraft,
  SharedService,
  SharerState,
  SharerStore,
} from "../public/types.js";
import { registersServiceWorker } from "./service-worker.js";

export class SharerManager {
  private state: SharerState = { name: "", services: [] };
  private readonly upstreams = new Map<string, Upstream>();
  /** Every operation waits for the stored state: nothing acts on an empty Sharer during a reload. */
  readonly ready: Promise<void>;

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
    const table = serviceTable(() => this.entries(), { sharerName: () => this.state.name });
    return async (request: Request): Promise<Response> => {
      const response = await table(request);
      const { pathname } = new URL(request.url);
      if (pathname !== "/s/" && pathname !== "/s") return response;
      // The table's catalog knows no Bookmarks: added here, per request as well.
      const catalog = (await response.json()) as CatalogEntry[];
      return Response.json(
        catalog.map((entry): SharedCatalogEntry => {
          const bookmarks = this.state.services.find((s) => s.id === entry.id)?.bookmarks;
          return bookmarks == null ? entry : { ...entry, bookmarks };
        }),
      );
    };
  }

  private entries(): ServiceEntry[] {
    return this.state.services.map((s) => ({
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      isDefault: s.isDefault,
      upstream: s.allowFraming === true ? this.framable(s) : this.upstreamOf(s),
      socket: (path: string, protocols: string[]) => {
        const kind = this.kinds().get(s.kind);
        if (kind?.socket == null) throw new Error(`${s.kind} cannot carry live connections`);
        return kind.socket(s.target, path, protocols);
      },
    }));
  }

  /**
   * What Guests get of a Service the Sharer allowed to be framed: its answers
   * without `X-Frame-Options` and CSP `frame-ancestors`, everything else as is.
   * Only here, on the way to Guests: the Probe and the Service's own origin
   * see its real headers.
   */
  private framable(service: SharedService): Upstream {
    const upstream = this.upstreamOf(service);
    return async (request) => withoutFramingRules(await upstream(request));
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
    return check.ok ? undefined : { ok: false, reason: check.reason };
  }

  private save(): Promise<void> {
    this.notify();
    return this.store.save(this.snapshot());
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
