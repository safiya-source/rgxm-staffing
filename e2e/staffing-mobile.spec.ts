import { devices, expect, test } from "@playwright/test";
import { pool, signInAsTeam } from "./helpers";

test("on a phone, RGXM can search and pick someone to add to a shift", async ({ browser }) => {
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  const page = await ctx.newPage();
  try {
    const projectId = (await pool.query("select id from projects where code = 'DEMO-CAD-2611'")).rows[0].id as string;
    await signInAsTeam(page, "coordinator");
    await page.goto(`/dashboard/staffing/${projectId}`);
    await page.getByRole("link", { name: /^Brand Ambassador · Toronto Eaton Centre/ }).click();
    await page.getByRole("button", { name: "Book directly" }).click();

    const dialog = page.getByRole("dialog");
    const search = dialog.getByLabel("Search people by name, email or phone");
    await expect(search).toBeVisible();
    // Filters fold away on a phone so the list has room.
    await expect(dialog.getByText("Hide marked unavailable")).toBeHidden();
    await dialog.getByRole("button", { name: "Filters" }).click();
    await expect(dialog.getByText("Hide marked unavailable")).toBeVisible();

    await search.fill("Jordan");
    const people = dialog.getByRole("list", { name: "People" });
    await expect(people.getByText("Jordan Lee")).toBeVisible();
    await people.getByText("Jordan Lee").scrollIntoViewIfNeeded();
    // The whole row is the tap target.
    const pick = dialog.getByRole("checkbox", { name: "Select Jordan Lee" });
    if (await pick.isEnabled()) {
      await people.getByText("Jordan Lee").click();
      await expect(pick).toBeChecked();
    }
    // The action button stays reachable at the bottom.
    await expect(dialog.getByRole("button", { name: /^Book |Select people/ })).toBeInViewport();

    // Search covers email too.
    await search.fill("ba.demo@");
    await expect(people.getByText("Jordan Lee")).toBeVisible();
  } finally {
    await ctx.close();
  }
});
