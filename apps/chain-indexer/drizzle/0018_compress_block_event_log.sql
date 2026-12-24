TRUNCATE "cosmos"."block_events";--> statement-breakpoint
ALTER TABLE "cosmos"."block_events" ALTER COLUMN "events" SET DATA TYPE bytea USING NULL;
