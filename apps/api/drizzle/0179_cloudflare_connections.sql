CREATE TABLE "cloudflare_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"organization_id" uuid NOT NULL,
	"connected_by_user_id" uuid,
	"sealed_token" text NOT NULL,
	"zones" jsonb NOT NULL,
	"token_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloudflare_connections_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
ALTER TABLE "cloudflare_connections" ADD CONSTRAINT "cloudflare_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloudflare_connections" ADD CONSTRAINT "cloudflare_connections_connected_by_user_id_userSetting_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."userSetting"("id") ON DELETE set null ON UPDATE no action;