import type { TrafficSnapshot } from "@statewalker/peershare.share";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Input,
} from "@statewalker/ui.view.shadcn";
import { Power, UserPlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type Guest,
  type Invite,
  isMember,
  type Service,
  type ServiceDraft,
  type UpstreamKind,
} from "../views/model.js";
import { DiagnosticsButton } from "./diagnostics.js";
import { HelpTip } from "./help-tip.js";
import { GuestsCard, InviteDialog, KeepTabOpen } from "./people.js";
import { Alert, AlertDescription, AlertTitle, Badge } from "./primitives.js";
import {
  ServiceCard,
  ServiceDialog,
  ServiceForm,
  ServicesEmpty,
  ServicesHeader,
} from "./services.js";
import { BrandMark, HelpLink, PresenceDot } from "./status.js";

/**
 * The Sharer's whole page (scenarios S1–S7), controlled: every change is a callback that the
 * wiring turns into a PeerShare command (see each prop). The add/edit dialog and the
 * confirmations are the page's own state.
 */
export interface SharerPageProps {
  name: string;
  /** `SetName`. */
  onNameChange?: (name: string) => void;
  /** `GetSharing`: the mesh is on. */
  sharing: boolean;
  /** `StartSharing` / `StopSharing`. */
  onSharingChange?: (on: boolean) => void;
  /** The local proxy's card (`ProxyCard`), shown above the services. */
  proxy?: ReactNode;
  /** The invitations this browser accepted (`AcceptedInvitations`), shown above everything else. */
  invitations?: ReactNode;
  /** Guests asking for more addresses to be shared (`HostRequestsCard`), above everything. */
  hostRequests?: ReactNode;
  services: Service[];
  guests: Guest[];
  /** The last Invite made, shown while `inviteOpen`. */
  invite?: Invite;
  inviteOpen?: boolean;
  onInviteOpenChange?: (open: boolean) => void;
  /** `Invite`: makes a link (and opens the dialog). */
  onInvite?: () => void;
  /** `AddService`. */
  onAdd?: (draft: ServiceDraft, kind: UpstreamKind) => void;
  /** `EditService`. */
  onEdit?: (id: string, draft: ServiceDraft, kind: UpstreamKind) => void;
  /** `ToggleService`. */
  onToggle?: (id: string, enabled: boolean) => void;
  /** `ProbeService`. */
  onProbe?: (id: string) => void;
  /** `SetDefault`. */
  onMakeDefault?: (id: string) => void;
  /** `RemoveService`. */
  onRemove?: (id: string) => void;
  /** `RevokeGuest`. */
  onRevoke?: (peerId: string) => void;
  /** `GetDiagnostics`: "Copy diagnostics", for when something does not work. */
  diagnostics?: () => Promise<string>;
  /** `GetTraffic`: what reached one share's app, per host; `open` while its list is shown. */
  traffic?: (serviceId: string, open: boolean) => Promise<TrafficSnapshot>;
  /** `ClearTraffic`: empties one share's list. */
  onClearTraffic?: (serviceId: string) => void | Promise<void>;
  /** This page's build ("0.5.1"), shown beside "Copy diagnostics". */
  version?: string;
  /** Story states: open the add dialog, or the edit dialog of a service. */
  dialog?: { mode: "add" } | { mode: "edit"; id: string };
  now?: Date;
}

/** A service as the form shows it, for an edit that changes one thing of it. */
function draftOf(s: Service): ServiceDraft {
  return {
    name: s.name,
    target: s.target,
    isDefault: s.isDefault,
    allowFraming: s.allowFraming === true,
    bookmarks: s.bookmarks ?? [],
    extraTargets: s.extraTargets ?? [],
    patch: s.patch === true,
    stubServiceWorker: s.stubServiceWorker === true,
    anyUrl: s.kind === "anywhere",
  };
}

