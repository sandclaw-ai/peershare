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
} from "@statewalker/ui.view.shadcn";
import { ExternalLink, Trash2 } from "lucide-react";
import { HelpTip } from "./help-tip.js";
import { NameAvatar } from "./status.js";

/** An invitation this browser accepted, as the home page lists it. */
export interface AcceptedInvitationView {
  sharerPeerId: string;
  sharerName: string;
  /** Where Open goes: this site's invite page, with the invite when there was one. */
  href: string;
  /** When it was last opened here. */
  lastOpened: Date;
}

export interface AcceptedInvitationsProps {
  invitations: AcceptedInvitationView[];
  /** Deletes the invitation and the key it joined with: for good. */
  onForget?: (sharerPeerId: string) => void | Promise<void>;
  now?: Date;
}

/** "today", "yesterday", "3 days ago", or the date. */
export function whenOpened(date: Date, now: Date): string {
  const days = Math.floor((now.getTime() - date.getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  return date.toISOString().slice(0, 10);
}

/**
 * The invitations this browser accepted: a receiver opening the home page sees at a glance whom
 * they can go back to. Nothing when there are none.
 */
export function AcceptedInvitations({
  invitations,
  onForget,
  now = new Date(),
}: AcceptedInvitationsProps) {
  if (invitations.length === 0) return null;
  return (
    <Card className="grid gap-3 p-4" aria-label="Invitations you accepted">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">Invitations you accepted</h2>
        <HelpTip title="Kept in this browser" help="security#invitations">
          <p>
            This list is kept in this browser only. Opening one takes you back to the services that
            person shares, without a new invite.
          </p>
          <p>Deleting one forgets it for ever: coming back needs a new invite from them.</p>
        </HelpTip>
      </div>
      <ul className="grid divide-y">
        {invitations.map((i) => (
          <li key={i.sharerPeerId} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
            <NameAvatar name={i.sharerName} />
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-sm font-medium">{i.sharerName}</span>
              <span className="text-muted-foreground text-xs">
                Last opened {whenOpened(i.lastOpened, now)}
              </span>
            </span>
            <Button asChild size="sm" variant="outline">
              <a href={i.href} aria-label={`Open ${i.sharerName}'s services`}>
                <ExternalLink /> Open
              </a>
            </Button>
            <ForgetButton name={i.sharerName} onForget={() => onForget?.(i.sharerPeerId)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ForgetButton({ name, onForget }: { name: string; onForget: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`Delete ${name}'s invitation`}>
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}'s invitation for ever?</AlertDialogTitle>
          <AlertDialogDescription>
            This browser forgets it and the key it joined with, so you cannot open {name}'s services
            again without a new invite. {name} still lists you until they remove you.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction onClick={onForget}>Delete for ever</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
