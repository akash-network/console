CREATE TYPE "cosmos"."stake_change_type" AS ENUM('delegate', 'undelegate', 'cancel_undelegation', 'redelegate_in', 'redelegate_out');--> statement-breakpoint
CREATE TABLE "cosmos"."stake_changes" (
	"height" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"tx_index" integer NOT NULL,
	"type" "cosmos"."stake_change_type" NOT NULL,
	"delegator_account_id" integer NOT NULL,
	"validator_account_id" integer NOT NULL,
	"other_validator_account_id" integer,
	"amount" numeric(38, 0) NOT NULL,
	CONSTRAINT "stake_changes_height_ordinal_pk" PRIMARY KEY("height","ordinal")
);
--> statement-breakpoint
ALTER TABLE "cosmos"."stake_changes" ADD CONSTRAINT "stake_changes_delegator_account_id_accounts_id_fk" FOREIGN KEY ("delegator_account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cosmos"."stake_changes" ADD CONSTRAINT "stake_changes_validator_account_id_accounts_id_fk" FOREIGN KEY ("validator_account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cosmos"."stake_changes" ADD CONSTRAINT "stake_changes_other_validator_account_id_accounts_id_fk" FOREIGN KEY ("other_validator_account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stake_changes_validator_height_idx" ON "cosmos"."stake_changes" USING btree ("validator_account_id","height","ordinal");--> statement-breakpoint
CREATE INDEX "stake_changes_validator_other_height_idx" ON "cosmos"."stake_changes" USING btree ("validator_account_id","height","ordinal") WHERE "cosmos"."stake_changes"."type" <> 'delegate';--> statement-breakpoint
CREATE INDEX "stake_changes_delegator_height_idx" ON "cosmos"."stake_changes" USING btree ("delegator_account_id","height","ordinal");--> statement-breakpoint
CREATE INDEX "delegations_validator_shares_idx" ON "cosmos"."delegations" USING btree ("validator_operator_address","shares","delegator_account_id");