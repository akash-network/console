CREATE TABLE "cosmos"."network_info" (
	"id" integer PRIMARY KEY NOT NULL,
	"height" bigint NOT NULL,
	"time" timestamp with time zone NOT NULL,
	"supply" jsonb NOT NULL,
	"bond_denom" text NOT NULL,
	"bonded_tokens" numeric(38, 0) NOT NULL,
	"not_bonded_tokens" numeric(38, 0) NOT NULL,
	"bonded_ratio" numeric(38, 18),
	"inflation" numeric(38, 18) NOT NULL,
	"annual_provisions" numeric(38, 18) NOT NULL,
	"community_pool" jsonb NOT NULL,
	"params" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_info_singleton_check" CHECK ("cosmos"."network_info"."id" = 1)
);
