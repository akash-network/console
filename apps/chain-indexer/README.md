# Chain Indexer

Rewrite of the Akash blockchain indexer as an encapsulated app with its own database and, eventually, its own public REST API. Design doc and discussion live in the Linear project (see CON-803).

One codebase, several processes. The role is picked at runtime:

```
INDEXER_ROLE = sync | backfill | api | jobs
NETWORK      = mainnet | sandbox | testnet
```

All four roles are implemented: `sync` (live tail with per-block atomic commits and a parent-hash continuity check), `backfill` (historical catch-up over an explicit height range, an archive-only pass that fills the raw block archive, or a single-module replay), `api` (the read-only REST service below) and `jobs` (the scheduled side tasks below). The full mainnet procedure lives in [docs/mainnet-backfill-runbook.md](docs/mainnet-backfill-runbook.md).

## Scope

This app owns **chain-derived data only**: blocks, transactions, messages, on-chain provider/audit records, and the network aggregates computed from them. Off-chain provider data — pinging provider `/status` endpoints, provider inventory, uptime, IP geolocation, and the GPU breakdown derived from inventory — lives in `apps/provider-inventory`, not here. The one deliberate off-chain exception is **pricing** (AKT price history) plus **Keybase** validator identity, which the `jobs` role fetches because the daily USD aggregates and validator records need them; those enrich chain entities rather than providers.

Writers do not use leader election. Inserts are natural-keyed and conflict-ignoring and the `indexer_state` checkpoint only moves forward (`GREATEST` upsert), so overlapping writers on the same stream (e.g. two pods during a rolling deploy) duplicate work but cannot corrupt data or regress the checkpoint. Run one replica per writer role (`replicas: 1` for sync, `parallelism: 1` for backfill Jobs) to avoid the wasted work.

## Running locally

Create `env/.env` with at least:

```
NETWORK=sandbox
POSTGRES_DB_URI=postgres://user:password@localhost:5432/chain-indexer
```

RPC endpoints default to the network's public nodes from `@akashnetwork/net`; override with a comma-separated `RPC_NODE_ENDPOINTS`. With no checkpoint in the database, sync starts at the current chain tip (set `SYNC_START_HEIGHT` to start elsewhere). Migrations run automatically on boot.

Each request goes to the node with the lowest expected wait, which is its moving average latency times the requests it already has in flight. A node not measured yet goes first, so every node gets measured once. A node that fails is benched for `RPC_NODE_COOLDOWN_MS` (default 30 s), doubling on each failure in a row up to 15 minutes, and logs `RPC_NODE_FAILED`. A 429 or 503 with `Retry-After` benches the node for that long instead (capped at 15 minutes), logs `RPC_NODE_THROTTLED` and doesn't count as a failure. A load-balanced endpoint such as `rpc.akashnet.net` sometimes answers "height N must be less than or equal to the current blockchain height" for a block within two heights of the tip it reported a moment earlier, while that block is still propagating. The pool doesn't bench the node for that. It waits `RPC_TIP_RACE_RETRY_MS` (default 1 s) and asks the same node again, up to three times, then moves on to the next node, logging `RPC_NODE_BEHIND_TIP`. A node still behind the tip after three requests in a row is benched like any other failure, logging `RPC_NODE_FAILED` with the usual cooldown.

```bash
npm run dev
```

Then check progress:

```bash
curl localhost:3092/v1/status
```

The checkpoint height should advance as blocks land in `cosmos.blocks`, `cosmos.transactions`, and `cosmos.messages`.

## Sync metrics

The sync role exports four OpenTelemetry gauges alongside its logs: `indexer_sync_height` (the last block it committed), `indexer_sync_lag_blocks` (how far that is behind the chain tip), `indexer_sync_lag_seconds` (how long ago that block was produced) and `indexer_sync_last_commit_timestamp_seconds` (the Unix time at which sync last committed a block). The lag in seconds is computed at collection time from the committed block's own time, so a sync that is up but not committing (retrying an unreachable RPC pool, for example) reports a growing lag instead of freezing at its last value. The tip behind the block lag is read again every `SYNC_TIP_REFRESH_INTERVAL_MS` (default 15 s) beside block sync, so the block lag keeps growing through a long catch-up or a block stuck in retries rather than holding the value from before it. A failed refresh keeps the last tip and logs `SYNC_TIP_REFRESH_FAILED` at debug. A fatal error such as `CHAIN_CONTINUITY_BROKEN` exits the process, so alert on the lag in seconds, on `time() - indexer_sync_last_commit_timestamp_seconds` (no commit for N minutes) and on the series going missing. At startup the checkpoint block counts as committed at the time of the start, so a restarted sync reports its lag before it commits anything and the last-commit alert measures from the restart. While live sync follows the tip the lag stays around one block time.

A failing step (an RPC fetch, a block commit, a statement or lock timeout) is retried up to ten times with backoff from 1 s to 30 s. The first two failures in a row log their retry event (`SYNC_BLOCK_RETRY`, `SYNC_TIP_FETCH_RETRY`, `BACKFILL_COMMIT_RETRY` and so on) at warn, and every failure from the third on logs it at error, so a step that keeps failing reaches error-level alerting well before the retries run out.

### Liveness

On the sync role `GET /v1/healthz` answers 503 with `{ "data": { "status": "stalled", "lastProgressAt", "stalledForSeconds" } }` once sync has gone `SYNC_LIVENESS_WINDOW_MS` (default ten minutes) without progress, and 200 `{ "data": { "status": "ok" } }` otherwise. Committing a block is progress, so working through a long backlog never trips it, and so is a poll that finds sync already at the tip, so a quiet chain with no new blocks does not either. A block stuck in retries, or a statement stuck on the database, makes none. Waiting out another process's deferred-index restore (see [Writer timeouts](#writer-timeouts)) counts as progress, since sync cannot commit until the restore does. The window starts only once the sync loop does, after the deferred indexes are restored and genesis is seeded, so a long index rebuild at boot never fails the probe. Point the sync Deployment's liveness probe at `/v1/healthz` so Kubernetes restarts a wedged pod. The api, backfill and jobs roles never record progress and keep answering 200.

### Chain continuity

Each block's parent hash has to match the hash of the last block sync committed. When the node that served a block disagrees, sync fetches the height again from a different node (the pool leaves the first one out) before deciding. If the second node's block chains on, sync logs `CHAIN_CONTINUITY_NODE_DISAGREED` at error with both node names and carries on with the second node's block. If the second node serves the same conflicting parent, or there is no other node to ask, sync logs `CHAIN_CONTINUITY_BROKEN` at error with the node names and halts. If the two nodes disagree with each other as well, the height is retried like any transient failure. Nodes are named by the host of their endpoint, never the full URL, so a token in an endpoint's path or query stays out of the logs.

### Writer timeouts

The sync, backfill and jobs roles (and the CLI scripts, which run as the default `sync` role) bound every session at the server, so a lock wait or a runaway statement fails and is retried instead of hanging the loop without an error:

| Variable                                | Default         | Bounds                                    |
| --------------------------------------- | --------------- | ----------------------------------------- |
| `WRITER_STATEMENT_TIMEOUT_MS`           | 600000 (10 min) | any single statement                      |
| `WRITER_LOCK_TIMEOUT_MS`                | 120000 (2 min)  | any wait for a lock                       |
| `WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS` | 300000 (5 min)  | a session idle inside an open transaction |

Set any of them to `0` to turn it off; a blank value keeps the default. The defaults sit well above what the writers legitimately take: a 200-block backfill batch commits in about one to two seconds on mainnet and a 1,000-block replay batch in about five, every insert is chunked at 2,000 rows, and the staking snapshot writes its whole set in one short transaction after fetching it. The lock timeout covers a writer queued behind another writer's batch transaction (backfill, replay handoff), which is why it is in minutes, not seconds.

The one lock a writer can legitimately wait on for longer is a deferred-index restore. It rebuilds every deferred index in one transaction, so it holds the `SHARE` locks of `blocks`, `transactions`, `messages` and the akash tables until it commits, which can take a long time on mainnet. A writer whose lock wait times out while another session holds the index deferral lock (`pg_locks`) keeps waiting without spending its retries, logging `WRITER_WAITING_FOR_INDEX_RESTORE` at most once a minute, and carries on once the restore commits. Any other lock timeout is retried like any transient failure. The restore and the deferral themselves lift the statement and lock timeouts inside their own transaction, so a second pod's restore waits for the first. The replay handoff, which loads the tail blocks while holding its transaction open, lifts the idle-in-transaction timeout for that transaction only. A timeout surfaces as a Postgres error (`55P03` for a lock, `57014` for a statement) on the step's retry log line. The api role keeps its own read-only bound, `API_STATEMENT_TIMEOUT_MS`.

The backfill role, which also runs module replays, opens its sessions with `synchronous_commit = off`, so a batch commit doesn't wait for its WAL flush. A Postgres crash can lose the last few hundred milliseconds of those commits. Each batch commits together with its checkpoint, so the run resumes from the checkpoint and writes the batch again. Sync keeps the server default: a sync commit flushes the WAL up to its own position, and that makes every earlier backfill commit durable too.

## Public API

`INDEXER_ROLE=api` serves a stateless, read-only REST API over the indexed data, documented at `GET /v1/doc` (OpenAPI 3.0). Any number of replicas can run; none of them writes. The query routes are mounted on the api role only; a sync, backfill or jobs process serves just `/healthz` and `/v1/status`, so a heavy query can never land on the writer's connection pool. The first endpoints target the worst offenders of the legacy API:

