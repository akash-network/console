CREATE TYPE "cosmos"."ibc_channel_state" AS ENUM('opening', 'open', 'closed');--> statement-breakpoint
CREATE TYPE "cosmos"."ibc_client_status" AS ENUM('active', 'expired', 'frozen', 'unknown');--> statement-breakpoint
CREATE TABLE "cosmos"."ibc_channels" (
	"channel" integer PRIMARY KEY NOT NULL,
	"state" "cosmos"."ibc_channel_state" NOT NULL,
	"counterparty_channel" text,
	"client" text NOT NULL,
	"chain_id" text,
	"client_status" "cosmos"."ibc_client_status",
	"checked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ibc_transfers_waiting_idx" ON "cosmos"."ibc_transfers" USING btree ("channel","height") WHERE "cosmos"."ibc_transfers"."outcome" IS NULL;