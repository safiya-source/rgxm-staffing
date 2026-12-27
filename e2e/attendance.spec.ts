import { devices, expect, test } from "@playwright/test";
import { pool, signInAsTeam, signInWithMagicLink } from "./helpers";

// M4 acceptance: check-in/out on the phone, staff submits hours, Team Lead verifies,
// PM approves; separation of duties holds throughout.
test.describe.configure({ mode: "serial" });

const LOCATION = "E2E Pop-up (geofenced)";

/** Retire this spec's shifts and bookings (cancelled rows don't count toward double-booking or staffing screens). */
async function retireTestShifts() {
  await pool.query(
    `update bookings set status = 'cancelled', cancel_reason = 'E2E reset', cancelled_at = now()
      where status in ('confirmed', 'completed') and shift_id in (select s.id from shifts s join project_locations l on l.id = s.location_id where l.name = $1)`,
    [LOCATION],
  );
  await pool.query("update shifts set status = 'cancelled' where location_id in (select id from project_locations where name = $1) and status <> 'cancelled'", [LOCATION]);
}

test.afterAll(retireTestShifts);

async function setUpLiveShift() {
  const projectId = (await pool.query("select id from projects where code = 'DEMO-CAD-2611'")).rows[0].id as string;
  const staff = async (email: string) => (await pool.query("select id from staff_profiles where email = $1", [email])).rows[0].id as string;
  const [jordan, priya] = [await staff("ba.demo@rgxm-demo.test"), await staff("tl.demo@rgxm-demo.test")];

  await retireTestShifts();

  let location = (await pool.query("select id from project_locations where project_id = $1 and name = $2", [projectId, LOCATION])).rows[0]?.id as string | undefined;
  if (!location) {
    location = (
      await pool.query(
        `insert into project_locations (project_id, name, address, city, province, timezone, latitude, longitude, geofence_meters, require_location_at_check_in)
         values ($1, $2, '220 Yonge St', 'Toronto', 'ON', 'America/Toronto', 43.6544, -79.3807, 200, true) returning id`,
        [projectId, LOCATION],
      )
    ).rows[0].id as string;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const ids: Record<string, string> = {};
    for (const [role, staffId, rate] of [
      ["BA", jordan, 2500],
      ["TL", priya, 3000],
    ] as const) {
      const shift = (
        await client.query(
          `insert into shifts (project_id, location_id, role, starts_at, ends_at, timezone, rate_cents, status, instructions)
           values ($1, $2, $3, date_trunc('minute', now()) - interval '60 minutes', date_trunc('minute', now()) + interval '3 hours', 'America/Toronto', $4, 'filled', 'E2E attendance')
           returning id, starts_at, ends_at`,
          [projectId, location, role, rate],
        )
      ).rows[0];
      ids[role] = (
        await client.query(
          `insert into bookings (shift_id, staff_id, project_id, role, starts_at, ends_at, status, agreed_rate_cents, offered_rate_cents, rate_source, confirmed_at)
           values ($1, $2, $3, $4, $5, $6, 'confirmed', $7, $7, 'shift', now()) returning id`,
          [shift.id, staffId, projectId, role, shift.starts_at, shift.ends_at, rate],
        )
      ).rows[0].id as string;
    }
    await client.query("commit");
    return { projectId, ba: ids.BA!, tl: ids.TL! };
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

test("check-in/out → submit hours → Team Lead verifies → PM approves", async ({ browser }) => {
  test.setTimeout(180_000);
  const { ba: baBooking, tl: tlBooking } = await setUpLiveShift();

  // 1. Jordan checks in and out from home. The phone reports a position ~1 km from the venue.
  const baCtx = await browser.newContext({ ...devices["Pixel 7"], geolocation: { latitude: 43.6629, longitude: -79.3957 }, permissions: ["geolocation"] });
  const ba = await baCtx.newPage();
  await signInWithMagicLink(ba, "ba.demo@rgxm-demo.test");
  await ba.goto("/portal");
  await expect(ba.getByText(LOCATION)).toBeVisible();
  await expect(ba.getByText(/only taken at that moment/)).toBeVisible();
  await ba.getByRole("button", { name: "Check in" }).click();
  // First time on this device: the purpose and retention are explained before the browser asks.
  await expect(ba.getByText(/never tracked in the background/i)).toBeVisible();
  await ba.getByRole("button", { name: "Continue" }).click();
  await expect(ba.getByText("You're checked in. Have a great shift!")).toBeVisible();
  await expect(ba.getByText(/away from the venue/)).toBeVisible();
  await expect(ba.getByText(/^Checked in at/)).toBeVisible();

  const ev = await pool.query("select method, within_geofence, latitude from attendance_events where booking_id = $1", [baBooking]);
  expect(ev.rows).toEqual([{ method: "self", within_geofence: false, latitude: 43.6629 }]);

  await ba.getByRole("button", { name: "Check out" }).click();
  await expect(ba.getByText("Checked out. Please review your hours.")).toBeVisible();

  // 2. Jordan reviews hours on the shift page: adds a break and submits.
  await ba.goto(`/portal/shifts/${baBooking}`);
  await expect(ba.getByLabel("Started")).not.toHaveValue("");
  // Let the form finish hydrating before typing, or React can reset the field.
  await ba.waitForLoadState("networkidle");
  // Submitting the times exactly as recorded needs no reason; here Jordan arrived on time but checked in late.
  const scheduledStart = (await pool.query("select to_char(starts_at at time zone 'America/Toronto', 'HH24:MI') t from bookings where id = $1", [baBooking])).rows[0].t as string;
  const checkout = await ba.getByLabel("Finished").inputValue();
  if (checkout === scheduledStart) throw new Error("unexpected: check-out equals scheduled start");
  await ba.getByLabel("Started").fill(scheduledStart);
  await ba.getByRole("button", { name: "Submit hours" }).click();
  await expect(ba.getByText("Tell us briefly why the times changed.")).toBeVisible();
  await ba.getByLabel("Why did the times change?").fill("Was on site at the start, forgot to tap in");
  await ba.getByLabel("Note for RGXM (optional)").fill("Left early, agreed with Priya.");
  await ba.getByRole("button", { name: "Submit hours" }).click();
  await expect(ba.getByText("Hours submitted. Thanks!")).toBeVisible();
  await expect(ba.getByText("Submitted for review.", { exact: false })).toBeVisible();

  // 3. Priya (Team Lead) sees Jordan on her team; her own shift isn't there (no self-verification).
  const tlCtx = await browser.newContext({ ...devices["Pixel 7"] });
  const tl = await tlCtx.newPage();
  await signInWithMagicLink(tl, "tl.demo@rgxm-demo.test");
  await tl.goto("/portal");
  await tl.getByRole("link", { name: /My team/ }).click();
  const card = tl.getByTestId("team-member").filter({ hasText: "Jordan Lee" }).filter({ hasText: LOCATION });
  await expect(card).toBeVisible();
  await expect(card.getByText("Outside venue radius")).toBeVisible();
  await expect(card.getByText("Times corrected")).toBeVisible();
  expect(await tl.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(tl.getByTestId("team-member").filter({ hasText: "Priya Shah" })).toHaveCount(0);
  await card.getByRole("button", { name: "Verify hours" }).click();
  await tl.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(tl.getByText("Verified and sent to RGXM for approval.")).toBeVisible();

  // Priya's own hours: a Team Lead can't verify themselves, and no AM is on this shift.
  await tl.goto(`/portal/shifts/${tlBooking}`);
  await expect(tl.getByRole("button", { name: "Check in" })).toBeVisible();

  // 4. The shift ends (simulated), then the PM approves Jordan's hours.
  await pool.query("update shifts set ends_at = date_trunc('minute', now()) - interval '1 minute' where id = (select shift_id from bookings where id = $1)", [baBooking]);
  const pm = await (await browser.newContext()).newPage();
  await signInAsTeam(pm, "pm");
  await pm.goto("/dashboard/timesheets");
  await pm.goto(`/dashboard/timesheets/${baBooking}`);
  await expect(pm.getByText("Verified by supervisor").first()).toBeVisible();
  await pm.getByRole("button", { name: "Approve" }).click();
  await expect(pm.getByText(/approved/i).first()).toBeVisible();
  await expect
    .poll(async () => (await pool.query("select t.status, b.status as booking from timesheets t join bookings b on b.id = t.booking_id where t.booking_id = $1", [baBooking])).rows[0])
    .toEqual({ status: "approved", booking: "completed" });
  // Actual (check-in/out) and payable hours are stored separately; the staff correction is in the adjustment history.
  const ts = (await pool.query("select actual_minutes, payable_minutes from timesheets where booking_id = $1", [baBooking])).rows[0];
  expect(ts.payable_minutes).toBeGreaterThanOrEqual(60);
  expect(ts.actual_minutes).toBeLessThan(ts.payable_minutes);
  const adj = await pool.query("select field, stage, reason from timesheet_adjustments a join timesheets t on t.id = a.timesheet_id where t.booking_id = $1", [baBooking]);
  expect(adj.rows).toContainEqual({ field: "worked_start", stage: "staff_correction", reason: "Was on site at the start, forgot to tap in" });

  // Approval created the payable at the agreed rate ($25/h).
  // Base pay is minutes × rate; HST is added on top only if the contractor is GST/HST-registered.
  const payable = (
    await pool.query(
      "select status, rate_cents, base_cents::int, tax_cents::int, total_cents::int, payable_minutes from payable_items where timesheet_id = (select id from timesheets where booking_id = $1)",
      [baBooking],
    )
  ).rows[0];
  expect(payable).toMatchObject({ status: "pending", rate_cents: 2500, payable_minutes: ts.payable_minutes });
  expect(payable.base_cents).toBe(Math.floor((ts.payable_minutes * 2500 + 30) / 60));
  expect(payable.total_cents).toBe(payable.base_cents + payable.tax_cents);

  // Every change on the way is in the history: staff edit, supervisor verification, approval.
  const hist = await pool.query(
    "select a.action from audit_log a join timesheets t on t.id::text = a.entity_id::text where t.booking_id = $1 order by a.created_at",
    [baBooking],
  );
  expect(hist.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["timesheet.submitted", "timesheet.supervisor_verified", "timesheet.approved"]));

  // 5. Jordan sees the approved hours.
  await ba.goto(`/portal/shifts/${baBooking}`);
  await expect(ba.getByText(/Approved for/)).toBeVisible();
});

test("approval isn't offered before the shift ends", async ({ browser }) => {
  // Separation of duties (no approving your own or a supervised-by-you timesheet) is covered in tests/db/attendance.test.ts.
  const { ba } = await setUpLiveShift();
  const page = await (await browser.newContext()).newPage();
  await signInAsTeam(page, "coordinator");
  await page.goto(`/dashboard/timesheets/${ba}`);
  await expect(page.getByText("Jordan Lee").first()).toBeVisible();
  // Shift hasn't ended yet, so approval isn't offered to anyone.
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
});

test("an offline check-in is kept on the phone and syncs when back online", async ({ browser }) => {
  const { ba: booking } = await setUpLiveShift();
  const ctx = await browser.newContext({ ...devices["Pixel 7"], geolocation: { latitude: 43.6544, longitude: -79.3807 }, permissions: ["geolocation"] });
  const page = await ctx.newPage();
  await signInWithMagicLink(page, "ba.demo@rgxm-demo.test");
  await page.goto("/portal");
  await expect(page.getByRole("button", { name: "Check in" })).toBeVisible();

  await ctx.setOffline(true);
  await page.getByRole("button", { name: "Check in" }).click();
  // The location explanation shows once per device; checking in without location is always allowed.
  await page.getByRole("button", { name: "Check in without location" }).click();
  await expect(page.getByText("Saved on this phone. Waiting to sync.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check out" })).toBeVisible();
  expect((await pool.query("select count(*)::int n from attendance_events where booking_id = $1", [booking])).rows[0].n).toBe(0);

  await ctx.setOffline(false);
  await expect(page.getByText("Check-in synced.")).toBeVisible();
  await expect(page.getByText("Saved on this phone. Waiting to sync.")).toHaveCount(0);
  const ev = await pool.query("select type, within_geofence, client_event_id is not null as has_client_id from attendance_events where booking_id = $1", [booking]);
  // No location shared: recorded and flagged for manual review, never rejected.
  expect(ev.rows).toEqual([{ type: "check_in", within_geofence: false, has_client_id: true }]);
});

test("Timesheets list: Edit opens the adjust card and Approve approves that row", async ({ page }) => {
  const projectId = (await pool.query("select id from projects where code = 'DEMO-CAD-2611'")).rows[0].id as string;
  const jordan = (await pool.query("select id from staff_profiles where email = 'ba.demo@rgxm-demo.test'")).rows[0].id as string;
  await retireTestShifts();
  let location = (await pool.query("select id from project_locations where project_id = $1 and name = $2", [projectId, LOCATION])).rows[0]?.id as string | undefined;
  if (!location) {
    location = (await pool.query("insert into project_locations (project_id, name, timezone) values ($1, $2, 'America/Toronto') returning id", [projectId, LOCATION])).rows[0].id as string;
  }
  // A shift that ended an hour ago, with hours already submitted.
  const shift = (
    await pool.query(
      `insert into shifts (project_id, location_id, role, starts_at, ends_at, timezone, rate_cents, status)
       values ($1, $2, 'BA', date_trunc('minute', now()) - interval '5 hours', date_trunc('minute', now()) - interval '1 hour', 'America/Toronto', 2500, 'filled') returning id, starts_at, ends_at`,
      [projectId, location],
    )
  ).rows[0];
  const booking = (
    await pool.query(
      `insert into bookings (shift_id, staff_id, project_id, role, starts_at, ends_at, status, agreed_rate_cents, offered_rate_cents, rate_source, confirmed_at)
       values ($1, $2, $3, 'BA', $4, $5, 'confirmed', 2500, 2500, 'shift', now()) returning id`,
      [shift.id, jordan, projectId, shift.starts_at, shift.ends_at],
    )
  ).rows[0].id as string;
  await pool.query(
    `insert into timesheets (booking_id, staff_id, project_id, shift_id, status, worked_start, worked_end, submitted_at) values ($1, $2, $3, $4, 'submitted', $5, $6, now())`,
    [booking, jordan, projectId, shift.id, shift.starts_at, shift.ends_at],
  );

  await signInAsTeam(page, "pm");
  await page.goto(`/dashboard/timesheets?project=${projectId}`);
  await page.getByRole("link", { name: "Edit Jordan Lee's timesheet" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/timesheets/${booking}#adjust$`));
  await expect(page.getByRole("heading", { name: "Adjust worked time" })).toBeVisible();

  await page.goto(`/dashboard/timesheets?project=${projectId}`);
  await page.getByRole("button", { name: "Approve Jordan Lee's hours" }).click();
  await expect(page.getByText("Approved Jordan Lee's hours.")).toBeVisible();
  const t = (await pool.query("select status, payable_minutes from timesheets where booking_id = $1", [booking])).rows[0];
  expect(t).toEqual({ status: "approved", payable_minutes: 240 });
});

test("RGXM adds mileage and a reimbursement from a receipt on the timesheet", async ({
  page,
}) => {
  const { rows } = await pool.query(
    `select b.id, b.staff_id, b.project_id from bookings b join projects p on p.id = b.project_id
      where p.code = 'DEMO-ORE-2610' and b.status in ('confirmed', 'completed') order by b.starts_at limit 1`,
  );
  const booking = rows[0] as {
    id: string;
    staff_id: string;
    project_id: string;
  };
  // Mileage on at $0.73/km for this test; the project's own setting is put back afterwards.
  const before = (
    await pool.query(
      "select mileage_enabled, mileage_rate from project_compensation_settings where project_id = $1",
      [booking.project_id],
    )
  ).rows[0] as { mileage_enabled: boolean; mileage_rate: string } | undefined;
  await pool.query(
    `insert into project_compensation_settings (project_id, mileage_enabled, mileage_rate) values ($1, true, 0.73)
     on conflict (project_id) do update set mileage_enabled = true, mileage_rate = 0.73`,
    [booking.project_id],
  );
  try {
    const startedAt = new Date();
    await signInAsTeam(page, "coordinator");
    await page.goto(`/dashboard/timesheets/${booking.id}`);
    const card = page.locator("#extras");
    await expect(
      card.getByText("Mileage & expenses for this shift"),
    ).toBeVisible();

    await card.getByLabel("Kilometres").fill("12.5");
    await expect(
      card.getByText(/\$0\.73\/km on this project · \$9\.1\d/),
    ).toBeVisible();
    await card
      .getByLabel("Business purpose")
      .fill("Drove samples from the warehouse");
    await card.getByRole("button", { name: "Add mileage" }).click();
    await expect(page.getByText(/Mileage recorded/)).toBeVisible();
    await expect(
      card
        .getByRole("list", { name: "Recorded for this shift" })
        .getByText("12.5 km · Drove samples from the warehouse").first(),
    ).toBeVisible();

    await card.getByLabel("Total paid ($)").fill("18.20");
    await card.getByLabel("Store or vendor").fill("Shoppers");
    await card
      .getByLabel("What was it for?")
      .fill("Batteries for the demo scale");
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("receipt"),
    ]);
    await card
      .getByLabel("Receipt")
      .setInputFiles({
        name: "receipt.png",
        mimeType: "image/png",
        buffer: png,
      });
    await card.getByRole("button", { name: "Add reimbursement" }).click();
    await expect(page.getByText(/Reimbursement recorded/)).toBeVisible();
    const list = card.getByRole("list", { name: "Recorded for this shift" });
    await expect(list.getByText("Reimbursement · $18.20").first()).toBeVisible();
    await expect(
      list.getByRole("link", { name: "View receipt" }).first(),
    ).toBeVisible();
    await expect(
      card.getByRole("link", { name: "Approve on Allowances & bonuses →" }),
    ).toBeVisible();

    const items = (
      await pool.query(
        "select category, amount_cents::int, status, staff_id from compensation_items where booking_id = $1 and category in ('mileage', 'reimbursement') and requested_at >= $2 order by category",
        [booking.id, startedAt],
      )
    ).rows;
    expect(items).toEqual([
      expect.objectContaining({
        category: "mileage",
        status: "pending",
        staff_id: booking.staff_id,
      }),
      {
        category: "reimbursement",
        amount_cents: 1820,
        status: "pending",
        staff_id: booking.staff_id,
      },
    ]);
  } finally {
    if (before)
      await pool.query(
        "update project_compensation_settings set mileage_enabled = $2, mileage_rate = $3 where project_id = $1",
        [booking.project_id, before.mileage_enabled, before.mileage_rate],
      );
    else
      await pool.query(
        "delete from project_compensation_settings where project_id = $1",
        [booking.project_id],
      );
  }
});
