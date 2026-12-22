ALTER TABLE "provider_inventory" ADD COLUMN "akash_version" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "cosmos_sdk_version" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "versions_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip_region" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip_region_code" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip_country" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip_country_code" text;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip_lat" numeric;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "ip_lon" numeric;--> statement-breakpoint
ALTER TABLE "provider_inventory" ADD COLUMN "location_checked_at" timestamp with time zone;