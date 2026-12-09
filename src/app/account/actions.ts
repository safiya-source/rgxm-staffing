"use server";
// Sign-in settings any signed-in person can change for themselves (talent and RGXM team).
import { headers } from "next/headers";
import type { ActionResult } from "@/lib/action-result";
import { recordAudit } from "@/server/audit";
import { auth } from "@/server/auth";
import { notifySignInMethodAdded } from "@/server/auth/methods";
import { runAction, UserFacingError } from "@/server/actions";
import { getViewer } from "@/server/session";

/** First password for someone who has only used email links or passkeys so far. */
export async function setFirstPasswordAction(newPassword: string): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await getViewer();
    if (!viewer) throw new UserFacingError("Please sign in again.");
    if (typeof newPassword !== "string" || newPassword.length < 12) throw new UserFacingError("Use at least 12 characters.");
    if (newPassword.length > 128) throw new UserFacingError("Use 128 characters or fewer.");
    try {
      await auth.api.setPassword({ body: { newPassword }, headers: await headers() });
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (msg.includes("already")) throw new UserFacingError("You already have a password. Use Change password instead.");
      if (msg.includes("fresh") || msg.includes("session")) throw new UserFacingError("For your security, sign out and sign back in, then set your password.");
      throw err;
    }
    await recordAudit({ actorId: viewer.userId, action: "auth.password_set", entityType: "user", entityId: viewer.userId });
    await notifySignInMethodAdded(viewer.userId, "password");
    return { ok: true, message: "Password saved. You can now sign in with it." };
  });
}
