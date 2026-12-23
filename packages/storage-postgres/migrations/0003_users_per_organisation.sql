-- People used to have one record for the whole server, so an organisation that added somebody by email learned
-- the name that another one had given them. From now on, every organisation has records of its own.
ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "memberships_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_email_key";
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "org_id" text COLLATE "C";
--> statement-breakpoint
-- The owner has to see the rows of all organisations until the end of this migration, and so do the checks of
-- the new foreign keys.
ALTER TABLE "organisations" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "memberships" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "api_keys" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The organisation that came first keeps the record. The others get a copy under a new id, with the email
-- address, which they entered themselves, in place of the name.
CREATE TEMPORARY TABLE user_owners ON COMMIT DROP AS
SELECT org_id, user_id, since,
  CASE WHEN row_number() OVER (PARTITION BY user_id ORDER BY since, org_id) = 1
    THEN user_id ELSE 'usr_' || left(md5(org_id || user_id), 26) END AS new_id
FROM (
  SELECT org_id, user_id, min(created_at) AS since FROM (
    SELECT org_id, user_id, created_at FROM "memberships"
    UNION ALL SELECT org_id, user_id, created_at FROM "api_keys" WHERE user_id IS NOT NULL
  ) uses GROUP BY org_id, user_id
) owners;
--> statement-breakpoint
UPDATE "users" SET org_id = o.org_id FROM user_owners o WHERE o.new_id = "users".id;
--> statement-breakpoint
INSERT INTO "users" (org_id, id, email, name, created_at)
SELECT o.org_id, o.new_id, u.email, u.email, o.since
FROM user_owners o JOIN "users" u ON u.id = o.user_id WHERE o.new_id <> o.user_id;
--> statement-breakpoint
DELETE FROM "users" WHERE org_id IS NULL;
--> statement-breakpoint
UPDATE "memberships" m SET user_id = o.new_id FROM user_owners o
WHERE o.org_id = m.org_id AND o.user_id = m.user_id AND o.new_id <> o.user_id;
--> statement-breakpoint
UPDATE "api_keys" k SET user_id = o.new_id FROM user_owners o
WHERE o.org_id = k.org_id AND o.user_id = k.user_id AND o.new_id <> o.user_id;
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "org_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organisations"("id");
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_key" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_key" UNIQUE ("org_id", "email");
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_fk" FOREIGN KEY ("org_id", "user_id") REFERENCES "users"("org_id", "id");
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_fk" FOREIGN KEY ("org_id", "user_id") REFERENCES "users"("org_id", "id");
--> statement-breakpoint
ALTER TABLE "organisations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "api_keys" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "users" USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
