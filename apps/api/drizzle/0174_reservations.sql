SET lock_timeout = '3s';--> statement-breakpoint
CREATE TABLE "reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider_address" varchar NOT NULL,
	"gpu_model" varchar NOT NULL,
	"gpu_count" integer NOT NULL,
	"starts_at" date NOT NULL,
	"ends_at" date NOT NULL,
	"monthly_fee_cents" bigint NOT NULL,
	"stripe_subscription_id" varchar,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservations_gpu_count_positive" CHECK ("reservations"."gpu_count" > 0),
	CONSTRAINT "reservations_ends_after_start" CHECK ("reservations"."ends_at" > "reservations"."starts_at"),
	CONSTRAINT "reservations_monthly_fee_not_negative" CHECK ("reservations"."monthly_fee_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "reservation_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"reservation_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"saved_by" varchar(255) NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservation_versions_reservation_id_version_unique" UNIQUE("reservation_id","version")
);
--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation_versions" ADD CONSTRAINT "reservation_versions_reservation_id_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
LOCK TABLE "user_wallets" IN ACCESS EXCLUSIVE MODE NOWAIT;--> statement-breakpoint
ALTER TABLE "user_wallets" ADD COLUMN "reservation_id" uuid;--> statement-breakpoint
ALTER TABLE "user_wallets" ADD CONSTRAINT "user_wallets_reservation_id_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
CREATE UNIQUE INDEX "user_wallets_organization_id_unique_next" ON "user_wallets" USING btree ("organization_id") WHERE "user_wallets"."organization_id" IS NOT NULL AND "user_wallets"."reservation_id" IS NULL;--> statement-breakpoint
DROP INDEX "user_wallets_organization_id_unique";--> statement-breakpoint
ALTER INDEX "user_wallets_organization_id_unique_next" RENAME TO "user_wallets_organization_id_unique";--> statement-breakpoint
ALTER TABLE "user_wallets" ADD CONSTRAINT "user_wallets_reservation_id_unique" UNIQUE("reservation_id");--> statement-breakpoint
ALTER TABLE "user_wallets" ADD CONSTRAINT "user_wallets_reservation_wallet_has_no_user" CHECK ("user_wallets"."reservation_id" IS NULL OR "user_wallets"."user_id" IS NULL) NOT VALID;--> statement-breakpoint
RESET lock_timeout;
