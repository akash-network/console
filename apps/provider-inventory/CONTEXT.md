# Bid Screening

A read-side service that pre-filters Akash providers likely to satisfy a deployment's **GroupSpec**, before invoking the JS bin-packer. Optimised for low-latency reads of *current* provider state, not for storing on-chain history. Lives in **`apps/provider-inventory`** alongside the **streamer** that feeds it; `apps/api` retains the public route only as a thin **bid-screening proxy** to the new app.

## Language

### Providers and their state

**provider**:
An Akash entity that offers compute resources. Identified by **owner** address. Static-ish on-chain record (host URI, region, attributes).
_Avoid_: node, host, vendor

**provider inventory**:
Live cluster state for a provider — nodes, GPUs, storage pools, and their allocation. Reflects "what could be leased right now". Stored as one row per provider in `provider_inventory`.
_Avoid_: provider snapshot, current snapshot

**provider snapshot**:
The legacy append-only history written by the 15-min poll in `apps/indexer`. Powers daily uptime graphs, dashboards, and the GPU repo. **Not** read by bid screening. Ownership of this off-chain history — snapshots, uptime, IP geolocation, and the GPU breakdown derived from inventory — is moving into `apps/provider-inventory` (it is deliberately kept out of the new `apps/chain-indexer`, which owns chain-derived data only); update this entry once that takeover lands.
_Avoid_: provider inventory

**node**:
A physical or virtual machine within a provider's cluster, with its own CPU/memory/ephemeral-storage capacity, its own GPU set, and its own ephemeral storage capabilities (HDD/SSD/NVMe). The bin-packer places replicas on individual nodes; cluster-aggregate capacity is not enough on its own to host a replica.
_Avoid_: machine, host, server

**ephemeral storage**:
Per-node scratch storage that disappears with the workload. Allocated against `nodeResources.ephemeralStorage`. Distinct from **persistent storage** which lives in cluster-wide pools.

**persistent storage**:
Cluster-wide storage pools identified by **storage class**. Each pool tracks `allocatable` and `allocated` independent of any node.

**storage class**:
A named pool of persistent storage on a provider (e.g. `beta1` for HDD, `beta2` for SSD, `beta3` for NVMe). `requirements.attributes.class` on a persistent volume must match a class the provider exposes.

**RAM storage class**:
A volume with `attributes.class = "ram"`. Allocated against node memory, not against ephemeral or persistent storage pools. **Persistent + RAM is invalid** and rejected by request validation.

**incident**:
One continuous stretch of a provider not answering, stored as a row in `provider_incidents`. Opened when the **streamer** exhausts its retries, closed on the first stream message after recovery. `ended_at IS NULL` means the provider is unreachable right now; `last_attempt_at` is when it was last dialled and is what tells a live outage from one left behind by a stalled streamer.
_Avoid_: downtime, outage record

**dead provider**:
A provider still registered on chain whose **incident** has been open longer than `DEAD_PROVIDER_UPDATED_THRESHOLD_MS` and whose chain record has not changed since. Counted in the `dead` gauge. Like every provider with an open **incident**, it is re-dialled on the **redial backoff** so a recovery still closes its incident.
_Avoid_: gone provider, stale provider

**redial backoff**:
How long the **discovery loop** waits before re-dialling an unreachable provider whose chain record has not changed: as long as its **incident** had lasted at the last attempt, so the gap doubles each time, kept between `OFFLINE_PROVIDER_REDIAL_MIN_DELAY_MS` and `OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS` and shortened by up to a fifth of random jitter. The cap must stay under the freshness window `apps/api` applies to `last_attempt_at`.
_Avoid_: retry interval

**ongoing outage**:
What `GET /v1/provider-outages` reports — an open **incident** older than the age the caller asks for, paired with the provider's address and `host_uri`. Consumers (today: `apps/api`) use it to decide whether a deployment's provider has been dark long enough to act on.
_Avoid_: incident feed

**uptime**:
The share of a window a provider was not inside an **incident**, as `uptime1d`, `uptime7d` and `uptime30d` from `GET /v1/provider-uptime` and `GET /v1/providers/{owner}/uptime`. An open incident counts as offline until now. Each window starts at the later of its usual start and the provider's `created_at` in `provider_inventory`, and is `null` while that leaves no time at all. Computed on read from `provider_incidents`, so ended incidents are kept for `INCIDENT_RETENTION_DAYS` (32 by default, never less than 31, whatever is configured) to always cover the 30-day window.
_Avoid_: availability, uptime snapshot

