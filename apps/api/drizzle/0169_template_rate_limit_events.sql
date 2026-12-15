CREATE TYPE "public"."template_rate_limited_action" AS ENUM('create', 'version', 'publish', 'report');--> statement-breakpoint
CREATE TABLE "template_rate_limit_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"action" "template_rate_limited_action" NOT NULL,
	"user_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"happened_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "template_rate_limit_events" ADD CONSTRAINT "template_rate_limit_events_user_id_userSetting_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."userSetting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_rate_limit_events" ADD CONSTRAINT "template_rate_limit_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "template_rate_limit_events_user_id_action_happened_at_idx" ON "template_rate_limit_events" USING btree ("user_id","action","happened_at");--> statement-breakpoint
CREATE INDEX "template_rate_limit_events_organization_id_action_happened_at_idx" ON "template_rate_limit_events" USING btree ("organization_id","action","happened_at");--> statement-breakpoint
INSERT INTO "template_rate_limit_events" ("action", "user_id", "organization_id", "happened_at")
SELECT 'create', "author_id", "organization_id", "created_at" FROM "template"
WHERE "author_id" IS NOT NULL AND "created_at" > now() - interval '1 day';--> statement-breakpoint
INSERT INTO "template_rate_limit_events" ("action", "user_id", "organization_id", "happened_at")
SELECT 'version', v."created_by_id", t."organization_id", v."created_at" FROM "template_versions" v
JOIN "template" t ON t."id" = v."template_id"
WHERE v."version" > 1 AND v."created_by_id" IS NOT NULL AND v."created_at" > now() - interval '1 day';--> statement-breakpoint
INSERT INTO "template_rate_limit_events" ("action", "user_id", "organization_id", "happened_at")
SELECT 'publish', "user_id", "organization_id", "accepted_at" FROM "template_terms_acceptances"
WHERE "user_id" IS NOT NULL AND "accepted_at" > now() - interval '1 day';--> statement-breakpoint
INSERT INTO "template_rate_limit_events" ("action", "user_id", "organization_id", "happened_at")
SELECT 'report', "reporter_user_id", "reporter_organization_id", "created_at" FROM "template_reports"
WHERE "reporter_user_id" IS NOT NULL AND "reporter_organization_id" IS NOT NULL AND "created_at" > now() - interval '1 day';
