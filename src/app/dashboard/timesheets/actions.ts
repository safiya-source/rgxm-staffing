"use server";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { isIsoDate, isLocalTime, shiftInstants, zonedToUtc } from "@/lib/time";
import { runAction, UserFacingError } from "@/server/actions";
import { SeparationOfDutiesError } from "@/server/authz/permissions";
import { db } from "@/server/db";
import { bookings, shifts } from "@/server/db/schema";
import * as a from "@/server/domain/attendance";
import { CompensationError, recordCompensation } from "@/server/domain/compensation";
import * as pay from "@/server/domain/payments";
import { kickOutbox } from "@/server/notify/run";
import { authorizeProject, ForbiddenError } from "@/server/session";

const uuid = z.string().uuid();

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof a.AttendanceError || err instanceof SeparationOfDutiesError) throw new UserFacingError(err.message);
    throw err;
  }
}

async function bookingContext(bookingId: string) {
  const [row] = await db
    .select({ projectId: bookings.projectId, timezone: shifts.timezone })
    .from(bookings)
    .innerJoin(shifts, eq(shifts.id, bookings.shiftId))
    .where(eq(bookings.id, uuid.parse(bookingId)));
  if (!row) throw new ForbiddenError("Shift not found.");
  return row;
}

function refresh(bookingId?: string) {
  revalidatePath("/dashboard/timesheets", "layout");
  if (bookingId) revalidatePath(`/dashboard/timesheets/${bookingId}`);
}

/** Local date + start/end times (end ≤ start rolls to the next day) → instants in the shift's time zone. Not exported: every export here is a server action. */
function parseWorkedTimes(date: string, start: string, end: string, timeZone: string) {
  if (!isIsoDate(date) || !isLocalTime(start) || !isLocalTime(end)) throw new UserFacingError("Check the date and times.");
  if (start === end) throw new UserFacingError("The finish time must be after the start time.");
  const { startsAt, endsAt } = shiftInstants(date, start, end, timeZone);
  return { workedStart: startsAt, workedEnd: endsAt };
}

export async function adjustTimesAction(bookingId: string, input: { date: string; start: string; end: string; breakMinutes: number; reason: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("timesheet.prepare", ctx.projectId);
    const times = parseWorkedTimes(input.date, input.start, input.end, ctx.timezone);
    await guard(async () => {
      const t = await a.ensureTimesheet(db, bookingId);
      await a.rgxmAdjust(viewer.userId, t.id, { ...times, breakMinutes: Number(input.breakMinutes) }, input.reason);
    });
    refresh(bookingId);
    return { ok: true, message: "Times updated. The change is recorded with your reason." };
  });
}

export async function recordAttendanceAction(bookingId: string, input: { type: "check_in" | "check_out"; date: string; time: string; note: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("timesheet.prepare", ctx.projectId);
    if (!isIsoDate(input.date) || !isLocalTime(input.time)) throw new UserFacingError("Check the date and time.");
    const occurredAt = zonedToUtc(input.date, input.time, ctx.timezone);
    await guard(() => a.recordAttendance({ kind: "rgxm", userId: viewer.userId }, bookingId, { type: z.enum(["check_in", "check_out"]).parse(input.type), occurredAt, note: input.note }));
    refresh(bookingId);
    return { ok: true, message: input.type === "check_in" ? "Check-in recorded." : "Check-out recorded." };
  });
}

export async function sendBackAction(bookingId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("timesheet.prepare", ctx.projectId);
    await guard(async () => {
      const t = await a.ensureTimesheet(db, bookingId);
      await a.sendBack({ kind: "rgxm", userId: viewer.userId }, t.id, reason);
    });
    kickOutbox();
    refresh(bookingId);
    return { ok: true, message: "Sent back. They've been asked to check their hours." };
  });
}

export async function approveAction(bookingId: string, input: { payableMinutes?: number; reason?: string } = {}): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("timesheet.approve", ctx.projectId);
    await guard(async () => {
      const t = await a.ensureTimesheet(db, bookingId);
      await a.approveTimesheet(viewer.userId, t.id, input);
    });
    kickOutbox();
    refresh(bookingId);
    return { ok: true, message: "Hours approved." };
  });
}

export async function bulkApproveAction(bookingIds: string[]): Promise<ActionResult> {
  return runAction(async () => {
    const ids = z.array(uuid).min(1).max(200).parse(bookingIds);
    let ok = 0;
    const problems: string[] = [];
    for (const id of ids) {
      const ctx = await bookingContext(id);
      const viewer = await authorizeProject("timesheet.approve", ctx.projectId);
      try {
        const t = await a.ensureTimesheet(db, id);
        await a.approveTimesheet(viewer.userId, t.id);
        ok++;
      } catch (err) {
        if (err instanceof a.AttendanceError || err instanceof SeparationOfDutiesError) problems.push(err.message);
        else throw err;
      }
    }
    kickOutbox();
    refresh();
    if (!ok) return { ok: false, error: [...new Set(problems)].join(" ") };
    return { ok: true, message: `Approved ${ok}.${problems.length ? ` ${problems.length} need attention: ${[...new Set(problems)].join(" ")}` : ""}` };
  });
}

