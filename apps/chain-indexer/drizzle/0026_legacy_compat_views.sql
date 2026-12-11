DROP INDEX "cosmos"."blocks_datetime_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "network_rollups_close_height_idx" ON "akash"."network_rollups" USING btree ("close_height");--> statement-breakpoint
CREATE INDEX "blocks_datetime_idx" ON "cosmos"."blocks" USING btree ("datetime");--> statement-breakpoint
CREATE SCHEMA legacy_compat;--> statement-breakpoint
CREATE VIEW legacy_compat.deployment AS
SELECT d.id, o.address AS owner, d.dseq::text AS dseq, d.created_height AS "createdHeight",
       d.balance::double precision AS balance, trunc(d.deposit)::bigint AS deposit, d.denom,
       d.last_withdraw_height::integer AS "lastWithdrawHeight", d.withdrawn_amount::double precision AS "withdrawnAmount",
       COALESCE(
         d.closed_height,
         (SELECT max(l.closed_height) FROM akash.leases l WHERE l.deployment_id = d.id HAVING count(*) > 0 AND bool_and(l.closed_height IS NOT NULL))
       )::integer AS "closedHeight"
FROM akash.deployments d
JOIN cosmos.accounts o ON o.id = d.owner_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat."deploymentGroup" AS
SELECT g.id, g.deployment_id AS "deploymentId", o.address AS owner, d.dseq::text AS dseq, g.gseq
FROM akash.deployment_groups g
JOIN akash.deployments d ON d.id = g.deployment_id
JOIN cosmos.accounts o ON o.id = d.owner_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat."deploymentGroupResource" AS
SELECT (r.deployment_group_id * 1000 + r.idx) AS id, r.deployment_group_id AS "deploymentGroupId",
       r.cpu_units::integer AS "cpuUnits", r.gpu_units::integer AS "gpuUnits", r.gpu_vendor AS "gpuVendor", r.gpu_model AS "gpuModel",
       r.memory_bytes AS "memoryQuantity", r.ephemeral_storage_bytes AS "ephemeralStorageQuantity",
       r.persistent_storage_bytes AS "persistentStorageQuantity", r.count, r.price::double precision AS price
FROM akash.deployment_group_resources r;--> statement-breakpoint
CREATE VIEW legacy_compat.lease AS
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
JOIN akash.deployments d ON d.id = l.deployment_id
JOIN cosmos.accounts o ON o.id = d.owner_account_id
JOIN cosmos.accounts p ON p.id = l.provider_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat.bid AS
SELECT (b.deployment_id || '/' || b.gseq || '/' || b.oseq || '/' || b.bseq || '/' || b.provider_account_id) AS id,
       o.address AS owner, d.dseq::text AS dseq, b.gseq, b.oseq, p.address AS provider,
       b.price::double precision AS price, b.created_height AS "createdHeight", b.bseq
FROM akash.bids b
JOIN akash.deployments d ON d.id = b.deployment_id
JOIN cosmos.accounts o ON o.id = d.owner_account_id
JOIN cosmos.accounts p ON p.id = b.provider_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat.provider AS
SELECT a.address AS owner, pr.host_uri AS "hostUri", pr.created_height::integer AS "createdHeight",
       pr.deleted_height::integer AS "deletedHeight", COALESCE(pr.email, '') AS email, COALESCE(pr.website, '') AS website,
       NULL::varchar AS "akashVersion", NULL::varchar AS "cosmosSdkVersion", NULL::boolean AS "isOnline",
       NULL::timestamptz AS "lastCheckDate", NULL::text AS error, NULL::varchar AS ip, NULL::varchar AS "ipRegion",
       NULL::varchar AS "ipRegionCode", NULL::varchar AS "ipCountry", NULL::varchar AS "ipCountryCode",
       NULL::varchar AS "ipLat", NULL::varchar AS "ipLon", NULL::double precision AS uptime1d,
       NULL::double precision AS uptime7d, NULL::double precision AS uptime30d,
       pr.updated_height::integer AS "updatedHeight", NULL::uuid AS "lastSnapshotId", NULL::timestamptz AS "nextCheckDate",
       NULL::integer AS "failedCheckCount", NULL::uuid AS "lastSuccessfulSnapshotId", NULL::uuid AS "downtimeFirstSnapshotId"
