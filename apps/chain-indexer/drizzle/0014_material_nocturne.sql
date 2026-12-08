CREATE TABLE "cosmos"."event_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cosmos"."tx_events" (
	"height" bigint NOT NULL,
	"tx_index" integer NOT NULL,
	"type_ids" integer[] NOT NULL,
	"events" jsonb NOT NULL,
	CONSTRAINT "tx_events_height_tx_index_pk" PRIMARY KEY("height","tx_index")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "event_types_type_idx" ON "cosmos"."event_types" USING btree ("type");--> statement-breakpoint
CREATE INDEX "tx_events_type_ids_idx" ON "cosmos"."tx_events" USING gin ("type_ids");