// Contacts (.vcf) for the people RGXM picked on a project, to add them to the team WhatsApp group
// from a phone. RGXM project team only; every download is audited (it contains phone numbers).
import { recordAudit } from "@/server/audit";
import { groupContactsVcf } from "@/server/domain/whatsapp";
import { authorizeProject, ForbiddenError } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: RouteContext<"/api/projects/[id]/whatsapp-contacts">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  let viewer;
  try {
    viewer = await authorizeProject("comms.manage", id);
  } catch (err) {
    if (err instanceof ForbiddenError) return new Response("Not found", { status: 404 });
    throw err;
  }
  const staff = (new URL(request.url).searchParams.get("staff") ?? "").split(",").filter((s) => /^[0-9a-f-]{36}$/i.test(s));
  if (!staff.length) return new Response("Choose who to include.", { status: 400 });
  const file = await groupContactsVcf(id, staff);
  await recordAudit({ actorId: viewer.userId, action: "project.whatsapp_contacts", entityType: "project", entityId: id, projectId: id, after: { contacts: file.count } });
  const safe = file.projectName.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-") || "project";
  return new Response(file.vcf, {
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safe}-team-contacts.vcf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