FROM akash.providers pr
JOIN cosmos.accounts a ON a.id = pr.owner_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat."providerAttribute" AS
SELECT (pr.owner_account_id::bigint * 10000 + attribute.ordinality) AS id, a.address AS provider,
       attribute.value ->> 'key' AS key, attribute.value ->> 'value' AS value
FROM akash.providers pr
JOIN cosmos.accounts a ON a.id = pr.owner_account_id
CROSS JOIN LATERAL jsonb_array_elements(pr.attributes) WITH ORDINALITY AS attribute(value, ordinality);--> statement-breakpoint
CREATE VIEW legacy_compat."providerAttributeSignature" AS
SELECT (s.owner_account_id || '/' || s.auditor_account_id || '/' || s.key) AS id,
       owner.address AS provider, auditor.address AS auditor, s.key, s.value
FROM akash.provider_audit_signatures s
JOIN cosmos.accounts owner ON owner.id = s.owner_account_id
JOIN cosmos.accounts auditor ON auditor.id = s.auditor_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat.day AS
SELECT r.date::text AS id, r.date::timestamp AT TIME ZONE 'UTC' AS date, price.price::double precision AS "aktPrice",
       (COALESCE(lag(r.close_height) OVER (ORDER BY r.date), 0) + 1)::integer AS "firstBlockHeight",
       r.close_height::integer AS "lastBlockHeight", r.close_height::integer AS "lastBlockHeightYet",
       false AS "aktPriceChanged"
FROM akash.network_rollups r
LEFT JOIN akash.daily_prices price ON price.date = r.date AND price.denom = 'uakt'
UNION ALL
SELECT today.date::text, today.date::timestamp AT TIME ZONE 'UTC', price.price::double precision,
       (today.last_close + 1)::integer, NULL::integer, today.height::integer, false
