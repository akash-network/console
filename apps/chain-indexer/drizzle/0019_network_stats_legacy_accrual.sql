CREATE TABLE "akash"."network_lease_expiries" (
	"height" numeric(30, 0) PRIMARY KEY NOT NULL,
	"lease_count" integer DEFAULT 0 NOT NULL,
	"cpu_units" bigint DEFAULT 0 NOT NULL,
	"gpu_units" bigint DEFAULT 0 NOT NULL,
	"memory_bytes" bigint DEFAULT 0 NOT NULL,
	"ephemeral_storage_bytes" bigint DEFAULT 0 NOT NULL,
	"persistent_storage_bytes" bigint DEFAULT 0 NOT NULL,
	"uakt_rate" numeric(38, 18) DEFAULT '0' NOT NULL,
	"uusdc_rate" numeric(38, 18) DEFAULT '0' NOT NULL,
	"uact_rate" numeric(38, 18) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "akash"."network_state" ADD COLUMN "active_uakt_rate" numeric(38, 18) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "akash"."network_state" ADD COLUMN "active_uusdc_rate" numeric(38, 18) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "akash"."network_state" ADD COLUMN "active_uact_rate" numeric(38, 18) DEFAULT '0' NOT NULL;--> statement-breakpoint
TRUNCATE "akash"."network_rollups";--> statement-breakpoint
DELETE FROM "akash"."network_state";
