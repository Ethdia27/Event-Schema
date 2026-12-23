-- "requested_by" and "decided_by" used to hold identifiers. From now on they hold names, like "created_by"
-- elsewhere, and "requester_id" holds the identifier that the check for self-approval needs.
ALTER TABLE "approvals" ADD COLUMN "requester_id" text;--> statement-breakpoint
-- Row-level security would hide the rows from an UPDATE. Changing the type rewrites all of them.
ALTER TABLE "approvals" ALTER COLUMN "requester_id" TYPE text USING "requested_by";--> statement-breakpoint
ALTER TABLE "approvals" ALTER COLUMN "requester_id" SET NOT NULL;