**uptime timeline**:
The last 24 hours of one provider as 96 synthesized checks, one per 15 minutes ending now, each `{ checkDate, isOnline }`. A check is offline when an **incident** covers any part of the 15 minutes ending at it, counting only the part after the provider's `created_at` for the step that straddles it; steps that end at or before `created_at` are left out. Same shape as the legacy **provider snapshot** checks that deploy-web draws as one bar per check.
_Avoid_: uptime history, checks

**provider versions**:
The Akash and Cosmos SDK versions a provider reports at `GET {hostUri}/version`, stored as `akash_version` and `cosmos_sdk_version` after semver normalisation (`v0.6.4` becomes `0.6.4`; a value that is not semver becomes null). A failed check keeps the last values; `versions_checked_at` is the last successful check.
_Avoid_: provider version (singular — there are two)

**provider location**:
Where a provider's host appears to be according to the **IP geolocation database**: the IP literal `host_uri` names, or else the lowest IPv4 address its host name resolves to (`ip`), with its region, country and coordinates (`ip_region`, `ip_country`, `ip_country_code`, `ip_lat`, `ip_lon`). `ip_region_code` stays null, since the database names regions without an ISO code. Looked up again only when the resolved IP changes; `location_checked_at` is the last time the IP was resolved. Unrelated to the `region` **self-attribute** a provider declares.
_Avoid_: provider region

### Daily history

**daily provider stats**:
One row per **provider** and UTC day in `provider_daily_stats`: active, pending and available CPU (millicores), GPU, memory, ephemeral and persistent storage (bytes), plus lease, deployment, node and GPU node counts, and `last_seen_at`. Active and pending come from the provider's reservations; available is the free capacity summed over nodes and storage pools, where an overcommitted or unlimited (-1) node adds nothing, as in the legacy indexer. Read through `GET /v1/provider-daily-stats`, which sums a day over providers and counts two owners sharing a `host_uri` once (the one seen last).
_Avoid_: provider snapshot, daily snapshot

**daily GPU stats**:
One row per **provider**, UTC day and GPU vendor/model in `provider_gpu_daily_stats`: GPU nodes carrying the model, GPUs of the model, and leased GPUs. A node's allocated GPUs are shared out over its GPUs, so a node mixing models leases a fraction of a GPU per model; a GPU node that reports no GPU details is filed under `Unknown`/`Unknown`. Read through `GET /v1/gpu-daily-stats`, which rounds and caps leased GPUs at the total per day and model.
_Avoid_: gpu snapshot, gpu breakdown (the `apps/api` route built on top)

**daily stats recorder**:
The providers-sync worker's loop that writes **daily provider stats** and **daily GPU stats** for today (UTC). Self-pacing like the **enrichment loop** (runs on boot, then `PROVIDER_DAILY_STATS_INTERVAL_MS` after each run, 15 min by default). Records only providers the **prefilter** would trust (`is_online AND is_online_since IS NOT NULL`), so a row left over from a previous streamer generation is never recorded. Each run overwrites today's rows of the providers it sees, so a day keeps the last values recorded for it, the stream-fed counterpart of the legacy "last successful snapshot of the day". Never deletes a past day.
_Avoid_: snapshot job, stats poller

**legacy history import**:
The one-time `import-legacy-history` CLI that copies the legacy indexer's past into **daily provider stats** and **daily GPU stats**, so the provider graphs keep their history when they switch over. For each UTC day it takes each provider's last successful **provider snapshot** (`isLastSuccessOfDay`), with `last_seen_at` = its `checkDate`, `host_uri` from the legacy `provider` row at import time, the snapshot's own active, pending and available totals, and its GPU nodes split exactly as the **daily stats recorder** splits them. A provider day already stored is kept (`ON CONFLICT DO NOTHING`), so the recorder's rows always win and re-running changes nothing. Providers whose values the columns cannot hold are skipped, as the recorder skips them. Runbook: [docs/legacy-history-import.md](docs/legacy-history-import.md).
_Avoid_: backfill job, migration

**day-end grace**:
The optional `dayEndGraceMinutes` on the daily stats routes: count a provider on a day only when its `last_seen_at` is within that many minutes of the day's end (of now, for today). Mirrors the legacy provider graphs, which only count a provider whose last successful snapshot is within `PROVIDER_UPTIME_GRACE_PERIOD_MINUTES` of the day's last block. Leaving it out counts every provider recorded that day, as the legacy GPU breakdown does.

### Requests