export async function correctAction(bookingId: string, input: { payableMinutes: number; reason: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("timesheet.correct_after_approval", ctx.projectId);
    await guard(async () => {
      const t = await a.ensureTimesheet(db, bookingId);
      await a.correctApprovedTimesheet(viewer.userId, t.id, { payableMinutes: Number(input.payableMinutes), reason: input.reason });
    });
    kickOutbox();
    refresh(bookingId);
    return { ok: true, message: "Correction recorded." };
  });
}

export async function markNoShowAction(bookingId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("booking.confirm", ctx.projectId);
    await guard(() => a.markNoShow(viewer.userId, bookingId, reason));
    refresh(bookingId);
    return { ok: true, message: "Marked as a no-show." };
  });
}

/** Parses "32.50" or "$32.50" into cents. Not exported: every export here is a server action. */
function dollars(v: string) {
  const m = /^\$?(\d{1,4})(?:\.(\d{1,2}))?$/.exec(v.trim().replace(/,/g, ""));
  if (!m) throw new UserFacingError("Enter an amount like 32.50.");
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}

/** Changes this shift's hourly rate (before payment it's corrected; afterwards it's paid as an adjustment). */
export async function changeRateAction(bookingId: string, input: { rate: string; reason: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("compensation.record", ctx.projectId);
    let res: pay.RateChangeResult;
    try {
      res = await pay.changeShiftRate(viewer.userId, bookingId, { rateCents: dollars(input.rate), reason: input.reason });
    } catch (err) {
      if (err instanceof pay.PaymentError || err instanceof SeparationOfDutiesError) throw new UserFacingError(err.message);
      throw err;
    }
    refresh(bookingId);
    revalidatePath("/dashboard/payments", "layout");
    const amt = `${res.amountCents < 0 ? "-" : ""}$${(Math.abs(res.amountCents) / 100).toFixed(2)}`;
    const message =
      res.mode === "rate"
        ? res.amountCents
          ? `Rate updated. Their pay for this shift changed by ${amt}.`
          : "Rate updated. Their pay is worked out at the new rate once the hours are approved."
        : res.mode === "batch"
          ? `These hours are already in a payment batch, so the difference (${amt}) was added to that batch as an adjustment.`
          : `These hours were already exported or paid, so the difference (${amt}) was added as an adjustment for their next payment.`;
    return { ok: true, message };
  });
}

/** Adds a bonus for this shift. It waits for approval like any bonus, then is paid with their next payment. */
export async function addBonusAction(bookingId: string, input: { amount: string; reason: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("compensation.record", ctx.projectId);
    const [b] = await db.select({ staffId: bookings.staffId }).from(bookings).where(eq(bookings.id, uuid.parse(bookingId)));
    try {
      await recordCompensation(viewer.userId, ctx.projectId, { category: "bonus", staffId: b!.staffId, bookingId, amount: input.amount.trim().replace(/^\$/, ""), reason: input.reason });
    } catch (err) {
      if (err instanceof CompensationError) throw new UserFacingError(err.message);
      if (err instanceof z.ZodError) throw new UserFacingError(err.issues[0]?.message ?? "Check the bonus.");
      throw err;
    }
    refresh(bookingId);
    revalidatePath(`/dashboard/projects/${ctx.projectId}/compensation`);
    return { ok: true, message: "Bonus recorded. It's waiting for approval under the project's Allowances & bonuses, then it's paid with their next payment." };
  });
}

export async function addMileageAction(bookingId: string, input: { km: string; tripDate: string; purpose: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await bookingContext(bookingId);
    const viewer = await authorizeProject("compensation.record", ctx.projectId);
    const [b] = await db.select({ staffId: bookings.staffId }).from(bookings).where(eq(bookings.id, uuid.parse(bookingId)));
    try {
      await recordCompensation(viewer.userId, ctx.projectId, { category: "mileage", staffId: b!.staffId, bookingId, km: input.km.trim(), tripDate: input.tripDate, businessPurpose: input.purpose });
    } catch (err) {
      if (err instanceof CompensationError) throw new UserFacingError(err.message);
      if (err instanceof z.ZodError) throw new UserFacingError(err.issues[0]?.message ?? "Check the mileage.");
      throw err;
    }
    refresh(bookingId);
    revalidatePath(`/dashboard/projects/${ctx.projectId}/compensation`);
    return { ok: true, message: "Mileage recorded. It's waiting for approval under the project's Allowances & bonuses, then it's paid with their next payment." };
  });
}
