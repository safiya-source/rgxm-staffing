// The project's WhatsApp group. WhatsApp doesn't let a business tool create a group and add people
// (its Groups API only issues invite links, is capped at a handful of members and limited to
// Official Business Accounts), so RGXM creates the group in WhatsApp and pastes its invite link
// here. Crew then sends the link to the people RGXM picks, and can give RGXM their contacts (.vcf)
// to add them in WhatsApp directly.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit";
import { db } from "@/server/db";
import { bookings, projects, staffProfiles, whatsappInvites } from "@/server/db/schema";
import { enqueue } from "@/server/notify/outbox";

export class WhatsAppError extends Error {}

/** A WhatsApp group invite link, e.g. https://chat.whatsapp.com/AbCdEf123456. Tracking parameters are dropped. */
export function normalizeGroupLink(raw: string) {
  const v = raw.trim();
  const m = /^(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,40})(?:[/?#].*)?$/.exec(v);
  if (!m) throw new WhatsAppError("Paste the group's invite link from WhatsApp. It looks like https://chat.whatsapp.com/AbC123…");
  return `https://chat.whatsapp.com/${m[1]}`;
}

export async function setGroupLink(actorId: string, projectId: string, raw: string | null) {
  const link = raw && raw.trim() ? normalizeGroupLink(raw) : null;
  await db.transaction(async (tx) => {
    await tx.update(projects).set({ whatsappGroupUrl: link }).where(eq(projects.id, projectId));
    await recordAudit({ actorId, action: link ? "project.whatsapp_link" : "project.whatsapp_link_removed", entityType: "project", entityId: projectId, projectId, after: { hasLink: Boolean(link) } }, tx);
  });
  return link;
}

const name = sql<string>`coalesce(${staffProfiles.preferredName}, ${staffProfiles.firstName}) || ' ' || ${staffProfiles.lastName}`;

/** Everyone booked on the project (confirmed or worked), with when they were last sent the group link. */
export async function groupCandidates(projectId: string, now = new Date()) {
  const rows = await db
    .select({
      staffId: staffProfiles.id,
      name,
      firstName: staffProfiles.firstName,
      lastName: staffProfiles.lastName,
      preferredName: staffProfiles.preferredName,
      phone: staffProfiles.phone,
      email: staffProfiles.email,
      upcoming: sql<number>`count(*) filter (where ${bookings.status} = 'confirmed' and ${bookings.endsAt} >= ${now})::int`,
      nextShift: sql<Date | null>`min(${bookings.startsAt}) filter (where ${bookings.status} = 'confirmed' and ${bookings.endsAt} >= ${now})`,
      lastInvitedAt: sql<Date | null>`(select max(w.sent_at) from ${whatsappInvites} w where w.project_id = ${projectId} and w.staff_id = ${staffProfiles.id})`,
    })
    .from(bookings)
    .innerJoin(staffProfiles, eq(staffProfiles.id, bookings.staffId))
    .where(and(eq(bookings.projectId, projectId), inArray(bookings.status, ["confirmed", "completed"])))
    .groupBy(staffProfiles.id)
    .orderBy(staffProfiles.lastName, staffProfiles.firstName);
  return rows;
}

/** Sends the group link to the chosen people (email and in-app). Only people booked on the project can be invited. */
export async function sendGroupInvites(actorId: string, projectId: string, staffIds: string[]) {
  const ids = z.array(z.string().uuid()).min(1, "Choose who to invite.").max(500).parse([...new Set(staffIds)]);
  return db.transaction(async (tx) => {
    const [p] = await tx.select({ link: projects.whatsappGroupUrl }).from(projects).where(eq(projects.id, projectId));
    if (!p?.link) throw new WhatsAppError("Add the group's invite link first.");
    const booked = await tx
      .selectDistinct({ staffId: bookings.staffId })
      .from(bookings)
      .where(and(eq(bookings.projectId, projectId), inArray(bookings.staffId, ids), inArray(bookings.status, ["confirmed", "completed"])));
    if (booked.length !== ids.length) throw new WhatsAppError("Only people booked on this project can be invited.");
    const rows = await tx
      .insert(whatsappInvites)
      .values(ids.map((staffId) => ({ projectId, staffId, inviteUrl: p.link!, sentBy: actorId })))
      .returning({ id: whatsappInvites.id });
    for (const r of rows) await enqueue(tx, { type: "whatsapp.invite", payload: { inviteId: r.id }, dedupeKey: `whatsapp.invite:${r.id}` });
    await recordAudit({ actorId, action: "project.whatsapp_invite", entityType: "project", entityId: projectId, projectId, after: { invited: ids.length } }, tx);
    return rows.length;
  });
}

/** The latest group link a staff member was sent for a project, if any (shown in their portal). */
export async function myGroupLink(staffId: string, projectId: string) {
  const [r] = await db
    .select({ url: whatsappInvites.inviteUrl })
    .from(whatsappInvites)
    .where(and(eq(whatsappInvites.staffId, staffId), eq(whatsappInvites.projectId, projectId)))
    .orderBy(desc(whatsappInvites.sentAt))
    .limit(1);
  return r?.url ?? null;
}

/** vCard 3.0 escaping (RFC 2426): backslash, semicolon, comma and newlines. */
const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Contacts file (.vcf) for the chosen people, to add them to the group from a phone. */
export async function groupContactsVcf(projectId: string, staffIds: string[]) {
  const ids = z.array(z.string().uuid()).min(1).max(500).parse([...new Set(staffIds)]);
  const [p] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId));
  const people = (await groupCandidates(projectId)).filter((c) => ids.includes(c.staffId));
  const cards = people.map((c) => {
    const given = c.preferredName ?? c.firstName;
    return [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `N:${esc(c.lastName)};${esc(given)};;;`,
      `FN:${esc(`${given} ${c.lastName}`)}`,
      ...(c.phone ? [`TEL;TYPE=CELL:${esc(c.phone)}`] : []),
      `EMAIL:${esc(c.email)}`,
      `ORG:${esc(`RGXM Crew · ${p?.name ?? "Project"}`)}`,
      "END:VCARD",
    ].join("\r\n");
  });
  return { vcf: `${cards.join("\r\n")}\r\n`, count: people.length, withoutPhone: people.filter((c) => !c.phone).map((c) => c.name), projectName: p?.name ?? "Project" };
}