| Endpoint                                                      | Serves                                                                                                                                                                                  |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/blocks?limit=20`                                     | The most recent blocks with their proposer resolved to a validator                                                                                                                      |
| `GET /v1/blocks/{height}`                                     | One block with its transactions and their message types                                                                                                                                 |
| `GET /v1/addresses/{address}/transactions?limit=20&before=`   | An address's transactions newest first, with the roles it played in each, whether more follow and a cursor to the next page                                                             |
| `GET /v1/network-stats?days=30`                               | Active leases, resources and spend as of the last aggregated block, plus the most recent closed days                                                                                    |
| `GET /v1/network-info`                                        | The latest supply, staking pool, inflation, community pool and module params                                                                                                            |
| `GET /v1/status`                                              | Per-stream checkpoints, dead letters and deferred indexes                                                                                                                               |
| `GET /v1/transactions/{hash}`                                 | One transaction with its memo, error and codespace, fee payer and granter, timeout height, signers with their sequences, decoded messages and events                                    |
| `GET /v1/addresses/{address}/messages?type=&limit=20&before=` | The messages of an address's transactions newest first, optionally of one type, with a cursor to the next page                                                                          |
| `GET /v1/addresses/{address}/balance-history?before=`         | An address's balance changes newest first, optionally of one `denom` and between `from` and `to`, each with its block time, transaction, reason and counterparty                        |
| `GET /v1/addresses/{address}/balance-summary?from=&to=`       | What an address received and sent per reason and denom over a window of block time: by default the 30 days before `to` or now, and at most 366 days                                     |
| `GET /v1/addresses/{address}/balances`                        | An address's current non-zero balance in each denom, from the ledger's running totals                                                                                                   |
| `GET /v1/addresses/{address}/delegations`                     | An address's delegations as of the latest staking snapshot, with each one's shares valued at its validator's exchange rate, largest first                                               |
| `GET /v1/addresses/{address}/unbondings`                      | An address's unbonding entries as of the latest staking snapshot, soonest release first                                                                                                 |
| `GET /v1/search?q=`                                           | The block, transaction, account, validator or proposal a query names: a height or proposal id, a transaction hash, an account, operator or consensus address, or the start of a moniker |
| `GET /v1/validators?status=`                                  | Every validator, or those of one bond status, most tokens first, with its consensus address, commission, jailing, bonded share and uptime                                               |
| `GET /v1/validators/{operatorAddress}`                        | One validator with its description, delegator count, uptime, latest 10,000 blocks proposed and latest 100 heights signed                                                                |
| `GET /v1/validators/{address}/uptime`                         | One validator's uptime and what it signed and proposed at each of the latest 100 heights                                                                                                |
| `GET /v1/validator-uptime`                                    | Every validator's signed and missed blocks over the uptime window                                                                                                                       |
| `GET /v1/proposals?status=&limit=20&before=`                  | Governance proposals newest first, with a cursor to the next page                                                                                                                       |
| `GET /v1/proposals/{id}`                                      | One proposal with its content, deposit, final tally and voters per option                                                                                                               |
| `GET /v1/proposals/{id}/votes?limit=50&before=`               | Each voter's latest vote on a proposal, most recent first, with a cursor to the next page                                                                                               |
| `GET /v1/deployments/{owner}/{dseq}/bids?limit=100&after=`    | Every bid placed on a deployment's orders, losing and closed bids included, with its outcome, price and block times                                                                     |
| `GET /v1/providers/{owner}/leases?state=all&limit=50&before=` | A provider's leases newest first, active, closed or both, with their deployment, lifetime and price                                                                                     |
| `GET /v1/proposals/{id}/deposits?limit=50&before=`            | The deposits on a proposal, newest first, with a cursor to the next page                                                                                                                |
| `GET /v1/network-stats/intraday?hours=24&bucketMinutes=10`    | The network totals as of the last block of each bucket over the last hours, oldest first                                                                                                |
| `GET /v1/prices?denom=uakt&from=&to=`                         | A token's daily close in dollars, oldest first, from `daily_prices`                                                                                                                     |
| `GET /v1/gpu-prices/history?model=&from=&to=`                 | A gpu's daily lease and bid prices in USD per gpu per hour over a window of UTC days (30 by default, 366 at most), oldest first, from the `gpu-prices` job                              |
| `GET /v1/gpu-prices/models`                                   | Every gpu with a price history, by key, with its first day and the prices of its last day                                                                                               |
| `GET /v1/transactions/failure-stats?from=&to=`                | Failed transactions in a window of block time (7 days by default, 31 at most) counted by codespace, code and first message type                                                         |

Address history reads the activity log, whose primary key `(account_id, height, tx_index)` lets one backward index scan order a page, with the roles of each transaction already folded into its row, and reads one row past the page to tell whether more follow, so a page never counts the address's whole history. Page with `before=<height>-<txIndex>` (the previous page's `nextCursor`): the scan starts below the cursor, so every page costs the same. `skip` is still accepted, counted from the cursor when one is set, but only up to 10,000, since an offset walks the index row by row: on the busiest mainnet address (about 22.5 million rows) offset 0 answers in 0.15 ms, 100,000 in 2.4 s and 2,000,000 in 50 s. Blocks and transactions are primary-key lookups, and the messages of one type in a height window are one range of `messages_type_id_height_idx`, whatever the window. A transaction's events come from its block's row in `block_events`, read by key and decompressed. An address's messages join a bounded slice of its activity log (5,000 transactions a page) to `messages` by primary key, so a type the address rarely sent can return a short or empty page that still carries a cursor, instead of walking the whole history in one statement. Search resolves each query shape through a primary, unique or hash index (or the few hundred `validators` rows); a 64-character hex query is looked up as both a transaction hash and a block hash. Validators are a few hundred rows read whole. A validator's delegators are counted from the staking snapshot's `delegations` (a scan of about 170,000 rows on mainnet, around 10 ms), and its proposed blocks from a primary-key range of the latest blocks. Its uptime comes from the stored commit signatures (see [Validator uptime](#validator-uptime)). A proposal's votes are one range of the `proposal_votes` key. An address's balance history and summary read `balance_changes` through `balance_changes_account_height_idx` `(account_id, height, event_index)`: a page (50 changes by default, at most 200) is one backward range scan below the `before=<height>-<eventIndex>` cursor, and a summary one range of the window's heights, which is why a summary spans at most 366 days. Without that index, the history of an address whose changes all sit in old blocks walks the primary key down from the newest block. An address's balances, delegations and unbonding entries are each one primary-key range of its account id; delegations and unbonding entries come from the staking snapshot, which the sync role replaces whole, so they are as fresh as its last run. The deposit end, voting end and final tally are null until the `gov-proposals` job copies them from the chain. Hashes are uppercase hex, and exact amounts (spend totals, fees) travel as strings.

A deployment's bids are one range of the `bids` primary key, losing and closed bids included, since this indexer keeps a bid once it closes. A bid is `won` when its lease row exists, so a winning bid stays told apart from the losing ones after both close. Each carries `microUsdPerBlock`, the price at the AKT close of the day the bid was placed (uusdc and uact at par), and null when `daily_prices` has no close for that day. On a seeded database of 3 million bids, a page took under 1 ms.

A provider's leases are read backwards through its range of `leases_provider_created_covering_idx`, which also holds the close and predicted close heights a `state` filter needs, and paged by `before=<createdHeight>-<deploymentId>-<gseq>-<oseq>-<bseq>`. A lease is `active` while it is open and its predicted close height is above the newest block, as the network stats count it, so a lease whose escrow ran out is `closed` before anyone closes it on chain. Its `microUsdPerBlock` is the price at the AKT close of the day the lease was created (uusdc and uact at par), null without that day's close. On a seeded database of 500,000 leases, 125,000 of them on one provider, a page of any state took under 10 ms.

A proposal's deposits are one range of the `proposal_deposits` key, a depositor's deposits in one block summed into one row. Prices are the closes the `price-history` job records per UTC day, read as a range of the `daily_prices` key, with both ends of the window inclusive and optional. Both answer in under 2 ms on a seeded database.

A gpu's price history is one range of the `gpu_daily_prices` key `(gpu, date, kind)`, the lease and bid rows of each day grouped into one entry. The model list reads each gpu's first and last day in one statement and joins back the rows of its last day by key, so a day the `gpu-prices` job folds in the meantime never shows half its rows. Both read only the rollup, never bids or leases.

Transaction failure stats turn the window into a range of heights through `blocks_datetime_idx` and read the failed transactions in it from `transactions_failed_height_idx`, a partial index of the rows whose `code` is not 0, as an index-only scan. Each failed transaction's first message is looked up by key for its type. The window defaults to the 7 days before now and spans at most 31 days, so the count stays well under the statement timeout. On a seeded 9 million transactions with 5% failing (about 16 times mainnet's rate), the widest window took 110 ms, against a scan of every transaction in the window without the index.

Intraday network stats read `network_block_totals`, which keeps the totals of every block for the last three days: each bucket of `bucketMinutes` (aligned to UTC multiples of the bucket) keeps its last block, found as the highest height per bucket and joined back by key, and a window of `hours` can make at most 500 points. On a seeded 72 hours of blocks (43,200 rows) the widest window took 35 ms, and a day of 5-minute buckets 9 ms.

The messages of a deployment (`GET /v1/deployments/{owner}/{dseq}/messages?limit=100&before=`) come newest first, at most 100 a page, with a cursor to the next page. A page orders the keys of at most 5,000 of the deployment's messages from its event log, so a page can be short or empty while a cursor still follows, and reads hashes and block times for its own messages only. As in the legacy explorer, v1beta1 and v1beta2 `MsgWithdrawLease` messages are left out (with every event they caused, an overdraw close included) and later withdrawal versions are listed. The type of a message is looked up only when its height falls inside the heights those two types span on chain, found from `messages_type_id_height_idx`, so a deployment created after them never touches `messages` to page. Before pagination a deployment with 18,264 withdrawals took 48 s cold to return all 18,371 rows, and one with 14,500 v1beta1 withdrawals 8 s to return 4.

The api role connects with `default_transaction_read_only` on and a per-statement timeout (`API_STATEMENT_TIMEOUT_MS`, default 9 s, just under console-api's 10 s request timeout), whatever credentials it is given, and it never runs migrations: point `POSTGRES_DB_URI` at a read-only database role and deploy a writer role first. The routes console-api reads from background work with a longer deadline, `GET /v1/provider-lease-revenues` and `GET /v1/gpu-deployment-bids`, run their statements in a transaction under `API_SLOW_STATEMENT_TIMEOUT_MS` (default 29 s, just under console-api's `CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS`). A request whose client hangs up, console-api giving up at its deadline included, cancels the statements it still has running on the server, so an abandoned query never holds one of the pod's 10 connections until its timeout. Every role's client binds its queries to the request they run for, so outside a request (sync, backfill, jobs) nothing changes. `SERVER_ORIGIN` is advertised as the server in the OpenAPI document.

The api role records `chain_indexer_http_server_duration_ms`, a histogram of the time it took to answer each request, labelled `route` (the route template, such as `/v1/blocks/:height`, or `unmatched` for a path no route serves), `method` and `status_class` (`2xx`, `4xx`, `5xx`). Its buckets run from 5 ms to 30 s with edges at the 9 s and 29 s statement timeouts, so a p95 per route can be alerted on.

Internal consumers get a typed client from the committed OpenAPI document. `npm run swagger:gen` rebuilds `swagger/openapi.json` from the routes, and `npm run generate:chain-indexer -w packages/console-api-types` regenerates the `@akashnetwork/console-api-types/chain-indexer` entry consumed through `@akashnetwork/openapi-sdk`:

```ts
import { createApi } from "@akashnetwork/openapi-sdk";
import { operations, type paths } from "@akashnetwork/console-api-types/chain-indexer";

