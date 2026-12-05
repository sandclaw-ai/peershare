import type { TrafficSnapshot } from "@statewalker/peershare.share";
import {
  addressOf,
  type Bookmark,
  type GuestHostRequest,
  type HouseRules,
  resolveAddress,
} from "@statewalker/peershare.share";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Card,
  cn,
  Input,
} from "@statewalker/ui.view.shadcn";
import {
  Ban,
  Clock,
  Globe,
  Link2Off,
  ListTree,
  Loader2,
  Lock,
  LogOut,
  MonitorX,
  MoreHorizontal,
  PauseCircle,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Star,
  WifiOff,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { DiagnosticsButton } from "./diagnostics.js";
import { HelpTip } from "./help-tip.js";
import { MissingHosts } from "./missing-hosts.js";
import {
  Alert,
  AlertDescription,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./primitives.js";
import { RequestLogsDialog } from "./request-logs.js";
import {
  BrandMark,
  HelpLink,
  NameAvatar,
  type Presence,
  PresenceDot,
  ShareYourOwnLink,
} from "./status.js";

// ——— Before joining (scenarios G1, G2) ———————————————————————————————————

/** Where the Guest is before the Viewer: the invite, waiting, or the Sharer's answer. */
export type GuestStage =
  | "invite"
  | "joining"
  | "invite-used"
  | "invite-expired"
  | "machine-offline"
  | "invite-unknown"
  /** The link has an invite in it that cannot be read: cut off or damaged. */
  | "invite-broken"
  | "join-failed"
  | "declined"
  | "closed";

export interface GuestLandingProps {
  sharerName: string;
  stage: GuestStage;
  /** `Join`. */
  onJoin?: () => void;
  onDecline?: () => void;
  /** PeerShare's sharing page, for a Guest to share their own services (`/` by default). */
  shareHref?: string;
  /** While `joining`: what the join is doing now (`GuestState.connecting`). */
  connecting?: "relay" | "direct" | "joining";
  /** Why the last join did not get in, in the words of whoever refused (`GuestState.problem`). */
  problem?: string;
  /** `GetDiagnostics`: shown as "Copy diagnostics" wherever a join did not get in. */
  diagnostics?: () => Promise<string>;
}

/** What went wrong, in the refuser's own words, and the page's log to send to whoever helps. */
function Details({
  problem,
  diagnostics,
}: {
  problem?: string;
  diagnostics?: () => Promise<string>;
}) {
  if (problem == null && diagnostics == null) return null;
  return (
    <div className="grid justify-items-center gap-1">
      {problem != null && (
        <details className="w-full text-left">
          <summary className="text-muted-foreground cursor-pointer text-xs">What happened</summary>
          <p className="bg-muted mt-1 rounded-md p-2 font-mono text-[11px] break-words">
            {problem}
          </p>
        </details>
      )}
      {diagnostics != null && <DiagnosticsButton load={diagnostics} />}
    </div>
  );
}

/** What a join is doing, in words: a direct connection can take seconds before the relay steps in. */
const connectingText = {
  relay: "Reaching the relay…",
  direct: "Trying a direct connection… This can take a few seconds on some networks.",
  joining: "Connected. Joining…",
} as const;

function Centered({ children, shareHref }: { children: ReactNode; shareHref?: string }) {
  return (
    <div className="bg-muted/30 flex min-h-full flex-col">
      <header className="flex items-center justify-between gap-2 px-6 py-4">
        <BrandMark />
        <span className="flex items-center gap-1">
          <ShareYourOwnLink href={shareHref} />
          <HelpLink />
        </span>
      </header>
      <main className="grid flex-1 place-items-center px-4 pb-16">{children}</main>
    </div>
  );
}

function Outcome({
  icon,
  tone = "muted",
  title,
  children,
}: {
  icon: ReactNode;
  tone?: "muted" | "warn" | "error";
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className="grid w-full max-w-sm justify-items-center gap-3 p-8 text-center">
      <span
        className={cn(
          "inline-flex size-12 items-center justify-center rounded-full [&>svg]:size-5",
          tone === "muted" && "bg-muted text-muted-foreground",
          tone === "warn" && "bg-warning/15",
          tone === "error" && "bg-destructive/10 text-destructive",
        )}
      >
        {icon}
      </span>
      <h1 className="text-lg font-semibold">{title}</h1>
      <div className="text-muted-foreground grid gap-3 text-sm">{children}</div>
    </Card>
  );
}

export function GuestLanding({
  sharerName,
  stage,
  onJoin,
  onDecline,
  shareHref,
  connecting,
  problem,
  diagnostics,
}: GuestLandingProps) {
  const name = sharerName || "Someone";
  const details = <Details problem={problem} diagnostics={diagnostics} />;
  if (stage === "invite-used")
    return (
      <Centered shareHref={shareHref}>
        <Outcome icon={<Link2Off />} tone="warn" title="This invite was already used">
          <p>Each invite admits one person. Ask {name} for a new link.</p>
          {details}
        </Outcome>
      </Centered>
    );
  if (stage === "invite-expired")
    return (
      <Centered shareHref={shareHref}>
        <Outcome icon={<Clock />} tone="warn" title="This invite has expired">
          <p>Invites work for 24 hours. Ask {name} for a new link.</p>
          {details}
        </Outcome>
      </Centered>
    );
  if (stage === "invite-broken")
    return (
      <Centered shareHref={shareHref}>
        <Outcome icon={<Link2Off />} tone="warn" title="This invite link is damaged">
          <p>
            Part of it is missing, which happens when a link is cut off as it is copied or sent. Ask
            whoever sent it for a new link, and paste it whole.
          </p>
          {details}
        </Outcome>
      </Centered>
    );
  if (stage === "invite-unknown")
    return (
      <Centered shareHref={shareHref}>
        <Outcome
          icon={<Link2Off />}
          tone="warn"
          title={`${name}'s PeerShare doesn't know this invite`}
        >
          <p>
            {name}'s computer answered, but not with this invite: it was made before PeerShare was
            reset there, or in a PeerShare that has since been closed. Ask {name} for a new link.
          </p>
          {details}
        </Outcome>
      </Centered>
    );
  if (stage === "declined")
    return (
      <Centered shareHref={shareHref}>
        <Outcome icon={<Ban />} title={`You declined ${name}'s invite`}>
          <p>Nothing was stored in this browser. You can close this tab.</p>
        </Outcome>
      </Centered>
    );
  if (stage === "closed")
    return (
      <Centered shareHref={shareHref}>
        <Outcome icon={<LogOut />} title="Session closed">
          <p>
            This browser no longer has access to {name}'s services. To come back, ask {name} for a
            new invite.
          </p>
        </Outcome>
      </Centered>
    );

  const joining = stage === "joining";
  const offline = stage === "machine-offline";
  const failed = stage === "join-failed";
  return (
    <Centered shareHref={shareHref}>
      <Card className="grid w-full max-w-sm gap-5 p-6">
        <div className="grid justify-items-center gap-3 text-center">
          <NameAvatar name={name} className="size-14 text-base" />
          <div className="grid gap-1">
            <h1 className="text-xl font-semibold tracking-tight">{name} invited you</h1>
            <p className="text-muted-foreground text-sm">
              to see the services they share from their computer.
            </p>
          </div>
        </div>
        {offline && (
          <Alert variant="warning">
            <WifiOff />
            <AlertDescription>
              {name}'s computer isn't answering. Ask {name} to keep PeerShare open, then try again.
            </AlertDescription>
          </Alert>
        )}
        {failed && (
          <Alert variant="warning">
            <ShieldAlert />
            <AlertDescription>
              {name}'s computer answered, but did not let you in. Try again, or ask {name} for a new
              link.
            </AlertDescription>
          </Alert>
        )}
        {(offline || failed) && details}
        <ul className="text-muted-foreground grid gap-2 text-sm">
          <li className="flex items-center gap-2.5">
            <Sparkles className="size-4 shrink-0" /> Nothing to install: it opens in this browser.
          </li>
          <li className="flex items-center gap-2.5">
            <Lock className="size-4 shrink-0" /> End-to-end encrypted, even on public Wi-Fi.
            <HelpTip title="Encrypted end to end" help="security#encryption">
              <p>
                The link carries the key of the browser that created it, and the connection proves
                it reached that browser.
              </p>
              <p>The relay that helps you connect only forwards bytes it cannot read.</p>
            </HelpTip>
          </li>
          <li className="flex items-center gap-2.5">
            <Globe className="size-4 shrink-0" /> Each service opens in its own isolated page.
          </li>
        </ul>
        <div className="grid gap-2">
          <Button size="lg" disabled={joining} onClick={onJoin}>
            {joining ? (
              <>
                <Loader2 className="animate-spin" /> Waiting for {name}…
              </>
            ) : offline || failed ? (
              <>
                <RefreshCw /> Try again
              </>
            ) : (
              `Join ${name}`
            )}
          </Button>
          {!(joining && connecting != null) && (
            <Button variant="ghost" disabled={joining} onClick={onDecline}>
              Decline
            </Button>
          )}
          {/* Mounted empty, so screen readers announce each step as it appears. */}
          <p
            className={cn(
              "text-muted-foreground text-center text-xs leading-relaxed",
              joining && connecting != null ? "min-h-9" : "sr-only",
            )}
            role="status"
          >
            {joining && connecting != null ? connectingText[connecting] : ""}
          </p>
        </div>
      </Card>
    </Centered>
  );
}

// ——— The Viewer (scenarios G3, G4) ————————————————————————————————————————

export interface ViewerTab {
  id: string;
  name: string;
  paused: boolean;
  /** Pages the Sharer proposes. */
  bookmarks?: Bookmark[];
  /** The page a guest lands on first. */
  launch?: string;
  /** The origins of the service's hosts, the first its own; only when it has more than one. */
  origins?: string[];
  /** The Sharer's house rules for the service: how they intend it to be used (a courtesy, not a protection). */
  rules?: HouseRules;
}

export interface GuestViewerProps {
  sharerName: string;
  services: ViewerTab[];
  selected: string;
  presence: Presence;
  /** The Sharer revoked this Guest. */
  revoked?: boolean;
  onSelect?: (id: string) => void;
  /** `CloseSession`. */
  onCloseSession?: () => void;
  /** The selected service itself: the isolated session's iframe in the app, a stand-in here. */
  renderService?: (service: ViewerTab) => ReactNode;
  /** Open a page of a service: a pasted address or a Bookmark. Without it, no address bar. */
  onOpenAddress?: (serviceId: string, path: string) => void;
  /** Per service: the addresses its page tried to reach and could not, not shared. */
  detected?: Record<string, string[]>;
  /** What this Guest asked the Sharer to also share, and the answers. */
  hostRequests?: GuestHostRequest[];
  /** `RequestHost`: ask the Sharer to also share an address of a service. */
  onAskHost?: (serviceId: string, target: string) => void;
  /** The browser's Reload for the page shown in a service. */
  onReload?: (serviceId: string) => void;
  /** One share's requests, per host: the list read aloud on a call. `open` while it is shown. */
  traffic?: (serviceId: string, open: boolean) => TrafficSnapshot;
  /** Empties one share's list. */
  onClearTraffic?: (serviceId: string) => void;
  /** PeerShare's sharing page, for a Guest to share their own services (`/` by default). */
  shareHref?: string;
}

function Notice({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="grid flex-1 place-content-center justify-items-center gap-2 p-8 text-center">
      <span className="bg-muted text-muted-foreground mb-1 inline-flex size-12 items-center justify-center rounded-full [&>svg]:size-5">
        {icon}
      </span>
      <p className="font-medium">{title}</p>
      <p className="text-muted-foreground max-w-sm text-sm">{children}</p>
    </div>
  );
}

export function GuestViewer({
  sharerName,
  services,
  selected,
  presence,
  revoked = false,
  onSelect,
  onCloseSession,
  renderService = () => null,
  onOpenAddress,
  detected,
  hostRequests = [],
  onAskHost,
  onReload,
  traffic,
  onClearTraffic,
  shareHref,
}: GuestViewerProps) {
  const [logsFor, setLogsFor] = useState<string>();
  const service = services.find((s) => s.id === selected) ?? services[0];
  // The address bar's text; the last page opened in each share, to show again when it is chosen.
  const [address, setAddress] = useState("");
  const [unknown, setUnknown] = useState(false);
  const [lastOpened, setLastOpened] = useState<Record<string, string>>({});
  const shown = (s: ViewerTab, path?: string) => {
    const at = path ?? lastOpened[s.id] ?? s.launch;
    return at == null ? "" : addressOf(s, at);
  };
  /** A page of a share: opened, and its address written in the bar. */
  const open = (s: ViewerTab, path: string) => {
    if (s.id !== service?.id) onSelect?.(s.id);
    onOpenAddress?.(s.id, path);
    setLastOpened((all) => ({ ...all, [s.id]: path }));
    setAddress(addressOf(s, path));
    setUnknown(false);
  };
  const choose = (s: ViewerTab) => {
    onSelect?.(s.id);
    setAddress(shown(s));
    setUnknown(false);
  };
  // A share just became the open one (first load, or the Sharer's list changed): its page's address.
  const openId = service?.id;
  useEffect(() => {
    const open = services.find((s) => s.id === openId);
    if (open != null) setAddress(addressOf(open, lastOpened[open.id] ?? open.launch ?? "/"));
  }, [openId]);
  const goTo = () => {
    const target = resolveAddress(
      address,
      services.filter((s) => !s.paused),
      service?.id,
    );
    const share = services.find((s) => s.id === target?.serviceId);
    if (target == null || share == null) setUnknown(true);
    else open(share, target.path);
  };
  let body: ReactNode;
  if (revoked) {
    body = (
      <Notice icon={<Ban />} title={`${sharerName} removed your access`}>
        Their services are no longer open to this browser. Ask {sharerName} for a new invite if you
        need them again.
      </Notice>
    );
  } else if (service == null && presence !== "online") {
    // Offline is not "sharing nothing": the computer is not answering, and the page says so above.
    body = (
      <Notice icon={<WifiOff />} title={`Waiting for ${sharerName}'s computer`}>
        This page reconnects by itself. Their services appear here as soon as it does.
      </Notice>
    );
  } else if (service == null) {
    body = (
      <Notice icon={<MonitorX />} title={`${sharerName} isn't sharing anything right now`}>
        Their services appear here as soon as they share one.
      </Notice>
    );
  } else if (service.paused) {
    body = (
      <Notice icon={<PauseCircle />} title={`${sharerName} paused ${service.name}`}>
        It comes back here by itself when {sharerName} turns it on again.
      </Notice>
    );
  } else {
    body = (
      <div className={cn("flex flex-1 flex-col", presence === "offline" && "opacity-50")}>
        {onAskHost != null && (
          <MissingHosts
            key={`missing ${service.id}`}
            sharerName={sharerName}
            detected={detected?.[service.id] ?? []}
            requests={hostRequests.filter((r) => r.serviceId === service.id)}
            shared={service.origins ?? []}
            onAsk={(target) => onAskHost(service.id, target)}
          />
        )}
        {traffic != null && (
          <RequestLogsDialog
            key={`logs ${service.id}`}
            open={logsFor === service.id}
            onOpenChange={(on) => setLogsFor(on ? service.id : undefined)}
            title={service.name}
            load={(open) => traffic(service.id, open)}
            onClear={() => onClearTraffic?.(service.id)}
          />
        )}
        {renderService(service)}
      </div>
    );
  }

  const live = !revoked && service != null && !service.paused;
  return (
    <div className="bg-background flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2">
        <BrandMark compact className="text-sm [&>span:first-child]:size-6" />
        <span className="bg-border h-5 w-px max-sm:hidden" />
        <span className="flex shrink-0 items-center gap-2 text-sm">
          <PresenceDot value={revoked ? "offline" : presence} />
          <span className="max-w-32 truncate font-medium sm:max-w-48">{sharerName}</span>
          {!revoked && (
            <HelpTip title="A private, isolated page" help="security#isolation">
              <p>
                {service?.name ?? "This service"} comes from {sharerName}'s computer, encrypted end
                to end, to people {sharerName} invited.
              </p>
              <p>
                It runs in its own isolated page, so it cannot read your PeerShare key, token or
                other services.
              </p>
            </HelpTip>
          )}
        </span>
        {live && onOpenAddress != null && (
          <AddressBar
            address={address}
            onAddress={(text) => {
              setAddress(text);
              setUnknown(false);
            }}
            unknown={unknown}
            onGo={goTo}
            onReload={onReload == null ? undefined : () => onReload(service.id)}
          />
        )}
        {/* On a phone the address bar has a row of its own, below: the buttons stay on the first. */}
        <span className={cn("flex-1", live && onOpenAddress != null && "sm:hidden")} />
        <ShareYourOwnLink href={shareHref} />
        {!revoked && <CloseSessionButton sharerName={sharerName} onClose={onCloseSession} />}
        {live && traffic != null && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8"
                aria-label="More for this share"
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setLogsFor(service.id)}>
                <ListTree /> Show request logs
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      {services.length > 0 && !revoked && (
        <div
          role="tablist"
          aria-label="Shares"
          className="flex items-center gap-2 overflow-x-auto border-b px-3 py-1.5"
        >
          {services.map((s) => {
            const active = s.id === service?.id;
            return (
              // A share and, inside it, its bookmarks: they belong to it and show while it is open.
              <div
                key={s.id}
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-lg border py-0.5 pr-1 pl-0.5",
                  active ? "bg-muted border-foreground/20" : "border-transparent",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={cn(
                    "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs",
                    active ? "font-semibold" : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => choose(s)}
                >
                  {s.paused && <PauseCircle className="size-3" />}
                  {s.name}
                </button>
                {active &&
                  (s.bookmarks ?? []).map((b) => (
                    <Button
                      key={`${b.label} ${b.path}`}
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-6 px-2 text-xs"
                      title={addressOf(s, b.path)}
                      onClick={() => open(s, b.path)}
                    >
                      {s.launch === b.path && <Star className="size-3" aria-label="Opens first" />}
                      {b.label}
                    </Button>
                  ))}
              </div>
            );
          })}
        </div>
      )}
      {presence === "offline" && !revoked && (
        <div className="border-warning/50 bg-warning/10 flex items-center gap-2 border-b px-4 py-2 text-sm">
          <WifiOff className="size-4 shrink-0" />
          {sharerName}'s computer isn't answering. This page reconnects by itself.
        </div>
      )}
      {presence === "connecting" && !revoked && (
        <div className="text-muted-foreground flex items-center gap-2 border-b px-4 py-2 text-sm">
          <Loader2 className="size-4 animate-spin" /> Reconnecting to {sharerName}…
        </div>
      )}
      {body}
    </div>
  );
}

/**
 * The address bar: one for the whole page. Type or paste a full address and the share that has its
 * host answers it, whichever is open; a path goes to the open share. A bookmark puts its address
 * here when pressed. Reload is the browser's.
 */
function AddressBar({
  address,
  onAddress,
  unknown,
  onGo,
  onReload,
}: {
  address: string;
  onAddress: (text: string) => void;
  /** No share has the host that was typed. */
  unknown: boolean;
  onGo: () => void;
  onReload?: (() => void) | undefined;
}) {
  return (
    <form
      className="flex min-w-72 flex-[4] items-center gap-1.5 max-sm:order-last max-sm:basis-full max-sm:min-w-0"
      onSubmit={(e) => {
        e.preventDefault();
        onGo();
      }}
    >
      {onReload != null && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 shrink-0"
          aria-label="Reload this page"
          title="Reload this page"
          onClick={onReload}
        >
          <RotateCw />
        </Button>
      )}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <Input
          aria-label="Address"
          aria-invalid={unknown}
          value={address}
          placeholder="Paste an address or a path"
          className="h-8 font-mono text-xs"
          onChange={(e) => onAddress(e.target.value)}
        />
        {unknown && (
          <span className="text-destructive text-[11px]">
            None of the shared services has that address.
          </span>
        )}
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={address.trim() === ""}>
        Open
      </Button>
    </form>
  );
}

function CloseSessionButton({ sharerName, onClose }: { sharerName: string; onClose?: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <LogOut />
          <span className="max-sm:sr-only">Close session</span>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Close the session?</AlertDialogTitle>
          <AlertDialogDescription>
            You leave {sharerName}'s services and this browser forgets the invite: coming back needs
            a new one. Just closing the tab keeps you in.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Stay</AlertDialogCancel>
          <AlertDialogAction onClick={onClose}>Close and forget</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
