import { Button, cn, Label } from "@statewalker/ui.view.shadcn";
import { Lightbulb } from "lucide-react";
import { useId } from "react";
import { Switch } from "./primitives.js";
import { Fact, TechnicalDetails } from "./technical-details.js";

/** The switch's name: the form, the Sharer's answer to a Guest's request, and the tests use it. */
export const PATCH_LABEL = "Fix logins and links";

/**
 * "Fix logins and links", the one place its words are. The service form shows it, and so does the
 * Sharer's answer to a Guest who asks for another address, where it is the Sharer's own decision,
 * not a side effect.
 *
 * It is never turned on for the Sharer. When the app has more than one address, `recommended`
 * says so beside the switch, with a button that does what the switch does: the Sharer decides.
 */
export function PatchSwitch({
  checked,
  onChange,
  recommended = false,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  /** The app lists more than one address, and the switch is off. */
  recommended?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <div
        className={cn(
          "flex items-start justify-between gap-3 rounded-lg border p-3",
          checked && "border-warning/50 bg-warning/5",
          recommended && !checked && "border-warning/50",
        )}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={id} className="grid gap-1.5 font-normal">
            <span className="text-sm font-medium">{PATCH_LABEL}</span>
            <span className="text-muted-foreground text-xs">
              Turn it on if a login, a link or a redirect sends your guests to the wrong page, or a
              page loads without its styles or live updates. It makes the app's own addresses work
              for guests. You can switch it while sharing; guests reload to get it.
            </span>
          </Label>
          <TechnicalDetails>
            <Fact title="Where it runs.">
              In your guest's browser, not yours: the session's own service worker rewrites the
              app's HTML and CSS where they name the app's addresses, so scripts, styles, images and
              fonts load from the guest's own session. Your side passes the pages through unread.
            </Fact>
            <Fact title="What is added.">
              <code>&lt;script src="/_shell/url-patch.js"&gt;</code> goes first in each HTML page.
              It wraps <code>fetch</code>, <code>XMLHttpRequest</code>, <code>EventSource</code>,{" "}
              <code>WebSocket</code>, <code>window.open</code>, links, forms and navigations, and
              sends those that name the app's addresses to where the guest can reach them.
            </Fact>
            <Fact title="Frames and messages.">
              An iframe for another of the app's addresses (a login host's hidden status frame) is
              pointed at that address's own session. Sessions of the same app may frame each other.{" "}
              <code>postMessage</code> target origins that name an app address go to its session,
              and <code>event.origin</code> of a message from another of the app's sessions reads as
              the app's address, which is what the app checks.
            </Fact>
            <Fact title="Risk.">
              The script runs with the page's own rights, so it is part of the app for your guests.
            </Fact>
          </TechnicalDetails>
        </div>
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
      </div>
      {recommended && !checked && (
        <p
          role="note"
          className="border-warning/50 bg-warning/10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-xs"
        >
          <Lightbulb className="text-warning size-4 shrink-0" />
          <span className="flex-1">
            <strong>Recommended for this app.</strong> It has more than one address, and a login or
            a redirect between them usually needs this.
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => onChange(true)}>
            Turn it on
          </Button>
        </p>
      )}
    </div>
  );
}
