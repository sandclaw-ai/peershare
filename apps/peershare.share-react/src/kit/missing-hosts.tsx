import { type GuestHostRequest, requestedOrigin } from "@statewalker/peershare.share";
import { Button, Input } from "@statewalker/ui.view.shadcn";
import { CheckCircle2, CircleSlash, Hourglass, PlugZap, X } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription } from "./primitives.js";

export interface MissingHostsProps {
  sharerName: string;
  /** The addresses the page tried to reach and could not, that are not shared. */
  detected: string[];
  /** What the Guest asked the Sharer to also share, and the answers. */
  requests: GuestHostRequest[];
  /** The addresses already shared: they are never suggested. */
  shared?: string[];
  /** `RequestHost`. */
  onAsk?: (target: string) => void;
}

/**
 * An address as the app means it: host and port, the scheme's default port filled in. A page that
 * builds an address from its own (https) session can name `https://shop.x.localhost:80` for the app's
 * `http://shop.x.localhost`: the same host and port, so already shared, not something new to ask for.
 */
export function sameAddressKey(origin: string): string {
  if (!URL.canParse(origin)) return origin;
  const url = new URL(origin);
  const port = url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
  return `${url.hostname}:${port}`;
}

const hostOf = (target: string) => (URL.canParse(target) ? new URL(target).host : target);

/**
 * When a shared page needs something the Sharer does not share (a backend, a login host), the Guest
 * can ask for it: suggested from what the page tried and could not reach, or typed. The Sharer
 * decides; nothing is shared by asking. The Guest is told "waiting", "shared" or "declined",
 * never what the address answers.
 */
export function MissingHosts({
  sharerName,
  detected,
  requests,
  shared = [],
  onAsk,
}: MissingHostsProps) {
  const [manual, setManual] = useState(false);
  const [text, setText] = useState("");
  const [dismissed, setDismissed] = useState<string[]>([]);
  const asked = new Set(requests.map((r) => sameAddressKey(r.target)));
  const known = new Set(shared.map(sameAddressKey));
  const suggestions = detected.filter((d) => {
    const key = sameAddressKey(d);
    return !asked.has(key) && !known.has(key);
  });
  const answers = requests.filter((r) => !dismissed.includes(r.target) || r.status === "pending");
  const typed = requestedOrigin(text);
  if (onAsk == null) return null;
  if (suggestions.length === 0 && answers.length === 0 && !manual)
    return (
      <div className="border-b px-3 py-1">
        <Button
          type="button"
          size="sm"
          variant="link"
          className="h-auto px-0 py-0 text-xs"
          onClick={() => setManual(true)}
        >
          Something missing? Ask {sharerName} to share another address…
        </Button>
      </div>
    );
  return (
    <div className="grid gap-2 border-b px-3 py-2">
      {suggestions.map((target) => (
        <Alert key={target} variant="warning">
          <PlugZap />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>
              This page tried to reach <code className="font-mono">{hostOf(target)}</code>, which{" "}
              {sharerName} doesn't share.
            </span>
            <Button type="button" size="sm" variant="outline" onClick={() => onAsk(target)}>
              Ask {sharerName} to share it
            </Button>
          </AlertDescription>
        </Alert>
      ))}
      {answers.map((r) => (
        <Alert key={`${r.target} ${r.at}`} variant={r.status === "allowed" ? undefined : "warning"}>
          {r.status === "pending" ? (
            <Hourglass />
          ) : r.status === "allowed" ? (
            <CheckCircle2 />
          ) : (
            <CircleSlash />
          )}
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>
              {r.status === "pending" &&
                `Asked ${sharerName} to share ${hostOf(r.target)}. Waiting for their answer…`}
              {r.status === "allowed" &&
                `${sharerName} shared ${hostOf(r.target)}. The page reloads by itself.`}
              {r.status === "denied" && `${sharerName} declined to share ${hostOf(r.target)}.`}
              {r.status === "muted" &&
                `${sharerName} has not answered your requests: more cannot be sent for now.`}
            </span>
            {r.status !== "pending" && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="Dismiss"
                onClick={() => setDismissed([...dismissed, r.target])}
              >
                <X />
              </Button>
            )}
          </AlertDescription>
        </Alert>
      ))}
      {manual ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed == null) return;
            onAsk(typed);
            setText("");
            setManual(false);
          }}
        >
          <Input
            aria-label="Address to ask for"
            value={text}
            placeholder="http://localhost:8080"
            className="h-8 max-w-72 font-mono text-xs"
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={typed == null}>
            Ask {sharerName} to share it
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setManual(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="h-auto justify-self-start px-0 py-0 text-xs"
          onClick={() => setManual(true)}
        >
          Ask {sharerName} to share another address…
        </Button>
      )}
    </div>
  );
}