**GroupSpec**:
The user-supplied deployment requirement, originating from SDL. Carries `resources` (CPU, memory, GPU, storage per replica × count) and `requirements` (attribute constraints + auditor signers).
_Avoid_: deployment spec, manifest

**replica**:
A single instance of a service in a deployment. The **GroupSpec** lists resource units with `count` replicas each. The **bin-packer** must place every replica on some **node**.

**resource unit** / **group**:
One entry in **GroupSpec.resources**. A set of resources (CPU, memory, GPU, storage) requested for `count` replicas. All replicas in the same unit share the same resource shape; replicas in different units may have different shapes.

**requested architecture**:
The CPU architecture a **GroupSpec** asks for, carried as the `arch` attribute on a resource's CPU. Exactly `amd64` or `arm64` — the SDL writes no implicit default, so a spec that names none is screened as `amd64` by the **bin-packer**, matching the provider bid engine. Anything else is a bad request, not an empty result.
_Avoid_: cpu arch attribute, platform

**reported architecture**:
The architecture a **node** says it runs, from `cpu.info[].arch` in the provider's inventory stream. Empty on nodes whose inventory operator predates architecture reporting. Beats the **declared architecture** whenever both exist, and a value that is neither `amd64` nor `arm64` makes the node ineligible for every request rather than falling back.
_Avoid_: observed arch, node arch

**declared architecture**:
The `hardware-cpu-arch` **self-attribute** (or **signed-attribute**) a provider writes about itself. Unverified, so it only stands in for nodes with no **reported architecture**, and is normalized on read because providers spell it by hand (`x86_64`, `aarch64`). Often not an architecture at all — mainnet declares `x86`, `x64-86`, `Zen 4`, `AMD EPYC-Rome` — so an unrecognized one counts as no declaration.
_Avoid_: hardware-cpu-arch, advertised arch

**glob attribute**:
A **GroupSpec.requirements.attributes** entry whose `key` contains `*` or `?`. Matched against provider attribute keys via PG regex (`~`). Works under SeqScan; not GIN-accelerated.

### Attributes and auditing

**self-attribute**:
A `(key, value)` declared by the provider on chain in `MsgUpdateProvider`. Stored as one element of `self_attributes JSONB` on `provider_inventory`. The same key may appear with multiple values.

**signed-attribute**:
A `(key, value, auditor)` written on chain when an auditor signs an attribute about a provider. Stored as one element of `signed_attributes JSONB`. Multiple auditors may sign the same `(key, value)`; auditors may also sign values that disagree with the provider's self-declaration.

**audited-by set**:
Denormalised union of all auditor addresses that have signed any attribute on a provider. `audited_by TEXT[]` on `provider_inventory`. Used for the cheap "is this provider audited by AUDITOR" path that bypasses unpacking `signed_attributes`.

**AUDITOR (constant)**:
A specific auditor address used by the application to mark "audited" providers in bid-screening result responses. Distinct from the user-supplied `requirements.signedBy` filter, which can list arbitrary auditors.

### Pipeline parts

**streamer**:
The component inside `apps/provider-inventory` that owns long-lived `streamStatus` gRPC connections to every active provider, diffs incoming messages against in-memory state, and writes changes to **provider inventory**. Runs in the same process as the **bid-screening API**; single replica, single writer to `provider_inventory`.
_Avoid_: collector, indexer, sync worker

**bid-screening proxy**:
The handler in `apps/api` that owns the public `/v1/bid-screening` route after cutover. Validates auth, forwards request body and user context to `apps/provider-inventory`'s `/v1/bid-screening`, returns the response. Carries no bid-screening domain code itself.
_Avoid_: bid-screening service (which lives in `apps/provider-inventory`), bid-screening client

**discovery loop**:
The streamer's polling loop that calls the akash chain SDK's `Provider/Providers` and `Audit/AllProvidersAttributes` queries to learn about new, removed, and renamed (hostUri-changed) providers and to refresh self- and signed-attributes. Runs immediately on service boot, then re-arms itself via recursive `setTimeout` every 10 min (self-pacing — never overlapping). Dedupes by `hostUri`, keeping the most recently created provider when two owners collide on the same hostUri. Independent of the legacy indexer's provider/attribute pipeline — does not read the legacy DB tables.

