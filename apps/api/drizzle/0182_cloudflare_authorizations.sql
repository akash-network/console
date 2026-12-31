ALTER TABLE "cloudflare_connections" ADD COLUMN "sealed_refresh_token" text;--> statement-breakpoint
ALTER TABLE "cloudflare_connections" ADD COLUMN "access_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloudflare_connections" ADD COLUMN "refused_at" timestamp with time zone;