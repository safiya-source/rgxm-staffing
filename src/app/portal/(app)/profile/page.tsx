import type { Metadata } from "next";
import Link from "next/link";
import { ProfileForm } from "@/components/portal/profile-form";
import { PreferencesForm } from "@/components/portal/preferences-form";
import { SignOutButton } from "@/components/portal/sign-out-button";
import { SignInMethods } from "@/components/account/sign-in-methods";
import { Card } from "@/components/ui/card";
import { signInMethods } from "@/server/auth/methods";
import { currentConsents, getEmailPreferences, offeredConsentPurposes } from "@/server/domain/onboarding";
import { getProfileDefaults } from "@/server/queries/staff-profile";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "My profile" };

export default async function ProfilePage() {
  const viewer = await requireStaff();
  const staffId = viewer.staff!.id;
  const [defaults, prefs, offered, current, methods] = await Promise.all([getProfileDefaults(staffId, viewer.name), getEmailPreferences(staffId), offeredConsentPurposes(), currentConsents(staffId), signInMethods(viewer.userId)]);
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-[22px] font-semibold">My profile</h1>
        <p className="mt-1 text-sm text-muted-foreground">{viewer.email}</p>
      </div>
      <ProfileForm mode="profile" defaults={defaults} />
      <PreferencesForm
        shiftOpportunityEmails={prefs.shiftOpportunityEmails}
        consents={offered.map((p) => ({ key: p.key, label: p.label, description: p.description, granted: current.get(p.key)?.granted ?? false }))}
      />
      <section aria-labelledby="sign-in" className="grid gap-2">
        <h2 id="sign-in" className="text-sm font-medium text-muted-foreground">
          Sign-in &amp; security
        </h2>
        <Card className="p-4">
          <SignInMethods audience="staff" hasPassword={methods.hasPassword} passkeys={methods.passkeys} />
        </Card>
      </section>
      <div className="grid gap-3 border-t pt-6 text-sm">
        <Link href="/portal/profile/work" className="font-medium hover:underline">
          Work details (licence, vehicle, travel, experience) →
        </Link>
        <Link href="/portal/availability" className="font-medium hover:underline">
          Set my availability →
        </Link>
        <Link href="/portal/profile/tax" className="font-medium hover:underline">
          Tax details (GST/HST and mailing address) →
        </Link>
        <section aria-labelledby="my-data" className="grid gap-2">
          <h2 id="my-data" className="font-medium">
            Your data
          </h2>
          <a href="/api/me/data" className="text-muted-foreground hover:text-foreground">
            Download a copy of my data
          </a>
          <Link href="/portal/messages?compose=privacy" className="text-muted-foreground hover:text-foreground">
            Ask RGXM to correct or delete my information
          </Link>
          <Link href="/privacy" className="text-muted-foreground hover:text-foreground">
            Privacy Policy
          </Link>
        </section>
        <section aria-labelledby="my-agreements" className="grid gap-2">
          <h2 id="my-agreements" className="font-medium">
            Agreements
          </h2>
          <Link href="/portal/agreements" className="text-muted-foreground hover:text-foreground">
            My agreements (accepted copies)
          </Link>
          <Link href="/contractor-agreement" className="text-muted-foreground hover:text-foreground">
            Independent Contractor Agreement
          </Link>
          <Link href="/terms" className="text-muted-foreground hover:text-foreground">
            Platform Terms of Use
          </Link>
        </section>
        <SignOutButton />
      </div>
    </div>
  );
}
