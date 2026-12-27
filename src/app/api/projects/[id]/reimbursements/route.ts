// RGXM records a reimbursement for a contractor from a receipt they sent in (multipart/form-data, or
// a staged direct upload). Kept out of server actions so the upload size limit applies only here.
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { CompensationError } from "@/server/domain/compensation";
import { recordReimbursementForStaff } from "@/server/domain/expenses";
import { RateLimitError, rateLimit } from "@/server/rate-limit";
import { UploadError } from "@/server/storage";
import { authorizeProject, ForbiddenError } from "@/server/session";
import { discardStaged, json, readUpload } from "../../../upload-helpers";

export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]/reimbursements">) {
  const { id } = await ctx.params;
  let staged: string | null = null;
  try {
    const viewer = await authorizeProject("compensation.record", id);
    await rateLimit("upload", viewer.userId);
    const { form, file, stagedKey } = await readUpload(request, { scope: `project:${id}` });
    staged = stagedKey;
    const bookingId = String(form.get("bookingId") ?? "");
    const itemId = await recordReimbursementForStaff(
      viewer.userId,
      id,
      {
        bookingId,
        purchaseDate: String(form.get("purchaseDate") ?? ""),
        amount: String(form.get("amount") ?? "").trim().replace(/^\$/, ""),
        vendor: String(form.get("vendor") ?? ""),
        description: String(form.get("description") ?? ""),
      },
      file,
    );
    revalidatePath(`/dashboard/timesheets/${bookingId}`);
    revalidatePath(`/dashboard/projects/${id}/compensation`);
    return json(201, { id: itemId });
  } catch (err) {
    if (err instanceof ForbiddenError) return json(403, { error: err.message });
    if (err instanceof RateLimitError) return json(429, { error: err.message });
    if (err instanceof ZodError) return json(400, { error: err.issues[0]?.message ?? "Check the form." });
    if (err instanceof UploadError || err instanceof CompensationError) return json(400, { error: err.message });
    console.error("[reimbursement]", err);
    return json(500, { error: "Couldn't record the reimbursement. Please try again." });
  } finally {
    await discardStaged(staged);
  }
}
