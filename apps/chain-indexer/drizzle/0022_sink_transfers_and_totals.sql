CREATE TYPE "akash"."sink_transfer_status" AS ENUM('pending', 'minted', 'voided', 'refund_pending', 'refunded');--> statement-breakpoint
CREATE TABLE "akash"."sink_totals_snapshots" (
	"height" bigint PRIMARY KEY NOT NULL,
	"pending_amount" numeric(38, 0) NOT NULL,
	"pending_count" integer NOT NULL,
	"minted_amount" numeric(38, 0) NOT NULL,
	"minted_count" integer NOT NULL,
	"voided_amount" numeric(38, 0) NOT NULL,
	"voided_count" integer NOT NULL,
	"refund_pending_amount" numeric(38, 0) NOT NULL,
	"refund_pending_count" integer NOT NULL,
	"refunded_amount" numeric(38, 0) NOT NULL,
	"refunded_count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "akash"."sink_transfers" (
	"height" bigint NOT NULL,
	"sequence" integer NOT NULL,
	"owner_account_id" integer NOT NULL,
	"recipient" text NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"status" "akash"."sink_transfer_status" NOT NULL,
	"has_void_order" boolean DEFAULT false NOT NULL,
	"status_height" bigint NOT NULL,
	"last_change_height" bigint NOT NULL,
	"last_change_ordinal" integer NOT NULL,
	CONSTRAINT "sink_transfers_height_sequence_pk" PRIMARY KEY("height","sequence")
);
--> statement-breakpoint
ALTER TABLE "akash"."sink_transfers" ADD CONSTRAINT "sink_transfers_owner_account_id_accounts_id_fk" FOREIGN KEY ("owner_account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sink_transfers_owner_account_id_idx" ON "akash"."sink_transfers" USING btree ("owner_account_id");--> statement-breakpoint
CREATE INDEX "sink_transfers_amount_idx" ON "akash"."sink_transfers" USING btree ("amount");