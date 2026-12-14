// Authentication (Better Auth on our own Postgres).
//  - Field staff: magic link (first sign-in creates the account), or a password and/or passkey
//    they add themselves from their profile.
//  - Internal users: invited by an admin; email + password + authenticator code, or a passkey.
//    Never magic link.
//  - Passkeys (Face ID, Touch ID, Windows Hello) always require the device's biometric or PIN, so a
//    passkey sign-in counts as two-step verification: it proves the device and the person at once,
//    and can't be phished. The authenticator app stays the backup for devices without a passkey.
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink, twoFactor } from "better-auth/plugins";
import { and, eq, isNull, sql } from "drizzle-orm";
import { recordAudit } from "@/server/audit";
import { db } from "@/server/db";
import * as schema from "@/server/db/schema";
import { env } from "@/server/env";
import { sendEmail } from "@/server/notify/mailer";
import { actionEmail } from "@/server/notify/templates";
import { getOrgSettings } from "@/server/settings";
import { notifySignInMethodAdded } from "./methods";
import { staffInvite } from "./staff-invite-plugin";
import { recordStepUp, rememberSignInContext, screenSignIn, TRUST_DEVICE_DAYS } from "./step-up";

const MAGIC_LINK_TTL_SECONDS = 15 * 60;

async function findUserByEmail(email: string) {
  const [row] = await db
    .select({ id: schema.users.id, kind: schema.users.kind, status: schema.users.status })
    .from(schema.users)
    .where(eq(sql`lower(${schema.users.email})`, email.toLowerCase()))
    .limit(1);
  return row ?? null;
}

async function hasCredentialAccount(userId: string) {
  const [row] = await db
    .select({ id: schema.accounts.id })
    .from(schema.accounts)
    .where(and(eq(schema.accounts.userId, userId), eq(schema.accounts.providerId, "credential")))
    .limit(1);
  return Boolean(row);
}

function requestIp(headers: Headers | undefined) {
  if (!headers) return null;
  for (const h of env.AUTH_IP_HEADERS.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    const v = headers.get(h);
    if (v) return v.split(",")[0]!.trim();
  }
  return null;
}

/**
 * - RGXM staff can't switch off two-step verification while the org requires it.
 * - A password sign-in from a new network/browser revokes remembered devices, so a code is needed.
 */
const beforeHook = createAuthMiddleware(async (ctx) => {
  if (ctx.path === "/sign-in/email") {
    const email = (ctx.body as { email?: string } | undefined)?.email;
    if (email) await screenSignIn(email, requestIp(ctx.headers), ctx.headers?.get("user-agent") ?? null);
    return;
  }
  if (ctx.path !== "/two-factor/disable") return;
  const session = await getSessionFromCtx(ctx);
  if (!session) return;
  const [u] = await db.select({ kind: schema.users.kind }).from(schema.users).where(eq(schema.users.id, session.user.id));
  if (u?.kind !== "internal") return;
  const settings = await getOrgSettings();
  const roles = await db.select({ role: schema.userRoles.role }).from(schema.userRoles).where(eq(schema.userRoles.userId, session.user.id));
  const privileged = roles.some((r) => r.role === "admin" || r.role === "finance");
  if (!settings.requireMfaForStaff && !(privileged && settings.requireMfaForPrivileged)) return;
  throw new APIError("FORBIDDEN", { message: "Two-step verification is required for RGXM staff accounts." });
});

const STEP_UP_PATHS = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code", "/passkey/verify-authentication"]);

/**
 * - A correct two-step code or passkey (at sign-in or from inside the app) marks the session as
 *   freshly verified.
 * - Adding or removing a passkey is audited.
 */
const afterHook = createAuthMiddleware(async (ctx) => {
  const audited = ctx.path === "/passkey/verify-registration" || ctx.path === "/passkey/delete-passkey";
  if (!STEP_UP_PATHS.has(ctx.path) && !audited) return;
  const returned = ctx.context.returned;
  if (!returned || returned instanceof Error || (returned instanceof Response && !returned.ok)) return;
  const fresh = ctx.context.newSession ?? (await getSessionFromCtx(ctx));
  if (!fresh) return;
  if (STEP_UP_PATHS.has(ctx.path)) await recordStepUp(fresh.session.id, fresh.user.id);
  if (audited) {
    await recordAudit({
      actorId: fresh.user.id,
      action: ctx.path === "/passkey/verify-registration" ? "auth.passkey_added" : "auth.passkey_removed",
      entityType: "user",
      entityId: fresh.user.id,
    });
    if (ctx.path === "/passkey/verify-registration") await notifySignInMethodAdded(fresh.user.id, "passkey");
  }
});

/** Passkeys must have been unlocked with the device's biometric or PIN, not just tapped. */
function requireUserVerified(verified: boolean | undefined) {
  if (!verified) throw new APIError("BAD_REQUEST", { message: "Unlock your passkey with Face ID, fingerprint or your device PIN." });
}

