DROP INDEX IF EXISTS "cosmos"."messages_type_id_idx";--> statement-breakpoint
DELETE FROM "public"."indexer_deferred_indexes" WHERE "name" = 'messages_type_id_idx';--> statement-breakpoint
CREATE INDEX "messages_type_id_height_idx" ON "cosmos"."messages" USING btree ("type_id","height","tx_index","index");--> statement-breakpoint
CREATE INDEX "transactions_memo_height_idx" ON "cosmos"."transactions" USING btree ("memo","height","index") WHERE length("cosmos"."transactions"."memo") <= 256;
