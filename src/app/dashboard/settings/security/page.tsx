import type { Metadata } from "next";
import { SignInMethods } from "@/components/account/sign-in-methods";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { signInMethods } from "@/server/auth/methods";
import { needsMfaSetup, PRIVILEGED_ROLES, requireInternal } from "@/server/session";
import { getOrgSettings } from "@/server/settings";
import { TwoFactorSettings } from "./two-factor-settings";

export const metadata: Metadata = { title: "My security" };

export default async function SecurityPage() {
  const viewer = await requireInternal(undefined, { allowWithoutMfa: true });
  const [mustSetUp, settings, methods] = await Promise.all([needsMfaSetup(viewer), getOrgSettings(), signInMethods(viewer.userId)]);
  // Every RGXM staff account must use two-step verification (Admin and Finance always).
  const required = settings.requireMfaForStaff || (settings.requireMfaForPrivileged && viewer.roles.some((r) => PRIVILEGED_ROLES.includes(r)));
  return (
    <div className="grid gap-4">
      {mustSetUp ? (
        <p role="alert" className="max-w-2xl rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
          All RGXM staff accounts must use two-step verification. Set it up below to continue.
        </p>
      ) : null}
      {!mustSetUp ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Sign-in</CardTitle>
            <CardDescription>Add a passkey on each phone or computer you use. After that, signing in is one tap with Face ID or your device PIN.</CardDescription>
          </CardHeader>
          <CardContent>
            <SignInMethods audience="internal" hasPassword={methods.hasPassword} passkeys={methods.passkeys} />
          </CardContent>
        </Card>
      ) : null}
      <TwoFactorSettings enabled={viewer.twoFactorEnabled} required={required} />
      <p className="max-w-2xl text-sm text-muted-foreground">
        The authenticator app is your backup: you need it when signing in with your password on a device that has no passkey. You can trust a device for 14
        days when you enter a code. New devices, expired sessions and sign-ins from an unfamiliar network or browser ask for a code (or a passkey), and approving
        payments or changing payment details asks you to confirm it&apos;s you again.
      </p>
    </div>
  );
}
