CREATE TABLE "cosmos"."message_type_days" (
	"day" date NOT NULL,
	"type_id" integer NOT NULL,
	"transaction_count" integer NOT NULL,
	"failed_count" integer NOT NULL,
	CONSTRAINT "message_type_days_day_type_id_pk" PRIMARY KEY("day","type_id")
);
--> statement-breakpoint
CREATE TABLE "cosmos"."transaction_days" (
	"day" date PRIMARY KEY NOT NULL,
	"transaction_count" integer NOT NULL,
	"failed_count" integer NOT NULL,
	"gas_used" bigint NOT NULL,
	"gas_wanted" bigint NOT NULL,
	"fees" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cosmos"."message_type_days" ADD CONSTRAINT "message_type_days_type_id_message_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "cosmos"."message_types"("id") ON DELETE no action ON UPDATE no action;