CREATE TYPE "public"."app_build_status" AS ENUM('queued', 'building', 'deploying', 'ready', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."app_build_trigger" AS ENUM('import', 'push', 'manual', 'rollback');--> statement-breakpoint
CREATE TABLE "apps" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"user_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"repository" varchar(200) NOT NULL,
	"github_installation_id" uuid,
	"production_branch" varchar(255) NOT NULL,
	"preset" varchar(50),
	"port" integer NOT NULL,
	"cpu" double precision NOT NULL,
	"memory" varchar(20) NOT NULL,
	"storage" varchar(20) NOT NULL,
	"env" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"auto_deploy" boolean DEFAULT true NOT NULL,
	"production_deployment_ref" varchar(100),
	"production_build_id" uuid,
	"production_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_builds" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"app_id" uuid NOT NULL,
	"trigger" "app_build_trigger" NOT NULL,
	"status" "app_build_status" DEFAULT 'queued' NOT NULL,
	"branch" varchar(255) NOT NULL,
	"commit_sha" varchar(64) NOT NULL,
	"commit_message" text,
	"commit_author" varchar(255),
	"image" text,
	"build_ref" varchar(100),
	"report_token_hash" varchar(64),
	"logs" text DEFAULT '' NOT NULL,
	"logs_received_bytes" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github_installations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid,
	"installation_id" varchar(32) NOT NULL,
	"account_login" varchar(100) NOT NULL,
	"account_type" varchar(20) NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_installations_organization_id_installation_id_unique" UNIQUE("organization_id","installation_id")
);
--> statement-breakpoint
CREATE TABLE "github_webhook_deliveries" (
	"id" varchar(100) PRIMARY KEY NOT NULL,
	"event" varchar(50) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_user_id_userSetting_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."userSetting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_github_installation_id_github_installations_id_fk" FOREIGN KEY ("github_installation_id") REFERENCES "public"."github_installations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_organization_id_project_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_builds" ADD CONSTRAINT "app_builds_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_user_id_userSetting_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."userSetting"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "apps_organization_id_project_id_idx" ON "apps" USING btree ("organization_id","project_id");--> statement-breakpoint
CREATE INDEX "apps_repository_idx" ON "apps" USING btree ("repository");--> statement-breakpoint
CREATE INDEX "app_builds_app_id_created_at_idx" ON "app_builds" USING btree ("app_id","created_at");--> statement-breakpoint
CREATE INDEX "github_webhook_deliveries_created_at_idx" ON "github_webhook_deliveries" USING btree ("created_at");