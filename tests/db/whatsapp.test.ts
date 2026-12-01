import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { groupCandidates, groupContactsVcf, myGroupLink, normalizeGroupLink, sendGroupInvites, setGroupLink } from "@/server/domain/whatsapp";
import { book, makeProject, makeShift, makeUser, one, pool } from "./fixtures";

let rgxm: { id: string };
let project: { projectId: string; locationId: string };

async function person(first: string, phone: string | null) {
  const p = await one<{ id: string }>("insert into staff_profiles (first_name, last_name, email, phone) values ($1, 'Group', $2, $3) returning id", [first, `${first.toLowerCase()}.${crypto.randomUUID()}@example.test`, phone]);
  return p.id;
}

beforeAll(async () => {
  rgxm = await makeUser();
  project = await makeProject();
});
afterAll(async () => {
  await pool.end();
  await db.$client.end();
});

describe("WhatsApp group", () => {
  it("accepts only WhatsApp group invite links, and drops tracking parameters", () => {
    expect(normalizeGroupLink(" https://chat.whatsapp.com/AbCdEf1234567890?utm=x ")).toBe("https://chat.whatsapp.com/AbCdEf1234567890");
    expect(normalizeGroupLink("chat.whatsapp.com/AbCdEf1234567890")).toBe("https://chat.whatsapp.com/AbCdEf1234567890");
    expect(() => normalizeGroupLink("https://wa.me/14165550100")).toThrow(/invite link/);
    expect(() => normalizeGroupLink("https://evil.example/chat.whatsapp.com/AbCdEf1234567890")).toThrow(/invite link/);
  });

  it("sends the link only to the people chosen who are booked on the project, and records it", async () => {
    const start = new Date(Date.now() + 3 * 86_400_000);
    const s = await makeShift(project, start.toISOString(), new Date(start.getTime() + 6 * 3_600_000).toISOString());
    const ana = await person("Ana", "+1 416 555 0101");
    const ben = await person("Ben", null);
    const offered = await person("Cy", "+1 416 555 0102");
    await book(s.id, ana);
    await book(s.id, ben);
    await book(s.id, offered, { status: "offered" });

    // Only booked people (confirmed or worked) are listed.
    expect((await groupCandidates(project.projectId)).map((c) => c.name).sort()).toEqual(["Ana Group", "Ben Group"]);
    await expect(sendGroupInvites(rgxm.id, project.projectId, [ana])).rejects.toThrow(/invite link first/);

    await setGroupLink(rgxm.id, project.projectId, "https://chat.whatsapp.com/TeamLink1234567");
    await expect(sendGroupInvites(rgxm.id, project.projectId, [ana, offered])).rejects.toThrow(/booked on this project/);
    expect(await sendGroupInvites(rgxm.id, project.projectId, [ana])).toBe(1);

    const events = await pool.query("select count(*)::int n from outbox_events where type = 'whatsapp.invite'");
    expect(events.rows[0].n).toBeGreaterThanOrEqual(1);
    const listed = await groupCandidates(project.projectId);
    expect(listed.find((c) => c.staffId === ana)?.lastInvitedAt).toBeTruthy();
    expect(listed.find((c) => c.staffId === ben)?.lastInvitedAt).toBeNull();
    expect(await myGroupLink(ana, project.projectId)).toBe("https://chat.whatsapp.com/TeamLink1234567");
    expect(await myGroupLink(ben, project.projectId)).toBeNull();
  });

  it("builds a contacts file for the chosen people", async () => {
    const team = await groupCandidates(project.projectId);
    const file = await groupContactsVcf(project.projectId, team.map((t) => t.staffId));
    expect(file.count).toBe(2);
    expect(file.vcf).toContain("BEGIN:VCARD\r\nVERSION:3.0\r\nN:Group;Ana;;;\r\nFN:Ana Group\r\nTEL;TYPE=CELL:+1 416 555 0101");
    expect(file.vcf).toContain("FN:Ben Group");
    expect(file.withoutPhone).toEqual(["Ben Group"]);
  });
});
