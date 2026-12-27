"use client";
import { addDays, format } from "date-fns";
import { CheckIcon, CircleHelpIcon, SearchIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Field, FormMessage } from "@/components/app/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatInZone, formatMoney } from "@/lib/format";
import { FIELD_ROLE_NAMES, type FieldRole } from "@/lib/roles";
import { utcToZoned } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { Candidate } from "@/server/queries/staffing";
import { bookDirectlyAction, findCandidatesAction, sendOffersAction } from "../actions";
import { NativeSelect } from "@/components/ui/native-select";
import type { GroupShift } from "./staffing-board";

const EXISTING_LABEL: Record<string, string> = {
  offered: "Already offered",
  interested: "Interested",
  awaiting_confirmation: "Shortlisted",
  confirmed: "Confirmed",
  waitlisted: "Waitlisted",
  declined: "Declined",
  completed: "Completed",
  no_show: "No-show",
};

type PerShift = Candidate["perShift"][string];

/** How a person stands for one shift: already offered/booked, busy elsewhere, or their availability. */
function cellState(x: PerShift, mode: "offer" | "book"): [typeof CheckIcon, string, string] {
  if (x.existingStatus)
    return [
      CheckIcon,
      `${EXISTING_LABEL[x.existingStatus] ?? x.existingStatus}${mode === "book" && !["confirmed", "completed"].includes(x.existingStatus) ? " · will be confirmed" : ""}`,
      "text-muted-foreground",
    ];
  if (x.conflict) return [TriangleAlertIcon, "Booked elsewhere", "text-warning"];
  if (x.availability === "available") return [CheckIcon, "Available", "text-success"];
  if (x.availability === "unavailable") return [XIcon, "Unavailable", "text-destructive"];
  return [CircleHelpIcon, "Not set", "text-muted-foreground"];
}

function defaultDeadline(firstShiftStart: string, tz: string) {
  // Tomorrow 5pm, or the day before the first shift if that's sooner.
  const tomorrow = format(addDays(new Date(), 1), "yyyy-MM-dd");
  const dayBefore = format(addDays(new Date(`${utcToZoned(new Date(firstShiftStart), tz).date}T12:00:00`), -1), "yyyy-MM-dd");
  return dayBefore < tomorrow ? (dayBefore >= format(new Date(), "yyyy-MM-dd") ? dayBefore : "") : tomorrow;
}

