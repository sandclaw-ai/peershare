import { cn } from "@statewalker/ui.view.shadcn";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

/**
 * "Technical details ▸": the second layer under a plain explanation. The plain text says what a
 * setting does for the app; this says, for a developer, exactly what PeerShare does when it is on
 * and where it happens, so that people who want to stay in control can. Closed until asked; the
 * triangle turns when open, and the button says which it is (`aria-expanded`).
 */
export function TechnicalDetails({
  children,
  label = "Technical details",
  defaultOpen = false,
}: {
  children: ReactNode;
  label?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <span className="grid gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        // Inside a switch's label: a click here must not flip the switch.
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(!open);
        }}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex w-fit items-center gap-1 rounded text-xs underline-offset-2 hover:underline focus-visible:ring-[3px] focus-visible:outline-none"
      >
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        {label}
      </button>
      {open && (
        <span
          id={id}
          className="text-muted-foreground bg-muted/40 grid gap-1.5 rounded-md border px-3 py-2 text-xs"
        >
          {children}
        </span>
      )}
    </span>
  );
}

/** A "What it does / what stays the same / the risk" line inside technical details. */
export function Fact({ title, children }: { title: string; children: ReactNode }) {
  return (
    <span className="block">
      <span className="text-foreground font-medium">{title} </span>
      {children}
    </span>
  );
}
