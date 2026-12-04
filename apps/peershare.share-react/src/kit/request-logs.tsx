import {
  formatLog,
  type TrafficEntry,
  type TrafficKind,
  type TrafficSnapshot,
} from "@statewalker/peershare.share";
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from "@statewalker/ui.view.shadcn";
import {
  ArrowRightLeft,
  Braces,
  Check,
  ClipboardCopy,
  Cookie,
  File,
  FileCode,
  FileText,
  Film,
  Image,
  Palette,
  Plug,
  Trash2,
  Type,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

export interface RequestLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The share's name: whose list this is. */
  title: string;
  /** The list. `open` is true while it is shown, so that more is kept (2000), false once on closing. */
  load: (open: boolean) => Promise<TrafficSnapshot> | TrafficSnapshot;
  /** Empties this share's list. */
  onClear: () => void | Promise<void>;
  /** How often the open list refreshes. */
  everyMs?: number;
}

const failed = (status: number) => status === 0 || status >= 400;
const word = (status: number) => (status === 0 ? "no answer" : String(status));

/** Colour by what happened: green answered, blue moved, amber the caller's fault, red the server's or nothing. */
export function toneOf(status: number): "ok" | "moved" | "client" | "server" {
  if (status === 0 || status >= 500) return "server";
  if (status >= 400) return "client";
  if (status >= 300 && status !== 304) return "moved";
  return "ok";
}

const TONE: Record<ReturnType<typeof toneOf>, { row: string; text: string }> = {
  ok: { row: "border-l-emerald-500/60", text: "text-emerald-700 dark:text-emerald-400" },
  moved: { row: "border-l-sky-500/70", text: "text-sky-700 dark:text-sky-400" },
  client: {
    row: "border-l-amber-500/80 bg-amber-500/5",
    text: "text-amber-700 dark:text-amber-400",
  },
  server: { row: "border-l-red-500/80 bg-red-500/5", text: "text-red-700 dark:text-red-400" },
};

const KINDS: Record<TrafficKind, { icon: ReactNode; label: string }> = {
  page: { icon: <FileText />, label: "page" },
  script: { icon: <FileCode />, label: "script" },
  style: { icon: <Palette />, label: "stylesheet" },
  image: { icon: <Image />, label: "image" },
  font: { icon: <Type />, label: "font" },
  media: { icon: <Film />, label: "audio or video" },
  data: { icon: <Braces />, label: "data (fetch, XHR, JSON)" },
  socket: { icon: <Plug />, label: "live connection (WebSocket)" },
  other: { icon: <File />, label: "other" },
};

export const symbolLegend: { icon: ReactNode; label: string }[] = [
  ...Object.values(KINDS),
  { icon: <Cookie />, label: "cookies: names sent, kept or refused (hover)" },
  { icon: <ArrowRightLeft />, label: "redirect (hover for where)" },
];

