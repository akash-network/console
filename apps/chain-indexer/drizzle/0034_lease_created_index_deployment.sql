DROP INDEX IF EXISTS "akash"."deployment_events_lease_created_idx";--> statement-breakpoint
DELETE FROM "public"."indexer_deferred_indexes" WHERE "name" = 'deployment_events_lease_created_idx';--> statement-breakpoint
CREATE INDEX "deployment_events_lease_created_idx" ON "akash"."deployment_events" USING btree ("height","tx_index","msg_index","deployment_id") WHERE "akash"."deployment_events"."type" = 'lease_created';
