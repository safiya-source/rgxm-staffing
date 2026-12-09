"use client";
import { passkeyClient } from "@better-auth/passkey/client";
import { magicLinkClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  plugins: [
    magicLinkClient(),
    // The sign-in form routes to /sign-in/two-factor itself when the response asks for a second factor.
    twoFactorClient(),
    passkeyClient(),
  ],
});

/** Plain-language message for a failed passkey prompt (cancelled, no passkey on this device, …). */
export function passkeyErrorMessage(error: { status?: number; message?: string; code?: string } | null | undefined) {
  if (!error) return undefined;
  if (error.status === 429) return "Too many attempts. Please wait a minute and try again.";
  const m = `${error.code ?? ""} ${error.message ?? ""}`.toLowerCase();
  if (m.includes("cancel") || m.includes("notallowed") || m.includes("not allowed") || m.includes("timed out")) return "Passkey sign-in was cancelled.";
  if (m.includes("not found") || m.includes("passkey_not_found")) return "We don't recognise that passkey. Sign in another way, then add a passkey from your profile.";
  if (m.includes("unlock")) return error.message;
  return "That didn't work. Try again, or sign in another way.";
}