const api = createApi<paths, typeof operations>(operations, { baseUrl: "https://chain-indexer.example" });
const { data } = await api.v1.listAddressTransactions({ address, skip: 0, limit: 20 });
```

## Jobs role

`INDEXER_ROLE=jobs` runs the side tasks on their own schedules, in their own process, so a slow scrape never delays ingestion:

- `price-history` (every `PRICE_SYNC_INTERVAL_MS`, default hourly) fetches CoinGecko's daily USD close for `PRICE_COINGECKO_ID` (default `akash-network`; set it empty to disable) over the last 360 days into `akash.daily_prices`, then restates `daily_usd_spent` on exactly the rollup days whose price moved.
- `keybase-identities` (every `KEYBASE_SYNC_INTERVAL_MS`, default six hours) resolves each validator's on-chain `identity` (a Keybase key suffix) to `keybase_username` and `keybase_avatar_url`, and clears both once the identity is removed, malformed or unknown to Keybase, so a rotated identity never keeps its old name. A failed lookup is logged and retried next run.
- `escrow-check` (every `ESCROW_CHECK_INTERVAL_MS`, default daily) compares the escrow funds of every open deployment and the withdrawn amount and balance of every open lease with the chain's own state at the `sync` checkpoint height. Each difference is logged as `ESCROW_CHECK_DIFFERENCE` and the run is recorded as failed; a clean run logs `ESCROW_CHECK_OK`. A lease the chain is reclaiming counts as open, since it is paid until its deadline closes it. Deployments the settlement closed at an overdraw and the chain has not closed yet (`closed_by_settlement`) are left out on both sides with their leases, and the check is skipped while an `akash` replay runs. It needs a node that still serves the checkpoint height.

- `network-info` (every `NETWORK_INFO_INTERVAL_MS`, default ten minutes) reads the chain's total supply of every denom (paged), the staking pool, the mint module's inflation and annual provisions, the community pool and the params of `staking`, `slashing`, `distribution`, `mint`, `gov`, `bank`, `consensus`, `deployment`, `market`, `bme`, `oracle`, `hold`, `sink` and `wasm`, all at the tip height the run starts at, and replaces the single row of `cosmos.network_info` that `GET /v1/network-info` serves (404 until the first run). The bonded ratio is the bonded tokens over the bond denom's total supply. No history is kept, and a snapshot never replaces one taken at a higher height. Any failed query fails the run and leaves the previous snapshot in place, so a snapshot never mixes fresh and missing figures. Escrow has no params query, and `take` and the v1 `oracle` params are not registered on mainnet or sandbox, so those are left out.

- `gov-proposals` (every `GOV_PROPOSALS_INTERVAL_MS`, default ten minutes) fills each proposal's `deposit_end_time`, `voting_end_time` and final tally from the chain's own copy, listed in pages of 50 with `cosmos.gov.v1.Query/Proposals` at the tip. The blocks carry neither the gov params those times come from nor the voting-power-weighted tally. The writer already stamps `voting_start_time` with the time of the block whose submit or deposit started voting, and the job fills it too for proposals indexed before it did. A tally is written only once the index has the proposal ended as well, so a chain read ahead of sync never shows a final tally on a proposal still in voting. Open proposals are read on every run so a moved voting end (a rejected expedited proposal turns into a regular one) is picked up. The chain deletes a proposal that never reached its min deposit, so the deposit end of one dropped before the job first saw it stays null; such proposals keep the job listing every run, which is a few hundred proposals on mainnet. The job also fills the title and messages of a proposal whose submit transaction was too large to decode (a code upload, whose binary is left out), and once block 1 is indexed it adds the proposals submitted before it, which the chain carried over in its genesis (1 to 3 on mainnet); those have no submit height. No module replay is needed: the first run fills every proposal the chain still holds, v1beta1 ones included, since the SDK migrated them with their times and tallies.
- `live-tally` (every `LIVE_TALLY_INTERVAL_MS`, default one minute) copies the chain's running tally of each proposal in voting (`cosmos.gov.v1.Query/TallyResult`) into its `live_tally`, with the height it was read at. The chain computes it from every vote and delegation as it will when voting ends, so it needs no copy of the delegations at that height. It asks the chain nothing while no vote is open, and `GET /v1/proposals/{id}` serves the last one only while voting is open.

- `signature-pruning` (every `VALIDATOR_SIGNATURE_PRUNE_INTERVAL_MS`, default ten minutes) deletes the commit signatures of heights more than `VALIDATOR_SIGNATURE_WINDOW_BLOCKS` plus 1,000 below the newest stored one. See [Validator uptime](#validator-uptime).

- `lease-memo-deployments` (every `LEASE_MEMO_DEPLOYMENTS_INTERVAL_MS`, default ten minutes) folds every deployment that took a lease through a `MsgCreateLease` transaction with a non-empty memo of at most 256 characters into `akash.lease_memo_deployments`, keyed by memo and deployment with the last height it was leased, up to the last aggregated block (`network_state.last_aggregated_height`). It works in 100,000-block batches, each committed with its height on the `lease-memo-deployments` stream, so an aborted run resumes where it stopped and the first run over a whole chain spreads across as many runs as it needs. `GET /v1/provider-lease-revenues` reads the folded deployments for its memo and scans the memo index only for the blocks past that height, in one snapshot, so the answer stays as fresh as the last block. Before the job existed the route scanned every transaction with the memo and the `messages` row of each one: on a synthetic chain of 12 million transactions (3 million with the managed wallet memo) that read 860,000 buffers in 4.0 s cold, against 29,000 buffers in 0.7 s once folded. An `akash` module reset empties the table and its stream, and the job folds them again behind the replay.

- `archive-compaction` (every `ARCHIVE_COMPACTION_INTERVAL_MS`, default ten minutes, only with `ARCHIVE_BUCKET` set) groups the blocks live sync archived one object at a time into 1,000-block chunks. See [Raw block archive](#raw-block-archive).

- `gpu-prices` (every `GPU_PRICES_INTERVAL_MS`, default ten minutes) folds a daily gpu price index into `akash.gpu_daily_prices`. Each UTC day with a `network_rollups` row (its blocks run from the block after the previous day's close to its own close height) gets one row per gpu and kind: `lease` for the leases created that day, `bid` for every bid placed that day, losing ones included. Each row holds the count, the gpus they cover, and the min, p25, median, p75, max and gpu-weighted average, all in USD per gpu per hour. The order's price per block is divided by the gpus its group requests (units times count) and converted at 600 blocks an hour (console-api's 6 s block). uusdc and uact count at par, and uakt converts at that day's AKT close from `daily_prices`.

  The gpu key is `vendor/model[/ram/<ram>][/interface/<interface>]`, lower-cased except for the ram, and it follows console-api's gpu pricing:

  - A bid is keyed by the gpu its provider offered: the one `vendor/<v>/model/<m>` attribute across the gpu resources of its `MsgCreateBid` resource offer (v1beta4 and v1beta5), read from the stored message body. A lease is keyed by the bid it accepted. That is how an order asking for any model, or for no vendor at all, gets a model.
  - Providers echo the order's request at the detail it was written in, so a bid on an order asking for any A100 offers `nvidia/a100`, not a memory size. `nvidia/a100` (any memory) therefore stays apart from `nvidia/a100/ram/80Gi`, the same split console-api's market prices make.
  - When the bid has no usable offer, the key falls back to what the order's group requests, if it asks for one model in every resource that has gpus. That covers v1beta3 bids (no offer), bids sent inside a `MsgExec`, and offers naming several gpus or a key that does not parse. Orders that ask for several models, or for any model, with no usable offer are left out.
  - The pricing bot (`PRICING_BOT_ADDRESS`, console-api's default) is handled the way console-api handles it: its leases are left out, and its bids count only on its tiny pricing order (100 cpu units), where the whole price is the gpu's.

  The days go in 30-day batches, oldest first. Each batch is committed together with its days in `akash.gpu_price_folded_days`, which is the checkpoint, so the first run over a whole chain resumes where it stopped. Reading the offers costs one `messages` lookup by height per bid on a gpu order: on a day of mainnet bids that took the fold from 6.4 ms to 7.5 ms (172 gpu bids, about 4 buffers each). Every folded day records the AKT close it used, and a day whose close arrives or moves later (a legacy price seed, CoinGecko settling a day) is folded again. Each batch takes its locks in the akash reset's truncate order and stops once an `akash` replay owns the tables or a reset has emptied them since the run started. The reset empties both tables, and the job folds them again behind the replay.

Each job runs one at a time: a tick that finds the previous run still going is skipped (`JOB_TICK_SKIPPED`), and a run past `JOB_TIMEOUT_MS` (default five minutes) is aborted and recorded as failed. Every run logs `JOB_STARTED` and `JOB_COMPLETED` or `JOB_FAILED` with its duration, increments the `indexer_job_runs_total` counter and records `indexer_job_duration_ms`, both labelled `job_name` and `status`, and updates `job_runs`, which `GET /v1/status` lists as `jobs` with the last status, error and counts. A failure to record an outcome (the `job_runs` write itself, failing or stalling past 30 s) is logged as `JOB_OBSERVER_FAILED` and never stops scheduling. On shutdown the scheduler gives in-flight runs ten seconds to finish, then aborts them and records them as failed with the shutdown as the error. A run that ignores its abort keeps the job's slot until it settles, so two runs of one job never overlap.

CoinGecko only serves about a year of daily prices, so daily USD before that comes from the legacy indexer's `day.aktPrice` history, imported once:

```bash
LEGACY_POSTGRES_DB_URI=postgres://... npm run prices:seed-legacy
```

The seed inserts the days `daily_prices` lacks, never overwrites a priced day, and restates the affected rollups; rerunning it is a no-op.

## Genesis import

Set `GENESIS_IMPORT=true` to seed genesis state before the first block: accounts, per-denom balances (as `genesis`-reason ledger entries), validators, and staking delegations, all in one transaction. Because balance history is only trustworthy from the network's genesis, a fresh `sync` with the flag on must begin at the genesis height, and a fresh start anywhere else is rejected with a clear error. On sandbox that height is 1 (`SYNC_START_HEIGHT=1`); the height is read from the genesis file itself, so a chain continued from an export uses its continuation height.

The import runs once. A `genesis` checkpoint in `indexer_state` makes a restart skip it, and the seed commits in a single transaction, so an interrupted run rolls back and retries cleanly. Genesis is fetched over RPC `/genesis_chunked` from the same nodes sync uses, unless `GENESIS_FILE` points at a local JSON file (the practical path for a large mainnet genesis). Either way its `chain_id` must match the chain being indexed. Leave the flag unset (the default) and sync tails blocks, transactions, and messages from any height exactly as before.

### Balance snapshot (mainnet)

The balance ledger is built from the chain's `coin_spent` and `coin_received` events, and mainnet's bank module only began emitting them in block 5,629,650 (the upgrade of 2022-04-26). Before that block the chain emitted no event at all for delegating, undelegating or minting, so the earlier movements cannot be rebuilt from the blocks. The import therefore also needs the chain's own balances after that block, from the file `BALANCE_SNAPSHOT_FILE` points at:

```json
{
  "chain_id": "akashnet-2",
  "height": 5629650,
  "supply": [{ "denom": "uakt", "amount": "185998089675280" }],
  "balances": [{ "address": "akash1...", "coins": [{ "denom": "uakt", "amount": "1904932689260" }] }]
}
```

In the same transaction as the genesis seed, each holding gets one `unrecorded_history` ledger entry at that height that moves it from its genesis amount to the chain's, and the coin events take over from the next block; the snapshot is the chain's state after its block, so that block and every earlier one add no ledger entries of their own. An account's history before that block is this one entry instead of its individual movements. The file is rejected unless its `chain_id` matches the genesis, its `height` is the network's snapshot height (`src/genesis/balance-snapshot.ts`), and its balances add up to its `supply` for every denom, which is what shows that no account is missing. Seeding mainnet without the file fails rather than leave the ledger short; sandbox emitted coin events from its first block and needs none.

The file is made once from an archival node that still serves state at that height: list every account with `cosmos.auth.v1beta1.Query/Accounts`, read each one's `cosmos.bank.v1beta1.Query/AllBalances`, and take `supply` from `cosmos.bank.v1beta1.Query/TotalSupply`, all three at height 5,629,650. Mainnet has 74,860 accounts there, 58,992 of them holding a balance across 38 denoms.

## Backfill

The backfill role fills the database over an explicit, inclusive height range and exits when done, so it fits a one-off K8s Job:

```
INDEXER_ROLE=backfill
BACKFILL_FROM_HEIGHT=100000
BACKFILL_TO_HEIGHT=200000
```

Blocks are fetched from RPC in parallel (`BACKFILL_CONCURRENCY`, default 10) and committed strictly in order in batches of `BACKFILL_BATCH_SIZE` blocks (default 200), each batch in one Postgres transaction together with the checkpoint advance. The next batch is fetched and decoded while the previous one commits, and the high-volume tables (blocks, transactions, messages, balance changes, account activity) are written as one `unnest` statement per table. Progress is checkpointed per range under the `indexer_state` stream `backfill:{from}-{to}`, so killing and restarting the job resumes at the checkpoint without gaps or duplicates, and re-running a completed range exits 0 immediately. Changing the range creates a fresh checkpoint row. All inserts are natural-keyed and conflict-ignoring, so a backfill can run against the same database as live sync, and a duplicate backfill pod on the same range is harmless.

With `GENESIS_IMPORT=true`, a fresh range starting at the genesis height seeds genesis before its first block, exactly as the sync role does; a range that starts elsewhere on an empty database is rejected. Once the genesis marker exists the flag can stay on for every later range and for the sync that takes over.

Two flags shape a full mainnet rebuild:

- `BACKFILL_ARCHIVE_ONLY=true` fetches the range into the raw block archive and commits nothing to the database (only an `archive:{from}-{to}` checkpoint, advanced at chunk boundaries). Because nothing is ordered, any number of these Jobs can run at once over disjoint ranges against different RPC nodes, which is how the one RPC-sourced pass over the chain is parallelized. Requires `ARCHIVE_BUCKET`.
- `BACKFILL_DEFER_INDEXES=true` drops the secondary indexes no writer consults (`blocks_hash_idx`, `transactions_hash_idx`, `transactions_memo_height_idx`, `messages_type_id_height_idx`, the deployment, lease and BME lookup indexes) before the run and leaves them dropped, recording their definitions in `indexer_deferred_indexes`. The first run without the flag, any backfill or the sync role, recreates them before doing anything else, so consecutive heavy ranges pay for the indexes once and no index can be forgotten. `GET /v1/status` lists whatever is still deferred.

A sync that starts fresh at a height the backfill reached seeds its parent-hash check from the block just below, so the handoff is verified like every other block.

## Module replay

A handler fix or a new derived table must not cost a full re-index or a sync pause. `BACKFILL_MODULE=<balance|gov|akash|provider|bme|sink|staking|events|signatures>` turns a backfill run into a replay of that one module from the raw block archive, under its own `replay:<module>` checkpoint, while live sync keeps the head fresh:

```
INDEXER_ROLE=backfill
BACKFILL_MODULE=akash
BACKFILL_RESET_MODULE=true
BACKFILL_FROM_HEIGHT=1
```

The `replay:<module>` row is both the replay's checkpoint and its ownership marker. Every full commit (sync, or a plain backfill) takes a short advisory lock, reads the markers, and leaves the marked modules to the replay while still writing the core tables and every other module, so sync is never interrupted. The replay catches up to the sync checkpoint in batches without taking the lock. Once it is within 50 blocks it takes the lock, which holds sync's next commit back, reads the checkpoint, writes the blocks sync committed since the last batch and deletes the marker, all in one transaction. Sync's next block then writes the module again. Every block up to the handoff carries the replay's rows and every later block carries sync's, with no gap and no overlap, and the handoff completes even while sync is itself catching up; if sync ran more than 50 blocks ahead before the lock was taken, the replay catches up again first. A killed replay resumes from its checkpoint, and a plain backfill refuses to start while a marker exists, because it would skip the module for every block it commits. A sync first started below `BACKFILL_FROM_HEIGHT` during a replay skips the module the same way for the blocks under that height, which the replay never reaches, so keep `SYNC_START_HEIGHT` at or above it until the replay completes. The other way round, a replay refuses to start past the block after the sync checkpoint and logs `REPLAY_START_ABOVE_SYNC` with both heights before writing anything, because sync skips the module from the moment the marker exists and the replay would never cover the blocks in between. With no sync checkpoint yet, sync has skipped nothing and the replay starts at any height.

`BACKFILL_RESET_MODULE=true` empties the module's tables (identity sequences included) and its progress markers under the lock before the first block, so the rewrite starts from nothing the old handler wrote; two replays of the same range then produce identical rows. Without it the replay layers over the existing rows through the writers' own idempotency, which is enough for a fix that only adds rows. `akash` carries the network aggregates and the ACT migration with it (their markers and queue are reset together), and `balance` owns the genesis seed rows, so a balance replay from genesis runs with `GENESIS_IMPORT=true` (and on mainnet `BALANCE_SNAPSHOT_FILE`) and re-seeds before block 1. A reset of `events` empties the whole event log, so the replay refuses a `BACKFILL_FROM_HEIGHT` above the first stored block rather than leave the blocks below it without events. `BACKFILL_TO_HEIGHT` is required when no sync has ever run (the replay then completes on its own at that height, or follows the sync checkpoint and hands off there if sync starts meanwhile) and must be unset otherwise, since the only safe end is the sync checkpoint. A balance reset needs `GENESIS_IMPORT=true`, because the reset drops the genesis seed rows. While `provider` is under replay its table is being rebuilt, so live sync carries the last provider count forward in the network aggregates instead of counting it; a day closed in that window keeps that count, and an `akash` replay afterwards recomputes every rollup's provider count as of its close height. Progress is logged as `REPLAY_STARTED`, `REPLAY_PROGRESS` and `REPLAY_COMPLETED` with the handoff height, and `GET /v1/status` lists the `replay:` checkpoint while it runs.

## Proto type catalog and dead letters

Every message the decoder sees falls into one of three buckets, decided by `src/proto/type-catalog.ts`. Registered types decode to canonical JSON in `messages.body`; the catalog covers all Akash modules of the installed chain SDK plus the historical `v1beta1` through `v1beta4` versions from the frozen `@akashnetwork/akash-api` package, so mainnet history decodes too. Ignored types (each with a documented reason, e.g. cosmwasm on sandbox) store a null body and nothing else. Four IBC relayer messages are stored without one field: `MsgUpdateClient` without its `clientMessage` (the other chain's header), and `MsgRecvPacket`, `MsgAcknowledgement` and `MsgTimeout` without their merkle proof. Those fields are about 90% of mainnet's message bytes and no reader shows them; the raw block archive still has them. Anything else is dead-lettered: the row in `messages` keeps its null body, and `message_dead_letters` records the raw bytes and the error, in the same transaction as the block, so ingestion never stalls on an unknown type. Each batch that dead-letters something logs a single `MESSAGES_DEAD_LETTERED` error with per-type counts, and `GET /v1/status` reports the store's totals; an alert can watch either signal.

A unit test (`src/proto/akash-type-coverage.spec.ts`) enumerates every Akash type in the installed chain SDK and fails when one is neither registered nor ignored, which keeps a dependency bump that ships new types from merging unhandled. When it fires, either add the module to the catalog or put the new types on the ignore list with a reason.

Dead letters heal by replay. Register the type (usually by bumping the SDK and updating the catalog), then re-run the backfill range with `BACKFILL_REPLAY=true`: the planner ignores the range's completed checkpoint, messages whose body was null get the decoded body on conflict, and each re-committed height clears its dead-letter rows. Rows that already had a body are left untouched, so a replay is cheap and idempotent. A writer that still fails to decode will not insert a dead letter for a message whose body is already set.

## Transaction metadata

Each `cosmos.transactions` row also keeps what a block explorer shows for a transaction: the memo, the timeout height, the fee payer and fee granter fields, and the signers with the sequence each signed at. Unset values are null, not empty strings. A signer's address comes from its public key, so a multisig shows its own account. A signer that left its key out (the chain allows that once the key is on record) falls back to the ante handler's `acc_seq` event, and stays null on nodes that don't emit one. A failed transaction keeps the chain's error log and codespace. A successful one keeps neither, because before ABCI 2.0 its log only repeats its events. The timeout height is a uint64, so it's stored exactly as `numeric(20,0)`.

Postgres rejects the NUL character in both `text` and `jsonb`, and anyone can put one in a memo, a message field or a validator description. The decoder and the validator mappers strip it from every chain-supplied string before it's stored. Without that, a single such transaction would abort its batch and stop sync on that block. Gas values are clamped to `Number.MAX_SAFE_INTEGER`, since Akash sets no block gas limit and a proposer can include a transaction with any gas_wanted.

## Event log

The `events` module keeps the ABCI events a block explorer shows, in `cosmos.block_events`: one row per block holding its own begin/end/finalize events (`block`) and the events of each transaction that has any (`transactions`, by transaction index). Each event keeps its attributes in the chain's order with repeated keys, the message it belongs to (`msgIndex`, when the node tags it), and `index`, its position in the raw event list. A row per event would mean hundreds of millions of rows on mainnet, and a row per transaction stores about twice the bytes of a row per block, because each value is compressed on its own and a block-sized value holds far more repetition. `events` is the row's JSON compressed with brotli (`src/events/event-log-codec.ts`), which stores it in about 30% of its JSON size, against about 55% for Postgres's own `jsonb` compression, so read it through `decodeEventLog` rather than in SQL. `type_ids` holds the interned types (`cosmos.event_types`) present in a block, and a GIN index on it serves event-type lookups such as `type_ids @> ARRAY[<id>]`. That index is deferrable for a backfill.

Every transaction event is kept. Block-level events drop the types every block emits whatever happens on chain: per-validator `commission` and `rewards`, `proposer_reward`, `liveness`, the mint and fee-distribution coin movements (`mint`, `coin_spent`, `coin_received`, `transfer`, `coinbase`, `burn`, `message`, which the balance ledger already records) and the oracle's per-block aggregated price. On mainnet those make up about 95% of block event volume. One attribute is kept with an empty value: `update_client`'s `header`. IBC relayers post the counterparty chain's hex-encoded header on every client update. It repeats the header of the `MsgUpdateClient` message, which isn't stored either, and it's about 90% of event bytes in the heaviest blocks. The raw block archive still has it. Changing what's kept is a module replay (`BACKFILL_MODULE=events BACKFILL_RESET_MODULE=true`), not a re-index.

## Validator uptime

The `signatures` module keeps who signed each recent block, for validator uptime. A block's `last_commit` holds the precommits of the block before it: `block_id_flag` 2 is a precommit for the block, 3 a precommit for nil, and 1 an absent one. An absent entry carries no address, so the validators that missed are named by the `liveness` events the slashing module emits in the same block, one per validator it counts as missing. It emits none for a jailed validator, so an absent precommit no event names is only counted (`unidentified_missed_count`). The commit's signature list is the validator set at that height, so a validator outside the set is never charged for that height.

Storing every validator's signature on every block would be about 2.9 billion rows on mainnet, and uptime only needs a recent window, so only the latest `VALIDATOR_SIGNATURE_WINDOW_BLOCKS` heights are kept (default 10,000, about 17 hours, the window explorers show). `cosmos.block_signatures` has one row per committed height with the signed, nil and missed validators as integer arrays of ids interned in `cosmos.consensus_addresses`. A window of 11,000 rows with 100 validators takes about 6 MB. A validator's uptime is one range scan of the window, and the uptime of every validator unnests it, which takes about 130 ms locally at that size.

Sync writes each block's commit in the same transaction as the block, and a backfill or replay writes only blocks younger than the window at 12 seconds a block, so a historical backfill never fills the table. The `signature-pruning` job keeps 1,000 heights beyond the window. Rows are keyed by height and conflict-ignoring, so committing a block again changes nothing. To fill the window after a deploy, replay the module from the archive over the last window of blocks while sync keeps running:

```
INDEXER_ROLE=backfill
BACKFILL_MODULE=signatures
BACKFILL_FROM_HEIGHT=<sync checkpoint - 10000>
```

`GET /v1/validators/{address}/uptime` takes an operator address, a bech32 consensus address or a hex one. It returns the window (`fromHeight` to `toHeight`, counted back from the newest stored commit, which is the block before the latest indexed one), the heights the validator precommitted (for the block or for nil, as the chain's liveness tracking counts them) and missed, their ratio, and each of the latest 100 heights as `commit`, `nil`, `missed` or `none` with whether the validator proposed it. `GET /v1/validator-uptime` returns the same counts for every validator in a counted set, most missed first. `GET /v1/validators` embeds each row's counts as `uptime` from that one aggregate, and `GET /v1/validators/{operatorAddress}` embeds the validator's `uptime` and its 100-height grid as `recentBlocks.signatures`, next to `recentBlocks.proposed`. A validator outside every counted set, or without a consensus address, gets zero counts and a null ratio.

## Balance ledger and activity log

Every committed block also derives a balance ledger and an address activity log, in the same transaction as the block, so they never drift from the chain data they come from. `balance_changes` is the append-only ledger: one row per coin movement, keyed by `(height, event_index)`, with the running `balance_after` and a classified `reason` (`mint`, `burn`, `slash`, `fee`, `reward`, `commission`, `staking`, `gov`, `ibc`, `escrow`, `bme`, or a plain `transfer`; genesis seeds are `genesis`, and mainnet's [balance snapshot](#balance-snapshot-mainnet) entries are `unrecorded_history`). `account_balances` holds the current per-account per-denom balance, upserted from the ledger. Each block passes its new mint through the mint module in an exact +X/−X pair of block-level movements; the pair leaves the balance unchanged, so it is not stored. The fee collector and the distribution module get no ledger, balance or activity rows at all: one receives every transaction's fee, the other every block's rewards, so on mainnet they would otherwise own most of both tables, and nothing in Console browses their history. They still appear as the counterparty of the movements they take part in, and their legs keep their slot in the `event_index` sequence, so the keys of every other row stay the same. `account_txs` is the activity log linking each account to the transactions that touched it, one row per account and transaction with a bit set of the roles it played. Addresses are interned to ids on first sight (`accounts`), so both live sync and backfill produce identical ledger rows for the same height.

The reason heuristic is deliberately MVP: coincident mint/burn/slash win first, then the module account on the holder's side of the movement (falling back to the counterparty's), then the denom. Per-deployment/lease attribution of escrow movements is left for later.

## Escrow settlement

Deployment balances and lease payouts are not read from the chain; they are replayed from the deployment and market messages with a port of the chain's escrow keeper (`src/akash/settlement.ts`, `src/akash/deployment-reducer.ts`). The keeper's behaviour changed with three akash-node upgrades, so the port follows the height of each on every network (`src/akash/escrow-rules.ts`):

| Upgrade | Mainnet    | Sandbox   |
| ------- | ---------- | --------- |
| v1.0.0  | 23,939,793 | 202,555   |
| v1.1.0  | 24,332,547 | 747,200   |
| v2.2.0  | 29,399,482 | 6,081,150 |

- Before v1.0.0, a settlement accrues each lease's exact rate for the blocks elapsed, and a deployment that runs out splits what is left between its leases by rate.
- From v1.0.0, a deployment that cannot cover what its leases are owed pays them in the order of their escrow payment keys (`gseq/oseq/provider`) until the balance is gone.
- From v1.0.0, creating a lease settles the deployment without crediting its other open leases: what they were owed since the last settlement leaves the deployment's balance and reaches no lease.
- Until v2.2.0, a deployment close pays nothing out when the deployment was already settled in the same block, so a lease still open at that close is never paid what it had accrued. Before v1.0.0 the keeper saved the closed escrow account only when it refunded at least one whole unit; where the deployment kept less, the lease payment closes that followed found the account still open and paid each lease. The port compares the deployment's whole balance against that unit, while the chain checked the owner's balance and a depositor's funds separately, which differs only when both hold a fraction and together reach one unit. On mainnet one deployment close before v1.0.0 left a lease unpaid this way.
- From v1.0.0 until v2.2.0, a withdrawal pays nothing out when the deployment was already settled in the same block, and its amount stays in the lease's balance for the next payout. Before v1.0.0 such a withdrawal paid out.
- From v1.0.0 until v1.1.0, a deployment close or a lease close whose settlement overdraws the deployment changes nothing in escrow. The keeper paid the leases from the module account and returned before saving, so the deployment keeps its funds and its last settlement height, and a lease closed this way keeps its payment open and unpaid (`payment_left_open`). A close message for the deployment does nothing at all; a lease or bid close still closes the lease. That payout appears only in the balance ledger. On mainnet 146 deployments went through this, and 8 of them were never closed afterwards.
- From v1.1.0, a settlement owes each lease only the whole units of its rate times the blocks elapsed, and the fraction is dropped. What a short balance could not pay is kept as the lease's `unsettled_amount`. A later deposit pays those amounts in payment order, as far as it goes, and what it does not cover stays unsettled.
- At mainnet's v1.1.0 upgrade block, the upgrade closed every open deployment funded in axlUSDC without settling it. No lease was paid for the blocks since the last settlement, every lease balance was set to zero, and the deployment's funds lost its leases' rate times the sum of the block height and the last settlement height (a defect of the handler), down to zero at most. Each lease's share of that amount is kept as its `unsettled_amount`. The 468 deployments it closed match the chain's escrow accounts and payments as they stand today.
- From v1.1.0 until v2.2.0, a lease closed in a block that had already settled its deployment keeps its escrow payment open (`payment_left_open`), which happens when two leases of one deployment close in the same block. The lease is closed and unpaid, and its payment goes on accruing at the lease's rate until the deployment closes or overdraws, which pays it. The ACT denom migration converts such a payment with the open ones. The v2.2.0 upgrade closed the payments still left open as they stood, without paying them.

The current keeper leaves a deployment open when a settlement drains it with a shortfall under one whole unit, and closes it at a later transaction. The port closes the deployment, its open leases and their bids at the draining settlement and marks those leases and bids `closed_by_settlement`. The chain's close event then moves the marked rows and the deployment to its own block and clears the mark; an event in the block of the overdraw only clears it, so a row still marked is one the chain has not closed yet. A lease or bid closed by a message keeps the block of that message, also when it is the block of the overdraw.

Several of these are defects of the keeper rather than intended rules. The port reproduces them because they decided what providers were paid.

Under all of these a payout moves only whole units to the provider. The fraction stays in the lease's `balance`, also once the lease is closed, and never returns to the deployment; the ACT denom migration below counts only the leases whose payment is open, so its totals depend on this.

A lease's `withdrawn_amount` therefore equals the chain's escrow payment `withdrawn` for the same lease. One balance difference remains and changes no payout: the v1.1.0 upgrade also zeroed the funds and payment balances of escrow accounts that were still open on deployments already closed, and the port keeps those balances as they were.

Changing these rules means rebuilding the deployment tables with an `akash` module replay.

## ACT denom migration

The BME network upgrade converted every open escrow in place — axlUSDC to uact at par in the upgrade block itself, uakt to uact at the oracle AKT/USD rate over the following blocks — without emitting per-account events. The pipeline replays that conversion from what the blocks do show (`src/bme/act-migration.service.ts`): the first native `akash.bme.v1.*` event marks the upgrade block, where axlUSDC deployments convert and every open uakt deployment is queued in the chain's drain order (owner address, then dseq). Each later block whose BME module account burned uakt and minted uact was a drain block: queue entries are consumed in order, converting deployments, their open leases, open/active bids and open/paused group resource prices, until the computed totals equal the block's burn/mint events exactly. The rate is the latest `EventPriceData` from strictly earlier blocks, matching the one-block lag of the oracle's stored aggregate. Overshooting the block's totals aborts the commit — a wrong rate cannot corrupt silently — and running out of queue first logs `ACT_MIGRATION_DRAIN_SHORTFALL`, which is expected on partial-window backfills and a red flag on a full sync.

Both networks executed the migration in a single drain block, so the multi-block pacing is defensive rather than observed: v2.0.0 declares a 50-deployments-per-block cap but never increments its counter, and the whole queue drained at once. On mainnet the upgrade block is 26063777 (5,095.109965 axlUSDC converted at par) and the drain block is 26063781, which converted 9,663 deployments at the rate 0.584635140000000000 published at height 26063780. Replaying the queue reconstructed from historical chain state through this module's conversion math reproduces that block's burn of 44,862,222,630 uakt and mint of 26,228,026,358 uact to the exact uact, and only at that rate; the prices inside the drain block itself miss by tens of millions, which is the error the legacy indexer baked in.

Every step claims an `indexer_state` marker (`act-migration:upgrade`, `act-migration:drain:<height>`, `act-migration:drained`), so replays and overlapping writers skip already-applied steps. An `akash` module replay with `BACKFILL_RESET_MODULE=true` clears these markers and `act_migration_queue` along with the module's rows. Deliberate gaps, matching what the chain itself skipped or what this model does not track: deployments closed before their drain slot keep their creation-era denom (the chain skips them too) unless an overdraw closed them (the chain's escrow account is then overdrawn, not closed, and converts with the leases the overdraw closed), the chain's orphaned-escrow passes for closed deployments are not mirrored beyond open uusdc leases, a deployment open going into the upgrade block but closed by a transaction within that same block keeps its creation-era denom here (the chain converts it in the BeginBlocker before that transaction runs, so its final label is `uact` on chain — a par-rate relabel of an already-closed record, so balances are unaffected), and `deployments.deposit` scales by the rate as bookkeeping even though the chain keeps historical `transferred` entries in their original denom.

## BME supply totals

`akash.bme_supply_totals` holds the running BME totals the legacy indexer kept on every block: the uakt in the vault, the uakt burned for uact, the uact minted, the uact burned for uakt and the uakt reminted. Outstanding uact is minted less burned. A row is written only for a block that changed a total, so the totals at any height are the latest row at or below it, and the current totals are the last row. Each batch starts from the last row below it and inserts with conflicts ignored, so committing a block again changes nothing. The table belongs to the `bme` module: `BACKFILL_MODULE=bme BACKFILL_RESET_MODULE=true` rebuilds it from the archive.

The accounting follows the legacy indexer so that both report the same numbers. Executed ledger records move the four counters: the accrued remint credit is the uakt burned, the issued remint credit is the uakt reminted, and the minted and burned coins count when they are uact. The vault balance moves by burned less reminted, plus the block-level uakt transfers into the BME module account (governance or upgrade funding). When the chain emits `EventVaultFunded`, the balance it reports replaces the running one for that block. A block-level burn of uakt or axlUSDC by the BME module followed by a uact mint is one of the upgrade's denom conversions: the mint is added to the uact minted, and the uakt burned is taken back out of the vault, since it arrived by transfer in the same block.

## Solana sink transfers

`akash.sink_transfers` holds one row per x/sink transfer to Solana, keyed by the creation height and per-block sequence of its chain id, with the owner, the Solana recipient, the amount, the current status (`pending`, `minted`, `voided`, `refund_pending` or `refunded`) and the height of the last status change. `akash.sink_totals_snapshots` holds the module's absolute totals after each block that changed them, so the totals at any height are the latest row at or below it. Both are read from the `akash.sink.v1` events, never from the message bodies, and follow the legacy indexer: successful transactions are read in order and the block-level events after them, and of a block's totals the end-block event wins over the last transaction's, which wins over the begin-block one.

Each transfer row remembers the last event folded into it (`last_change_height`, `last_change_ordinal`), so committing a block again skips what the row already carries. The tables belong to the `sink` module: `BACKFILL_MODULE=sink BACKFILL_RESET_MODULE=true` rebuilds them from the archive.

## Unbonding log

`cosmos.staking_unbondings` holds one row per started or cancelled unbonding: the delegator, the validator, the uakt amount, and either the completion time (an `unbond`) or the creation height of the entry it takes stake back from (a `cancel`). It is read from the `unbond` and `cancel_unbonding_delegation` events of successful transactions rather than from the messages, so unbondings sent through authz are counted. Rows are keyed by the block and the event's position among its unbonding events, so committing a block again changes nothing. `cosmos.unbonding_delegations` is a different thing: the staking snapshot's current in-flight entries, which lose an entry once it matures.

The table belongs to the `staking` module: `BACKFILL_MODULE=staking BACKFILL_RESET_MODULE=true` rebuilds it from the archive.

## Reconciliation

`npm run reconcile` proves the ledger matches the chain at the `sync` checkpoint height. It samples the highest-balance accounts, compares each against the node's bank balance at that height, and checks the ledger's per-denom totals, plus the fee collector's and the distribution module's balances read from the chain, against the chain's total supply; it exits non-zero on any mismatch or misconfiguration, so it can gate a deploy. Querying at the checkpoint rather than the moving tip keeps the comparison race-free, which requires an unpruned (archival) node — sandbox is archival. `RECONCILE_SAMPLE_SIZE` overrides the default sample of 100 accounts. While a `balance` replay owns the ledger (or an `akash` replay owns the network aggregates) the checkpoint no longer means those rows are complete, so the CLI reports `RECONCILE_MODULE_UNDER_REPLAY` and exits non-zero instead of comparing.

## Delegation from the legacy API

`apps/api` keeps serving its legacy chain endpoints unchanged while, one endpoint at a time, the data behind them comes from this indexer. Each endpoint has its own Unleash flag, so a cutover is a flag flip and a rollback is the same flip back; the legacy path stays in place until decommission. `apps/api` needs `CHAIN_INDEXER_API_BASE_URL` pointing at an api role; without it every flag is ignored, and a malformed value fails its boot. A delegated request gives up after `CHAIN_INDEXER_REQUEST_TIMEOUT_MS` (10 s by default; `CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS`, 30 s, for provider revenue and the GPU bids), and a failed or timed-out delegated request falls back to the legacy data source (logged as `CHAIN_INDEXER_DELEGATION_FAILED`), so an unresponsive api role degrades instead of failing the endpoint.

| Legacy read in `apps/api`                                         | Flag                                    | Served from                                                         |
| ----------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------- |
| `GET /v1/addresses/{address}/transactions/{skip}/{limit}`         | `chain_indexer_address_transactions`    | `GET /v1/addresses/{address}/transactions`                          |
| `GET /v1/dashboard-data` (`now` and `compare` blocks only)        | `chain_indexer_dashboard_stats`         | `GET /v1/network-stats`                                             |
| `GET /v1/blocks`, `GET /v1/blocks/{height}`                       | `chain_indexer_blocks`                  | `GET /v1/blocks`, `GET /v1/blocks/{height}`                         |
| `GET /v1/transactions`, `GET /v1/transactions/{hash}`             | `chain_indexer_transactions`            | `GET /v1/transactions`, `GET /v1/transactions/{hash}`               |
| The messages of a deployment (deployment detail and its events)   | `chain_indexer_deployment_messages`     | `GET /v1/deployments/{owner}/{dseq}/messages`                       |
| Deployment deposits (deposit reconcile job, project spend report) | `chain_indexer_deployment_deposits`     | `GET /v1/deployment-deposits`, `GET /v1/deployment-deposits/tip`    |
| Grant history (allowance reconcile job)                           | `chain_indexer_grant_changes`           | `GET /v1/grants/{granter}/{grantee}/changes`                        |
| Grant messages (`backfill-trial-credit-spend`)                    | `chain_indexer_grant_messages`          | `GET /v1/messages`, `GET /v1/addresses/{address}/first-transaction` |
| Bids on single-GPU deployments (GPU prices)                       | `chain_indexer_gpu_deployment_bids`     | `GET /v1/gpu-deployment-bids`                                       |
| Provider revenue (`GET /internal/financial`)                      | `chain_indexer_provider_lease_revenues` | `GET /v1/provider-lease-revenues`                                   |
| Wallets frozen by their owner (frozen-wallet dashboard snapshot)  | `chain_indexer_owner_wallet_freezes`    | `GET /v1/wallet-freezes/owner-count`                                |

Apart from the dashboard, these are every read `apps/api` makes of the legacy `transaction`, `message`, `addressReference` and `transaction_event` tables, which this database has no equivalent of. The rest of its chain reads go through the compatibility views below. `src/chain/providers/chain-db-reads.spec.ts` in `apps/api` keeps it that way: it fails when a chain model or raw chain query reads a table that no `legacy_compat` view in `drizzle/` serves, unless the read is one of these delegated legacy reads or a provider snapshot table, which `apps/provider-inventory` takes over (CON-829). The dashboard runs on the views too, and more exactly: there `compare` is the first block 24 hours before the newest one, as in the legacy database, while `chain_indexer_dashboard_stats` answers it from the nearest day close. Leave that flag off once `apps/api` reads the views.

Flip a flag only while the api role is at the chain's newest block. A flag is read on every call, so do not flip one under a job that is paging through history (the two reconcile jobs, `backfill-trial-credit-spend`). The deposit reconcile job also trusts the indexer's own tip (`GET /v1/deployment-deposits/tip`), and an `akash` module replay moves that tip back to where the replay has got: the tip reports `rebuilding`, and with `chain_indexer_deployment_deposits` on, a deposit made during the replay stays pending until the replay has handed off and is settled then. Turn that flag off before an `akash` replay only when deposits must not wait for it.

The fallback needs the legacy tables. Once `apps/api` reads the views they are gone, so set `CHAIN_DB_SOURCE=chain-indexer` along with the new connection: every read above except the dashboard's is then served by chain-indexer whatever its flag says, and a failed delegated request fails the read instead of falling back to a table that is not there. From then on the api role is a hard dependency of these endpoints. `apps/api` refuses to boot with `CHAIN_DB_SOURCE=chain-indexer` and no `CHAIN_INDEXER_API_BASE_URL`.

The adapters in `apps/api/src/chain-indexer` reduce this indexer's responses to the legacy shapes. Two legacy reads are bounded while delegated, since this indexer will not serve them in one statement: address history answers 400 for a `skip` above 10,000 (the legacy route keeps accepting any skip while the endpoint is not delegated), and a deployment's messages are the newest 1,000, read as up to 10 pages of 100 under one request deadline, where the legacy endpoint listed every one. Three things differ in content, not shape, and have to be accepted before a flag is flipped: address history lists transactions where the address only received coins (the legacy endpoint did not); `isReceiver` is set per transaction rather than per message, since this indexer records an address's roles per transaction; and the memo, error log and per-message amounts are not stored here yet and come back empty (see CON-835). The dashboard's `compare` block is the day close nearest to 24 hours before the latest block rather than the first block after that instant.

Active leases and spend follow the legacy dashboard too. A lease counts as active after a block while it is open and its predicted close height (when its deployment's escrow runs out) is above that block, so a lease whose escrow is empty stops counting even if nobody has closed it on chain yet. Every block adds the summed price of the active leases to the spend totals, per denom (`network_state.active_*_rate`). `akash.network_lease_expiries` files each active lease's share under its predicted close height, so the aggregates drop it at that height without any event happening there. Changing these rules means rebuilding the aggregates with an `akash` module replay (`BACKFILL_MODULE=akash BACKFILL_RESET_MODULE=true`); migration `0019` empties them for that reason.

The same per-block pass keeps a running transaction count: `network_state.total_tx_count` adds every aggregated block's transactions, and each rollup stores the count at its day's close, so `GET /v1/network-stats` serves `transactionCount` and each day's `totalTransactionCount` without counting rows. Rows written before migration `0020` hold 0 until an `akash` module replay rebuilds them.

The pass also writes `akash.network_block_totals`: the totals as they stood after the newest aggregated block and after every block of the last three days, by block time. The legacy dashboard compares the newest block with the first blocks 24 and 48 hours before it, and the daily rollups alone cannot answer that. A day close deletes the rows more than three days older than it, so the table stays at a few tens of thousands of rows. A backfill or replay writes rows only for blocks younger than three days when it runs.

USD spend follows the legacy rule: each day's AKT spend is priced at that day's close from `daily_prices`, uusdc and uact count one USD per token, and a day without an AKT price counts its stablecoin spend only. `GET /v1/network-stats` serves the cumulative `totalUsdSpent` for each closed day and for the aggregation height, where the open day is priced at its own close. The cumulative is summed from the daily rollups on read rather than stored, so a price restatement by the jobs role never has to rewrite later days.

## Parity

`npm run parity` compares this indexer with the legacy one and exits non-zero on any difference, so each endpoint's cutover can be gated on it (see the runbook's phase 4). `PARITY_CHECKS` selects which checks run; an empty value runs the first four, and `providers` runs only when named.

| Check          | Compares                                                                                                                 | Needs                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `daily-counts` | Per-UTC-day block and transaction counts over the heights both databases hold                                            | `LEGACY_POSTGRES_DB_URI`                                    |
| `active-sets`  | How many leases, deployments holding one and providers were open at each `PARITY_HEIGHTS` height                         | `LEGACY_POSTGRES_DB_URI`, `PARITY_HEIGHTS`                  |
| `balances`     | The reconcile check: sampled balances and the total supply against the chain at the sync checkpoint                      | an archival node in `RPC_NODE_ENDPOINTS`                    |
| `http`         | What the legacy Console API and the api role serve for the endpoints the delegation layer switches over                  | `LEGACY_API_BASE_URL`, `PARITY_V2_API_BASE_URL`             |
| `providers`    | The legacy indexer's off-chain provider data, as the legacy Console API serves it, against provider-inventory's read API | `LEGACY_API_BASE_URL`, `PARITY_PROVIDER_INVENTORY_BASE_URL` |

The active-sets check counts deployments through their open leases. The legacy indexer closes a deployment when its last lease closes, and its mainnet database also marks 5,836 deployments that never had a lease as closed at their creation height, while the chain keeps all of them open until the owner closes them. The daily `escrow-check` compares the open deployments themselves with the chain. The leases of five mainnet deployments are left out of both counts: the legacy indexer closed each at a `MsgCloseDeployment` that the akash-node v1.0 keeper discarded, while the chain kept the lease open (four until the v1.1.0 upgrade closed them at height 24,332,547, one to this day), which is what this indexer stores.

The http check reduces both responses to the fields both sides serve before diffing them: block detail at each `PARITY_HEIGHTS` height (hash, time, gas, every transaction's hash, success and message types), the latest `PARITY_SAMPLE_LIMIT` blocks over the heights both lists share, each `PARITY_ADDRESSES` page aligned on the newest height both sides have indexed, and the dashboard's graph data for the last `PARITY_DAYS` closed UTC days (default 30). A part that cannot be compared because the two tips differ (including a fixed height neither side has reached) is reported as skipped, never as a failure; a part whose endpoint fails is reported as failed on its own line while the other parts still run. Address pages are matched by transaction hash, so a transaction present on one side only shows up once; a transaction only this indexer lists is a difference only when the address signed it, since the legacy indexer lists none where the address just received coins or paid the fee as a granter.

The closed days compare the legacy `/v1/graph-data` snapshots with `GET /v1/network-stats`'s `daily` entries: active and total leases, the day's new leases and the active CPU, GPU, memory and storage have to be equal, and the day's AKT, stablecoin (USDC plus ACT) and USD spend have to agree to one part in 100,000. The live totals are not compared, because the legacy dashboard is cached and the two sides are never at the same height. Over mainnet's whole history the two differ on a few dozen days, each traced to the legacy indexer: it kept its lease counter in memory, so it drifted by one until the next restart corrected it (May, July and September 2026); it ignored messages inside an authz `MsgExec` until November 2025, so a deployment topped up that way stopped counting as active (2025-01-20); it kept the leases the v1.1.0 upgrade closed as active for nine more days (2025-11-24 to 2025-12-02); and it converted the leases open at the ACT migration at a rate 0.09% off the chain's, which is why its daily spend stays a few hundred uact above the chain's until the last of them closes. Its cumulative spend totals carry all of that (about 4.96 AKT less and 1,154 USDC plus ACT more than this indexer's), so they are left out.

The providers check covers the provider data moving from the legacy indexer to `apps/provider-inventory`. Both sides watch live providers on their own, so it compares within tolerances instead of exactly. Each of its four parts reports on its own line, and a part whose endpoint fails is reported as failed while the others still run:

- `online-set` matches the providers online on each side by owner, after keeping one provider per host URI on the provider-inventory side the way the legacy list does. The summary always lists the first 20 owners online on one side only and says what the other side has for each (`offline` or `not listed`). The part fails once more providers differ than the larger of `PARITY_PROVIDER_ONLINE_MAX_DIFF` (default 3) and `PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO` (default 0.05) of all providers online on either side.
- `provider-details` compares each provider online on both sides. The Akash and Cosmos SDK versions (without the `v` prefix), the country and region codes and the distinct GPU models have to match, and the coordinates have to agree to 0.01 degrees. Capacity is compared per resource (CPU, GPU, memory, ephemeral and persistent storage) on active + pending + available, within `PARITY_PROVIDER_CAPACITY_TOLERANCE` (default 0.05, relative). Reservations change between the two samples, while the total only changes when nodes do. The legacy API serves no free resources for a provider below Cosmos SDK v0.45.9, so capacity is left out for those. Lease and deployment counts change all the time and are not compared.
- `network-capacity` compares the legacy `/v1/network-capacity` with provider-inventory's, asking provider-inventory for `graceMinutes=PARITY_PROVIDER_GRACE_MINUTES` (default 180, the legacy API's `PROVIDER_UPTIME_GRACE_PERIOD_MINUTES`) so both count roughly the same providers. The provider count and each resource's total have to agree within `PARITY_PROVIDER_NETWORK_TOLERANCE` (default 0.05, relative).
- `uptime` runs only when `PARITY_PROVIDER_UPTIME_TOLERANCE` is set (0.1 is a reasonable start). It compares the 1-, 7- and 30-day uptime of every provider both sides list, within that absolute difference, and only for the windows where both sides have a value. The legacy list serves an uptime of 0 as null.

Some differences come from how the two sides observe providers, not from a bug:

- Provider-inventory counts a provider online while its inventory stream is connected. The legacy indexer probes each provider about every 15 minutes and keeps the result of the last probe, so a provider that just dropped or came back can be online on one side only. That is what the online-set allowance is for.
- The legacy indexer counts offline time between probes and divides by the whole window. Provider-inventory counts the time between a stream's disconnect and its reconnect, and divides only by the part of the window since it started tracking the provider, so a provider it picked up recently reads lower or higher there.
- Provider-inventory measures its network capacity grace from the start of the outage, while the legacy API measures it from the last successful probe. A provider near the edge of the grace window can be counted on one side only.

The report is logged as `PARITY_REPORT` and, when `PARITY_OUTPUT` is set, written there as JSON with one entry per check (`pass`, `fail` or `skipped`, a summary and up to the first differences). A nightly workflow (`.github/workflows/chain-indexer-parity.yml`) runs it once the `CHAIN_INDEXER_PARITY_ENABLED` repository variable is `true`; the connection settings come from repository secrets and variables, and the JSON is uploaded as the `parity-report` artifact of each run.

## Raw block archive

Set `ARCHIVE_BUCKET` to a GCS bucket name to keep a zstd-compressed copy of every raw `/block` and `/block_results` payload, so handler fixes and new modules can be replayed without re-fetching history from RPC. Leave it unset and both roles behave exactly as before (the boot log says `ARCHIVE_DISABLED`). Authentication uses Application Default Credentials; no key material is configured in the app.

Live sync writes one staged object per block (`<chainId>/blocks/<height>.json.zst`) after the block passes the parent-hash continuity check and before the database commit, so a block is never committed without being archived and a block that fails the check is never archived. If a different block is already staged at that height (an earlier run archived it before verifying it), sync deletes it and writes the verified one, logging `ARCHIVE_STAGED_BLOCK_REPLACED` with both hashes; a staged copy of the same block is kept. Backfill reads each height from the archive first: a chunk of 1,000 blocks, or 999 for the chain's first (`<chainId>/chunks/<start>-<end>.ndjson.zst`), then a staged single, then RPC as the last resort. Any pass over a fully covered aligned range compacts it into a chunk and deletes the staged singles it consumed. Ranges that cannot complete a chunk (partial edges of the run) stay as staged singles.

The jobs role's `archive-compaction` job groups what stays staged, which is everything live sync archives. Every `ARCHIVE_COMPACTION_INTERVAL_MS` (default ten minutes) it takes the oldest staged block, and if the `sync` checkpoint is past the end of that block's 1,000-block range it reads the range's staged blocks, fetches from RPC any the range is missing, writes the chunk and deletes the staged blocks. It works through at most ten ranges a run, oldest first, logs `ARCHIVE_RANGE_COMPACTED` for each and `ARCHIVE_COMPACTION_RUN` with the oldest height still staged. A range with a chunk already is only cleaned of its staged blocks. A delete storage refused is tried once more, for that range's heights only: a block a backfill or replay stages below the range meanwhile has no chunk yet, so the job leaves it and compacts its range next. A run that is stopped stops deleting, and the next run deletes what is left. If the range's staged blocks are still there after the retry, or a missing block can no longer be fetched (a pruned node), the run fails with that range in its error and the next run starts at the same range, so `GET /v1/status` shows the job failing until the cause is fixed. The job is registered only when `ARCHIVE_BUCKET` is set, and the jobs role then needs the same bucket access as sync, plus permission to list and delete objects.

A known gap, healable: a backfill killed mid-chunk loses that chunk's in-memory buffer: blocks committed before the kill are temporarily absent from the archive, and any later replay over the full range re-fetches them and compacts the chunk.

Chunk compaction writes the chunk before deleting the staged singles it consumed. This ordering never loses data — the chunk is authoritative and reads prefer it — but a crash landing between the two calls leaves those staged singles behind, and because a later read short-circuits on the now-existing chunk the delete never runs again for that range. The `archive-compaction` job deletes those leftovers on its next run. Don't expire staged blocks with a lifecycle rule on the `<chainId>/blocks/` prefix: they are the only archived copy of the live tail until the job has compacted their range.

Object keys are namespaced by the chain id reported by RPC `/status` (e.g. `sandbox-2/...`), so a sandbox chain reset starts a fresh namespace instead of mixing archives. For local verification against an emulator such as fake-gcs-server, point `ARCHIVE_STORAGE_API_ENDPOINT` at it (e.g. `http://localhost:4443`); the SDK's `STORAGE_EMULATOR_HOST` variable does not work here because it switches the client to request paths the emulator rejects. If the archive is unavailable, sync retries and then halts rather than committing unarchived blocks, and a backfill Job fails so the scheduler can retry it.

