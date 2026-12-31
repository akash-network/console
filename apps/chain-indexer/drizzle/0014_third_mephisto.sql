CREATE TABLE "cosmos"."block_events" (
	"height" bigint PRIMARY KEY NOT NULL,
	"type_ids" integer[] NOT NULL,
	"events" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cosmos"."event_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "block_events_type_ids_idx" ON "cosmos"."block_events" USING gin ("type_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "event_types_type_idx" ON "cosmos"."event_types" USING btree ("type");