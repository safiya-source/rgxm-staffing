"use client";
// Passkeys (Face ID, Touch ID, …) and password, for talent (portal profile) and RGXM team
// (Settings → My security).
import { FingerprintIcon, KeyRoundIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setFirstPasswordAction } from "@/app/account/actions";
import { Field, FormMessage } from "@/components/app/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient, passkeyErrorMessage } from "@/lib/auth-client";
import type { PasskeySummary } from "@/server/auth/methods";

function deviceName() {
  if (typeof navigator === "undefined") return "Passkey";
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows computer";
  return "Passkey";
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "");

export function SignInMethods({ hasPassword, passkeys, audience }: { hasPassword: boolean; passkeys: PasskeySummary[]; audience: "staff" | "internal" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  function addPasskey() {
    setError(undefined);
    start(async () => {
      const res = await authClient.passkey.addPasskey({ name: deviceName() });
      if (res?.error) {
        const status = (res.error as { status?: number }).status;
        setError(status === 401 || status === 403 ? "For your security, sign out and sign back in, then add your passkey." : (passkeyErrorMessage(res.error) ?? "Couldn't add the passkey."));
        return;
      }
      toast.success("Passkey added. Next time, sign in with Face ID or your device PIN.");
      router.refresh();
    });
  }

  function remove(id: string) {
    if (!window.confirm("Remove this passkey? You won't be able to sign in with it any more.")) return;
    start(async () => {
      const res = await authClient.passkey.deletePasskey({ id });
      if (res?.error) toast.error("Couldn't remove the passkey. Try again.");
      else toast.success("Passkey removed");
      router.refresh();
    });
  }

  return (
    <div className="grid gap-6 text-sm">
      <section className="grid gap-3" aria-labelledby="passkeys-heading">
        <div>
          <h3 id="passkeys-heading" className="flex items-center gap-2 font-medium">
            <FingerprintIcon className="size-4" /> Passkeys (Face ID, Touch ID)
          </h3>
          <p className="mt-1 text-muted-foreground">
            {audience === "internal"
              ? "Sign in with one tap and your face, fingerprint or device PIN. A passkey counts as two-step verification, so no authenticator code is needed on that device, and it also confirms payment approvals."
              : "Sign in with one tap and your face, fingerprint or device PIN. No email link or password needed on that device."}
          </p>
        </div>
        {passkeys.length ? (
          <ul className="divide-y rounded-lg border" aria-label="Your passkeys">
            {passkeys.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span>
                  <span className="font-medium">{p.name || "Passkey"}</span>
                  <span className="block text-xs text-muted-foreground">
                    Added {day(p.createdAt)}
                    {p.deviceType === "multiDevice" ? " · synced across your devices" : ""}
                  </span>
                </span>
                <Button size="icon" variant="ghost" aria-label={`Remove ${p.name || "passkey"}`} disabled={pending} onClick={() => remove(p.id)}>
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div>
          <Button size="sm" variant={passkeys.length ? "outline" : "default"} disabled={pending} onClick={addPasskey}>
            <FingerprintIcon /> {passkeys.length ? "Add a passkey on this device" : "Set up Face ID / passkey"}
          </Button>
        </div>
        <FormMessage>{error}</FormMessage>
      </section>

      <section className="grid gap-3 border-t pt-5" aria-labelledby="password-heading">
        <div>
          <h3 id="password-heading" className="flex items-center gap-2 font-medium">
            <KeyRoundIcon className="size-4" /> Password
          </h3>
          <p className="mt-1 text-muted-foreground">
            {hasPassword
              ? "Change the password you use to sign in."
              : "Optional. Set a password to sign in without waiting for an email link. Email links keep working."}
          </p>
        </div>
        <PasswordForm hasPassword={hasPassword} />
      </section>
    </div>
  );
}

function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);

  if (!open)
    return (
      <div>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          {hasPassword ? "Change password" : "Set a password"}
        </Button>
      </div>
    );

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const next = String(fd.get("new") ?? "");
    if (next !== String(fd.get("confirm") ?? "")) return setError("Passwords don't match.");
    if (next.length < 12) return setError("Use at least 12 characters.");
    setError(undefined);
    start(async () => {
      if (hasPassword) {
        const { error } = await authClient.changePassword({ currentPassword: String(fd.get("current") ?? ""), newPassword: next, revokeOtherSessions: true });
        if (error) return setError(error.status === 429 ? "Too many attempts. Please wait a minute." : "Your current password isn't right.");
        toast.success("Password changed. Other devices have been signed out.");
      } else {
        const res = await setFirstPasswordAction(next);
        if (!res.ok) return setError(res.error);
        toast.success(res.message ?? "Password saved");
      }
      form.reset();
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-3">
      {hasPassword ? (
        <Field label="Current password" htmlFor="pw-current">
          <Input id="pw-current" name="current" type="password" autoComplete="current-password" required />
        </Field>
      ) : null}
      <Field label="New password" htmlFor="pw-new" hint="At least 12 characters. A short phrase works well.">
        <Input id="pw-new" name="new" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
      </Field>
      <Field label="Confirm new password" htmlFor="pw-confirm">
        <Input id="pw-confirm" name="confirm" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
      </Field>
      <FormMessage>{error}</FormMessage>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save password"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