## Tests

```bash
npm test
npm run lint -- --quiet
```

`npm test` runs the unit project and the integration project. Integration specs (`*.integration.ts`) create a migrated database per spec file on the Postgres at `POSTGRES_URI` (default `postgres://postgres:password@localhost:5432`); `npm run test:ci-setup` starts one with Docker when there is no local server.

## Legacy compatibility views

The `legacy_compat` schema serves the legacy indexer's chain tables as read-only views over this database, under the legacy table and column names: `deployment`, `deploymentGroup`, `deploymentGroupResource`, `lease`, `bid`, `provider`, `providerAttribute`, `providerAttributeSignature`, `day`, `block`, `validator`, `bme_ledger_record`, `bme_status_change`, `sink_transfer`, `sink_totals_snapshot` and `staking_unbonding`. `apps/api` reads them by putting the schema on its chain connection's search path, with a role that can only read:

```
CHAIN_INDEXER_POSTGRES_DB_URI=postgres://<api role>@<host>/<database>?options=-c%20search_path%3Dlegacy_compat
CHAIN_DB_SOURCE=chain-indexer
```

The views are a bridge for the cutover, not an API: new code reads the tables or the routes above. Four things differ from the legacy tables.

- Ids are not the legacy ones. A deployment's `id` is this database's own, a lease's, a bid's and an attribute signature's are built from their chain key, and a day's `id` is its UTC date. They join the views to each other, and must never be compared with an id read from the legacy database.
- `block` carries the network totals (active leases and resources, spend) on the block that closes a day, on the last aggregated block and on every block of the last three days, which is as far back as the dashboard compares; on any older block they are null. `totalTxCount` and the BME supply totals are served for every block.
- `provider` has no off-chain data: `isOnline`, the uptime, the IP location, the versions and the snapshot ids are null, and there are no `providerSnapshot*` views. That data belongs to `apps/provider-inventory` (CON-829).
- There is no `transaction`, `message`, `addressReference` or `transaction_event` view: the messages here are decoded JSON rather than protobuf bytes, the events are stored compressed per block, and the hashes are bytes rather than hex, so no view could serve the legacy shape through an index. Those reads are the delegated ones in the table above, and `CHAIN_DB_SOURCE=chain-indexer` serves them from chain-indexer alone.