export function OfferBuilder({
  projectId,
  group,
  showRates,
  canBookDirectly = false,
  canBookLate = false,
  initialMode = "offer",
  initialShiftIds,
  onClose,
}: {
  projectId: string;
  group: { role: string; locationName: string; timezone: string; shifts: GroupShift[] };
  showRates: boolean;
  /** People with confirm rights can skip offer → interested → confirm when it was already agreed. */
  canBookDirectly?: boolean;
  /** Admins can book shifts that ended more than 14 days ago, with a reason, until that pay is exported. */
  canBookLate?: boolean;
  initialMode?: "offer" | "book";
  /** Pre-chosen shifts (e.g. the shift that was clicked); defaults to those with open spots. */
  initialShiftIds?: string[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"offer" | "book">(canBookDirectly ? initialMode : "offer");
  const [agreedVia, setAgreedVia] = useState("text");
  const [agreedNote, setAgreedNote] = useState("");
  const [lateReason, setLateReason] = useState("");
  const [shiftIds, setShiftIds] = useState(initialShiftIds?.length ? initialShiftIds : group.shifts.filter((s) => s.confirmed < s.headcount).map((s) => s.id).concat(group.shifts.every((s) => s.confirmed >= s.headcount) ? group.shifts.map((s) => s.id) : []));
  const [q, setQ] = useState("");
  const [hideConflicts, setHideConflicts] = useState(true);
  const [hideUnavailable, setHideUnavailable] = useState(true);
  const [onlyDeclared, setOnlyDeclared] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [deadlineDate, setDeadlineDate] = useState(() => defaultDeadline(group.shifts[0]!.startsAt, group.timezone));
  const [deadlineTime, setDeadlineTime] = useState("17:00");
  const [error, setError] = useState<string>();
  const [loading, startLoading] = useTransition();
  const [sending, startSending] = useTransition();
  const req = useRef(0);

  useEffect(() => {
    if (!shiftIds.length) return;
    const id = ++req.current;
    const t = setTimeout(
      () =>
        startLoading(async () => {
          const res = await findCandidatesAction(projectId, shiftIds, q.trim() ? { q: q.trim() } : {});
          if (id !== req.current) return;
          if (res.ok) setCandidates(res.data!.candidates);
          else setError(res.error);
        }),
      q ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [projectId, shiftIds, q]);

  const chosenShifts = group.shifts.filter((s) => shiftIds.includes(s.id));
  const rows = useMemo(() => {
    return (candidates ?? []).filter((c) => {
      const per = chosenShifts.map((s) => c.perShift[s.id]).filter(Boolean);
      // In book mode an open offer isn't a blocker: booking directly confirms it.
      const taken = (x: (typeof per)[number]) => x!.conflict || (mode === "book" ? x!.existingStatus === "confirmed" || x!.existingStatus === "completed" : Boolean(x!.existingStatus));
      if (hideConflicts && per.length && per.every(taken)) return false;
      if (hideUnavailable && per.length && per.every((x) => x!.availability === "unavailable")) return false;
      if (onlyDeclared && !per.some((x) => x!.availability === "available")) return false;
      return true;
    });
  }, [candidates, chosenShifts, hideConflicts, hideUnavailable, onlyDeclared, mode]);

  const hiddenCount = (candidates?.length ?? 0) - rows.length;
  function clearFilters() {
    setHideConflicts(false);
    setHideUnavailable(false);
    setOnlyDeclared(false);
  }

  // Offers that will actually be created: skip shifts where they're busy, already offered or have no rate.
  const offerable = (c: Candidate) => chosenShifts.filter((s) => {
    const x = c.perShift[s.id];
    return x && !x.conflict && !x.existingStatus && x.rateCents != null && (!hideUnavailable || x.availability !== "unavailable");
  });
  const selectedRows = rows.filter((c) => selected.includes(c.id));
  const offerCount = selectedRows.reduce((n, c) => n + offerable(c).length, 0);

  // Book directly onto shifts that ended more than 14 days ago: blocked once that period's pay is
  // exported; otherwise admins only, with a reason.
  const lateShifts = mode === "book" ? chosenShifts.filter((s) => s.late) : [];
  const exportedLate = lateShifts.find((s) => s.late!.exportedBatch);
  const lateBlocked = Boolean(exportedLate) || (lateShifts.length > 0 && (!canBookLate || !lateReason.trim()));

  function send() {
    setError(undefined);
    if (mode === "book") {
      startSending(async () => {
        const res = await bookDirectlyAction(projectId, { shiftIds: chosenShifts.map((s) => s.id), staffIds: selectedRows.map((c) => c.id), agreedVia, note: agreedNote, ...(lateShifts.length ? { lateReason } : {}) });
        if (!res.ok) return setError(res.error);
        toast.success(res.message ?? "Booked");
        for (const s of res.data?.skipped ?? []) toast.info(s);
        router.refresh();
        onClose();
      });
      return;
    }
    startSending(async () => {
      const pairs = selectedRows.flatMap((c) => offerable(c).map((s) => ({ shiftId: s.id, staffId: c.id })));
      const res = await sendOffersAction(projectId, { shiftIds, staffIds: selectedRows.map((c) => c.id), pairs, deadlineDate, deadlineTime, skipConflicts: true });
      if (!res.ok) return setError(res.error);
      toast.success(res.message ?? "Offers sent");
      for (const s of res.data?.skipped ?? []) toast.info(s);
      router.refresh();
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[94dvh] max-w-5xl flex-col gap-4 overflow-y-auto p-4 sm:overflow-hidden sm:p-6">
        <DialogHeader>
          <DialogTitle>
            {mode === "book" ? "Book directly" : "Send offers"} · {FIELD_ROLE_NAMES[group.role as FieldRole]} at {group.locationName}
          </DialogTitle>
          <DialogDescription>
            {mode === "book"
              ? "For people you've already agreed this with (by text, phone or in person). They're confirmed straight away and notified. No offer or reply needed."
              : "An offer asks people if they're available. Nobody is booked until you confirm them."}
          </DialogDescription>
        </DialogHeader>
        {canBookDirectly ? (
          <div className="flex w-fit rounded-lg border p-0.5 text-sm" role="radiogroup" aria-label="How to add people">
            {(
              [
                ["offer", "Send offers (they reply)"],
                ["book", "Book directly (already agreed)"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => {
                  setMode(m);
                  setError(undefined);
                }}
                className={cn("rounded-md px-3 py-1.5", mode === m ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}

        <fieldset>
          <legend className="mb-2 text-sm font-medium">{mode === "book" ? "Shifts to book" : "Shifts to offer"}</legend>
          <div className="flex flex-wrap gap-2">
            {group.shifts.map((s) => {
              const on = shiftIds.includes(s.id);
              return (
                <label key={s.id} className={cn("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm", on ? "border-foreground/40 bg-card" : "bg-muted/40 text-muted-foreground")}>
                  <Checkbox checked={on} onCheckedChange={(c) => setShiftIds((x) => (c ? [...x, s.id] : x.filter((y) => y !== s.id)))} />
                  {formatInZone(s.startsAt, group.timezone, "EEE MMM d, h:mma")}
                  <span className="tabular-nums text-muted-foreground">
                    {s.confirmed}/{s.headcount}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* On phones the search stays pinned while the list scrolls. */}
        <div className="sticky -top-4 z-20 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 bg-popover px-4 py-2 text-sm sm:static sm:mx-0 sm:p-0">
          <div className="relative w-full sm:w-72">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, email or phone"
              aria-label="Search people by name, email or phone"
              autoComplete="off"
              enterKeyHint="search"
              className="h-10 pl-9 text-base sm:h-9 sm:text-sm"
            />
          </div>
          <button type="button" className="cursor-pointer text-sm font-medium underline-offset-4 hover:underline sm:hidden" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters}>
            {showFilters ? "Hide filters" : "Filters"}
          </button>
          <div className={cn("w-full flex-wrap items-center gap-x-4 gap-y-2 sm:flex sm:w-auto", showFilters ? "flex" : "hidden")}>
          <label className="flex items-center gap-2">
            <Checkbox checked={hideConflicts} onCheckedChange={(c) => setHideConflicts(Boolean(c))} /> {mode === "book" ? "Hide people already booked" : "Hide people already booked or offered"}
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={hideUnavailable} onCheckedChange={(c) => setHideUnavailable(Boolean(c))} /> Hide marked unavailable
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={onlyDeclared} onCheckedChange={(c) => setOnlyDeclared(Boolean(c))} /> Only people who said they&apos;re available
          </label>
          </div>
          {hiddenCount > 0 ? (
            <p className="w-full text-xs text-muted-foreground">
              {hiddenCount} {hiddenCount === 1 ? "person is" : "people are"} hidden by filters.{" "}
              <button type="button" className="cursor-pointer font-medium text-foreground underline-offset-4 hover:underline" onClick={clearFilters}>
                Show everyone
              </button>
            </p>
          ) : null}
        </div>

        <div className="shrink-0 rounded-lg border sm:min-h-0 sm:flex-1 sm:shrink sm:overflow-y-auto">
          {!shiftIds.length ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Choose at least one shift.</p>
          ) : candidates === null || (loading && !candidates.length) ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Finding qualified staff…</p>
          ) : rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              No one matches{q.trim() ? ` “${q.trim()}”` : ""}. Only people with the {FIELD_ROLE_NAMES[group.role as FieldRole]} role on their profile are listed.
            </p>
          ) : (
            <>
            {/* Phones: one tappable row per person. */}
            <ul className="divide-y sm:hidden" aria-label="People">
              {rows.map((c) => {
                const able = offerable(c).length;
                const on = selected.includes(c.id);
                const rates = [...new Set(chosenShifts.map((s) => c.perShift[s.id]?.rateCents).filter((x): x is number => x != null))];
                return (
                  <li key={c.id}>
                    <label className={cn("flex items-start gap-3 px-3 py-3", able ? "cursor-pointer active:bg-accent" : "opacity-60")}>
                      <Checkbox
                        className="mt-0.5 size-5"
                        aria-label={`Select ${c.name}`}
                        disabled={!able}
                        checked={on}
                        onCheckedChange={(v) => setSelected((x) => (v ? [...x, c.id] : x.filter((y) => y !== c.id)))}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-medium">{c.name}</span>
                          {showRates ? (
                            <span className="shrink-0 text-xs tabular-nums">{rates.length === 0 ? <Badge tone="danger">No rate</Badge> : rates.length === 1 ? `${formatMoney(rates[0]!)}/h` : "Rates vary"}</span>
                          ) : null}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {c.city ?? "City not set"}
                          {c.sameCity ? " · same city" : ""} · {c.completedShifts} shift{c.completedShifts === 1 ? "" : "s"} worked
                        </span>
                        <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                          {chosenShifts.map((s) => {
                            const x = c.perShift[s.id];
                            if (!x) return null;
                            const [Icon, label, cls] = cellState(x, mode);
                            return (
                              <span key={s.id} className={cn("inline-flex items-center gap-1 text-xs", cls)}>
                                <Icon className="size-3.5" />
                                {chosenShifts.length > 1 ? `${formatInZone(s.startsAt, group.timezone, "EEE d")}: ` : ""}
                                {label}
                              </span>
                            );
                          })}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <table className="hidden w-full text-sm sm:table">
              <thead className="sticky top-0 z-10 bg-card">
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="w-10 px-3 py-2">
                    <Checkbox
                      aria-label="Select all shown"
                      checked={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                      onCheckedChange={(c) => setSelected(c ? rows.filter((r) => offerable(r).length).map((r) => r.id) : [])}
                    />
                  </th>
                  <th className="px-3 py-2 text-left font-medium">Person</th>
                  {chosenShifts.map((s) => (
                    <th key={s.id} className="px-2 py-2 text-left font-medium">
                      {formatInZone(s.startsAt, group.timezone, "EEE d")}
                    </th>
                  ))}
                  {showRates ? <th className="px-3 py-2 text-right font-medium">Rate</th> : null}
                  <th className="px-3 py-2 text-right font-medium">Shifts worked</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const able = offerable(c).length;
                  const rates = [...new Set(chosenShifts.map((s) => c.perShift[s.id]?.rateCents).filter((x): x is number => x != null))];
                  return (
                    <tr key={c.id} className={cn("border-b last:border-0", !able && "opacity-60")}>
                      <td className="px-3 py-2">
                        <Checkbox
                          aria-label={`Select ${c.name}`}
                          disabled={!able}
                          checked={selected.includes(c.id)}
                          onCheckedChange={(v) => setSelected((x) => (v ? [...x, c.id] : x.filter((y) => y !== c.id)))}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-medium">{c.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {c.city ?? "City not set"}
                          {c.sameCity ? " · same city" : ""}
                        </span>
                      </td>
                      {chosenShifts.map((s) => {
                        const x = c.perShift[s.id];
                        if (!x) return <td key={s.id} />;
                        const [Icon, label, cls] = cellState(x, mode);
                        return (
                          <td key={s.id} className="px-2 py-2">
                            <span className={cn("inline-flex items-center gap-1 text-xs", cls)} title={label}>
                              <Icon className="size-3.5" />
                              <span className="sr-only sm:not-sr-only">{label}</span>
                            </span>
                          </td>
                        );
                      })}
                      {showRates ? (
                        <td className="px-3 py-2 text-right text-xs whitespace-nowrap tabular-nums">
                          {rates.length === 0 ? <Badge tone="danger">No rate</Badge> : rates.length === 1 ? `${formatMoney(rates[0]!)}/h` : "Varies"}
                        </td>
                      ) : null}
                      <td className="px-3 py-2 text-right tabular-nums">{c.completedShifts}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </>
          )}
        </div>

        <div className="sticky -bottom-4 z-20 -mx-4 flex flex-col gap-3 border-t bg-popover px-4 pt-3 pb-4 sm:static sm:mx-0 sm:flex-row sm:items-end sm:justify-between sm:p-0 sm:pt-3">
          {mode === "book" ? (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="How was it agreed?" htmlFor="agreed-via">
                <NativeSelect id="agreed-via" value={agreedVia} onChange={(e) => setAgreedVia(e.target.value)} className="h-9 w-44">
                  <option value="text">Text message</option>
                  <option value="phone">Phone call</option>
                  <option value="in_person">In person</option>
                  <option value="email">Email</option>
                  <option value="other">Other</option>
                </NativeSelect>
              </Field>
              <Field label="Note (optional)" htmlFor="agreed-note">
                <Input id="agreed-note" value={agreedNote} onChange={(e) => setAgreedNote(e.target.value)} maxLength={300} placeholder="e.g. Came in at 11am, agreed with Sam" className="h-9 w-full sm:w-72" />
              </Field>
              {lateShifts.length ? (
                exportedLate ? (
                  <p role="alert" className="w-full text-sm text-destructive">
                    Pay for {exportedLate.late!.periodLabel} has already been exported (batch {exportedLate.late!.exportedBatch}), so people can&apos;t be added to shifts in that period.
                  </p>
                ) : canBookLate ? (
                  <Field label="Reason for booking a shift that ended more than 14 days ago" htmlFor="late-reason" hint={`Pay for ${[...new Set(lateShifts.map((s) => s.late!.periodLabel))].join(", ")} hasn't been exported yet. Saved in the booking history.`} className="w-full">
                    <Input id="late-reason" value={lateReason} onChange={(e) => setLateReason(e.target.value)} maxLength={300} placeholder="e.g. Worked the shift; booking was missed" className="h-9 w-full" />
                  </Field>
                ) : (
                  <p role="alert" className="w-full text-sm text-destructive">
                    This shift ended more than 14 days ago. Only an admin can add people to it.
                  </p>
                )
              ) : null}
            </div>
          ) : (
          <div>
            <div className="flex items-end gap-3">
              <Field label="Respond by" htmlFor="deadline-date">
                <Input id="deadline-date" type="date" value={deadlineDate} onChange={(e) => setDeadlineDate(e.target.value)} className="h-9 w-40" />
              </Field>
              <Field label="Time" htmlFor="deadline-time">
                <Input id="deadline-time" type="time" value={deadlineTime} onChange={(e) => setDeadlineTime(e.target.value)} className="h-9 w-28" disabled={!deadlineDate} />
              </Field>
            </div>
            <p className="mt-1.5 text-[13px] text-muted-foreground">{group.timezone.replace("_", " ")} time · leave blank for no deadline</p>
          </div>
          )}
          <div className="flex flex-col gap-2 sm:items-end">
            {error ? <FormMessage>{error}</FormMessage> : null}
            <Button disabled={sending || offerCount === 0 || lateBlocked} onClick={send}>
              {sending
                ? mode === "book"
                  ? "Booking…"
                  : "Sending…"
                : offerCount
                  ? mode === "book"
                    ? `Book ${offerCount} shift${offerCount === 1 ? "" : "s"} for ${selectedRows.length} ${selectedRows.length === 1 ? "person" : "people"}`
                    : `Send ${offerCount} offer${offerCount === 1 ? "" : "s"} to ${selectedRows.length} ${selectedRows.length === 1 ? "person" : "people"}`
                  : "Select people"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
