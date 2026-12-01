"use client";
// The team's WhatsApp group: RGXM creates the group in WhatsApp and pastes its invite link; Crew
// sends the link to the people ticked here and can download their contacts to add them directly.
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { ActionResult } from "@/lib/action-result";
import { saveWhatsAppLinkAction, sendWhatsAppInvitesAction } from "../../actions";

export type GroupPerson = { staffId: string; name: string; hasPhone: boolean; upcoming: number; nextShift: string | null; lastInvitedAt: string | null };

const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "America/Toronto" });

export function WhatsAppGroup({ projectId, link, people, canManage }: { projectId: string; link: string | null; people: GroupPerson[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState(link ?? "");
  const [editing, setEditing] = useState(!link);
  const [selected, setSelected] = useState<string[]>([]);

  const run = (fn: () => Promise<ActionResult>, after?: () => void) =>
    start(async () => {
      const res = await fn();
      if (res.ok) {
        toast.success(res.message ?? "Saved");
        after?.();
        router.refresh();
      } else toast.error(res.error);
    });

  const notInvited = people.filter((p) => !p.lastInvitedAt).map((p) => p.staffId);
  const toggle = (id: string, on: boolean) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  const allOn = people.length > 0 && people.every((p) => selected.includes(p.staffId));

  return (
    <div className="grid gap-4 text-sm">
      {canManage && editing ? (
        <div className="grid gap-2">
          <p className="text-muted-foreground">
            Create the group in WhatsApp, then open <span className="font-medium text-foreground">Group info → Invite via link → Copy link</span> and paste it here.
          </p>
          <div className="flex flex-wrap gap-2">
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="https://chat.whatsapp.com/…" aria-label="WhatsApp group invite link" className="h-9 min-w-64 flex-1" />
            <Button size="sm" disabled={pending || !draft.trim()} onClick={() => run(() => saveWhatsAppLinkAction(projectId, draft), () => setEditing(false))}>
              Save link
            </Button>
            {link ? (
              <Button size="sm" variant="ghost" onClick={() => (setDraft(link), setEditing(false))}>
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      ) : link ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <a href={link} target="_blank" rel="noreferrer" className="truncate font-medium underline-offset-4 hover:underline">
            {link.replace("https://", "")}
          </a>
          {canManage ? (
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                Change
              </Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => saveWhatsAppLinkAction(projectId, ""))}>
                Remove
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-muted-foreground">No group link yet.</p>
      )}

      {people.length === 0 ? (
        <p className="text-muted-foreground">Nobody is booked on this project yet.</p>
      ) : (
        <div className="grid gap-2">
          {canManage ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <label className="flex items-center gap-2">
                <Checkbox checked={allOn} onCheckedChange={(c) => setSelected(c ? people.map((p) => p.staffId) : [])} aria-label="Select everyone" />
                Everyone ({people.length})
              </label>
              {notInvited.length && notInvited.length < people.length ? (
                <button type="button" className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline" onClick={() => setSelected(notInvited)}>
                  Select not invited yet ({notInvited.length})
                </button>
              ) : null}
            </div>
          ) : null}
          <ul className="divide-y rounded-lg border" aria-label="People booked on this project">
            {people.map((p) => (
              <li key={p.staffId} className="flex items-center gap-3 px-3 py-2">
                {canManage ? <Checkbox checked={selected.includes(p.staffId)} onCheckedChange={(c) => toggle(p.staffId, Boolean(c))} aria-label={`Select ${p.name}`} /> : null}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {p.nextShift ? `Next shift ${day(p.nextShift)}` : "No upcoming shifts"}
                    {p.hasPhone ? "" : " · no phone number"}
                  </p>
                </div>
                <span className={p.lastInvitedAt ? "text-xs text-success" : "text-xs text-muted-foreground"}>{p.lastInvitedAt ? `Invited ${day(p.lastInvitedAt)}` : "Not invited"}</span>
              </li>
            ))}
          </ul>
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={pending || !link || selected.length === 0}
                onClick={() => run(() => sendWhatsAppInvitesAction(projectId, selected), () => setSelected([]))}
                title={link ? undefined : "Add the group link first"}
              >
                Send group link to {selected.length || "selected"}
              </Button>
              <Button size="sm" variant="outline" asChild disabled={selected.length === 0}>
                <a
                  href={selected.length ? `/api/projects/${projectId}/whatsapp-contacts?staff=${selected.join(",")}` : undefined}
                  aria-disabled={selected.length === 0}
                  onClick={(e) => selected.length === 0 && e.preventDefault()}
                >
                  Download contacts{selected.length ? ` (${selected.length})` : ""}
                </a>
              </Button>
            </div>
          ) : null}
          {canManage ? (
            <p className="text-xs text-muted-foreground">
              The link is sent by email and in Crew to the people you tick. To add people yourself, download their contacts, open the file on your phone, then add them in WhatsApp.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