A view pins the columns it reads, so a migration that drops or retypes one of them has to drop and recreate the view in the same migration. `src/db/legacy-compat-views.integration.ts` fails when a view loses a legacy column.

The views are shaped so that the queries `apps/api` runs on them can use indexes:

- A deployment the chain left open after all of its leases closed keeps the last lease's close in `leases_closed_height`, which the writer maintains. `closedHeight` is `COALESCE(closed_height, leases_closed_height)`, and `deployments_owner_legacy_open_idx` is partial on that same expression, so `closedHeight IS NULL` reads an index instead of every lease of the owner's deployments.
- `dseq` is text in the views, and `deployments_dseq_text_owner_idx` indexes `dseq::text`, so lookups by owner and dseq, single or in batches, don't scan the owner's deployments.
- The views reach accounts and deployments through LEFT JOINs on enforced foreign keys. They return the same rows as inner joins, but Postgres can drop a LEFT JOIN to a unique key when the query reads nothing from it.
- `block` adds up the closed days' USD spend once per query, not once per block. It joins the BME totals so that a filter on them tells the planner no block below the first BME height has any.

The integration spec checks these plans, so a change to a view has to keep these properties.

Migration `0038_legacy_compat_indexable_views` adds the column and four indexes on large tables. On mainnet, run these by hand before deploying it, so the migration finds them in place. Give the `ALTER TABLE` a short `lock_timeout`: it waits for running reads of the table and holds up the reads queued behind it.