**enrichment loop**:
The providers-sync worker's loop that refreshes **provider versions** and **provider location** for every online provider. Self-pacing like the **discovery loop** (runs on boot, then `PROVIDER_ENRICHMENT_INTERVAL_MS` after each run, 30 min by default) and independent of the **streamer**: it never blocks a stream or bid screening, and writes only its own columns, never `updated_at`. Runs at most `PROVIDER_ENRICHMENT_CONCURRENCY` checks at once (10), each request bounded by `PROVIDER_ENRICHMENT_REQUEST_TIMEOUT_MS` (10 s). Refuses hosts that resolve to private addresses. Geolocation is a local lookup in the **IP geolocation database**.
_Avoid_: enricher, version poll

**IP geolocation database**:
DB-IP's free IP to City Lite database (CC BY 4.0, attribution required), downloaded from `IP_GEOLOCATION_DATABASE_BASE_URL` (default `https://download.db-ip.com/free`) as `dbip-city-lite-YYYY-MM.mmdb.gz` on the first lookup of each month, falling back to the previous month until the new edition is published, and held in memory (about 125 MB). A failed download is retried at most once an hour; until then the loaded edition keeps serving. Anything that displays a **provider location** must credit it with a link: "IP Geolocation by DB-IP" (https://db-ip.com).
_Avoid_: ip-api

**3-strike rule**:
The streamer's reconnect policy — three exponential-backoff retries (~1 s, 2 s, 4 s, full jitter), then flip `is_online = false`. Reconnect attempts continue indefinitely afterward with a longer backoff (capped near 5 min).

**diff cache**:
Per-provider in-memory copy of the last successfully-applied state held by the streamer. Each incoming `streamStatus` message is compared against it; identical messages are silently dropped, divergent messages flow through **projectRow** to a single `UPDATE`. Reset to empty on every reconnect, so the first message after a reconnect always writes through.

**projectRow**:
Pure function `(streamMessage) → row`. Computes the rollup columns and denormalised `audited_by` from the streamed inventory, packs the bin-packer payload into `inventory` JSONB, and returns the full row to `UPDATE`. The single source of truth for how stream state maps to DB columns.

**rollup columns**:
Plain columns on `provider_inventory` (`total_available_*`, `max_node_free_*`, `gpu_models`, `storage_classes`) computed by the streamer from incoming inventory and written in the same `UPDATE` as the JSONB payload. They exist to keep the **prefilter** a single-table SeqScan.

**is_online_since startup ritual**:
The single `UPDATE provider_inventory SET is_online_since = NULL` the streamer issues before opening any streams on boot. Because the partial prefilter index is defined `WHERE is_online AND is_online_since IS NOT NULL`, this empties the index until each stream's first message reasserts liveness — preventing bid screening from trusting rows that may have gone stale during streamer downtime.

**online warm-up**:
A cold-boot-only step that runs after the **`is_online_since` startup ritual** and before the first **discovery loop** tick. Reads `WHERE is_online = true` from `provider_inventory` and fires `streamStatus` connections to those owners using their cached `host_uri`. Does not block on the connections settling — the discovery loop runs concurrently against fresh chain data and reconciles (restart on hostUri change, stopAndDelete on chain absence). Purpose is to collapse the prefilter blackout window: with ~1960 chain providers but only ~83 reachable, prioritising the known-online subset lets them acquire the stream-connection semaphore permits ahead of chain-poll-discovered dead providers, so the partial prefilter index repopulates in seconds rather than minutes. `is_online` is preserved across streamer restarts (only `is_online_since` is nulled by the ritual), so the read after the ritual is valid. No freshness filter on `is_online = true`: stale rows just fall through to the 3-strike rule like any unreachable provider — no regression vs. today.
_Avoid_: warm boot, online preflight, warm-start

**prefilter**:
The SQL stage that narrows the provider set on cluster aggregates and per-node max-free dimensions, plus the gates a provider's bid engine checks before it looks at hardware: placement attributes, the auditor's signature on each of them, an advertised `capabilities/gpu/...` key matching the order's GPU attribute, and an advertised `capabilities/storage/<group>/...` group carrying each volume's attributes. Intentionally lossy — false positives flow through to the **bin-packer**; false negatives are bugs. One round-trip, one row per candidate, JSONB carries the bin-packer payload.

**bin-packer**:
The JS algorithm in `cluster-inventory-matcher.service.ts` that places replicas onto nodes greedily and decides whether the cluster can host the **GroupSpec**. The strict check.
_Avoid_: matcher, scheduler

### Read surfaces

