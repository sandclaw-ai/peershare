/** PeerShare as a Feature of the suite: slots and commands only. */

import { BRIDGE_MARKER, checkServiceTarget, createUpstream } from "@statewalker/httpeers-share";
import type { CommandDeclaration } from "@statewalker/shared-commands";
import { withBufferedBody } from "../internal/buffered-body.js";
import { GuestManager } from "../internal/guest.manager.js";
import { Model } from "../internal/model.js";
import { SharerManager } from "../internal/sharer.manager.js";
import { SharingManager } from "../internal/sharing.manager.js";
import {
  AddService,
  AllowHostRequest,
  CheckHostRequest,
  ClearTraffic,
  CloseSession,
  DenyHostRequest,
  EditService,
  GetDiagnostics,
  GetGuest,
  GetSharer,
  GetSharing,
  GetTraffic,
  Invite,
  Join,
  ListGuests,
  ListSharedServices,
  ProbeService,
  RemoveService,
  RequestHost,
  Resume,
  RevokeGuest,
  SetDefault,
  SetName,
  StartSharing,
  StopSharing,
  ToggleService,
} from "./commands.js";
import { createLog, type DiagnosticsLog } from "./diagnostics.js";
import { type ExtensionRelay, viaExtension } from "./extension.js";
import {
  guestFetchSlot,
  guestSocketSlot,
  peershareModelSlot,
  sharerMountSlot,
  type UpstreamKind,
  upstreamKindsSlot,
} from "./extension-points.js";
import { type AddressSpace, addressSpaceOf, localNetworkPermission } from "./local-network.js";
import type { MeshInit } from "./mesh.js";
import { type AppRuntime, all, type Feature } from "./suite.js";
import { OPEN_CAPACITY, USUAL_CAPACITY } from "./traffic.js";
import type { LocalNetworkPermission, SharerStore } from "./types.js";

export interface PeerShareInit {
  store: SharerStore;
  /** The Bridge, once paired from the Bridge's printed link. */
  bridge?: () => { base: string; token: string } | undefined;
  /**
   * The PeerShare browser extension, once found (`findExtension`). While it is
   * there, Bridged Services go through it instead of the local proxy.
   */
  extension?: () => ExtensionRelay | undefined;
  /** How to reach a mesh; without it PeerShare edits Services but cannot share them. */
  mesh?: MeshInit;
  /** Where the page's diagnostics go (`createLog`); a memory-only log by default. */
  log?: DiagnosticsLog;
  /** Reads the browser's Local Network Access permission for a space; the default asks `navigator.permissions`. */
  localNetworkPermission?: (space: AddressSpace) => Promise<LocalNetworkPermission>;
}

