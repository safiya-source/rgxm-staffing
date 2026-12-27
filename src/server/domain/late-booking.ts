// Booking people onto shifts long after they ended. Up to LATE_BOOKING_DAYS after a shift ends anyone
// who can confirm bookings can add people. After that only an admin can, with a reason, and only while
// no payment batch covering the shift's pay period has been exported: once that file has gone to the
// bank, new work for the period would be paid outside the run RGXM already sent.
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { utcToZoned } from "@/lib/time";
import { db, type Tx } from "@/server/db";
import { paymentBatches, paymentBatchItems, paymentExports, payableItems, payPeriods } from "@/server/db/schema";
import { getOrgSettings } from "@/server/settings";
import { payPeriodFor, type PayPeriodRule } from "./pay-rules";

/** People can be added up to this long after a shift ends (hired on the spot, entered afterwards). */
export const LATE_BOOKING_DAYS = 14;
export const lateBookingCutoff = (now = new Date()) => new Date(now.getTime() - LATE_BOOKING_DAYS * 24 * 60 * 60 * 1000);

export type LateShiftStatus = {
  /** e.g. "Dec 1–15, 2026" */
  periodLabel: string;
  /** Reference of the exported batch that covers the period, or null if none has been exported. */
  exportedBatch: string | null;
};

/**
 * For each shift that ended before the late-booking cutoff, its pay period and whether pay for that
 * period has already been exported. Shifts still inside the window aren't in the map.
 *
 * A period counts as exported when a batch that isn't void has gone out (status exported or paid, or a
 * live bank file) and either belongs to that pay period or has no period and contains a line dated in it.
 * Demo batches are ignored: exporting demo pay never locks real shifts.
 */
export async function lateShiftStatuses(
  tx: Tx | typeof db,
  shiftRows: { id: string; startsAt: Date; endsAt: Date; timezone: string }[],
  now = new Date(),
): Promise<Map<string, LateShiftStatus>> {
  const cutoff = lateBookingCutoff(now);
  const late = shiftRows.filter((s) => s.endsAt < cutoff);
  const out = new Map<string, LateShiftStatus>();
  if (!late.length) return out;
  const settings = await getOrgSettings();
  const rule = (settings.payPeriodRule as PayPeriodRule) ?? "semi_monthly";
  const cache = new Map<string, string | null>();
  for (const s of late) {
    // Same service date the payable will get (the shift's local start date).
    const period = payPeriodFor(utcToZoned(s.startsAt, s.timezone).date, rule);
    const key = `${period.startsOn}:${period.endsOn}`;
    if (!cache.has(key)) cache.set(key, await exportedBatchFor(tx, period));
    out.set(s.id, { periodLabel: period.label, exportedBatch: cache.get(key)! });
  }
  return out;
}

async function exportedBatchFor(tx: Tx | typeof db, period: { startsOn: string; endsOn: string }) {
  const wentOut = or(
    inArray(paymentBatches.status, ["exported", "paid"]),
    sql`exists (select 1 from ${paymentExports} e where e.batch_id = ${paymentBatches.id} and e.purpose = 'bank' and e.superseded_at is null)`,
  );
  const coversPeriod = or(
    sql`exists (select 1 from ${payPeriods} pp where pp.id = ${paymentBatches.payPeriodId} and pp.starts_on = ${period.startsOn} and pp.ends_on = ${period.endsOn})`,
    and(
      isNull(paymentBatches.payPeriodId),
      sql`exists (select 1 from ${paymentBatchItems} bi join ${payableItems} pi on pi.id = bi.payable_item_id
                  where bi.batch_id = ${paymentBatches.id} and bi.active and pi.service_date between ${period.startsOn} and ${period.endsOn})`,
    ),
  );
  const [row] = await tx
    .select({ reference: paymentBatches.reference })
    .from(paymentBatches)
    .where(and(ne(paymentBatches.status, "void"), eq(paymentBatches.isDemo, false), wentOut, coversPeriod))
    .limit(1);
  return row?.reference ?? null;
}
