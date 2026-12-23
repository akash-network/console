CREATE TABLE "cosmos"."account_distribution" (
	"id" integer PRIMARY KEY NOT NULL,
	"height" bigint NOT NULL,
	"time" timestamp with time zone NOT NULL,
	"groups" jsonb NOT NULL,
	CONSTRAINT "account_distribution_singleton_check" CHECK ("cosmos"."account_distribution"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "cosmos"."account_ranks" (
	"rank" integer PRIMARY KEY NOT NULL,
	"account_id" integer NOT NULL,
	"available" numeric(38, 0) NOT NULL,
	"delegated" numeric(38, 0) NOT NULL,
	"unbonding" numeric(38, 0) NOT NULL,
	"total" numeric(38, 0) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cosmos"."account_ranks" ADD CONSTRAINT "account_ranks_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;