export function peershare(init: PeerShareInit): Feature {
  return {
    id: "peershare",
    label: "PeerShare",
    contribute(rt) {
      const kinds = new Map<string, UpstreamKind>();
      const stopKinds = rt.slots.observe(upstreamKindsSlot, (entries) => {
        kinds.clear();
        for (const [id, kind] of entries) kinds.set(id, kind);
      });
      // The managers report changes; the model turns them into snapshots for views.
      let changed: () => void = () => {};
      const notify = () => changed();
      const log = init.log ?? createLog();
      const permission = init.localNetworkPermission ?? localNetworkPermission;
      const sharer = new SharerManager(
        init.store,
        () => kinds,
        notify,
        async (service) => {
          // The extension's own requests are not the page's: no permission applies.
          if (service.kind === ANYWHERE) return "unsupported";
          if (service.kind !== "direct" && init.extension?.() != null) return "unsupported";
          // What the Probe reached: the Bridge for a Bridged Service (nothing, unpaired), else the Service.
          const reached =
            service.kind === "direct" ? service.target : (init.bridge?.()?.base ?? undefined);
          return reached == null ? "unsupported" : permission(addressSpaceOf(reached));
        },
        log,
      );
      const sharing =
        init.mesh == null
          ? undefined
          : new SharingManager(
              init.mesh,
              sharer.mount(),
              () => sharer.snapshot().name || "The Sharer",
              notify,
              log,
            );
      const guest = init.mesh == null ? undefined : new GuestManager(init.mesh, notify, log);
      const model = new Model(() => ({
        sharer: sharer.snapshot(),
        sharing: sharing?.state() ?? { sharing: false },
        guests: sharing?.guests() ?? [],
        requests: sharer.pendingRequests(),
        ...(sharing?.lastInvite != null ? { invite: sharing.lastInvite } : {}),
        guest: guest?.state() ?? { stage: "no-link" },
      }));
      changed = model.changed;
      /** Every command waits for the stored Sharer before acting. */
      const on =
        <P, R>(fn: (payload: P) => R | Promise<R>) =>
        async (payload: P) => {
          await sharer.ready;
          return fn(payload);
        };

      return all(
        stopKinds,
        ...builtInKinds(init).map((kind) => rt.slots.register(upstreamKindsSlot, kind.id, kind)),
        rt.slots.provide(sharerMountSlot, sharer.mount()),
        rt.slots.provide(peershareModelSlot, model),
        handle(
          rt,
          AddService,
          on((draft) => sharer.add(draft)),
        ),
        handle(
          rt,
          EditService,
          on(({ id, draft }) => sharer.edit(id, draft)),
        ),
        handle(
          rt,
          RemoveService,
          on(({ id }) => sharer.remove(id)),
        ),
        handle(
          rt,
          SetDefault,
          on(({ id }) => sharer.setDefault(id)),
        ),
        handle(
          rt,
          ToggleService,
          on(({ id, enabled }) => sharer.toggle(id, enabled)),
        ),
        handle(
          rt,
          SetName,
          on(({ name }) => sharer.setName(name)),
        ),
        handle(
          rt,
          ProbeService,
          on(({ id }) => sharer.probe(id)),
        ),
        handle(
          rt,
          GetSharer,
          on(() => sharer.snapshot()),
        ),
        handle(
          rt,
          AllowHostRequest,
          on(async ({ id, patch }) =>
            (await sharer.requests.allow(id, patch === true))
              ? { ok: true as const }
              : { ok: false as const, reason: "unknown-request" },
          ),
        ),
        handle(
          rt,
          DenyHostRequest,
          on(({ id }) =>
            sharer.requests.deny(id)
              ? { ok: true as const }
              : { ok: false as const, reason: "unknown-request" },
          ),
        ),
        handle(
          rt,
          CheckHostRequest,
          on(({ id }) => sharer.requests.check(id)),
        ),
        handle(rt, GetDiagnostics, () => log.text()),
        // Reading the list is also how it is told that someone looks: it keeps more (2000)
        // while open, and goes back to the usual (500) when the reader says it closed.
        handle(
          rt,
          GetTraffic,
          on(({ serviceId, open }) => {
            const list = sharer.traffic(serviceId);
            list.setCapacity(open === false ? USUAL_CAPACITY : OPEN_CAPACITY);
            return list.snapshot("What the Sharer's side handled for this share, per host");
          }),
        ),
        handle(
          rt,
          ClearTraffic,
          on(({ serviceId }) => sharer.traffic(serviceId).clear()),
        ),
        ...(sharing == null ? [] : meshCommands(rt, sharer, sharing)),
        ...(guest == null ? [] : guestCommands(rt, guest)),
      );
    },
  };
}

function meshCommands(
  rt: AppRuntime,
  sharer: SharerManager,
  sharing: SharingManager,
): Array<() => void> {
  return [
    handle(rt, StartSharing, async () => {
      await sharer.ready;
      return sharing.start();
    }),
    handle(rt, StopSharing, () => sharing.stop()),
    handle(rt, GetSharing, () => sharing.state()),
    handle(rt, Invite, () => sharing.invite()),
    handle(rt, ListGuests, () => sharing.guests()),
    handle(rt, RevokeGuest, ({ peerId }) => sharing.revoke(peerId)),
    // Leaving the suite leaves the mesh.
    () => void sharing.stop(),
  ];
}

function guestCommands(rt: AppRuntime, guest: GuestManager): Array<() => void> {
  return [
    handle(rt, Join, ({ link }) => guest.join(link)),
    handle(rt, Resume, () => guest.resume()),
    handle(rt, GetGuest, () => guest.state()),
    handle(rt, ListSharedServices, () => guest.catalog()),
    handle(rt, CloseSession, () => guest.closeSession()),
    handle(rt, RequestHost, ({ serviceId, target }) => guest.requestHost(serviceId, target)),
    rt.slots.provide(guestFetchSlot, (serviceId, request) =>
      guest.fetchService(serviceId, request),
    ),
    rt.slots.provide(guestSocketSlot, (serviceId, path, protocols) =>
      guest.openSocket(serviceId, path, protocols),
    ),
    // Closing the tab is not Close session: the identity stays.
    () => void guest.leave(),
  ];
}

