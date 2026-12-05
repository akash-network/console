CREATE TABLE "trial_credit_spend_days" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"network" varchar(16) NOT NULL,
	"date" date NOT NULL,
	"uusd_spent" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "trial_credit_spend_days_network_date_unique" ON "trial_credit_spend_days" USING btree ("network","date");