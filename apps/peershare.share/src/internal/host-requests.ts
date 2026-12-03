/**
 * A Guest asking the Sharer to also share one more address of a Service: the backend its page
 * calls, the login host it redirects to. The Sharer answers; an answer of yes adds the address to
 * the Service, for everyone, as if the Sharer had listed it (`ServiceDraft.extraTargets`).
 *
 * WHAT THIS LETS A GUEST DO, AND WHAT IT DOES NOT. A Guest can put an address in front of the
 * Sharer, as text. Nothing is contacted until the Sharer says so (and then only by their own click
 * on "Check what's there", or by allowing it). The Guest is told only "asked", "allowed" or
 * "declined": never what the address answers, so a request is no way to look around the
 * Sharer's network. The address must be one the Service's kind would accept anyway (the Bridge's
 * rules: this computer, the local network, `*.localhost`; never a public address).
 *
 * LIMITS, because a request costs the Sharer attention: three open at once per Guest, and a Guest
 * who is declined three times is muted until the page is reloaded.
 */

import { requestedOrigin } from "../public/hosts.js";
import type { HostCheck, HostRequest, HostRequestStatus } from "../public/types.js";

export const MAX_PENDING_PER_GUEST = 3;
export const MAX_PENDING_TOTAL = 20;
export const MUTE_AFTER_DENIALS = 3;
/** How long a Guest can still read the answer. */
export const ANSWER_KEPT_MS = 30 * 60_000;

export interface HostRequestsEnv {
  /** The Service's id, name and what a target of it must satisfy; `undefined` if it is gone or paused. */
  service(
    id: string,
  ): { name: string; targets: string[]; accepts(target: string): string | undefined } | undefined;
  /** Adds `target` to the Service and, when `patch`, switches the URL patch on. */
  add(serviceId: string, target: string, patch: boolean): Promise<void>;
  /** One GET of `target`'s `/`, by the Sharer's own order. */
  check(serviceId: string, target: string): Promise<HostCheck>;
  notify(): void;
  now?(): number;
}

export type AskOutcome =
  | { status: "pending" | "allowed" | "denied" | "muted" }
  | { status: "refused"; reason: string };

interface Open extends HostRequest {
  peers: Set<string>;
}

interface Answered {
  peerId: string;
  serviceId: string;
  target: string;
  status: Exclude<HostRequestStatus, "pending">;
  at: number;
}

export class HostRequests {
  private open: Open[] = [];
  private answered: Answered[] = [];
  private readonly denials = new Map<string, number>();
  private counter = 0;

  constructor(private readonly env: HostRequestsEnv) {}

  private now(): number {
    return this.env.now?.() ?? Date.now();
  }

  /** What the Sharer's page shows: the requests nobody has answered. */
  pending(): HostRequest[] {
    return this.open.map(({ peers, ...request }) => ({ ...request, peerIds: [...peers] }));
  }

  /** A Guest's request. */
  ask(peerId: string, serviceId: string, text: string): AskOutcome {
    const service = this.env.service(serviceId);
    if (service == null) return { status: "refused", reason: "unknown-service" };
    const target = requestedOrigin(text);
    if (target == null) return { status: "refused", reason: "not-an-address" };
    const refusal = service.accepts(target);
    if (refusal != null) return { status: "refused", reason: refusal };
    if (service.targets.some((t) => URL.canParse(t) && new URL(t).origin === target))
      return { status: "allowed" };
    if ((this.denials.get(peerId) ?? 0) >= MUTE_AFTER_DENIALS) return { status: "muted" };

    const same = this.open.find((r) => r.serviceId === serviceId && r.target === target);
    if (same != null) {
      same.peers.add(peerId);
      this.env.notify();
      return { status: "pending" };
    }
    const mine = this.open.filter((r) => r.peers.has(peerId)).length;
    if (mine >= MAX_PENDING_PER_GUEST || this.open.length >= MAX_PENDING_TOTAL)
      return { status: "refused", reason: "too-many-requests" };

    this.open.push({
      id: `r${++this.counter}`,
      serviceId,
      serviceName: service.name,
      target,
      at: this.now(),
      peers: new Set([peerId]),
      peerIds: [],
    });
    this.env.notify();
    return { status: "pending" };
  }

  /** What a Guest asked for and was answered, and what is still open. */
  of(
    peerId: string,
  ): { serviceId: string; target: string; status: HostRequestStatus; at: number }[] {
    const cutoff = this.now() - ANSWER_KEPT_MS;
    this.answered = this.answered.filter((a) => a.at >= cutoff);
    return [
      ...this.open
        .filter((r) => r.peers.has(peerId))
        .map((r) => ({
          serviceId: r.serviceId,
          target: r.target,
          status: "pending" as const,
          at: r.at,
        })),
      ...this.answered.filter((a) => a.peerId === peerId),
    ];
  }

  private take(id: string): Open | undefined {
    const at = this.open.findIndex((r) => r.id === id);
    if (at < 0) return undefined;
    return this.open.splice(at, 1)[0];
  }

  private answer(request: Open, status: Answered["status"]): void {
    const at = this.now();
    for (const peerId of request.peers)
      this.answered.push({
        peerId,
        serviceId: request.serviceId,
        target: request.target,
        status,
        at,
      });
  }

  /** The Sharer allows it: the address becomes the Service's, for every Guest. */
  async allow(id: string, patch: boolean): Promise<boolean> {
    const request = this.open.find((r) => r.id === id);
    if (request == null) return false;
    if (this.env.service(request.serviceId) == null) {
      this.take(id);
      this.env.notify();
      return false;
    }
    await this.env.add(request.serviceId, request.target, patch);
    this.take(id);
    this.answer(request, "allowed");
    this.env.notify();
    return true;
  }

  deny(id: string): boolean {
    const request = this.take(id);
    if (request == null) return false;
    for (const peerId of request.peers)
      this.denials.set(peerId, (this.denials.get(peerId) ?? 0) + 1);
    this.answer(request, "denied");
    this.env.notify();
    return true;
  }

  /** The Sharer clicked "Check what's there": the only time an asked-for address is contacted. */
  async check(id: string): Promise<void> {
    const request = this.open.find((r) => r.id === id);
    if (request == null) return;
    request.check = { state: "checking" };
    this.env.notify();
    const result = await this.env
      .check(request.serviceId, request.target)
      .catch((): HostCheck => ({ state: "done", answers: false, ms: 0 }));
    // Answered, or the Guest gone, meanwhile.
    if (this.open.includes(request)) {
      request.check = result;
      this.env.notify();
    }
  }

  /** A Service was removed: what was asked of it is moot. */
  dropService(serviceId: string): void {
    const before = this.open.length;
    this.open = this.open.filter((r) => r.serviceId !== serviceId);
    if (this.open.length !== before) this.env.notify();
  }
}
