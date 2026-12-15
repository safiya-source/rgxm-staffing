import { devices, expect, test, type Page } from "@playwright/test";
import { DEMO_PASSWORD, pool, signInAsTeam, signInWithMagicLink } from "./helpers";

test.describe.configure({ mode: "serial" });

/** A Face ID-style authenticator built into the browser (Chromium's WebAuthn test API). */
async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

test("an RGXM team member adds a passkey and signs in with it, no authenticator code", async ({ page }) => {
  const userId = (await pool.query("select id from users where email = 'coordinator@rgxm-demo.test'")).rows[0].id as string;
  await pool.query("delete from passkeys where user_id = $1", [userId]);
  await addVirtualAuthenticator(page);

  await signInAsTeam(page, "coordinator");
  await page.goto("/dashboard/settings/security");
  await page.getByRole("button", { name: "Set up Face ID / passkey" }).click();
  await expect(page.getByText(/Passkey added/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Your passkeys" }).getByRole("listitem")).toHaveCount(1);
  // Audited, and the person is told by email in case it wasn't them.
  await expect.poll(async () => (await pool.query("select count(*)::int n from audit_log where actor_id = $1 and action = 'auth.passkey_added'", [userId])).rows[0].n).toBeGreaterThan(0);
  await expect
    .poll(async () => (await pool.query("select count(*)::int n from notification_deliveries where to_address = 'coordinator@rgxm-demo.test' and subject like 'Passkey added%'")).rows[0].n)
    .toBeGreaterThan(0);

  // Signed out, one tap brings them back in.
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with Face ID or passkey" }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  // Clean up so other runs start without a passkey.
  await page.goto("/dashboard/settings/security");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /^Remove / }).click();
  await expect(page.getByRole("list", { name: "Your passkeys" })).toHaveCount(0);
});

test("a passkey that isn't registered is refused", async ({ page }) => {
  await addVirtualAuthenticator(page);
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with Face ID or passkey" }).click();
  await expect(page.getByText(/cancelled|recognise|didn't work/i)).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in/);
});

test("talent sets a password on their profile and signs in with it", async ({ browser }) => {
  const email = "ba.demo@rgxm-demo.test";
  const userId = (await pool.query("select id from users where lower(email) = $1", [email])).rows[0].id as string;
  await pool.query("delete from accounts where user_id = $1 and provider_id = 'credential'", [userId]);
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  const page = await ctx.newPage();
  try {
    await signInWithMagicLink(page, email);
    await page.goto("/portal/profile");
    await page.getByRole("button", { name: "Set a password" }).click();
    await page.getByLabel("New password", { exact: true }).fill(DEMO_PASSWORD);
    await page.getByLabel("Confirm new password").fill(DEMO_PASSWORD);
    await page.getByRole("button", { name: "Save password" }).click();
    await expect(page.getByText(/Password saved/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Change password" })).toBeVisible();

    await ctx.clearCookies();
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Sign in with a password instead" }).click();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(DEMO_PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/portal/);
  } finally {
    await pool.query("delete from accounts where user_id = $1 and provider_id = 'credential'", [userId]);
    await ctx.close();
  }
});
