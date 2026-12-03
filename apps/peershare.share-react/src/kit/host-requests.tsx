import { Button, Card } from "@statewalker/ui.view.shadcn";
import { Check, Loader2, Search, ShieldQuestion, X } from "lucide-react";
import { useState } from "react";
import { PatchSwitch } from "./patch-switch.js";

/** What the Sharer's own look at the address found. */
export type HostCheckView =
  | { state: "checking" }
  | { state: "done"; answers: boolean; status?: number; title?: string; ms: number };

/** A Guest's request that one more address of a service be shared. */
export interface HostRequestView {
  id: string;
  /** Who asks: "Guest r1vk1A", or several. */
  guestName: string;
  serviceName: string;
  /** The address asked for, an origin. */
  target: string;
  check?: HostCheckView;
  /** "Fix links and live connections" is on for the service now. */
  patchOn: boolean;
}

export interface HostRequestsCardProps {
  requests: HostRequestView[];
  /** `AllowHostRequest`: with whether the URL patch is to be on. */
  onAllow?: (id: string, patch: boolean) => void;
  /** `DenyHostRequest`. */
  onDeny?: (id: string) => void;
  /** `CheckHostRequest`: the only time the address is contacted. */
  onCheck?: (id: string) => void;
}

function CheckResult({ check }: { check: HostCheckView }) {
  if (check.state === "checking")
    return (
      <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
        <Loader2 className="size-3.5 animate-spin" /> Looking…
      </p>
    );
  return check.answers ? (
    <p className="flex items-center gap-1.5 text-xs">
      <Check className="size-3.5" />
      Answers with HTTP {check.status}
      {check.title != null && <> : “{check.title}”</>} ({check.ms} ms)
    </p>
  ) : (
    <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
      <X className="size-3.5" /> Does not answer HTTP.
    </p>
  );
}

function Request({
  request,
  onAllow,
  onDeny,
  onCheck,
}: { request: HostRequestView } & Omit<HostRequestsCardProps, "requests">) {
  // The Sharer's own decision, started from where it is: on if the service has it on.
  const [patch, setPatch] = useState(request.patchOn);
  return (
    <Card className="border-warning/50 bg-warning/5 grid gap-3 p-4">
      <div className="flex items-start gap-3">
        <ShieldQuestion className="mt-0.5 size-5 shrink-0" />
        <div className="grid min-w-0 flex-1 gap-1 text-sm">
          <p className="font-medium">
            {request.guestName} asks you to also share an address of {request.serviceName}
          </p>
          <p className="font-mono text-xs break-all">{request.target}</p>
          <p className="text-muted-foreground text-xs">
            If you allow it, <strong>everyone you invited to {request.serviceName}</strong> can
            reach it through your computer, as if you had listed it under “Other addresses of this
            app”. It stays until you remove it from the service. Nothing is contacted unless you
            choose to look.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 pl-8">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={request.check?.state === "checking"}
          onClick={() => onCheck?.(request.id)}
        >
          <Search /> Check what's there
        </Button>
        {request.check != null && <CheckResult check={request.check} />}
      </div>
      <div className="pl-8">
        <PatchSwitch checked={patch} onChange={setPatch} />
        {!patch && (
          <p className="text-muted-foreground mt-1.5 text-xs">
            Without it the page's calls, WebSockets, stylesheets and images to this address are not
            sent on: only its redirects are followed.
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDeny?.(request.id)}>
          Deny
        </Button>
        <Button type="button" onClick={() => onAllow?.(request.id, patch)}>
          Allow
        </Button>
      </div>
    </Card>
  );
}

/**
 * Guests asking the Sharer to also share another address of a service: a backend the page calls,
 * a login host. Nothing is shared until the Sharer allows it, and what the Sharer allows is for
 * every guest of the service.
 */
export function HostRequestsCard({ requests, onAllow, onDeny, onCheck }: HostRequestsCardProps) {
  if (requests.length === 0) return null;
  return (
    <section className="grid gap-3" aria-label="Requests for more addresses">
      {requests.map((r) => (
        <Request key={r.id} request={r} onAllow={onAllow} onDeny={onDeny} onCheck={onCheck} />
      ))}
    </section>
  );
}
