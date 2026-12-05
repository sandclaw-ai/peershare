import type { TrafficSnapshot } from "@statewalker/peershare.share";
import { formatBookmarks, parseBookmarks } from "@statewalker/peershare.share";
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
  Card,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@statewalker/ui.view.shadcn";
import {
  AlertTriangle,
  ChevronRight,
  Cookie,
  Globe,
  Laptop,
  Lightbulb,
  ListTree,
  MoreHorizontal,
  Pencil,
  Plus,
  Puzzle,
  RefreshCw,
  ShieldAlert,
  Star,
  Trash2,
  Unplug,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import {
  type DraftCheck,
  parseExtraTargets,
  type Service,
  type ServiceDraft,
  siteSettingsUrl,
  type UpstreamKind,
  validateDraft,
  type Warning,
} from "../views/model.js";
import { HELP_URL, HelpTip } from "./help-tip.js";
import { PATCH_LABEL, PatchSwitch } from "./patch-switch.js";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Switch,
} from "./primitives.js";
import { RequestLogsDialog } from "./request-logs.js";
import { HealthBadge, KindBadge } from "./status.js";
import { Fact, TechnicalDetails } from "./technical-details.js";

/** The page's own origin: what a Direct service must allow (CORS). */
const PAGE_ORIGIN = "https://peershare.sandclaw.ai";

// ——— Advice (scenario S3) ———————————————————————————————————————————

function Advice({ service }: { service: Service }) {
  const notes: ReactNode[] = [];
  // A missing CORS header or a refused local network also reads as "down": its own advice is the useful one.
  const explained = service.warnings.some(
    (w) =>
      w === "cors-missing" ||
      w === "permission-needed" ||
      w === "permission-unanswered" ||
      w === "extension-refused",
  );
  if (service.health === "down" && !explained) {
    notes.push(
      <Alert key="down" variant="destructive">
        <Unplug />
        <AlertTitle>PeerShare can't reach it</AlertTitle>
        <AlertDescription>
          {service.kind === "bridged"
            ? "Check that it is running, and that the local proxy is running and connected, then test again."
            : service.kind === "anywhere"
              ? "Check the address, and that the PeerShare browser extension is installed and on, then test again."
              : "Check the address and that the service is online, then test again."}
        </AlertDescription>
      </Alert>,
    );
  }
  if (service.health === "slow") {
    notes.push(
      <Alert key="slow" variant="warning">
        <AlertTriangle />
        <AlertTitle>It answers slowly</AlertTitle>
        <AlertDescription>Guests will wait for its pages.</AlertDescription>
      </Alert>,
    );
  }
  for (const w of service.warnings)
    notes.push(<WarningNote key={w} warning={w} kind={service.kind} />);
  if (notes.length === 0) return null;
  return <div className="grid gap-2">{notes}</div>;
}