/**
 * Any http(s) URL, public sites included, relayed by the browser extension.
 * Opt-in twice: the Sharer picks it per Service, and the extension relays a
 * public URL only once its user turned on "Allow any website" in its popup
 * (else it refuses with `target-forbidden`, which the Probe reports).
 */
export const ANYWHERE = "anywhere";

/** The kinds PeerShare ships: v1's two (decision 4.1), and "anywhere". */
function builtInKinds(init: PeerShareInit): UpstreamKind[] {
  return [
    {
      id: "bridged",
      label: "On this computer or network (through the Bridge)",
      check: (target) => checkServiceTarget("bridged", target),
      socket: (target, path, protocols, guest) => {
        // As for requests: the extension, where there is one, carries the connection too.
        const extension = init.extension?.();
        if (extension != null) {
          if (extension.socket == null)
            throw new Error(
              "Live connections need the extension 0.5.0 or later, or the local proxy.",
            );
          return extension.socket(target, path, protocols);
        }
        const bridge = init.bridge?.();
        if (bridge == null) throw new Error("The Bridge is not paired.");
        // The token travels as a subprotocol: a browser cannot set headers on a WebSocket.
        const q = new URLSearchParams({
          target: `${target.replace(/\/$/, "")}${path}`,
          protocols: protocols.join(","),
          // Which Guest this is for: the proxy keeps their cookies, and puts them on the handshake.
          // A proxy that does not know the parameter ignores it, and sends none.
          ...(guest != null ? { guest } : {}),
        });
        // The app's own subprotocols are offered too, so the Bridge can hand back the one the app chose.
        return new WebSocket(`${bridge.base.replace(/^http/, "ws")}/.peershare/socket?${q}`, [
          `peershare.${bridge.token}`,
          ...protocols,
        ]);
      },
      create: (target) => async (request) => {
        // Read per request: the Bridge may be paired, or re-paired, later.
        const extension = init.extension?.();
        if (extension != null) return viaExtension(extension, target)(request);
        const bridge = init.bridge?.();
        if (bridge == null) {
          // The contract's own marker, so the Probe says "bridge-down", not "service-down".
          return new Response("The Bridge is not paired.", {
            status: 502,
            headers: { [BRIDGE_MARKER]: "bridge-unreachable" },
          });
        }
        return createUpstream({ kind: "bridged", target, bridge })(withBufferedBody(request));
      },
    },
    {
      id: "direct",
      label: "A website (https, with CORS)",
      check: (target) => checkServiceTarget("direct", target),
      create: (target) => {
        const upstream = createUpstream({ kind: "direct", target });
        return (request) => upstream(withBufferedBody(request));
      },
      // WebSockets are not subject to CORS: the Sharer's tab opens the site's own.
      socket: (target, path, protocols) =>
        new WebSocket(`${target.replace(/^http/, "ws").replace(/\/$/, "")}${path}`, protocols),
    },
    {
      id: ANYWHERE,
      label: "Any website, through the browser extension",
      check: (target) =>
        /^https?:\/\//i.test(target) && URL.canParse(target)
          ? { ok: true }
          : { ok: false, reason: "not-http" },
      // No `socket`: the extension relays HTTP only.
      create: (target) => async (request) => {
        const extension = init.extension?.();
        if (extension == null) {
          return new Response("This service needs the PeerShare browser extension.", {
            status: 502,
            headers: { [BRIDGE_MARKER]: "bridge-unreachable" },
          });
        }
        return viaExtension(extension, target)(request);
      },
    },
  ];
}

/** Handle `decl` on the bus and record it as handled. */
export function handle<P, R>(
  rt: AppRuntime,
  decl: CommandDeclaration<P, R>,
  fn: (payload: P) => R | Promise<R>,
): () => void {
  const stop = rt.commands.listen(decl, (cmd) => Promise.resolve(fn(cmd.payload)));
  rt.handled.set(decl as never);
  return () => {
    stop();
    rt.handled.remove(decl.key);
  };
}
