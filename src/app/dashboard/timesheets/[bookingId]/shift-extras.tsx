"use client";
// Mileage and expense reimbursements for one shift, recorded by RGXM from the timesheet. Both wait for
// approval on the project's Allowances & bonuses page, then are paid with the contractor's next payment.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Field, FormMessage } from "@/components/app/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/format";
import { uploadWithFile } from "@/lib/upload";
import { addMileageAction } from "../actions";

export type ExtraItem = {
  id: string;
  category: string;
  workDate: string;
  quantity: string | null;
  amountCents: number;
  vendor: string | null;
  businessPurpose: string | null;
  reason: string | null;
  hasReceipt: boolean;
  status: string;
  decisionNote: string | null;
};

const LABEL: Record<string, string> = {
  mileage: "Mileage",
  reimbursement: "Reimbursement",
  bonus: "Bonus",
  per_diem: "Per diem",
  meal_breakfast: "Breakfast allowance",
  meal_lunch: "Lunch allowance",
  meal_dinner: "Dinner allowance",
};
const STATUS: Record<string, { label: string; tone: "warning" | "success" | "danger" | "neutral" }> = {
  pending: { label: "Waiting for approval", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  void: { label: "Voided", tone: "neutral" },
};

export function ShiftExtras(p: { bookingId: string; projectId: string; shiftDate: string; today: string; mileageRate: string | null; items: ExtraItem[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [mileError, setMileError] = useState<string>();
  const [receiptError, setReceiptError] = useState<string>();
  const [mile, setMile] = useState({ km: "", tripDate: p.shiftDate, purpose: "" });
  const receiptForm = useRef<HTMLFormElement>(null);
  const hasPending = p.items.some((i) => i.status === "pending");
  const km = Number(mile.km);
  const estimate = p.mileageRate && mile.km.trim() && Number.isFinite(km) && km > 0 ? Math.round(km * Number(p.mileageRate) * 100) : null;

  return (
    <Card id="extras" className="scroll-mt-20">
      <CardHeader>
        <CardTitle>Mileage &amp; expenses for this shift</CardTitle>
        <CardDescription>Recorded here, approved on the project&apos;s Allowances &amp; bonuses, then paid with their next payment. Expenses are repaid at cost, with no GST/HST added.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {p.items.length ? (
          <ul className="divide-y rounded-lg border" aria-label="Recorded for this shift">
            {p.items.map((i) => {
              const s = STATUS[i.status] ?? { label: i.status, tone: "neutral" as const };
              const detail =
                i.category === "mileage" ? `${i.quantity != null ? Number(i.quantity) : "?"} km${i.businessPurpose ? ` · ${i.businessPurpose}` : ""}` : i.category === "reimbursement" ? [i.vendor, i.businessPurpose].filter(Boolean).join(" · ") : (i.reason ?? "");
              return (
                <li key={i.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {LABEL[i.category] ?? i.category} · {formatMoney(i.amountCents)}
                    </p>
                    {detail ? <p className="text-muted-foreground">{detail}</p> : null}
                    {i.hasReceipt ? (
                      <a href={`/api/expenses/${i.id}/receipt`} target="_blank" rel="noreferrer" className="text-[13px] underline underline-offset-2">
                        View receipt
                      </a>
                    ) : null}
                    {i.status === "rejected" && i.decisionNote ? <p className="text-[13px] text-destructive">{i.decisionNote}</p> : null}
                  </div>
                  <Badge tone={s.tone}>{s.label}</Badge>
                </li>
              );
            })}
          </ul>
        ) : null}
        {hasPending ? (
          <Link href={`/dashboard/projects/${p.projectId}/compensation`} className="text-sm font-medium underline underline-offset-2">
            Approve on Allowances &amp; bonuses →
          </Link>
        ) : null}

        <div className="grid gap-3">
          <h3 className="text-sm font-semibold">Add mileage</h3>
          {p.mileageRate ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Kilometres" htmlFor="mile-km" hint={`$${Number(p.mileageRate).toFixed(2)}/km on this project${estimate != null ? ` · ${formatMoney(estimate)}` : ""}`}>
                  <Input id="mile-km" inputMode="decimal" value={mile.km} onChange={(e) => setMile({ ...mile, km: e.target.value })} placeholder="42.5" className="tabular-nums" />
                </Field>
                <Field label="Trip date" htmlFor="mile-date">
                  <Input id="mile-date" type="date" value={mile.tripDate} max={p.today} onChange={(e) => setMile({ ...mile, tripDate: e.target.value })} />
                </Field>
              </div>
              <Field label="Business purpose" htmlFor="mile-purpose">
                <Input id="mile-purpose" value={mile.purpose} onChange={(e) => setMile({ ...mile, purpose: e.target.value })} placeholder="e.g. Drove samples from the warehouse to the venue" />
              </Field>
              {mileError ? <FormMessage>{mileError}</FormMessage> : null}
              <Button
                variant="outline"
                disabled={pending || !mile.km.trim() || !mile.purpose.trim()}
                onClick={() =>
                  start(async () => {
                    setMileError(undefined);
                    const res = await addMileageAction(p.bookingId, mile);
                    if (!res.ok) return setMileError(res.error);
                    toast.success(res.message ?? "Mileage recorded");
                    setMile({ km: "", tripDate: p.shiftDate, purpose: "" });
                    router.refresh();
                  })
                }
              >
                Add mileage
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Mileage isn&apos;t switched on for this project. Turn it on, with a rate per km, under{" "}
              <Link href={`/dashboard/projects/${p.projectId}/setup`} className="underline underline-offset-2">
                Setup
              </Link>{" "}
              → Allowances, mileage &amp; bonuses.
            </p>
          )}
        </div>

        <form
          ref={receiptForm}
          className="grid gap-3 border-t pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            fd.set("bookingId", p.bookingId);
            start(async () => {
              setReceiptError(undefined);
              try {
                await uploadWithFile(`/api/projects/${p.projectId}/reimbursements`, { for: "project_receipt", id: p.projectId }, fd, "Couldn't record the reimbursement.");
              } catch (err) {
                return setReceiptError(err instanceof Error ? err.message : "Couldn't record the reimbursement.");
              }
              toast.success("Reimbursement recorded. It's waiting for approval under the project's Allowances & bonuses.");
              receiptForm.current?.reset();
              router.refresh();
            });
          }}
        >
          <h3 className="text-sm font-semibold">Add a reimbursement from a receipt they sent</h3>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Purchase date" htmlFor="rb-date">
              <Input id="rb-date" name="purchaseDate" type="date" defaultValue={p.shiftDate <= p.today ? p.shiftDate : p.today} max={p.today} required />
            </Field>
            <Field label="Total paid ($)" htmlFor="rb-amount" hint="Including any tax on the receipt.">
              <Input id="rb-amount" name="amount" inputMode="decimal" placeholder="23.45" required className="tabular-nums" />
            </Field>
          </div>
          <Field label="Store or vendor" htmlFor="rb-vendor">
            <Input id="rb-vendor" name="vendor" placeholder="e.g. Staples" required />
          </Field>
          <Field label="What was it for?" htmlFor="rb-desc">
            <Textarea id="rb-desc" name="description" rows={2} placeholder="e.g. Ice for the sampling cooler, approved by Sam" required />
          </Field>
          <Field label="Receipt" htmlFor="rb-file" hint="The photo or PDF they sent you.">
            <Input id="rb-file" name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required />
          </Field>
          {receiptError ? <FormMessage>{receiptError}</FormMessage> : null}
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? "Saving…" : "Add reimbursement"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