FROM (
  SELECT (s.last_aggregated_at AT TIME ZONE 'UTC')::date AS date, s.last_aggregated_height AS height,
         COALESCE((SELECT max(close_height) FROM akash.network_rollups), 0) AS last_close
  FROM akash.network_state s
) today
LEFT JOIN akash.daily_prices price ON price.date = today.date AND price.denom = 'uakt'
WHERE today.height > today.last_close;--> statement-breakpoint
CREATE VIEW legacy_compat.block AS
SELECT b.height, b.datetime, upper(encode(b.hash, 'hex')) AS hash, b.proposer_address AS proposer,
       (b.datetime AT TIME ZONE 'UTC')::date::text AS "dayId", b.tx_count AS "txCount",
       b.height <= (SELECT last_aggregated_height FROM akash.network_state) AS "isProcessed",
       COALESCE((SELECT t.total_tx_count FROM akash.network_block_totals t WHERE t.height = b.height), (
         SELECT base.total_tx_count + COALESCE((SELECT sum(since.tx_count) FROM cosmos.blocks since WHERE since.height > base.close_height AND since.height <= b.height), 0)
         FROM (
           (SELECT r.close_height, r.total_tx_count FROM akash.network_rollups r WHERE r.close_height <= b.height ORDER BY r.close_height DESC LIMIT 1)
           UNION ALL SELECT 0, 0
           ORDER BY 1 DESC LIMIT 1
         ) base
       ))::bigint AS "totalTxCount",
       COALESCE((SELECT r.total_uakt_spent FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.total_uakt_spent FROM akash.network_block_totals t WHERE t.height = b.height))::double precision AS "totalUAktSpent",
       COALESCE((SELECT r.total_uusdc_spent FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.total_uusdc_spent FROM akash.network_block_totals t WHERE t.height = b.height))::double precision AS "totalUUsdcSpent",
       COALESCE((SELECT r.active_lease_count FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.active_lease_count FROM akash.network_block_totals t WHERE t.height = b.height)) AS "activeLeaseCount",
       COALESCE((SELECT r.total_lease_count FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.total_lease_count FROM akash.network_block_totals t WHERE t.height = b.height))::integer AS "totalLeaseCount",
       COALESCE((SELECT r.active_cpu_units FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.active_cpu_units FROM akash.network_block_totals t WHERE t.height = b.height))::integer AS "activeCPU",
       COALESCE((SELECT r.active_gpu_units FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.active_gpu_units FROM akash.network_block_totals t WHERE t.height = b.height))::integer AS "activeGPU",
       COALESCE((SELECT r.active_memory_bytes FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.active_memory_bytes FROM akash.network_block_totals t WHERE t.height = b.height)) AS "activeMemory",
       COALESCE((SELECT r.active_ephemeral_storage_bytes FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.active_ephemeral_storage_bytes FROM akash.network_block_totals t WHERE t.height = b.height)) AS "activeEphemeralStorage",
       COALESCE((SELECT r.active_persistent_storage_bytes FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.active_persistent_storage_bytes FROM akash.network_block_totals t WHERE t.height = b.height)) AS "activePersistentStorage",
       COALESCE(
         (SELECT r.active_provider_count FROM akash.network_rollups r WHERE r.close_height = b.height),
         CASE WHEN EXISTS (SELECT 1 FROM akash.network_block_totals t WHERE t.height = b.height) THEN (
           SELECT count(*) FROM akash.providers p WHERE p.created_height <= b.height AND (p.deleted_height IS NULL OR p.deleted_height > b.height)
         )::integer END
       ) AS "activeProviderCount",
       (CASE
         WHEN EXISTS (SELECT 1 FROM akash.network_rollups r WHERE r.close_height = b.height) THEN (
           SELECT sum(COALESCE(closed.daily_usd_spent, (closed.daily_uusdc_spent + closed.daily_uact_spent) / 1000000)) * 1000000
           FROM akash.network_rollups closed
           WHERE closed.close_height <= b.height
         )
         ELSE (
           SELECT (SELECT COALESCE(sum(COALESCE(closed.daily_usd_spent, (closed.daily_uusdc_spent + closed.daily_uact_spent) / 1000000)), 0) * 1000000 FROM akash.network_rollups closed WHERE closed.close_height < t.height)
                  + (t.total_uakt_spent - COALESCE((SELECT max(closed.total_uakt_spent) FROM akash.network_rollups closed WHERE closed.close_height < t.height), 0))
                    * COALESCE((SELECT price.price FROM akash.daily_prices price WHERE price.denom = 'uakt' AND price.date = (t.datetime AT TIME ZONE 'UTC')::date), 0)
                  + (t.total_uusdc_spent + t.total_uact_spent - COALESCE((SELECT max(closed.total_uusdc_spent + closed.total_uact_spent) FROM akash.network_rollups closed WHERE closed.close_height < t.height), 0))
           FROM akash.network_block_totals t WHERE t.height = b.height
         )
       END)::double precision AS "totalUUsdSpent",
       COALESCE((SELECT r.total_uact_spent FROM akash.network_rollups r WHERE r.close_height = b.height), (SELECT t.total_uact_spent FROM akash.network_block_totals t WHERE t.height = b.height))::double precision AS "totalUActSpent",
       (SELECT t.total_uakt_burned_for_uact FROM akash.bme_supply_totals t WHERE t.height <= b.height ORDER BY t.height DESC LIMIT 1)::double precision AS "totalUaktBurnedForUact",
       (SELECT t.total_uact_minted FROM akash.bme_supply_totals t WHERE t.height <= b.height ORDER BY t.height DESC LIMIT 1)::double precision AS "totalUactMinted",
       (SELECT t.total_uact_burned_for_uakt FROM akash.bme_supply_totals t WHERE t.height <= b.height ORDER BY t.height DESC LIMIT 1)::double precision AS "totalUactBurnedForUakt",
       (SELECT t.total_uakt_reminted FROM akash.bme_supply_totals t WHERE t.height <= b.height ORDER BY t.height DESC LIMIT 1)::double precision AS "totalUaktReminted",
       (SELECT t.vault_uakt FROM akash.bme_supply_totals t WHERE t.height <= b.height ORDER BY t.height DESC LIMIT 1)::double precision AS "vaultUakt",
       (SELECT t.total_uact_minted - t.total_uact_burned_for_uakt FROM akash.bme_supply_totals t WHERE t.height <= b.height ORDER BY t.height DESC LIMIT 1)::double precision AS "outstandingUact"
