DROP INDEX "cosmos"."balance_changes_height_event_index_idx";--> statement-breakpoint
ALTER TABLE "cosmos"."balance_changes" DROP COLUMN "id";--> statement-breakpoint
ALTER TABLE "cosmos"."balance_changes" ADD CONSTRAINT "balance_changes_height_event_index_pk" PRIMARY KEY("height","event_index");--> statement-breakpoint
ALTER TABLE "cosmos"."account_txs" ADD COLUMN "roles" smallint;--> statement-breakpoint
UPDATE "cosmos"."account_txs" AS row SET "roles" = folded."roles"
FROM (
  SELECT "account_id", "height", "tx_index", bit_or(CASE "role" WHEN 'signer' THEN 1 WHEN 'sender' THEN 2 ELSE 4 END)::smallint AS "roles"
  FROM "cosmos"."account_txs"
  GROUP BY "account_id", "height", "tx_index"
) AS folded
WHERE (row."account_id", row."height", row."tx_index") = (folded."account_id", folded."height", folded."tx_index");--> statement-breakpoint
DELETE FROM "cosmos"."account_txs" AS duplicate
USING "cosmos"."account_txs" AS kept
WHERE (duplicate."account_id", duplicate."height", duplicate."tx_index") = (kept."account_id", kept."height", kept."tx_index")
  AND duplicate."role" > kept."role";--> statement-breakpoint
ALTER TABLE "cosmos"."account_txs" DROP CONSTRAINT "account_txs_account_id_height_tx_index_role_pk";--> statement-breakpoint
ALTER TABLE "cosmos"."account_txs" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "cosmos"."account_txs" ALTER COLUMN "roles" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "cosmos"."account_txs" ADD CONSTRAINT "account_txs_account_id_height_tx_index_pk" PRIMARY KEY("account_id","height","tx_index");--> statement-breakpoint
DROP TYPE "cosmos"."account_tx_role";--> statement-breakpoint
DELETE FROM "indexer_deferred_indexes" WHERE "name" IN ('transactions_hash_idx', 'deployments_open_idx', 'bme_ledger_records_minted_denom_height_idx');--> statement-breakpoint
DROP INDEX IF EXISTS "cosmos"."transactions_hash_idx";--> statement-breakpoint
CREATE INDEX "transactions_hash_idx" ON "cosmos"."transactions" USING hash ("hash");--> statement-breakpoint
DROP INDEX IF EXISTS "akash"."deployments_open_idx";--> statement-breakpoint
CREATE INDEX "deployments_owner_open_idx" ON "akash"."deployments" USING btree ("owner_account_id","created_height") WHERE "akash"."deployments"."closed_height" IS NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "akash"."bme_ledger_records_minted_denom_height_idx";--> statement-breakpoint
CREATE INDEX "bme_ledger_records_minted_to_denom_height_idx" ON "akash"."bme_ledger_records" USING btree ("minted_to_account_id","minted_denom","height");
