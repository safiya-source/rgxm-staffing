import { expect, test } from "@playwright/test";
import { demoDate } from "../src/lib/demo-dates";
import { pool, signInAsTeam } from "./helpers";


test("PM builds a project: details, location, requirement, then a run of shifts", async ({ page }) => {
  const code = `E2E-${Date.now() % 1_000_000}`;
  await signInAsTeam(page, "pm");

  await page.goto("/dashboard/projects/new");
  await page.getByLabel("Project name").fill("E2E Pop-up");
  await page.getByLabel("Project code").fill(code);
  await page.getByLabel("Client", { exact: true }).selectOption("__new");
  await page.getByLabel("New client name").fill("E2E Client");
  await page.getByLabel("Start date").fill("2026-12-10");
  await page.getByLabel("End date").fill("2026-12-12");
  await page.getByLabel("Staffing budget").fill("5000");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: /E2E Pop-up/ })).toBeVisible();
  await expect(page.getByText("Setup checklist")).toBeVisible();

  // Location
  await page.getByRole("link", { name: "Setup", exact: true }).click();
  await page.getByRole("button", { name: "Add location" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Union Station");
  await page.getByRole("button", { name: "Save location" }).click();
  await expect(page.getByText("Union Station")).toBeVisible();

  // Requirement
  await page.getByRole("button", { name: "Add requirement" }).click();
  await page.getByLabel("People").fill("4");
  await page.getByLabel("Default hourly rate (CAD)").fill("25");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("cell", { name: "Brand Ambassador" })).toBeVisible();

  // Shifts: 3 days, overnight on purpose to check the "next day" handling.
  await page.getByRole("link", { name: "Shifts", exact: true }).click();
  await page.getByRole("button", { name: "Create shifts" }).click();
  await page.getByLabel("From requirement").selectOption({ index: 1 });
  await page.getByLabel("First date").fill("2026-12-10");
  await page.getByLabel("Last date").fill("2026-12-12");
  await page.getByLabel("Start time").fill("20:00");
  await page.getByLabel("End time").fill("02:00");
  await expect(page.getByText("Ends the next day")).toBeVisible();
  await expect(page.getByText(/3 shifts · 12 positions · 72h scheduled · est\. \$1,800\.00/)).toBeVisible();
  await page.getByRole("button", { name: "Create 3 shifts" }).click();
  await expect(page.getByText("Created 3 shifts.")).toBeVisible();
  await expect(page.getByText("+1 day").first()).toBeVisible();
  await expect(page.locator("[data-slot=badge]", { hasText: "0/4 filled" })).toHaveCount(3);

  // Overview reflects positions and cost against budget.
  await page.getByRole("link", { name: "Overview", exact: true }).last().click();
  await expect(page.getByText("Scheduled positions")).toBeVisible();
  await expect(page.getByText("36% of $5,000.00 budget")).toBeVisible();

  const { rows } = await pool.query(
    "select s.starts_at from shifts s join projects p on p.id = s.project_id where p.code = $1 order by s.starts_at limit 1",
    [code],
  );
  expect((rows[0].starts_at as Date).toISOString()).toBe("2026-12-11T01:00:00.000Z"); // 8pm EST
});

test("schedule calendar shows seeded Cadbury shifts with coverage", async ({ page }) => {
  await signInAsTeam(page, "coordinator");
  // Demo dates move forward with today's date (src/lib/demo-dates.ts).
  await page.goto(`/dashboard/schedule?view=week&date=${demoDate("2026-11-12")}`);
  await expect(page.getByRole("heading", { name: /^[A-Z][a-z]{2} \d{1,2} – [A-Z][a-z]{2} \d{1,2}, \d{4}$/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /10:00am BA \d+\/10/ }).first()).toBeVisible();
  await page.getByRole("link", { name: "month" }).click();
  await expect(page.getByRole("heading", { name: /^[A-Z][a-z]+ \d{4}$/ })).toBeVisible();
});

test("clicking a shift on the schedule opens only that shift", async ({ page }) => {
  await signInAsTeam(page, "coordinator");
  await page.goto(`/dashboard/schedule?view=week&date=${demoDate("2026-11-12")}`);
  await page.getByRole("link", { name: /10:00am BA \d+\/10/ }).first().click();
  await expect(page).toHaveURL(/\/dashboard\/staffing\/[0-9a-f-]+\?shift=[0-9a-f-]+/);
  const selected = page.getByRole("region", { name: "Selected shift" });
  await expect(selected).toBeVisible();
  // Just this shift: no tabs for every role/location, and one shift column on the board.
  await expect(page.getByRole("navigation", { name: "Staffing requests" })).toHaveCount(0);
  await expect(page.getByText(/positions confirmed across 1 shift$/)).toBeVisible();
  await expect(selected.getByRole("link", { name: "Edit shift details (time, spots, rate)" })).toBeVisible();
  // …with a way back to every shift for the role.
  await selected.getByRole("link", { name: /See all \d+ shifts for this role/ }).click();
  await expect(page.getByRole("navigation", { name: "Staffing requests" })).toBeVisible();
});

