CREATE TYPE "cosmos"."ibc_transfer_direction" AS ENUM('in', 'out');--> statement-breakpoint
CREATE TYPE "cosmos"."ibc_transfer_outcome" AS ENUM('received', 'refused', 'timed_out');--> statement-breakpoint
CREATE TABLE "cosmos"."ibc_transfers" (
	"direction" "cosmos"."ibc_transfer_direction" NOT NULL,
	"channel" integer NOT NULL,
	"sequence" bigint NOT NULL,
	"height" bigint NOT NULL,
	"tx_index" integer NOT NULL,
	"denom" text NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	"sender" text NOT NULL,
	"receiver" text NOT NULL,
	"outcome" "cosmos"."ibc_transfer_outcome",
	"settled_height" bigint,
	"relayer" text,
	CONSTRAINT "ibc_transfers_direction_channel_sequence_pk" PRIMARY KEY("direction","channel","sequence")
);
--> statement-breakpoint
CREATE INDEX "ibc_transfers_height_idx" ON "cosmos"."ibc_transfers" USING btree ("height","tx_index");--> statement-breakpoint
CREATE INDEX "ibc_transfers_channel_height_idx" ON "cosmos"."ibc_transfers" USING btree ("channel","direction","height","tx_index");