**fresh stream**:
A provider row with `is_online AND is_online_since IS NOT NULL`: the streamer has an open channel and has received a message since it last connected. The same predicate the **prefilter** uses. No code path nulls `is_online_since` on boot today (the **`is_online_since` startup ritual** is not implemented), so rows the previous streamer left online keep counting as fresh until the **3-strike rule** marks them offline. `updated_at` says nothing about freshness, because the **diff cache** drops identical messages and the column only moves on a change.
_Avoid_: recently updated, active provider

**provider state**:
What `GET /v1/providers` and `GET /v1/providers/{owner}/inventory` answer for a provider: liveness (`isOnline`, `isOnlineSince`, **last seen**), **provider versions**, **provider location**, lease and deployment counts, resource stats and nodes, all derived from its **provider inventory** row and its open **incident**. Stats follow the legacy **provider snapshot** units: CPU in millicores, memory and storage in bytes, GPUs in units; `active` and `pending` are the reservations the provider streams, `available` is the sum over nodes (or storage pools) of allocatable minus allocated, never negative. Every quantity is clamped to `[0, 2^53 - 1]` so a provider reporting absurd values cannot break the response.
_Avoid_: provider snapshot, provider details

**last seen**:
`lastSeenAt` in **provider state**. The response time while the provider has a **fresh stream**; once offline, the `started_at` of its open **incident** (when the streamer gave up on it); null otherwise, which covers a provider that never streamed (its inventory is still `{}`), one between losing its stream and its incident opening, and an online row whose `is_online_since` is null.
_Avoid_: last online date, last check date

**network capacity**:
What `GET /v1/network-capacity` answers: the **provider state** stats summed over providers with a **fresh stream** (plus those within the **grace period** when one is asked for), one provider per `host_uri` (a fresh stream wins, then the most recently stored row), with `total = active + pending + available` and the provider and node counts. Sums saturate at `2^53 - 1`.
_Avoid_: network stats, dashboard capacity

**GPU node**:
An entry of `GET /v1/gpu-nodes`: a **node** with allocatable GPUs on a provider with a **fresh stream** (or within the **grace period** when one is asked for), one provider per `host_uri`, with its allocation as reported and its GPU devices. `signedBy` keeps providers whose **audited-by set** contains any listed auditor, the legacy "signed by any of" filter.
_Avoid_: gpu row, gpu listing

**grace period**:
The optional `graceMinutes` (0 to 1440, default 0) on **network capacity** and **GPU nodes**. Above 0 it also counts a provider without a **fresh stream** whose stored inventory is not `{}` and whose last known good time is within that many minutes, using the stored inventory as its data. The last known good time is the open **incident**'s `started_at` for an offline provider, `updated_at` (the mark-offline write) for an offline provider whose incident has not opened yet, and `updated_at` (the last stream write) for an online row whose `is_online_since` is null. `updated_at` only moves on a change, so the last one undercounts how recently a quiet provider was seen.
_Avoid_: uptime grace, stale window

## Relationships

- A **provider** has exactly one **provider inventory** row; the **streamer** is the only writer.
- A **provider inventory** row carries the full **bin-packer** payload (`inventory` JSONB) and **rollup columns** for the **prefilter**.
- A **provider inventory** row carries `self_attributes` and `signed_attributes` (denormalised from chain queries; see `discovery loop`) plus `audited_by`.
- Two **providers** with the same `hostUri` collapse into one stream connection (latest by `createdHeight` wins).
- The **prefilter** reads only `provider_inventory`; the legacy `provider*` tables are not joined.
- Architecture is checked by the **bin-packer** alone, never the **prefilter**: it needs per-node data, and an architecture-free request must screen exactly as it did before.
- `apps/api` calls the **bid-screening proxy** for every `/v1/bid-screening` request; the proxy makes a single internal HTTP call to `apps/provider-inventory` and returns the response unchanged.
- The legacy **provider snapshot** tables coexist; readers other than bid screening still use them.
- **Provider versions** and **provider location** are written only by the **enrichment loop**; the **streamer** and the **discovery loop** leave those columns alone.
- **Daily provider stats** and **daily GPU stats** are written by the **daily stats recorder**, which reads only `provider_inventory`, and by the one-time **legacy history import**, which reads the legacy **provider snapshot** tables over a read-only connection and only adds provider days that are not stored yet. Nothing in this app writes to the legacy tables.

## Example dialogue

