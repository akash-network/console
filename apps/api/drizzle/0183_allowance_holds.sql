CREATE TYPE "public"."allowance_hold_kind" AS ENUM('deposit', 'grant');--> statement-breakpoint
CREATE TABLE "allowance_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" integer NOT NULL,
	"kind" "allowance_hold_kind" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "allowance_holds_wallet_id_idx" ON "allowance_holds" USING btree ("wallet_id");