const size = (bytes?: number) =>
  bytes == null
    ? ""
    : bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} kB`
        : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const clock = (at: number) => new Date(at).toISOString().slice(11, 19);

/**
 * One share's requests, per host, as a list two people on a call can read together: what was asked,
 * what came back, how long it took, and what happened to cookies. Opened from the share's "…" menu;
 * it always records (500 entries), and keeps up to 2000 while this is open. Nothing secret is in it:
 * paths without queries, cookie NAMES only, no headers, bodies or guest names.
 */
export function RequestLogsDialog({
  open,
  onOpenChange,
  title,
  load,
  onClear,
  everyMs = 1500,
}: RequestLogsDialogProps) {
  const [snapshot, setSnapshot] = useState<TrafficSnapshot>();
  const [host, setHost] = useState("");
  const [text, setText] = useState("");
  const [problems, setProblems] = useState(false);
  const [copied, setCopied] = useState<"summary" | "log">();
  const [shown, setShown] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let live = true;
    const read = () => {
      void Promise.resolve(load(true))
        .then((s) => live && setSnapshot(s))
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, everyMs);
    return () => {
      live = false;
      clearInterval(timer);
      // Back to the usual amount kept.
      void Promise.resolve(load(false)).catch(() => {});
    };
  }, [open, load, everyMs]);

  /** To the clipboard; where that is refused, the text is shown to select by hand. */
  const copy = async (what: "summary" | "log", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(undefined), 2000);
    } catch {
      setShown(text);
    }
  };

  const hosts = snapshot?.hosts ?? [];
  const rows = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return (snapshot?.entries ?? [])
      .filter((e) => host === "" || e.host === host)
      .filter((e) => !problems || failed(e.status))
      .filter(
        (e) =>
          needle === "" ||
          `${e.method} ${e.host} ${e.path} ${e.status} ${e.note ?? ""} ${e.cookies ?? ""}`
            .toLowerCase()
            .includes(needle),
      )
      .reverse();
  }, [snapshot, host, text, problems]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Request logs: {title}</DialogTitle>
          <DialogDescription>
            What this share's pages asked for, per host. It always records the last 500; while this
            is open it keeps up to {snapshot?.capacity ?? 2000}. Paths only, no queries; cookie
            names, never values.
          </DialogDescription>
        </DialogHeader>

        {snapshot?.info["cookie jar"]?.startsWith("none") && (
          <p
            role="alert"
            className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-xs text-amber-900 dark:text-amber-200"
          >
            This share is reached through an old browser extension (before 0.5.0), which sends and
            keeps no cookies: a login that needs one fails. Update the extension (the Local proxy
            card has the link), or use the proxy.
          </p>
        )}
        {snapshot != null && Object.keys(snapshot.info).length > 0 && (
          <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            {Object.entries(snapshot.info).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="font-medium">{k}</dt>
                <dd className="break-words">{v}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Host"
            className="border-input bg-background h-8 rounded-md border px-2"
            value={host}
            onChange={(e) => setHost(e.target.value)}
          >
            <option value="">All hosts ({hosts.length})</option>
            {hosts.map((h) => (
              <option key={h.host} value={h.host}>
                {h.host} · {h.requests} requests, {h.failures} failed
              </option>
            ))}
          </select>
          <Input
            aria-label="Filter requests"
            placeholder="Filter: path, status, cookie…"
            className="h-8 w-56 text-xs"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={problems}
              onChange={(e) => setProblems(e.target.checked)}
            />
            Only problems
          </label>
          <span className="text-muted-foreground ml-auto">
            {rows.length} of {snapshot?.entries.length ?? 0} shown
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={snapshot == null}
            onClick={() => snapshot != null && copy("summary", snapshot.text)}
          >
            {copied === "summary" ? <Check /> : <ClipboardCopy />}
            {copied === "summary" ? "Copied" : "Copy summary"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={snapshot == null || rows.length === 0}
            title="Every request shown here, one line each, oldest first: what the filters leave"
            onClick={() =>
              snapshot != null &&
              copy(
                "log",
                formatLog(
                  [...rows].reverse(),
                  snapshot.info,
                  `Request log: ${title}${host !== "" ? `, host ${host}` : ""}${problems ? ", only problems" : ""}`,
                ),
              )
            }
          >
            {copied === "log" ? <Check /> : <ClipboardCopy />}
            {copied === "log" ? "Copied" : "Copy log"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={async () => {
              await onClear();
              setSnapshot(await load(true));
            }}
          >
            <Trash2 />
            Clear
          </Button>
        </div>

        {shown != null && (
          <textarea
            readOnly
            aria-label="Summary, as text"
            className="bg-muted h-28 w-full rounded-md p-2 font-mono text-[11px]"
            value={shown}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}

        <ol
          aria-label="Requests"
          className="min-h-40 flex-1 overflow-y-auto rounded-md border font-mono text-[11px]"
        >
          {rows.length === 0 && (
            <li className="text-muted-foreground p-3 font-sans text-xs">
              {snapshot == null || snapshot.entries.length === 0
                ? "No requests yet."
                : "Nothing matches the filter."}
            </li>
          )}
          {rows.map((e, i) => (
            <Row key={`${e.at}-${i}-${e.method}-${e.path}`} entry={e} />
          ))}
        </ol>

        <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
          {symbolLegend.map((s) => (
            <li key={s.label} className="flex items-center gap-1 [&_svg]:size-3.5">
              {s.icon}
              {s.label}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function Row({ entry: e }: { entry: TrafficEntry }) {
  const tone = TONE[toneOf(e.status)];
  const kind = KINDS[e.kind ?? "other"];
  return (
    <li className={cn("border-b border-l-4 px-2 py-0.5", tone.row)}>
      <div className="grid grid-cols-[4.5rem_4.5rem_2.5rem_minmax(0,1fr)_3.5rem_4rem_4rem_minmax(0,10rem)] items-baseline gap-x-2">
        <span className="text-muted-foreground">{clock(e.at)}</span>
        <span className="flex items-center gap-1 self-center [&_svg]:size-3.5">
          <span title={kind.label} role="img" aria-label={kind.label}>
            {kind.icon}
          </span>
          {e.cookies != null && (
            <span title={`cookies: ${e.cookies}`} role="img" aria-label="cookies">
              <Cookie className="text-amber-600" />
            </span>
          )}
          {e.redirect != null && (
            <span title={`redirect to ${e.redirect}`} role="img" aria-label="redirect">
              <ArrowRightLeft className="text-sky-600" />
            </span>
          )}
        </span>
        <span className="font-semibold">{e.method}</span>
        <span className="truncate" title={e.path}>
          {e.path}
        </span>
        <span className={cn("font-semibold", tone.text)}>{word(e.status)}</span>
        <span className="text-muted-foreground text-right">{e.ms} ms</span>
        <span className="text-muted-foreground text-right">
          {size(e.size)}
          {e.type != null ? ` ${e.type}` : ""}
        </span>
        <span className="text-muted-foreground truncate" title={e.host}>
          {e.host}
        </span>
      </div>
      {(e.note != null || e.cookies != null || e.redirect != null) && (
        <div className="text-muted-foreground grid gap-0 pl-[5.5rem] font-sans text-[11px]">
          {e.redirect != null && <span>→ {e.redirect}</span>}
          {e.cookies != null && <span>🍪 {e.cookies}</span>}
          {e.note != null && <span className={failed(e.status) ? tone.text : ""}>{e.note}</span>}
        </div>
      )}
    </li>
  );
}
