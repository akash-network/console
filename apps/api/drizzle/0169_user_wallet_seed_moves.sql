CREATE TYPE "public"."user_wallet_seed_move_status" AS ENUM('revoking', 'revoked', 'crediting', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "user_wallet_seed_moves" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"user_wallet_id" integer NOT NULL,
	"network" varchar(32) NOT NULL,
	"granter_address" varchar(128) NOT NULL,
	"from_address" varchar(128) NOT NULL,
	"from_seed_version" varchar(16) NOT NULL,
	"to_address" varchar(128) NOT NULL,
	"to_seed_version" varchar(16) NOT NULL,
	"status" "user_wallet_seed_move_status" NOT NULL,
	"read_limit" bigint NOT NULL,
	"read_height" bigint NOT NULL,
	"fee_limit" bigint NOT NULL,
	"fee_expires_at" timestamp with time zone,
	"revoke_sent_at" timestamp with time zone,
	"revoke_tx_hash" varchar(64),
	"failure" text,
	"claimed_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "user_wallet_seed_moves_user_wallet_from_address_unique" ON "user_wallet_seed_moves" USING btree ("user_wallet_id","network","from_address");