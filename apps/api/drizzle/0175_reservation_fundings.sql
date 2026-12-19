CREATE TYPE "public"."reservation_funding_status" AS ENUM('pending', 'landed');--> statement-breakpoint
CREATE TABLE "reservation_fundings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reservation_id" uuid NOT NULL,
	"stripe_invoice_id" varchar(255) NOT NULL,
	"address" varchar(255) NOT NULL,
	"amount_cents" bigint NOT NULL,
	"status" "reservation_funding_status" DEFAULT 'pending' NOT NULL,
	"tx_hash" varchar(64),
	"funded_by" varchar(255) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservation_fundings_stripe_invoice_id_unique" UNIQUE("stripe_invoice_id")
);
--> statement-breakpoint
ALTER TABLE "reservation_fundings" ADD CONSTRAINT "reservation_fundings_reservation_id_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations"("id") ON DELETE no action ON UPDATE no action;