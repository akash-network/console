CREATE TABLE "akash"."bme_supply_totals" (
	"height" bigint PRIMARY KEY NOT NULL,
	"vault_uakt" numeric(38, 0) NOT NULL,
	"total_uakt_burned_for_uact" numeric(38, 0) NOT NULL,
	"total_uact_minted" numeric(38, 0) NOT NULL,
	"total_uact_burned_for_uakt" numeric(38, 0) NOT NULL,
	"total_uakt_reminted" numeric(38, 0) NOT NULL
);
