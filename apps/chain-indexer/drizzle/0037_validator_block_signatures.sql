CREATE TABLE "cosmos"."block_signatures" (
	"height" bigint PRIMARY KEY NOT NULL,
	"signed_validator_ids" integer[] NOT NULL,
	"nil_validator_ids" integer[] NOT NULL,
	"missed_validator_ids" integer[] NOT NULL,
	"unidentified_missed_count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cosmos"."consensus_addresses" (
	"id" serial PRIMARY KEY NOT NULL,
	"hex_address" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "consensus_addresses_hex_address_idx" ON "cosmos"."consensus_addresses" USING btree ("hex_address");