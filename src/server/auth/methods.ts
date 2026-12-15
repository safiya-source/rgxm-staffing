// How a person can sign in: password, passkeys (and, for RGXM staff, the authenticator app).
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/server/db";
import { accounts, passkeys, users } from "@/server/db/schema";
import { env } from "@/server/env";
import { sendEmail } from "@/server/notify/mailer";
import { actionEmail } from "@/server/notify/templates";
import { logError } from "@/server/observability";

export type PasskeySummary = { id: string; name: string | null; createdAt: string | null; deviceType: string };

export async function signInMethods(userId: string): Promise<{ hasPassword: boolean; passkeys: PasskeySummary[] }> {
  const [[pw], keys] = await Promise.all([
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential"), isNotNull(accounts.password)))
      .limit(1),
    db
      .select({ id: passkeys.id, name: passkeys.name, createdAt: passkeys.createdAt, deviceType: passkeys.deviceType })
      .from(passkeys)
      .where(eq(passkeys.userId, userId))
      .orderBy(asc(passkeys.createdAt)),
  ]);
  return {
    hasPassword: Boolean(pw),
    passkeys: keys.map((k) => ({ ...k, createdAt: k.createdAt?.toISOString() ?? null })),
  };
}

/**
 * Emails the person whenever a password or passkey is added to their account, so a change they
 * didn't make doesn't go unnoticed. Failures are logged, never block the change itself.
 */
export async function notifySignInMethodAdded(userId: string, what: "password" | "passkey") {
  try {
    const [u] = await db.select({ email: users.email, kind: users.kind }).from(users).where(eq(users.id, userId));
    if (!u) return;
    const content = actionEmail({
      heading: what === "password" ? "A password was added to your account" : "A passkey was added to your account",
      intro:
        what === "password"
          ? "You can now sign in to RGXM Crew with your email and password."
          : "You can now sign in to RGXM Crew with Face ID, Touch ID or your device PIN on that device.",
      actionLabel: "Review my sign-in settings",
      url: `${env.APP_URL}${u.kind === "internal" ? "/dashboard/settings/security" : "/portal/profile"}`,
      footer: "If this wasn't you, contact RGXM right away.",
    });
    await sendEmail({ to: u.email, subject: what === "password" ? "Password added to your RGXM Crew account" : "Passkey added to your RGXM Crew account", ...content });
  } catch (err) {
    logError(err, { where: "notifySignInMethodAdded" });
  }
}