```sql
ALTER TABLE "akash"."deployments" ADD COLUMN IF NOT EXISTS "leases_closed_height" bigint;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "deployments_dseq_text_owner_idx" ON "akash"."deployments" USING btree (("dseq"::text),"owner_account_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "deployments_owner_legacy_open_idx" ON "akash"."deployments" USING btree ("owner_account_id","created_height") WHERE (COALESCE("akash"."deployments"."closed_height", "akash"."deployments"."leases_closed_height"))::integer IS NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "leases_provider_created_covering_idx" ON "akash"."leases" USING btree ("provider_account_id","created_height","closed_height","predicted_closed_height","deployment_id","gseq","oseq","bseq");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "leases_closed_height_idx" ON "akash"."leases" USING btree ("closed_height");
```

The migration itself fills `leases_closed_height`, and only rewrites open deployments whose stored value disagrees with their leases. A `sync` pod still running the previous image after the migration commits writes deployments without the column, so the sync role runs the same statement (`LeasesClosedHeightReconciler`) at every boot before it commits a block, and logs `LEASES_CLOSED_HEIGHT_REPAIRED` with the count when it fixed any. Recreating `sync` therefore heals whatever the old pod left behind. The statement is idempotent; to run it by hand:

```sql
UPDATE akash.deployments d
SET leases_closed_height = derived.leases_closed_height
FROM (
  SELECT open.id,
         (SELECT max(l.closed_height) FROM akash.leases l WHERE l.deployment_id = open.id HAVING bool_and(l.closed_height IS NOT NULL)) AS leases_closed_height
  FROM akash.deployments open
  WHERE open.closed_height IS NULL
) derived
WHERE d.id = derived.id AND d.leases_closed_height IS DISTINCT FROM derived.leases_closed_height;
```

