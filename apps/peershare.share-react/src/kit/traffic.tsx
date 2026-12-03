import type { HostTraffic, TrafficSnapshot } from "@statewalker/peershare.share";
import { Button, cn } from "@statewalker/ui.view.shadcn";
import { Check, ChevronDown, ChevronRight, ClipboardCopy, ListTree } from "lucide-react";
import { useEffect, useState } from "react";

export interface TrafficPanelProps {
  /** What this side handled, per host (`GetTraffic`, or the Guest's own log). */
  load: () => Promise<TrafficSnapshot> | TrafficSnapshot;
  /** Whose list this is: "your side", "the receiver's side"… */
  label?: string;
  className?: string;
  /** How often the open list refreshes. */
  everyMs?: number;
}

const failed = (status: number) => status === 0 || status >= 400;
const word = (status: number) => (status === 0 ? "no answer" : String(status));

/**
 * "Requests per host": for each host the page talked to, how many requests, how many failed and
 * with what, and the latest ones. Both people on a call open it and read the same facts from their
 * own end; "Copy" puts it into a message. No paths' queries, headers or bodies are ever in it.
 */
export function TrafficPanel({ load, label, className, everyMs = 1500 }: TrafficPanelProps) {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<TrafficSnapshot>();
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let live = true;
    const read = () => {
      void Promise.resolve(load())
        .then((s) => live && setSnapshot(s))
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, everyMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [open, load, everyMs]);

  return (
    <div className={cn("grid gap-2 text-xs", className)}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-muted-foreground w-fit"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ListTree />
        Requests per host{label != null ? ` (${label})` : ""}
        {open ? <ChevronDown /> : <ChevronRight />}
      </Button>
      {open && (
        <section className="grid gap-2 rounded-md border p-2" aria-label="Requests per host">
          {snapshot == null || snapshot.hosts.length === 0 ? (
            <p className="text-muted-foreground">No requests yet.</p>
          ) : (
            snapshot.hosts.map((h) => <HostRow key={h.host} host={h} />)
          )}
          {snapshot != null && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(snapshot.text);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch {
                  setShown(snapshot.text);
                }
              }}
            >
              {copied ? <Check /> : <ClipboardCopy />}
              {copied ? "Copied" : "Copy this list"}
            </Button>
          )}
          {shown != null && (
            <textarea
              readOnly
              aria-label="Requests per host, as text"
              className="bg-muted h-32 w-full rounded-md p-2 font-mono text-[11px]"
              value={shown}
              onFocus={(e) => e.currentTarget.select()}
            />
          )}
        </section>
      )}
    </div>
  );
}

function HostRow({ host }: { host: HostTraffic }) {
  const [more, setMore] = useState(host.failures > 0);
  const shownAll = host.recent.slice(-10);
  const rows = more
    ? host.failures > 0
      ? host.recent.filter((r) => failed(r.status))
      : shownAll
    : [];
  return (
    <div className="grid gap-1">
      <button
        type="button"
        className="flex flex-wrap items-center gap-x-3 text-left"
        onClick={() => setMore(!more)}
        aria-expanded={more}
      >
        <code className="font-mono font-medium">{host.host}</code>
        <span>{host.requests} requests</span>
        <span
          className={cn(
            host.failures > 0 ? "text-destructive font-medium" : "text-muted-foreground",
          )}
        >
          {host.failures} failed
        </span>
        <span className="text-muted-foreground">
          {Object.entries(host.statuses)
            .sort(([a], [b]) => Number(a) - Number(b))
            .map(([s, n]) => `${word(Number(s))} ×${n}`)
            .join(" · ")}
        </span>
      </button>
      {rows.length > 0 && (
        <ul className="grid gap-0.5 pl-3 font-mono text-[11px]">
          {rows.map((r) => (
            <li
              key={`${r.at}-${r.method}-${r.path}-${r.status}`}
              className={cn(failed(r.status) && "text-destructive")}
            >
              {r.method} {r.path} → {word(r.status)} · {r.ms} ms
              {r.note != null ? ` · ${r.note}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
