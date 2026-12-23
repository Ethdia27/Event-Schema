CREATE TABLE "api_keys" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"hash" text COLLATE "C" NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"role" text NOT NULL,
	"user_id" text COLLATE "C",
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"last_used_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "api_keys_hash_key" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"schema_id" text COLLATE "C" NOT NULL,
	"version" integer NOT NULL,
	"state" text NOT NULL,
	"reasons" text[] NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at" timestamp (3) with time zone NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"comment" text,
	CONSTRAINT "approvals_key" UNIQUE("org_id","schema_id","version")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"actor" jsonb NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"target_name" text NOT NULL,
	"details" jsonb NOT NULL,
	"request_id" text,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compatibility_checks" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"schema_id" text COLLATE "C" NOT NULL,
	"version" integer,
	"policy" text NOT NULL,
	"status" text NOT NULL,
	"compatible" boolean NOT NULL,
	"against" integer[] NOT NULL,
	"report" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "declarations" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"service_id" text COLLATE "C" NOT NULL,
	"namespace" text COLLATE "C" NOT NULL,
	"event" text COLLATE "C" NOT NULL,
	"role" text NOT NULL,
	"environment" text COLLATE "C" NOT NULL,
	"version" integer,
	"declared_by" text NOT NULL,
	"declared_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "declarations_key" UNIQUE("org_id","service_id","namespace","event","role","environment"),
	CONSTRAINT "declarations_role_check" CHECK ("declarations"."role" IN ('producer', 'consumer'))
);
--> statement-breakpoint
CREATE TABLE "environments" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "environments_key" UNIQUE("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"namespace" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "events_key" UNIQUE("org_id","namespace","name")
);
--> statement-breakpoint
CREATE TABLE "governance_policies" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"type" text NOT NULL,
	"config" jsonb NOT NULL,
	"enforcement" text NOT NULL,
	"namespaces" text[] NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "governance_policies_key" UNIQUE("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"user_id" text COLLATE "C" NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "memberships_key" UNIQUE("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "namespaces" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"project_id" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"description" text NOT NULL,
	"owner" text,
	"compatibility_policy" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "namespaces_key" UNIQUE("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "observations" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"service_id" text COLLATE "C" NOT NULL,
	"namespace" text COLLATE "C" NOT NULL,
	"event" text COLLATE "C" NOT NULL,
	"role" text NOT NULL,
	"environment" text COLLATE "C" NOT NULL,
	"version" integer,
	"message_count" bigint NOT NULL,
	"error_count" bigint NOT NULL,
	"first_seen_at" timestamp (3) with time zone NOT NULL,
	"last_seen_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "observations_key" UNIQUE NULLS NOT DISTINCT("org_id","service_id","namespace","event","role","environment","version"),
	CONSTRAINT "observations_role_check" CHECK ("observations"."role" IN ('producer', 'consumer'))
);
--> statement-breakpoint
CREATE TABLE "organisations" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "organisations_slug_key" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "projects_key" UNIQUE("org_id","slug"),
	CONSTRAINT "projects_org_id_key" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "schema_versions" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"schema_id" text COLLATE "C" NOT NULL,
	"version" integer NOT NULL,
	"state" text NOT NULL,
	"source" text NOT NULL,
	"format_options" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"changelog" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"published_at" timestamp (3) with time zone,
	"deprecation" jsonb,
	CONSTRAINT "schema_versions_key" UNIQUE("org_id","schema_id","version"),
	CONSTRAINT "schema_versions_number_check" CHECK ("schema_versions"."version" > 0),
	CONSTRAINT "schema_versions_state_check" CHECK ("schema_versions"."state" IN ('pending_approval', 'published', 'deprecated', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "schemas" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"namespace" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"format" text NOT NULL,
	"description" text NOT NULL,
	"owner" text,
	"compatibility_policy" text NOT NULL,
	"tags" text[] NOT NULL,
	"metadata" jsonb NOT NULL,
	"status" text NOT NULL,
	"latest_version" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	CONSTRAINT "schemas_key" UNIQUE("org_id","namespace","name"),
	CONSTRAINT "schemas_org_id_key" UNIQUE("org_id","id"),
	CONSTRAINT "schemas_status_check" CHECK ("schemas"."status" IN ('active', 'deprecated', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "services" (
	"org_id" text COLLATE "C" NOT NULL,
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"application" text,
	"description" text NOT NULL,
	"owner" text,
	"tags" text[] NOT NULL,
	"metadata" jsonb NOT NULL,
	"origin" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "services_key" UNIQUE("org_id","name"),
	CONSTRAINT "services_org_id_key" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "usage_hourly" (
	"org_id" text COLLATE "C" NOT NULL,
	"bucket" timestamp (3) with time zone NOT NULL,
	"service_id" text COLLATE "C" NOT NULL,
	"namespace" text COLLATE "C" NOT NULL,
	"event" text COLLATE "C" NOT NULL,
	"role" text NOT NULL,
	"environment" text COLLATE "C" NOT NULL,
	"version" integer,
	"message_count" bigint NOT NULL,
	"error_count" bigint NOT NULL,
	CONSTRAINT "usage_hourly_key" UNIQUE NULLS NOT DISTINCT("org_id","bucket","service_id","namespace","event","role","environment","version")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "validation_hourly" (
	"org_id" text COLLATE "C" NOT NULL,
	"bucket" timestamp (3) with time zone NOT NULL,
	"schema_id" text COLLATE "C" NOT NULL,
	"version" integer NOT NULL,
	"outcome" text COLLATE "C" NOT NULL,
	"count" bigint NOT NULL,
	CONSTRAINT "validation_hourly_key" UNIQUE("org_id","bucket","schema_id","version","outcome")
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_version_fk" FOREIGN KEY ("org_id","schema_id","version") REFERENCES "public"."schema_versions"("org_id","schema_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compatibility_checks" ADD CONSTRAINT "compatibility_checks_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compatibility_checks" ADD CONSTRAINT "compatibility_checks_schema_fk" FOREIGN KEY ("org_id","schema_id") REFERENCES "public"."schemas"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declarations" ADD CONSTRAINT "declarations_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declarations" ADD CONSTRAINT "declarations_service_fk" FOREIGN KEY ("org_id","service_id") REFERENCES "public"."services"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declarations" ADD CONSTRAINT "declarations_event_fk" FOREIGN KEY ("org_id","namespace","event") REFERENCES "public"."events"("org_id","namespace","name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declarations" ADD CONSTRAINT "declarations_environment_fk" FOREIGN KEY ("org_id","environment") REFERENCES "public"."environments"("org_id","name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_namespace_fk" FOREIGN KEY ("org_id","namespace") REFERENCES "public"."namespaces"("org_id","name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "governance_policies" ADD CONSTRAINT "governance_policies_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "namespaces" ADD CONSTRAINT "namespaces_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "namespaces" ADD CONSTRAINT "namespaces_project_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_service_fk" FOREIGN KEY ("org_id","service_id") REFERENCES "public"."services"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_event_fk" FOREIGN KEY ("org_id","namespace","event") REFERENCES "public"."events"("org_id","namespace","name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_environment_fk" FOREIGN KEY ("org_id","environment") REFERENCES "public"."environments"("org_id","name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schema_versions" ADD CONSTRAINT "schema_versions_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schema_versions" ADD CONSTRAINT "schema_versions_schema_fk" FOREIGN KEY ("org_id","schema_id") REFERENCES "public"."schemas"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schemas" ADD CONSTRAINT "schemas_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schemas" ADD CONSTRAINT "schemas_event_fk" FOREIGN KEY ("org_id","namespace","name") REFERENCES "public"."events"("org_id","namespace","name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_hourly" ADD CONSTRAINT "usage_hourly_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_hourly" ADD CONSTRAINT "usage_hourly_service_fk" FOREIGN KEY ("org_id","service_id") REFERENCES "public"."services"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "validation_hourly" ADD CONSTRAINT "validation_hourly_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "validation_hourly" ADD CONSTRAINT "validation_hourly_schema_fk" FOREIGN KEY ("org_id","schema_id") REFERENCES "public"."schemas"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_keys_org_idx" ON "api_keys" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "approvals_state_idx" ON "approvals" USING btree ("org_id","state","id");--> statement-breakpoint
CREATE INDEX "audit_log_org_idx" ON "audit_log" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "audit_log_target_idx" ON "audit_log" USING btree ("org_id","target_id","id");--> statement-breakpoint
CREATE INDEX "audit_log_type_idx" ON "audit_log" USING btree ("org_id","target_type","id");--> statement-breakpoint
CREATE INDEX "compatibility_checks_schema_idx" ON "compatibility_checks" USING btree ("org_id","schema_id","id");--> statement-breakpoint
CREATE INDEX "compatibility_checks_failed_idx" ON "compatibility_checks" USING btree ("org_id","id") WHERE NOT "compatibility_checks"."compatible";--> statement-breakpoint
CREATE INDEX "declarations_event_idx" ON "declarations" USING btree ("org_id","namespace","event");--> statement-breakpoint
CREATE INDEX "observations_event_idx" ON "observations" USING btree ("org_id","namespace","event");--> statement-breakpoint
CREATE INDEX "schemas_name_idx" ON "schemas" USING btree ("org_id","name","id");--> statement-breakpoint
CREATE INDEX "schemas_tags_idx" ON "schemas" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "usage_hourly_event_idx" ON "usage_hourly" USING btree ("org_id","namespace","event","bucket");