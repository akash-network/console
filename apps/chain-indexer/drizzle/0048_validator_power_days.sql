CREATE TABLE "cosmos"."validator_power_days" (
	"hex_address" text NOT NULL,
	"day" date NOT NULL,
	"power" bigint NOT NULL,
	"height" bigint NOT NULL,
	CONSTRAINT "validator_power_days_hex_address_day_pk" PRIMARY KEY("hex_address","day")
);