FROM cosmos.blocks b;--> statement-breakpoint
CREATE VIEW legacy_compat.bme_ledger_record AS
SELECT (r.denom || '/' || r.to_denom || '/' || r.source || '/' || r.record_height || '/' || r.sequence) AS id,
       r.height::integer AS height, r.sequence::integer AS sequence, burned_from.address AS burned_from, minted_to.address AS minted_to,
       r.burned_denom, r.burned_amount, r.burned_price, r.minted_denom, r.minted_amount, r.minted_price,
       r.remint_credit_issued_amount, r.remint_credit_accrued_amount
FROM akash.bme_ledger_records r
LEFT JOIN cosmos.accounts burned_from ON burned_from.id = r.burned_from_account_id
LEFT JOIN cosmos.accounts minted_to ON minted_to.id = r.minted_to_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat.bme_status_change AS
SELECT (c.height || '/' || c.ordinal) AS id, c.height::integer AS height, c.previous_status::text AS previous_status,
       c.new_status::text AS new_status, c.collateral_ratio
FROM akash.bme_status_changes c;--> statement-breakpoint
CREATE VIEW legacy_compat.sink_transfer AS
SELECT t.height::integer AS height, t.sequence, owner.address AS owner, t.recipient, t.amount, t.status::text AS status,
       t.has_void_order, t.status_height::integer AS status_height
FROM akash.sink_transfers t
JOIN cosmos.accounts owner ON owner.id = t.owner_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat.sink_totals_snapshot AS
SELECT s.height::integer AS height, s.pending_amount, s.pending_count, s.minted_amount, s.minted_count, s.voided_amount,
       s.voided_count, s.refund_pending_amount, s.refund_pending_count, s.refunded_amount, s.refunded_count
FROM akash.sink_totals_snapshots s;--> statement-breakpoint
CREATE VIEW legacy_compat.staking_unbonding AS
SELECT (u.height || '/' || u.ordinal) AS transaction_event_id, u.height::integer AS height,
       u.type::text AS type,
       delegator.address AS delegator, u.validator_operator_address AS validator, u.amount, u.completion_time,
       u.creation_height::integer AS creation_height
FROM cosmos.staking_unbondings u
JOIN cosmos.accounts delegator ON delegator.id = u.delegator_account_id;--> statement-breakpoint
CREATE VIEW legacy_compat.validator AS
SELECT v.operator_address AS id, v.operator_address AS "operatorAddress", v.account_address AS "accountAddress",
       v.hex_address AS "hexAddress", NULL::uuid AS "createdMsgId", v.moniker, COALESCE(v.identity, '') AS identity,
       COALESCE(v.website, '') AS website, COALESCE(v.details, '') AS description,
       COALESCE(v.security_contact, '') AS "securityContact", v.commission_rate::double precision AS rate,
       v.commission_max_rate::double precision AS "maxRate", v.commission_max_change_rate::double precision AS "maxChangeRate",
       v.min_self_delegation::bigint AS "minSelfDelegation", v.keybase_username AS "keybaseUsername",
       v.keybase_avatar_url AS "keybaseAvatarUrl"
FROM cosmos.validators v;
