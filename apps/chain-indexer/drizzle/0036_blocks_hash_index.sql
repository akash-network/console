CREATE INDEX IF NOT EXISTS "blocks_hash_idx" ON "cosmos"."blocks" USING hash ("hash");
