CREATE TYPE "akash"."gpu_price_kind" AS ENUM('lease', 'bid');--> statement-breakpoint
CREATE TABLE "akash"."gpu_daily_prices" (
	"gpu" text NOT NULL,
	"date" date NOT NULL,
	"kind" "akash"."gpu_price_kind" NOT NULL,
	"vendor" text NOT NULL,
	"model" text NOT NULL,
	"ram" text,
	"interface" text,
	"count" integer NOT NULL,
	"gpu_units" bigint NOT NULL,
	"min" double precision NOT NULL,
	"p25" double precision NOT NULL,
	"median" double precision NOT NULL,
	"p75" double precision NOT NULL,
	"max" double precision NOT NULL,
	"weighted_average" double precision NOT NULL,
	CONSTRAINT "gpu_daily_prices_gpu_date_kind_pk" PRIMARY KEY("gpu","date","kind")
);
--> statement-breakpoint
CREATE TABLE "akash"."gpu_price_folded_days" (
	"date" date PRIMARY KEY NOT NULL,
	"akt_price_used" numeric(38, 18)
);
--> statement-breakpoint
CREATE INDEX "gpu_daily_prices_date_idx" ON "akash"."gpu_daily_prices" USING btree ("date");