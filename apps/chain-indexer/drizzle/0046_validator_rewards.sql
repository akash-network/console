ALTER TABLE "cosmos"."validators" ADD COLUMN "outstanding_rewards" jsonb;--> statement-breakpoint
ALTER TABLE "cosmos"."validators" ADD COLUMN "accumulated_commission" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blocks_proposer_address_height_idx" ON "cosmos"."blocks" USING btree ("proposer_address","height");