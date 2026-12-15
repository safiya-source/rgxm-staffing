"use client";
import { FingerprintIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage } from "@/components/app/form";
import { Button } from "@/components/ui/button";
import { authClient, passkeyErrorMessage } from "@/lib/auth-client";

/** One-tap sign-in with a passkey saved on this device (Face ID, Touch ID, Windows Hello, …). */
export function PasskeySignIn() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function go() {
    setPending(true);
    setError(undefined);
    const res = await authClient.signIn.passkey();
    if (res?.error) {
      setPending(false);
      setError(passkeyErrorMessage(res.error));
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <div className="grid gap-2">
      <Button type="button" size="lg" variant="outline" onClick={go} disabled={pending}>
        <FingerprintIcon /> {pending ? "Waiting for your passkey…" : "Sign in with Face ID or passkey"}
      </Button>
      <FormMessage>{error}</FormMessage>
    </div>
  );
}
