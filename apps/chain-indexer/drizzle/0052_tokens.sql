CREATE TABLE "cosmos"."tokens" (
	"denom" text PRIMARY KEY NOT NULL,
	"path" text,
	"holder_count" integer NOT NULL,
	"price_usd" numeric,
	"priced_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "account_balances_other_denom_idx" ON "cosmos"."account_balances" USING btree ("denom") WHERE "cosmos"."account_balances"."denom" <> 'uakt';