function WarningNote({ warning, kind }: { warning: Warning; kind: Service["kind"] }) {
  if (warning === "cors-missing") {
    return (
      <Alert variant="warning">
        <AlertTriangle />
        <AlertTitle>It doesn't allow calls from PeerShare</AlertTitle>
        <AlertDescription>
          <p>
            Add <span className="text-foreground font-mono">{PAGE_ORIGIN}</span> to its CORS
            settings, or share it through the local proxy.
          </p>
        </AlertDescription>
      </Alert>
    );
  }
  if (warning === "permission-needed") {
    return (
      <Alert variant="warning">
        <ShieldAlert />
        <AlertTitle>Your browser blocked local network access</AlertTitle>
        <AlertDescription>
          <PermissionSteps kind={kind} />
        </AlertDescription>
      </Alert>
    );
  }
  if (warning === "permission-unanswered") {
    return (
      <Alert variant="warning">
        <ShieldAlert />
        <AlertTitle>Your browser hasn't allowed local network access yet</AlertTitle>
        <AlertDescription>
          <ol className="list-decimal space-y-1 pl-4">
            <li>
              {kind === "bridged"
                ? "Check that the local proxy is running (it prints “PeerShare Proxy” and its address)."
                : "Check that the service is running and its address is right."}
            </li>
            <li>Test again. If your browser asks about the local network, choose “Allow”.</li>
            <li>
              No question? It may have been dismissed: allow it in the site settings, as below.
            </li>
          </ol>
          <PermissionSteps kind={kind} />
        </AlertDescription>
      </Alert>
    );
  }
  if (warning === "extension-refused") {
    return (
      <Alert variant="warning">
        <Puzzle />
        <AlertTitle>The browser extension won't reach it</AlertTitle>
        <AlertDescription>
          <p>
            The PeerShare extension reaches only this computer and your local network until you
            allow more. Click its icon in the toolbar, open “Advanced” and turn on “Allow any
            website”, then test again.
          </p>
        </AlertDescription>
      </Alert>
    );
  }
  if (warning === "service-worker") {
    return (
      <Alert variant="warning">
        <AlertTriangle />
        <AlertTitle>It installs a service worker, which won't run for guests</AlertTitle>
        <AlertDescription>
          <p>
            Whatever needs it (offline use, caching) fails for guests; the rest works. If the app
            does not start for guests, edit the service and turn on "Pretend its service worker is
            installed" under More options.
          </p>
        </AlertDescription>
      </Alert>
    );
  }
  if (warning === "framing-refused") {
    return (
      <Alert variant="warning">
        <AlertTriangle />
        <AlertTitle>It refuses to be shown inside another page</AlertTitle>
        <AlertDescription>
          <p>
            It forbids embedding (X-Frame-Options or frame-ancestors), so your guests' browsers show
            an error instead of it. Allow it in this service's settings (Edit), or change the app.{" "}
            <a
              className="underline"
              href={`${HELP_URL}security#framing`}
              target="_blank"
              rel="noreferrer"
            >
              What allowing it risks
            </a>
          </p>
        </AlertDescription>
      </Alert>
    );
  }
  if (warning === "cookies-set") {
    return (
      <Alert>
        <Cookie />
        <AlertTitle>It signs people in with cookies</AlertTitle>
        <AlertDescription>
          The local proxy keeps each guest's cookies apart, so each guest signs in once.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert>
      <AlertTriangle />
      <AlertTitle>It uses live connections</AlertTitle>
      <AlertDescription>Pages load for guests, but live parts may stay still.</AlertDescription>
    </Alert>
  );
}

/**
 * How to allow Local Network Access in Chromium. The setting's name differs
 * between versions, and newer ones have two: this computer, and the network.
 */
function PermissionSteps({ kind }: { kind: Service["kind"] }) {
  const origin = typeof location === "undefined" ? PAGE_ORIGIN : location.origin;
  const reached =
    kind === "bridged"
      ? "this computer (the local proxy runs here)"
      : "devices on your local network";
  return (
    <div className="grid gap-1.5">
      <p>PeerShare needs your browser's permission to reach {reached}.</p>
      <ol className="list-decimal space-y-1 pl-4">
        <li>
          Click the icon left of the address bar, then “Site settings”. Or paste into the address
          bar:{" "}
          <span className="text-foreground font-mono break-all select-all">
            {siteSettingsUrl(origin)}
          </span>
        </li>
        <li>
          Set every local network setting to “Allow”: “Local network access”, or in newer Chrome
          both the one for this device and the one for the local network.
        </li>
        <li>Reload this page, then test again.</li>
      </ol>
    </div>
  );
}

// ——— One service ——————————————————————————————————————————————————————

export interface ServiceCardProps {
  service: Service;
  onToggle?: (enabled: boolean) => void;
  onProbe?: () => void;
  onEdit?: () => void;
  /** Turns "Fix logins and links" on: the Sharer's own click on the recommendation. */
  onEnablePatch?: () => void;
  onMakeDefault?: () => void;
  onRemove?: () => void;
  /** This share's request list (`GetTraffic`); with it the "…" menu offers "Show request logs". */
  traffic?: (open: boolean) => Promise<TrafficSnapshot> | TrafficSnapshot;
  onClearTraffic?: () => void | Promise<void>;
}

export function ServiceCard({
  service,
  onToggle,
  onProbe,
  onEdit,
  onEnablePatch,
  onMakeDefault,
  onRemove,
  traffic,
  onClearTraffic,
}: ServiceCardProps) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const hintKey = `peershare.hint.patch.${service.id}`;
  const [hintDismissed, setHintDismissed] = useState(() => {
    try {
      return localStorage.getItem(hintKey) === "1";
    } catch {
      return false;
    }
  });
  // Another address, and the fix is off: said once, on the card, so that closing the form
  // does not hide it. Only a recommendation: the Sharer decides.
  const recommendPatch =
    (service.extraTargets?.length ?? 0) > 0 &&
    service.patch !== true &&
    service.enabled &&
    !hintDismissed;
  return (
    <Card className={cn("grid gap-3 p-4", !service.enabled && "bg-muted/30")}>
      <div className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="truncate font-semibold">{service.name}</h3>
            {service.isDefault && (
              <Badge variant="secondary" title="Guests see it first">
                <Star /> Default
              </Badge>
            )}
          </div>
          <p className="text-muted-foreground truncate font-mono text-xs">{service.target}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <HealthBadge value={service.health} />
            <KindBadge kind={service.kind} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Label className="text-muted-foreground flex items-center gap-2 text-xs font-normal">
            {service.enabled ? "Shared" : "Paused"}
            <Switch
              checked={service.enabled}
              aria-label={`Share ${service.name}`}
              onCheckedChange={(on) => onToggle?.(on)}
            />
          </Label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" aria-label={`More for ${service.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil /> Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={service.health === "checking" || !service.enabled}
                onSelect={onProbe}
              >
                <RefreshCw /> Test again
              </DropdownMenuItem>
              <DropdownMenuItem disabled={service.isDefault} onSelect={onMakeDefault}>
                <Star /> Make default
              </DropdownMenuItem>
              {traffic != null && (
                <DropdownMenuItem onSelect={() => setLogsOpen(true)}>
                  <ListTree /> Show request logs
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmRemove(true)}>
                <Trash2 /> Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {recommendPatch && (
        <Alert variant="warning">
          <Lightbulb />
          <AlertTitle>Recommended: turn on "{PATCH_LABEL}"</AlertTitle>
          <AlertDescription>
            <p>
              This app has more than one address, and a login or a redirect between them usually
              needs it. Without it, guests may be sent to a page they cannot reach.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={onEnablePatch}>
                Turn it on
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setHintDismissed(true);
                  try {
                    localStorage.setItem(hintKey, "1");
                  } catch {
                    // Not kept in this browser: it shows again next time.
                  }
                }}
              >
                Not now
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      <Advice service={service} />
      {(service.health === "down" || service.health === "slow") && (
        <div>
          <Button size="sm" variant="outline" onClick={onProbe}>
            <RefreshCw /> Test again
          </Button>
        </div>
      )}
      {traffic != null && (
        <RequestLogsDialog
          open={logsOpen}
          onOpenChange={setLogsOpen}
          title={service.name}
          load={traffic}
          onClear={() => onClearTraffic?.()}
        />
      )}
      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {service.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Guests stop seeing it at once. Your guests and their invites stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={onRemove}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

// ——— The add / edit form (scenarios S2, S4) ———————————————————————————

const kindLine: Record<UpstreamKind, { icon: ReactNode; text: string }> = {
  bridged: {
    icon: <Laptop />,
    text: "On this computer or its network: reached through the local proxy.",
  },
  direct: {
    icon: <Globe />,
    text: "A remote service: reached directly, so it must allow calls from PeerShare.",
  },
  anywhere: {
    icon: <Puzzle />,
    text: "Any website: reached through the browser extension, without CORS.",
  },
};

export interface ServiceFormProps {
  initial?: ServiceDraft;
  /** The other services: names must differ. */
  services: Service[];
  /** The service being edited. */
  self?: Service;
  submitText?: string;
  onSubmit: (draft: ServiceDraft, kind: UpstreamKind) => void;
  onCancel?: () => void;
}

const emptyDraft: ServiceDraft = { name: "", target: "", isDefault: false };

export function ServiceForm({
  initial = emptyDraft,
  services,
  self,
  submitText = "Share service",
  onSubmit,
  onCancel,
}: ServiceFormProps) {
  const [draft, setDraft] = useState(initial);
  // Kept as typed; read into the draft on Save.
  const [bookmarkText, setBookmarkText] = useState(() => formatBookmarks(initial.bookmarks));
  const [extraText, setExtraText] = useState(() => (initial.extraTargets ?? []).join("\n"));
  // Exactly one service is the Default: with no other service, this one has to be it.
  const onlyOne = !services.some((s) => s.id !== self?.id);
  // Turning the Default off hands it on: to the first other service, as the logic does.
  const handedTo =
    self?.isDefault === true && !draft.isDefault
      ? services.find((s) => s.id !== self.id)?.name
      : undefined;
  // "More options" starts open when the service already uses any of it (editing).
  const [moreOpen, setMoreOpen] = useState(
    () =>
      (initial.extraTargets?.length ?? 0) > 0 ||
      (initial.bookmarks?.length ?? 0) > 0 ||
      initial.patch === true ||
      initial.stubServiceWorker === true ||
      initial.allowFraming === true ||
      initial.anyUrl === true ||
      (initial.launch ?? "") !== "",
  );
  const [submitted, setSubmitted] = useState<DraftCheck>();
  // What the address alone says, while typing: the kind, or nothing yet.
  const live = draft.target.trim() === "" ? undefined : validateDraft({ ...draft, name: "x" }, []);
  // Shown once Save was tried, then kept current: fixing the draft clears them.
  const current = submitted == null ? undefined : validateDraft(draft, services, self?.id);
  const errors = current != null && !current.ok ? current.errors : {};
  const pages = parseBookmarks(bookmarkText, draft.target.trim());
  const others = parseExtraTargets(extraText, draft);
  // The launch page is one of the pages listed, or the service's start page (none).
  const launchStillListed =
    draft.launch == null ||
    draft.launch === "" ||
    pages.bookmarks.some((b) => b.path === draft.launch);
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const check = validateDraft(draft, services, self?.id);
        setSubmitted(check);
        if (check.ok && pages.invalid.length === 0 && others.invalid.length === 0)
          onSubmit(
            {
              ...draft,
              name: draft.name.trim(),
              isDefault: onlyOne || draft.isDefault,
              // Left out when there never were any; an empty list clears them.
              ...(pages.bookmarks.length > 0 || initial.bookmarks != null
                ? { bookmarks: pages.bookmarks }
                : {}),
              // Empty clears it; one that is no longer a page of the list is dropped with it.
              ...(draft.launch != null || initial.launch != null
                ? { launch: launchStillListed ? (draft.launch ?? "") : "" }
                : {}),
              ...(others.targets.length > 0 || initial.extraTargets != null
                ? { extraTargets: others.targets }
                : {}),
            },
            check.kind,
          );
      }}
    >
      <div className="grid gap-0.5">
        <h3 className="text-sm font-semibold">What you share</h3>
        <p className="text-muted-foreground text-xs">
          Your guests can reach only what is listed here, whatever their browser does.
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="service-name">Name</Label>
        <Input
          id="service-name"
          value={draft.name}
          placeholder="Design review"
          aria-invalid={errors.name != null}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        <p className={cn("text-xs", errors.name ? "text-destructive" : "text-muted-foreground")}>
          {errors.name ?? "What your guests see."}
        </p>
      </div>
      <div className="grid gap-1.5">
        <span className="flex items-center gap-2">
          <Label htmlFor="service-target">Address</Label>
          <HelpTip title="Local or remote" help="getting-started#share">
            <p>
              An address on this computer or your network is reached through the local proxy, which
              only listens on this computer.
            </p>
            <p>
              A remote https site is read directly, so it must allow PeerShare (CORS); it sees an
              anonymous ID for each guest.
            </p>
          </HelpTip>
        </span>
        <Input
          id="service-target"
          value={draft.target}
          placeholder="http://localhost:5173"
          className="font-mono"
          aria-invalid={errors.target != null}
          onChange={(e) => setDraft({ ...draft, target: e.target.value })}
        />
        {errors.target != null ? (
          <p className="text-destructive text-xs">{errors.target}</p>
        ) : live?.ok ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs [&>svg]:size-3.5">
            {kindLine[live.kind].icon}
            {kindLine[live.kind].text}
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">
            A local address like http://localhost:3000, or a remote https:// address.
          </p>
        )}
      </div>
      <MoreOptions
        open={moreOpen || others.invalid.length > 0 || pages.invalid.length > 0}
        onOpenChange={setMoreOpen}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="service-others">Other addresses of this app (optional)</Label>
          <textarea
            id="service-others"
            rows={2}
            value={extraText}
            placeholder="http://auth.shop.localhost"
            className="border-input focus-visible:border-ring focus-visible:ring-ring/50 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-sm outline-none focus-visible:ring-[3px]"
            aria-invalid={others.invalid.length > 0}
            onChange={(e) => setExtraText(e.target.value)}
          />
          <p
            className={cn(
              "text-xs",
              others.invalid.length > 0 ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {others.invalid.length > 0
              ? `Not an address reached the same way as the first: ${others.invalid.join(", ")}`
              : "Where the app sends its pages, e.g. a login host. One per line. Guests open each in its own page, and the app's redirects between them work."}
          </p>
        </div>
        <PatchSwitch
          checked={draft.patch === true}
          onChange={(on) => setDraft({ ...draft, patch: on })}
          recommended={others.targets.length > 0}
        />
        <div className="grid gap-1.5">
          <Label htmlFor="service-bookmarks">Bookmarks (optional)</Label>
          <textarea
            id="service-bookmarks"
            rows={3}
            value={bookmarkText}
            placeholder="Orders | /account/orders"
            className="border-input focus-visible:border-ring focus-visible:ring-ring/50 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-sm outline-none focus-visible:ring-[3px]"
            aria-invalid={pages.invalid.length > 0}
            onChange={(e) => setBookmarkText(e.target.value)}
          />
          <p
            className={cn(
              "text-xs",
              pages.invalid.length > 0 ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {pages.invalid.length > 0
              ? `Not an address of this service: ${pages.invalid.join(", ")}`
              : "Pages your guests can open with one click. One per line: Label | path or full URL."}
          </p>
        </div>
        {pages.bookmarks.length > 0 && (
          <div className="grid gap-1.5">
            <Label htmlFor="service-launch">Guests land on</Label>
            <select
              id="service-launch"
              className="border-input h-9 w-full rounded-md border bg-transparent px-3 text-sm"
              value={launchStillListed ? (draft.launch ?? "") : ""}
              onChange={(e) => setDraft({ ...draft, launch: e.target.value })}
            >
              <option value="">The start page</option>
              {pages.bookmarks.map((b) => (
                <option key={`${b.label} ${b.path}`} value={b.path}>
                  {b.label} ({b.path})
                </option>
              ))}
            </select>
            <p className="text-muted-foreground text-xs">
              The page a guest sees first when they open this service. They can go anywhere from
              there.
            </p>
          </div>
        )}
        <Label className="flex items-center justify-between gap-3 rounded-lg border p-3 font-normal">
          <span className="grid gap-0.5">
            <span className="text-sm font-medium">Default service</span>
            <span className="text-muted-foreground text-xs">
              {onlyOne
                ? "Guests see it first. Your only service is always the default."
                : handedTo != null
                  ? `Turned off, ${handedTo} becomes the default.`
                  : "Guests see it first. Only one service is the default."}
            </span>
          </span>
          <Switch
            checked={onlyOne || draft.isDefault}
            disabled={onlyOne}
            onCheckedChange={(on) => setDraft({ ...draft, isDefault: on })}
          />
        </Label>
        <OptionSwitch
          label="Any URL, through the browser extension"
          checked={draft.anyUrl === true}
          onChange={(on) => setDraft({ ...draft, anyUrl: on })}
          technical={
            <>
              <Fact title="What happens.">
                The PeerShare browser extension fetches the address for your guests, from your
                computer and your internet connection, without your cookies or logins.
              </Fact>
              <Fact title="Needs.">
                The extension, with "Allow any website" turned on in its popup. No live connections
                (WebSockets).
              </Fact>
            </>
          }
        >
          Shares any web address, also a public website that doesn't allow calls from PeerShare.
          Your browser extension fetches it for your guests.
        </OptionSwitch>
        <OptionSwitch
          label="Pretend its service worker is installed"
          checked={draft.stubServiceWorker === true}
          onChange={(on) => setDraft({ ...draft, stubServiceWorker: on })}
          technical={
            <>
              <Fact title="What happens.">
                A page cannot register a service worker of its own for guests. With this on, the
                page's <code>navigator.serviceWorker.register</code> is answered as if it worked (a
                script, <code>/_shell/sw-stub.js</code>, in your guest's browser), and the app runs
                without it.
              </Fact>
              <Fact title="Cost.">
                The app caches nothing and works offline for no one. It does not change what the app
                sends or receives.
              </Fact>
            </>
          }
        >
          Turn it on only if the app does not start for guests because it needs its service worker.
          Most apps carry on without one.
        </OptionSwitch>
        <OptionSwitch
          label="Show it even if it forbids embedding"
          badge="RISKY"
          checked={draft.allowFraming === true}
          onChange={(on) => setDraft({ ...draft, allowFraming: on })}
          technical={
            <>
              <Fact title="What happens.">
                Your guest's browser removes the <code>X-Frame-Options</code> header and the CSP{" "}
                <code>frame-ancestors</code> directive from the app's answers (the session's worker
                does it; the rest of the CSP stays). The guest's copy is then framable only by pages
                on sandclaw.ai, the session shell's own <code>frame-ancestors</code>.
              </Fact>
              <Fact title="Risk.">
                A compromised sandclaw.ai page could frame a guest's copy and clickjack that guest,
                acting with the guest's own session. Your cookies are never involved.{" "}
                <a
                  className="underline"
                  href={`${HELP_URL}security#framing`}
                  target="_blank"
                  rel="noreferrer"
                >
                  What this risks
                </a>
              </Fact>
            </>
          }
        >
          Some apps forbid being shown inside another page, to protect their users from
          clickjacking, so guests see an error. On, PeerShare lifts that rule for your guests. Turn
          it on only for apps where an unintended click by a guest can't do real harm, or for guests
          you trust.
        </OptionSwitch>
      </MoreOptions>
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel != null && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={draft.target.trim() === "" || draft.name.trim() === ""}>
          {submitText}
        </Button>
      </div>
    </form>
  );
}

/** The form's rarely needed part, closed until asked for. */
function MoreOptions({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-4 border-t pt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="hover:bg-muted/50 focus-visible:ring-ring/50 -mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-left focus-visible:ring-[3px] focus-visible:outline-none"
      >
        <ChevronRight className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="grid">
          <span className="text-sm font-semibold">More options</span>
          <span className="text-muted-foreground text-xs">
            Other addresses, bookmarks, and fixes for logins and embedding
          </span>
        </span>
      </button>
      {open && <div className="grid gap-4">{children}</div>}
    </div>
  );
}

/** A switch with a plain explanation and, under "Technical details", what it does exactly. */
function OptionSwitch({
  label,
  badge,
  checked,
  onChange,
  technical,
  children,
}: {
  label: string;
  badge?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  technical: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-3 rounded-lg border p-3",
        checked && "border-warning/50 bg-warning/5",
      )}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={id} className="grid gap-1.5 font-normal">
          {badge != null && <Badge variant="warning">{badge}</Badge>}
          <span className="text-sm font-medium">{label}</span>
          <span className="text-muted-foreground text-xs">{children}</span>
        </Label>
        <TechnicalDetails>{technical}</TechnicalDetails>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export function ServiceDialog({
  open,
  onOpenChange,
  editing,
  ...form
}: ServiceFormProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Taller than a short window once both advanced switches show: scroll inside it. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {editing ? `Edit ${form.self?.name ?? "service"}` : "Share a service"}
          </DialogTitle>
          <DialogDescription>
            A web app on this computer, on your network, or a remote https site.
          </DialogDescription>
        </DialogHeader>
        <ServiceForm {...form} onCancel={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

// ——— The list, and the first run ——————————————————————————————————————

export function ServicesEmpty({ children }: { children: ReactNode }) {
  return (
    <Card className="grid gap-5 p-6">
      <div className="grid gap-1">
        <h2 className="text-lg font-semibold">Share your first service</h2>
        <p className="text-muted-foreground text-sm">
          Anything with a web page: a dev server, a dashboard, a notebook. It stays where it runs;
          guests see it through your browser.
        </p>
      </div>
      {children}
    </Card>
  );
}

export function ServicesHeader({ count, onAdd }: { count: number; onAdd?: () => void }) {
  return (
    <div className="flex items-end justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold">Services</h2>
          <HelpTip title="Where your pages go" help="how-it-works#one-request">
            <p>
              A guest's request reaches this tab over the encrypted connection. The tab fetches the
              page from your service and sends it back the same way.
            </p>
            <p>The relay that helps browsers connect only forwards bytes it cannot read.</p>
          </HelpTip>
        </div>
        <p className="text-muted-foreground text-sm">
          {count === 1 ? "1 service" : `${count} services`} open to your guests.
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onAdd}>
        <Plus /> Add service
      </Button>
    </div>
  );
}