export const auth = betterAuth({
  appName: "RGXM Crew",
  baseURL: env.APP_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.APP_URL],
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.users,
      session: schema.sessions,
      account: schema.accounts,
      verification: schema.verifications,
      twoFactor: schema.twoFactors,
      passkey: schema.passkeys,
      rateLimit: schema.rateLimits,
    },
  }),
  advanced: {
    database: { generateId: "uuid" },
    cookiePrefix: "rgxm",
    ipAddress: {
      ipAddressHeaders: env.AUTH_IP_HEADERS.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
      ...(env.AUTH_TRUSTED_PROXIES ? { trustedProxies: env.AUTH_TRUSTED_PROXIES.split(",").map((p) => p.trim()).filter(Boolean) } : {}),
    },
    useSecureCookies: env.APP_URL.startsWith("https://"),
  },
  hooks: { before: beforeHook, after: afterHook },
  user: {
    additionalFields: {
      kind: { type: "string", required: false, defaultValue: "staff", input: false },
      status: { type: "string", required: false, defaultValue: "active", input: false },
      isDemo: { type: "boolean", required: false, defaultValue: false, input: false },
      lastSignInAt: { type: "date", required: false, input: false },
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 14,
    updateAge: 60 * 60 * 24,
  },
  rateLimit: {
    enabled: env.AUTH_RATE_LIMIT === "on",
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-in/magic-link": { window: 60, max: 5 },
      "/request-password-reset": { window: 300, max: 5 },
      "/two-factor/verify-totp": { window: 60, max: 5 },
      "/passkey/verify-authentication": { window: 60, max: 10 },
    },
  },
  emailAndPassword: {
    enabled: true,
    // Internal accounts are created by an administrator only.
    disableSignUp: true,
    minPasswordLength: 12,
    revokeSessionsOnPasswordReset: true,
    // Invitations and resets share this link type; 24 h gives new team members time to accept.
    resetPasswordTokenExpiresIn: 60 * 60 * 24,
    sendResetPassword: async ({ user, url }) => {
      const record = await findUserByEmail(user.email);
      if (!record || record.status !== "active") return;
      const hasPassword = await hasCredentialAccount(record.id);
      if (record.kind === "staff") {
        // Talent can choose a password from this link (or from their profile when signed in).
        const content = actionEmail({
          heading: hasPassword ? "Reset your password" : "Set a password",
          intro: hasPassword
            ? "We received a request to reset your RGXM Crew password."
            : "Choose a password to sign in to RGXM Crew. Email sign-in links keep working too.",
          actionLabel: hasPassword ? "Choose a new password" : "Set your password",
          url,
          footer: "If you didn't request this, you can ignore this email. The link expires in 24 hours.",
        });
        await sendEmail({ to: user.email, subject: hasPassword ? "Reset your RGXM Crew password" : "Set your RGXM Crew password", containsSecretLink: true, ...content });
        return;
      }
      if (record.kind !== "internal") return;
      const isInvite = !hasPassword;
      const content = isInvite
        ? actionEmail({
            heading: "You've been invited to join RGXM Crew",
            intro: "An administrator created an account for you. Choose a password to get started.",
            actionLabel: "Set your password",
            url,
            footer: "This link expires in 24 hours.",
          })
        : actionEmail({
            heading: "Reset your password",
            intro: "We received a request to reset your RGXM Crew password.",
            actionLabel: "Choose a new password",
            url,
            footer: "If you didn't request this, you can ignore this email. The link expires in 24 hours.",
          });
      await sendEmail({
        to: user.email,
        subject: isInvite ? "You've been invited to join RGXM Crew" : "Reset your RGXM Crew password",
        containsSecretLink: true,
        ...content,
      });
    },
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          // Link a pre-existing (e.g. imported) talent profile with the same email.
          await db
            .update(schema.staffProfiles)
            .set({ userId: user.id })
            .where(
              and(
                isNull(schema.staffProfiles.userId),
                eq(sql`lower(${schema.staffProfiles.email})`, user.email.toLowerCase()),
              ),
            );
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const [u] = await db
            .select({ status: schema.users.status })
            .from(schema.users)
            .where(eq(schema.users.id, session.userId));
          // Deactivated, suspended or archived accounts can't start a session.
          if (!u || u.status !== "active") return false;
        },
        after: async (session) => {
          await db.update(schema.users).set({ lastSignInAt: new Date() }).where(eq(schema.users.id, session.userId));
          await rememberSignInContext(session.userId, session.ipAddress, session.userAgent);
          await recordAudit({ actorId: session.userId, action: "auth.sign_in", entityType: "user", entityId: session.userId });
        },
      },
    },
  },
  plugins: [
    magicLink({
      expiresIn: MAGIC_LINK_TTL_SECONDS,
      // Only a hash is stored, so a database copy can't be used to sign in.
      storeToken: "hashed",
      sendMagicLink: async ({ email, url }) => {
        const existing = await findUserByEmail(email);
        // Internal users must use password (+ MFA). Silently skip so the endpoint doesn't reveal account types.
        if (existing && existing.kind !== "staff") return;
        if (existing && existing.status !== "active") return;
        const content = actionEmail({
          heading: existing ? "Sign in to RGXM Crew" : "Welcome to RGXM Crew",
          intro: existing
            ? "Tap the button below to sign in. No password needed."
            : "Tap the button below to create your RGXM Crew profile. No password needed.",
          actionLabel: existing ? "Sign in" : "Create my profile",
          url,
          footer: "This link expires in 15 minutes and can only be used once.",
        });
        await sendEmail({ to: email, subject: "Your RGXM Crew sign-in link", containsSecretLink: true, ...content });
      },
    }),
    // A device can be trusted for TRUST_DEVICE_DAYS; new devices, expired sessions and suspicious
    // sign-ins (see screenSignIn) need a code.
    twoFactor({ issuer: "RGXM Crew", trustDeviceMaxAge: TRUST_DEVICE_DAYS * 24 * 60 * 60 }),
    passkey({
      rpName: "RGXM Crew",
      rpID: new URL(env.APP_URL).hostname,
      origin: env.APP_URL,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      registration: {
        afterVerification: ({ verification }) => requireUserVerified(verification.registrationInfo?.userVerified),
      },
      authentication: {
        afterVerification: ({ verification }) => requireUserVerified(verification.authenticationInfo.userVerified),
      },
    }),
    staffInvite(),
    nextCookies(),
  ],
});

export type AuthSession = typeof auth.$Infer.Session;