test("a shift's edit link opens its editor on the Shifts tab", async ({ page }) => {
  await signInAsTeam(page, "coordinator");
  const { rows } = await pool.query("select s.id, s.project_id from shifts s join projects p on p.id = s.project_id where p.name = 'Cadbury Sampling Activation' and s.status <> 'cancelled' order by s.starts_at limit 1");
  await page.goto(`/dashboard/projects/${rows[0].project_id}/shifts?edit=${rows[0].id}`);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("heading", { name: /edit shift/i })).toBeVisible();
});

test("finance can view projects but not create or edit them", async ({ page }) => {
  await signInAsTeam(page, "finance");
  await page.goto("/dashboard/projects");
  await expect(page.getByRole("link", { name: "Cadbury Sampling Activation" })).toBeVisible();
  await expect(page.getByRole("link", { name: "New project" })).toHaveCount(0);
  await page.getByRole("link", { name: "Cadbury Sampling Activation" }).click();
  await expect(page.getByRole("button", { name: /Move to/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Shifts", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create shifts" })).toHaveCount(0);
});

test("a shift can be moved to another of the project's venues", async ({ page }) => {
  const { rows } = await pool.query("select id from projects where code = 'DEMO-TB-2612'");
  const { rows: locs } = await pool.query("select id from project_locations where project_id = $1 order by name", [rows[0].id]);
  // A shift of our own at the first venue, so the test doesn't depend on other specs.
  await pool.query(
    "insert into shifts (project_id, location_id, role, starts_at, ends_at, timezone, headcount, status) values ($1, $2, 'BA', $3, $4, 'America/Toronto', 1, 'open')",
    [rows[0].id, locs[0].id, `${demoDate("2026-12-04")}T15:00:00Z`, `${demoDate("2026-12-04")}T21:00:00Z`],
  );
  await signInAsTeam(page, "coordinator");
  await page.goto(`/dashboard/projects/${rows[0].id}/shifts`);
  await page.getByRole("button", { name: "Shift actions" }).first().click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const venue = page.getByRole("dialog").getByLabel("Venue");
  const current = await venue.inputValue();
  const other = await venue.locator("option").evaluateAll((opts, cur) => (opts as HTMLOptionElement[]).map((o) => o.value).find((v) => v !== cur), current);
  await venue.selectOption(other!);
  await expect(page.getByRole("dialog").getByText(/Moves this shift to the new venue/)).toBeVisible();
  await page.getByRole("button", { name: "Save shift" }).click();
  await expect(page.getByText("Shift updated.")).toBeVisible();
});

test("RGXM shares the team WhatsApp group with the people they tick", async ({ page }) => {
  const { rows } = await pool.query<{ project_id: string; staff_id: string; email: string; name: string }>(
    `select b.project_id, b.staff_id, s.email, coalesce(s.preferred_name, s.first_name) || ' ' || s.last_name as name
     from bookings b join staff_profiles s on s.id = b.staff_id
     where b.status in ('confirmed', 'completed') and s.is_demo order by b.starts_at desc limit 1`,
  );
  const target = rows[0]!;
  await pool.query("delete from whatsapp_invites where project_id = $1", [target.project_id]);
  await pool.query("update projects set whatsapp_group_url = null where id = $1", [target.project_id]);
  await signInAsTeam(page, "admin");
  await page.goto(`/dashboard/projects/${target.project_id}/comms`);
  await page.getByLabel("WhatsApp group invite link").fill("https://wa.me/123");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText(/Paste the group's invite link/)).toBeVisible();
  await page.getByLabel("WhatsApp group invite link").fill("https://chat.whatsapp.com/DemoGroupLink12345");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Group link saved. Now choose who to invite.")).toBeVisible();
  const since = new Date(Date.now() - 1000);
  await page.getByLabel(`Select ${target.name}`).check();
  await page.getByRole("button", { name: "Send group link to 1" }).click();
  await expect(page.getByText("Group link sent to 1 person by email and in Crew.")).toBeVisible();
  await expect(page.getByRole("list", { name: "People booked on this project" }).getByText(/Invited /).first()).toBeVisible();
  // They get an email with the link.
  for (let i = 0; i < 40; i++) {
    const { rows: mail } = await pool.query("select body_text from notification_deliveries where lower(to_address) = lower($1) and created_at >= $2 and body_text like '%chat.whatsapp.com/DemoGroupLink12345%'", [target.email, since]);
    if (mail.length) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("No WhatsApp invite email was sent");
});
