CREATE TABLE "frozen_wallet_days" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v4() NOT NULL,
	"network" varchar(16) NOT NULL,
	"date" date NOT NULL,
	"wallet_count" integer NOT NULL,
	"owner_frozen_wallet_count" integer NOT NULL,
	"liquid_uakt" bigint NOT NULL,
	"staked_uakt" bigint NOT NULL,
	"unbonding_uakt" bigint NOT NULL,
	"held_uakt" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "frozen_wallet_days_network_date_unique" ON "frozen_wallet_days" USING btree ("network","date");