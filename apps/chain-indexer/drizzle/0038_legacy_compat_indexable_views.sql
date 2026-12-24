ALTER TABLE "akash"."deployments" ADD COLUMN IF NOT EXISTS "leases_closed_height" bigint;--> statement-breakpoint
UPDATE akash.deployments d
SET leases_closed_height = derived.leases_closed_height
FROM (
  SELECT open.id,
         (SELECT max(l.closed_height) FROM akash.leases l WHERE l.deployment_id = open.id HAVING bool_and(l.closed_height IS NOT NULL)) AS leases_closed_height
  FROM akash.deployments open
  WHERE open.closed_height IS NULL
) derived
WHERE d.id = derived.id AND d.leases_closed_height IS DISTINCT FROM derived.leases_closed_height;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deployments_dseq_text_owner_idx" ON "akash"."deployments" USING btree (("dseq"::text),"owner_account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deployments_owner_legacy_open_idx" ON "akash"."deployments" USING btree ("owner_account_id","created_height") WHERE (COALESCE("akash"."deployments"."closed_height", "akash"."deployments"."leases_closed_height"))::integer IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leases_provider_created_covering_idx" ON "akash"."leases" USING btree ("provider_account_id","created_height","closed_height","predicted_closed_height","deployment_id","gseq","oseq","bseq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leases_closed_height_idx" ON "akash"."leases" USING btree ("closed_height");--> statement-breakpoint
CREATE OR REPLACE VIEW legacy_compat.deployment AS
SELECT d.id, o.address AS owner, d.dseq::text AS dseq, d.created_height AS "createdHeight",
       d.balance::double precision AS balance, trunc(d.deposit)::bigint AS deposit, d.denom,
       d.last_withdraw_height::integer AS "lastWithdrawHeight", d.withdrawn_amount::double precision AS "withdrawnAmount",
       COALESCE(d.closed_height, d.leases_closed_height)::integer AS "closedHeight"
FROM akash.deployments d
LEFT JOIN cosmos.accounts o ON o.id = d.owner_account_id;--> statement-breakpoint
CREATE OR REPLACE VIEW legacy_compat."deploymentGroup" AS
SELECT g.id, g.deployment_id AS "deploymentId", o.address AS owner, d.dseq::text AS dseq, g.gseq
FROM akash.deployment_groups g
LEFT JOIN akash.deployments d ON d.id = g.deployment_id
LEFT JOIN cosmos.accounts o ON o.id = d.owner_account_id;--> statement-breakpoint
CREATE OR REPLACE VIEW legacy_compat.lease AS
SELECT (l.deployment_id || '/' || l.gseq || '/' || l.oseq || '/' || l.bseq || '/' || l.provider_account_id) AS id,
       l.deployment_id AS "deploymentId", l.deployment_group_id AS "deploymentGroupId",
       o.address AS owner, d.dseq::text AS dseq, l.oseq, l.gseq, p.address AS "providerAddress",
       l.created_height AS "createdHeight", l.closed_height AS "closedHeight",
       LEAST(l.predicted_closed_height, 9223372036854775807)::bigint AS "predictedClosedHeight",
       l.price::double precision AS price, l.withdrawn_amount::double precision AS "withdrawnAmount", l.denom,
       l.cpu_units::integer AS "cpuUnits", l.gpu_units::integer AS "gpuUnits", l.memory_bytes AS "memoryQuantity",
       l.ephemeral_storage_bytes AS "ephemeralStorageQuantity", l.persistent_storage_bytes AS "persistentStorageQuantity",
       l.bseq
FROM akash.leases l
LEFT JOIN akash.deployments d ON d.id = l.deployment_id
LEFT JOIN cosmos.accounts o ON o.id = d.owner_account_id
LEFT JOIN cosmos.accounts p ON p.id = l.provider_account_id;--> statement-breakpoint
CREATE OR REPLACE VIEW legacy_compat.bid AS
SELECT (b.deployment_id || '/' || b.gseq || '/' || b.oseq || '/' || b.bseq || '/' || b.provider_account_id) AS id,
       o.address AS owner, d.dseq::text AS dseq, b.gseq, b.oseq, p.address AS provider,
       b.price::double precision AS price, b.created_height AS "createdHeight", b.bseq
FROM akash.bids b
LEFT JOIN akash.deployments d ON d.id = b.deployment_id
LEFT JOIN cosmos.accounts o ON o.id = d.owner_account_id
LEFT JOIN cosmos.accounts p ON p.id = b.provider_account_id;--> statement-breakpoint
CREATE OR REPLACE VIEW legacy_compat."providerAttributeSignature" AS
SELECT (s.owner_account_id || '/' || s.auditor_account_id || '/' || s.key) AS id,
       owner.address AS provider, auditor.address AS auditor, s.key, s.value
FROM akash.provider_audit_signatures s
LEFT JOIN cosmos.accounts owner ON owner.id = s.owner_account_id
LEFT JOIN cosmos.accounts auditor ON auditor.id = s.auditor_account_id;--> statement-breakpoint
CREATE OR REPLACE VIEW legacy_compat.block AS
SELECT b.height, b.datetime, upper(encode(b.hash, 'hex')) AS hash, b.proposer_address AS proposer,
       (b.datetime AT TIME ZONE 'UTC')::date::text AS "dayId", b.tx_count AS "txCount",
       b.height <= (SELECT last_aggregated_height FROM akash.network_state) AS "isProcessed",
       COALESCE(totals.total_tx_count, (
         SELECT base.total_tx_count + COALESCE((SELECT sum(since.tx_count) FROM cosmos.blocks since WHERE since.height > base.close_height AND since.height <= b.height), 0)
         FROM (
           (SELECT r.close_height, r.total_tx_count FROM akash.network_rollups r WHERE r.close_height <= b.height ORDER BY r.close_height DESC LIMIT 1)
           UNION ALL SELECT 0, 0
           ORDER BY 1 DESC LIMIT 1
         ) base
       ))::bigint AS "totalTxCount",
       COALESCE(day_close.total_uakt_spent, totals.total_uakt_spent)::double precision AS "totalUAktSpent",
       COALESCE(day_close.total_uusdc_spent, totals.total_uusdc_spent)::double precision AS "totalUUsdcSpent",
       COALESCE(day_close.active_lease_count, totals.active_lease_count) AS "activeLeaseCount",
       COALESCE(day_close.total_lease_count, totals.total_lease_count)::integer AS "totalLeaseCount",
       COALESCE(day_close.active_cpu_units, totals.active_cpu_units)::integer AS "activeCPU",
       COALESCE(day_close.active_gpu_units, totals.active_gpu_units)::integer AS "activeGPU",
       COALESCE(day_close.active_memory_bytes, totals.active_memory_bytes) AS "activeMemory",
       COALESCE(day_close.active_ephemeral_storage_bytes, totals.active_ephemeral_storage_bytes) AS "activeEphemeralStorage",
       COALESCE(day_close.active_persistent_storage_bytes, totals.active_persistent_storage_bytes) AS "activePersistentStorage",
       COALESCE(
         day_close.active_provider_count,
         CASE WHEN totals.height IS NOT NULL THEN (
           SELECT count(*) FROM akash.providers p WHERE p.created_height <= b.height AND (p.deleted_height IS NULL OR p.deleted_height > b.height)
         )::integer END
       ) AS "activeProviderCount",
       (CASE
         WHEN day_close.close_height IS NOT NULL THEN closed_spend.total_uusd_spent
         WHEN totals.height IS NOT NULL THEN
           (SELECT COALESCE(sum(COALESCE(closed.daily_usd_spent, (closed.daily_uusdc_spent + closed.daily_uact_spent) / 1000000)), 0) * 1000000 FROM akash.network_rollups closed WHERE closed.close_height < totals.height)
           + (totals.total_uakt_spent - COALESCE((SELECT max(closed.total_uakt_spent) FROM akash.network_rollups closed WHERE closed.close_height < totals.height), 0))
             * COALESCE((SELECT price.price FROM akash.daily_prices price WHERE price.denom = 'uakt' AND price.date = (totals.datetime AT TIME ZONE 'UTC')::date), 0)
           + (totals.total_uusdc_spent + totals.total_uact_spent - COALESCE((SELECT max(closed.total_uusdc_spent + closed.total_uact_spent) FROM akash.network_rollups closed WHERE closed.close_height < totals.height), 0))
       END)::double precision AS "totalUUsdSpent",
       COALESCE(day_close.total_uact_spent, totals.total_uact_spent)::double precision AS "totalUActSpent",
       bme.total_uakt_burned_for_uact::double precision AS "totalUaktBurnedForUact",
       bme.total_uact_minted::double precision AS "totalUactMinted",
       bme.total_uact_burned_for_uakt::double precision AS "totalUactBurnedForUakt",
       bme.total_uakt_reminted::double precision AS "totalUaktReminted",
       bme.vault_uakt::double precision AS "vaultUakt",
       (bme.total_uact_minted - bme.total_uact_burned_for_uakt)::double precision AS "outstandingUact"
FROM cosmos.blocks b
LEFT JOIN akash.network_rollups day_close ON day_close.close_height = b.height
LEFT JOIN akash.network_block_totals totals ON totals.height = b.height
LEFT JOIN (
  SELECT closed.close_height,
         sum(sum(COALESCE(closed.daily_usd_spent, (closed.daily_uusdc_spent + closed.daily_uact_spent) / 1000000))) OVER (ORDER BY closed.close_height) * 1000000 AS total_uusd_spent
  FROM akash.network_rollups closed
  GROUP BY closed.close_height
) closed_spend ON closed_spend.close_height = b.height
LEFT JOIN akash.bme_supply_totals bme
  ON bme.height = (SELECT max(latest.height) FROM akash.bme_supply_totals latest WHERE latest.height <= b.height)
  AND b.height >= (SELECT min(earliest.height) FROM akash.bme_supply_totals earliest);