export function SharerPage(props: SharerPageProps) {
  const { name, sharing, proxy, services, guests, invite, inviteOpen = false, now } = props;
  const [dialog, setDialog] = useState(props.dialog);
  const [confirmStop, setConfirmStop] = useState(false);
  const editing = dialog?.mode === "edit" ? services.find((s) => s.id === dialog.id) : undefined;
  const canInvite = sharing && services.some((s) => s.enabled);
  const members = guests.filter(isMember);
  const presence = members.some((g) => g.status != null);
  const online = members.filter((g) => g.status === "online").length;
  const count = presence ? online : members.length;

  return (
    <div className="bg-muted/30 min-h-full">
      <header className="bg-background/95 sticky top-0 z-10 border-b backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <BrandMark />
          <span className="text-muted-foreground hidden text-sm sm:inline">as</span>
          <Input
            aria-label="Your name"
            value={name}
            placeholder="Your name"
            title="Your guests see this name"
            className="h-8 w-36"
            onChange={(e) => props.onNameChange?.(e.target.value)}
          />
          <span className="flex-1" />
          <HelpLink />
          <span className="inline-flex items-center gap-1.5">
            <Badge
              variant={sharing ? "success" : "secondary"}
              className="text-foreground gap-2 rounded-full px-3 py-1"
            >
              <PresenceDot value={sharing ? "online" : "offline"} />
              {sharing
                ? `Sharing · ${count} ${count === 1 ? "guest" : "guests"}${presence ? " online" : ""}`
                : "Not sharing"}
            </Badge>
            {sharing && (
              <span className="text-muted-foreground hidden text-xs md:inline">
                Keep this tab open
              </span>
            )}
            <HelpTip title="Shared from this tab" help="security#tabs">
              <p>
                Only people who join with your invites can see your services, over connections
                encrypted end to end. This tab serves them itself: no PeerShare server can read or
                keep your pages.
              </p>
              <p>Closing the tab stops sharing.</p>
            </HelpTip>
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => (sharing ? setConfirmStop(true) : props.onSharingChange?.(true))}
          >
            <Power /> {sharing ? "Stop sharing" : "Start sharing"}
          </Button>
          <Button
            size="sm"
            onClick={props.onInvite}
            disabled={!canInvite}
            title={
              canInvite
                ? undefined
                : sharing
                  ? "Share a service first: an invite opens the services you share"
                  : "Start sharing first"
            }
          >
            <UserPlus /> Invite
          </Button>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-6 px-4 py-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="grid content-start gap-4">
          {props.hostRequests}
          {props.invitations}
          {proxy}
          {!sharing && (
            <Alert variant="warning">
              <Power />
              <AlertTitle>Sharing is off</AlertTitle>
              <AlertDescription>
                Guests see your computer as offline. They stay invited and come back on their own
                when you start sharing again.
              </AlertDescription>
            </Alert>
          )}
          {services.length === 0 ? (
            <ServicesEmpty>
              <ServiceForm
                services={services}
                initial={{ name: "", target: "", isDefault: true }}
                onSubmit={(draft, kind) => props.onAdd?.(draft, kind)}
              />
            </ServicesEmpty>
          ) : (
            <>
              <ServicesHeader count={services.length} onAdd={() => setDialog({ mode: "add" })} />
              <div className="grid gap-3">
                {services.map((s) => (
                  <ServiceCard
                    key={s.id}
                    service={s}
                    onToggle={(on) => props.onToggle?.(s.id, on)}
                    onProbe={() => props.onProbe?.(s.id)}
                    onEdit={() => setDialog({ mode: "edit", id: s.id })}
                    onEnablePatch={() =>
                      props.onEdit?.(s.id, { ...draftOf(s), patch: true }, s.kind)
                    }
                    onMakeDefault={() => props.onMakeDefault?.(s.id)}
                    onRemove={() => props.onRemove?.(s.id)}
                    {...(props.traffic != null
                      ? {
                          traffic: (open: boolean) =>
                            props.traffic?.(s.id, open) as Promise<TrafficSnapshot>,
                          onClearTraffic: () => props.onClearTraffic?.(s.id),
                        }
                      : {})}
                  />
                ))}
              </div>
            </>
          )}
        </section>
        <aside className="grid content-start gap-4">
          <GuestsCard
            guests={guests}
            canInvite={canInvite}
            onInvite={props.onInvite}
            onRevoke={props.onRevoke}
          />
          <KeepTabOpen />
          {props.diagnostics != null && (
            <div className="text-muted-foreground grid gap-1 px-1 text-xs">
              <p>Something not working? Send this with your question:</p>
              <DiagnosticsButton load={props.diagnostics} className="-ml-2" />
              {props.version != null && <p>PeerShare {props.version}</p>}
            </div>
          )}
        </aside>
      </main>

      <ServiceDialog
        key={dialog?.mode === "edit" ? dialog.id : "add"}
        open={dialog != null}
        onOpenChange={(open) => !open && setDialog(undefined)}
        editing={editing != null}
        services={services}
        self={editing}
        initial={editing != null ? draftOf(editing) : undefined}
        submitText={editing != null ? "Save" : "Share service"}
        onSubmit={(draft, kind) => {
          if (editing != null) props.onEdit?.(editing.id, draft, kind);
          else props.onAdd?.(draft, kind);
          setDialog(undefined);
        }}
      />

      {invite != null && (
        <InviteDialog
          open={inviteOpen}
          onOpenChange={(open) => props.onInviteOpenChange?.(open)}
          invite={invite}
          onNewLink={props.onInvite}
          now={now}
        />
      )}

      <AlertDialog open={confirmStop} onOpenChange={setConfirmStop}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop sharing?</AlertDialogTitle>
            <AlertDialogDescription>
              {guests.length === 0
                ? "Your services go offline."
                : `${guests.length === 1 ? "Your guest sees" : `Your ${guests.length} guests see`} your computer as offline.`}{" "}
              Invites and guests are kept: start sharing again and they reconnect by themselves.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep sharing</AlertDialogCancel>
            <AlertDialogAction onClick={() => props.onSharingChange?.(false)}>
              Stop sharing
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
