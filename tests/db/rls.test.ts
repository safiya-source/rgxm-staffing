// Every table must have row level security on. Crew only reads the database from the server, so no
// policies are needed; RLS just keeps Supabase's public Data API roles out (see migration 0026).
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "./fixtures";

afterAll(async () => {
  await pool.end();
});

describe("row level security", () => {
  it("is enabled on every table in the public schema", async () => {
    const { rows } = await pool.query<{ relname: string }>(
      "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity and c.relname <> '__drizzle_migrations' order by 1",
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});