> **Engineer:** "If a provider goes offline mid-request, do we filter it out immediately?"
>
> **Domain expert:** "The **streamer** flips `is_online` to `false` after the **3-strike rule** completes (~7-10 s). The row stays. The **prefilter** filters by `is_online AND is_online_since IS NOT NULL`, so dead providers drop out without the row being deleted."
>
> **Engineer:** "And on streamer restart? The row's `is_online` may still claim true from before the crash."
>
> **Domain expert:** "That's what the **`is_online_since` startup ritual** handles. The streamer nulls `is_online_since` on every row before opening any streams. The prefilter index drops to zero rows. As streams reconnect, each first message resets `is_online_since = now()`. Healthy providers re-qualify within seconds; unreachable ones never do."
>
> **Engineer:** "So why don't we set `is_online = false` directly on startup instead of nulling a separate column?"
>
> **Domain expert:** "Because `is_online` is owned by the **3-strike rule** and represents a stream-local truth. The startup ritual is a *separate* invariant — 'this row was written by a *previous* streamer generation' — and a separate column keeps the two concerns from fighting each other. It also leaves `is_online = true` intact across restarts, which is what the **online warm-up** reads to know which providers to prioritise on cold boot."
>
> **Engineer:** "If the **GroupSpec** asks for region=us-west, do I match the **self-attribute** or the **signed-attribute**?"
>
> **Domain expert:** "Both, once the spec names auditors. `requirements.attributes` always matches **self-attributes**. With `requirements.signedBy` set, each `allOf` auditor (or at least one `anyOf` auditor) must also have signed every requested attribute as a **signed-attribute**, mirroring the bid engine's `MatchRequirements`. With no requested attributes, `signedBy` only asks that the auditor audited the provider."

## Flagged ambiguities

- **"snapshot"** was used for both the legacy historical row and the bid-screening current state. Resolved: legacy = **provider snapshot**, bid-screening = **provider inventory**.
- **"daily stats" source: snapshot or stream?** Resolved: stream. The legacy history is an append-only **provider snapshot** per provider every 15 min (plus node, CPU, GPU and storage rows), written by its own HTTP/gRPC poll; its readers only ever use the last successful snapshot of each day. Provider inventory already holds every provider's current state from the **streamer**, so the **daily stats recorder** rolls that into one row per provider and day instead of polling providers a second time and keeping intraday rows no reader needs. Intraday history is therefore not kept, and the day's values are the last ones recorded while the provider's stream was trusted.
- **"online"** in `provider.isOnline` (legacy) means "passed the last 15-min HTTP probe". In `provider_inventory.is_online` it means "streamer has an open `streamStatus` channel and has received at least one message since reconnect". These will diverge intentionally.
- **"attribute"** without qualifier is ambiguous. Always say **self-attribute** or **signed-attribute** — they are independent on-chain facts and the **prefilter** treats them differently.
- **"architecture"** without qualifier is ambiguous, and the three senses disagree on purpose. **requested** comes from the deployment, **reported** from the node's inventory, **declared** from the provider's own attribute. Precedence is reported, then declared, then `amd64` — and only a **reported** value can take a node out of the running entirely.
- **"available CPU"** vs **"max node free CPU"** — `total_available_cpu` is the cluster sum, used to filter on the GroupSpec total; `max_node_free_cpu` is the largest single-node free slice, used to filter on the largest replica. The first does not imply the second.
- **"uptime"** in the legacy indexer divides offline time by the full window and takes it from 15-minute probes: time before a provider's first snapshot counts as online, and each failed probe counts as offline until the next probe. **uptime** here starts the window at `created_at`, so a provider offline since it appeared reads 0 rather than close to 1, and takes offline time from **incident** start and end, which only open after the **3-strike rule** gives up, so blips shorter than the retries are not counted. Provider rows that existed before `created_at` was added carry that migration's time instead of their first sighting.
- **"storage"** is overloaded. **Ephemeral storage** is per-node and disappears with the workload. **Persistent storage** is cluster-wide and survives. **RAM storage** is allocated against node memory. The three are tracked separately and flow through different rollup columns.
- **"online"** for the legacy readers had a grace period: `PROVIDER_UPTIME_GRACE_PERIOD_MINUTES` (3 h) kept a provider in network capacity and the GPU lists for hours after its last successful 15-min check, using that check's data. **Network capacity** and **GPU nodes** match it only when the caller passes `graceMinutes`; with the default 0 a provider leaves them as soon as it loses its **fresh stream**. The reference time differs too: legacy used the last successful check, the **grace period** uses the start of the outage.
- **"available"** in **provider state** treats the `-1` unlimited sentinel as nothing free, as the legacy snapshot did. The **bin-packer** reads the same sentinel as unlimited (`availableCapacity`). Both are deliberate: the first is a statistic, the second a placement check.
