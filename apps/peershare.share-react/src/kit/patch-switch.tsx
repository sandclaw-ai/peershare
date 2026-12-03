import { cn, Label } from "@statewalker/ui.view.shadcn";
import { Badge, Switch } from "./primitives.js";

/**
 * "Fix links and live connections", with its full explanation: the one place the words are. The
 * service form shows it, and so does the Sharer's answer to a Guest who asks for another address,
 * where it is the Sharer's own decision, not a side effect.
 */
export function PatchSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Label
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border p-3 font-normal",
        checked && "border-warning/50 bg-warning/5",
      )}
    >
      <span className="grid gap-1.5">
        <Badge className="bg-destructive w-fit text-white">ADVANCED</Badge>
        <span className="text-sm font-medium">Fix links and live connections</span>
        <span className="text-muted-foreground text-xs">
          Adds a small script to the app's pages. It sends the app's requests, WebSockets, links,
          forms and redirects that name this app's addresses to where guests can reach them, and it
          fixes the addresses of the stylesheets, images and fonts it loads. Without it, only the
          server's own redirects are followed. You can switch it while sharing; guests reload to get
          it.
        </span>
        <span className="text-muted-foreground text-xs">
          <span className="text-foreground font-medium">Technical:</span> a{" "}
          <code>&lt;script src="/_shell/url-patch.js"&gt;</code> is put first in each HTML page, and
          the app's HTML and CSS are rewritten where they name its addresses for the page to load,
          both in <strong>your guest's browser</strong>, by the session's own worker: your side
          passes the pages through unread. The script changes <code>fetch</code>,{" "}
          <code>XMLHttpRequest</code>, <code>EventSource</code>, <code>WebSocket</code>,{" "}
          <code>window.open</code>, links, forms and navigations to the app's addresses. It runs
          with the page's own rights, so it is part of the app for your guests.
        </span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </Label>
  );
}
