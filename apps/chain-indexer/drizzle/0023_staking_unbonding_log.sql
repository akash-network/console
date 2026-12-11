CREATE TYPE "cosmos"."staking_unbonding_type" AS ENUM('unbond', 'cancel');--> statement-breakpoint
CREATE TABLE "cosmos"."staking_unbondings" (
	"height" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"tx_index" integer NOT NULL,
	"type" "cosmos"."staking_unbonding_type" NOT NULL,
	"delegator_account_id" integer NOT NULL,
	"validator_operator_address" text NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"completion_time" timestamp with time zone,
	"creation_height" bigint,
	CONSTRAINT "staking_unbondings_height_ordinal_pk" PRIMARY KEY("height","ordinal")
);
--> statement-breakpoint
ALTER TABLE "cosmos"."staking_unbondings" ADD CONSTRAINT "staking_unbondings_delegator_account_id_accounts_id_fk" FOREIGN KEY ("delegator_account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staking_unbondings_delegator_account_id_idx" ON "cosmos"."staking_unbondings" USING btree ("delegator_account_id");--> statement-breakpoint
CREATE INDEX "staking_unbondings_completion_time_idx" ON "cosmos"."staking_unbondings" USING btree ("completion_time");