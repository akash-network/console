CREATE TABLE "cosmos"."active_account_counts" (
	"day" date PRIMARY KEY NOT NULL,
	"daily" integer NOT NULL,
	"weekly" integer NOT NULL,
	"monthly" integer NOT NULL,
	"first_seen" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cosmos"."active_account_days" (
	"account_id" integer NOT NULL,
	"day" date NOT NULL,
	CONSTRAINT "active_account_days_account_id_day_pk" PRIMARY KEY("account_id","day")
);
--> statement-breakpoint
ALTER TABLE "cosmos"."active_account_days" ADD CONSTRAINT "active_account_days_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "cosmos"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "active_account_days_day_idx" ON "cosmos"."active_account_days" USING brin ("day");