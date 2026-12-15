-- Crew reaches Postgres only from the server (Drizzle, as the table owner), never through Supabase's
-- Data API. Supabase grants the public "anon" and "authenticated" roles full access to every new table
-- by default, so tables added after 0012 (whatsapp_invites, passkeys) were reachable with the public
-- API key. Lock every table down again and stop future tables from receiving those grants.
ALTER TABLE "whatsapp_invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
DECLARE
  t text;
  r text;
BEGIN
  -- Belt and braces: RLS on for every table in public, including any added before this check existed.
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      -- TRUNCATE ignores RLS, so the grants must go too, not just the row policies.
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      -- Tables and sequences created later by this (migration) role get no grants for the client roles.
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    END IF;
  END LOOP;
END $$;