Migration `0040_transactions_failed_height_index` adds a partial index on `cosmos.transactions`. On mainnet, build it by hand before deploying it, so the migration finds it in place:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "transactions_failed_height_idx" ON "cosmos"."transactions" USING btree ("height","index","code","codespace") WHERE "cosmos"."transactions"."code" <> 0;
```

Migration `0041_address_balance_history_index` adds an index on `balance_changes` (about 171 million rows on mainnet). On mainnet, build it by hand before deploying it, so the migration finds it in place:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "balance_changes_account_height_idx" ON "cosmos"."balance_changes" USING btree ("account_id","height","event_index");
```

## Schema changes

Edit `src/db/schema.ts`, then:

```bash
npm run migration:gen
```

The writer applies migrations at boot, inside one transaction, so a migration cannot use `CREATE INDEX CONCURRENTLY`, and a plain `CREATE INDEX` blocks writes to its table while it builds. For an index on a large table, write it as `CREATE INDEX IF NOT EXISTS` and, on mainnet, build it by hand with `CREATE INDEX CONCURRENTLY IF NOT EXISTS <same definition>` before deploying, so the migration finds it and does nothing. A concurrent build that fails leaves an invalid index behind (`indisvalid` false in `pg_index`): drop it and build again before deploying. Add an index no writer reads to `DEFERRABLE_INDEXES` in `src/db/deferred-index.service.ts`.
