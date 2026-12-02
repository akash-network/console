# Deployment secrets: rotation, re-key and alerts

An operator document for the keys that protect deployment secrets in the Console API. It is written to be followed step by step; the design it rests on lives in the code and in the Linear issues under CON-874.

Every `./dist/console.js` command below runs from a console-api pod in the environment. The CLI starts the app's initializers first, and they reach the feature-flag service and the job queues inside the cluster, so the same command from a laptop dies on an unresolvable host before it does anything. The rehearsal script in section 3 starts no initializer and does run from a laptop.

Reach a pod with `kubectl exec`, naming the namespace (`staging` or `prod`) and the chain (`mainnet` or `sandbox`), and keep what it prints:

```sh
kubectl -n staging exec deploy/console-api-sandbox -- node --require ./dist/instrumentation.js ./dist/console.js <command> 2>&1 | tee <command>.log
```

The output of an exec'd command goes to your terminal and never reaches Loki, so that file is the only record of the run's report. A `PENDING_ACTIVITIES_SUMMARY_FAILED` warning printed after `COMMAND_END` comes from a metrics flush that runs after the command closed its database connection (CON-1442), and it says nothing about the command.

## 1. What is protected, and by what

Deployment secrets are sealed in three layers. Each layer is what the next one is wrapped under, and each operation in this document touches exactly one of them.

| Layer                | Where it lives                                                                                                                | What it is                                                                                                                                                                                   | Changed by                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| KMS key version      | Cloud KMS, key `GCP_KMS_KEY` in key ring `GCP_KMS_KEY_RING`, location `GCP_KMS_LOCATION`, version `GCP_KMS_KEY_VERSION`       | An asymmetric RSA key. The console holds its public half in memory and calls the key service only to unwrap.                                                                                 | Scheduled rotation (section 2)                     |
| Data encryption key  | `data_keys`, one active row per user or per team, wrapped under a KMS version named in `wrapped_by_kid` as `<key>.v<version>` | A random 256-bit key per user, or per team for the secrets the team shares.                                                                                                                  | Per-user re-key (section 3)                        |
| Stored secrets token | `deployment_settings.sealed_secrets`, one compact JWE per deployment                                                          | The deployment's secret values, encrypted under the owner's data key. Its header names the owner (`sub` for a user, `org` for a team), the deployment (`dseq`) and the data key row (`kid`). | The owner's own deploys, and a re-key of that user |

Two consequences drive everything below.

Rotating the KMS version re-wraps each `data_keys` row and never touches a stored token, because tokens name the data key's identity, not its wrapping. That makes rotation cheap and safe to interrupt.

Rotating the KMS version does not change any data key. Someone who captured a user's data key in plaintext can still open that user's secrets after a rotation. Only a re-key of that user contains it.

## 2. Scheduled rotation

Run this on the schedule the team agrees on, and whenever a KMS version is suspected compromised. Every step is safe to repeat.

Before starting, check which consoles wrap under the key and which database each one writes to:

| Console         | Configuration     | Key it wraps under, by GCP project | Users database                |
| --------------- | ----------------- | ---------------------------------- | ----------------------------- |
| Staging mainnet | `staging-mainnet` | `console-staging-506109`           | `console-users-staging`       |
| Staging sandbox | `staging-sandbox` | `console-staging-506109`           | `console-users-staging`       |
| Production      | `prod-mainnet`    | `console-441017`                   | the production users database |

The key column was read from the key service's audit trail on 2026-10-27, by matching each pod's start-up `SDL_SECRETS_KEY_PUBLISHED` line to the `GetPublicKey` entry logged in the same 100 ms. The database column comes from migrations: the mainnet and sandbox consoles of staging apply them to one database, so whichever deploys second finds nothing to apply. Production runs mainnet only, since its sandbox API was decommissioned in CON-1441. A `wrapped_by_kid` names the key and its version but not the project, so a row reads `sdl-secrets.v1` whichever project wrapped it.

Two rules follow:

- Raise the version in every configuration that writes to the database being rotated, which on staging is both chains. A console left on the old version keeps creating data keys under it behind the re-wrap.
- Disable a version only when every database whose consoles wrap under that key reads zero under it, and no configuration names it any more.

Version 1 of the staging key once reached the production database: the production sandbox API wrote there under it until it scaled to zero on 2026-11-04 at 21:10 UTC. Production's own rows also read `sdl-secrets.v1`, so the census cannot tell the two apart, and the production database is left out of the zero count for staging version 1. The check below covers it instead. On 2026-10-27 at 23:12 UTC, every one of the 6,367 production rows was trial-decrypted with the staging key from a production sandbox pod, and none opened. Before disabling staging version 1, list the production rows created between those two times:

```sql
SELECT id, created_at FROM data_keys WHERE created_at >= '2026-10-27 23:12' AND created_at < '2026-11-04 21:15' ORDER BY created_at;
```

If the query returns nothing, the production database holds nothing under staging version 1. If it returns rows, each one must open under the production key before staging version 1 is disabled.

1. Create the new key version in Cloud KMS and confirm it is enabled:

   ```sh
   gcloud kms keys versions create --location "$GCP_KMS_LOCATION" --keyring "$GCP_KMS_KEY_RING" --key "$GCP_KMS_KEY"
   gcloud kms keys versions list --location "$GCP_KMS_LOCATION" --keyring "$GCP_KMS_KEY_RING" --key "$GCP_KMS_KEY"
   ```

2. Raise `GCP_KMS_KEY_VERSION` to the new version number in every configuration the table above puts on the database being rotated. No deploy is needed: the Doppler operator restarts the API, bg-jobs and stats pods within about a minute of the change, and cron jobs read the new value on their next run. From then on new data keys are wrapped under the new version, and everything wrapped under an older enabled version still opens.

   Check every workload, since each restarts on its own. A pod logs `SDL_SECRETS_KEY_PUBLISHED` with its `kid` when it starts, and every pod started after the change must read `<key>.v<new version>`:

   ```logql
   {namespace="staging", service_name=~"console-api-(mainnet|sandbox)(-bg-jobs)?"} |= "SDL_SECRETS_KEY_PUBLISHED"
   ```

   `GET /v1/sdl-secrets-context` answers the same question for whichever pod serves it, and only for a signed-in caller.

3. Rehearse the re-wrap without writing anything. The command refuses a target that is not the version the console is configured to wrap under, so a typo cannot move the fleet onto a version new keys do not land on:

   ```sh
   node --require ./dist/instrumentation.js ./dist/console.js rewrap-data-keys --target-version <new version> --dry-run
   ```

   Read the report: `census` counts data keys per version, and `dataKeysRewrapped` is how many a real run would move. `dataKeysFailed` counts rows that would not parse or that name a version this console cannot resolve. The dry run decrypts nothing, so it cannot see a row the key service would refuse to decrypt; only the real run finds those, counts them in the same field, logs each as `DATA_KEY_REWRAP_ROW_FAILED` with its id, and leaves them on the old version. A non-zero `dataKeysFailed` in either run needs investigating, since those rows stay behind.

4. Run it for real, in batches of 100 rows per transaction by default. It spends one key-service decrypt per row; on staging, 3,217 rows took 83 seconds:

   ```sh
   node --require ./dist/instrumentation.js ./dist/console.js rewrap-data-keys --target-version <new version>
   ```

   Check the report. `secretsDrift.corruptedIds` must be empty (section 4 says what to do if it is not). `dataKeysMovedByAnotherWriter` counts rows another process moved between the read and the write; they are left to that writer. The `census` is taken when a run starts, so the run that does the work still lists the old version. Re-run until `census` shows only the target version. A re-run is a no-op that decrypts nothing, although every run still looks up the target version and its public key.

5. Do not disable or destroy an old key version until the census of data keys under it returns zero in every database whose consoles wrap under that key, and no configuration names it any more (the table at the top of this section). The command that answers it is the `census` in the report of a dry run, which counts every row, active and retired alike. The same answer in SQL:

   ```sql
   SELECT wrapped_by_kid, count(*) FROM data_keys GROUP BY 1 ORDER BY 1;
   ```

   A version with rows still under it must stay enabled. Disabling it makes every unwrap of those rows fail with `WRAPPING_VERSION_UNUSABLE`, which surfaces to the user as a 503 on deploy and as `USER_DATA_KEY_WRAPPED_UNDER_UNKNOWN_KID` in the logs. Nothing looks wrong until someone deploys.

6. Once the census reads zero for the old version, and for staging version 1 the production check above the steps also comes back clean, disable it. Leave it disabled for at least a week, so anything the census missed surfaces as a 503 that a re-enable fixes:

   ```sh
   gcloud kms keys versions disable <old version> --location "$GCP_KMS_LOCATION" --keyring "$GCP_KMS_KEY_RING" --key "$GCP_KMS_KEY"
   ```

7. After that week, take a fresh census, confirm it still reads zero and that no `USER_DATA_KEY_WRAPPED_UNDER_UNKNOWN_KID` event named the version, and only then schedule its destruction:

   ```sh
   gcloud kms keys versions destroy <old version> --location "$GCP_KMS_LOCATION" --keyring "$GCP_KMS_KEY_RING" --key "$GCP_KMS_KEY"
   ```

   A version scheduled for destruction can no longer decrypt, so this is the step where a missed row becomes a 503. Cloud KMS holds the version for its scheduled-destruction period; `gcloud kms keys versions restore` cancels the destruction and returns the version to disabled, so re-enable it as well if something surfaced. After destruction completes, every data key still wrapped under that version is unrecoverable.

Steps 1 to 5 were rehearsed on staging on 2026-10-27 (CON-967), moving `console-users-staging` from version 1 to version 2 of the staging key:

| Step                 | What happened                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configuration change | Both staging consoles and their bg-jobs published `sdl-secrets.v2` within a minute of the Doppler change. New data keys and a browser's sealed secrets landed on version 2 from then on.            |
| Dry run              | Census of 3,217 under version 1, none failed.                                                                                                                                                       |
| Real run             | 3,217 moved and none failed, in 83 seconds. The fingerprint of the 1,215 stored tokens was identical before and after, and the audit trail shows exactly 3,217 successful decrypts under version 1. |
| Re-run               | Census of 3,228 under version 2 and none under version 1. Nothing moved and nothing was decrypted.                                                                                                  |
| Secrets afterwards   | Deployments sealed under a user's key and under two teams' keys all opened under version 2.                                                                                                         |

Steps 6 and 7 have not been rehearsed yet. Version 1 of the staging key had to stay enabled while the production sandbox API, which also wrapped under it, was running. That API was decommissioned in CON-1441, and version 1 is still enabled.

## 3. Emergency rotation and the per-user re-key

Which situation calls for which:

| What happened                                                                                                   | What contains it                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The KMS key version may be compromised, or an identity that could call `asymmetricDecrypt` was compromised      | Scheduled rotation, run now rather than on schedule, then disable the old version as soon as the census reads zero. Revoke the compromised identity's KMS roles first. |
| One user's data encryption key leaked in plaintext, for example from a memory dump, a debugger session or a log | Per-user re-key of that user (below). A rotation changes nothing this attacker holds.                                                                                  |
| A stored token's ciphertext was altered in the database                                                         | Not a key problem. Treat as tampering: section 4.                                                                                                                      |

The re-key gives one user a new data key and re-seals every stored secret of theirs under it. It is deliberately per user: it touches that user's deployments, which no fleet-wide operation should.

Before the first real use, walk the whole procedure on staging against a throwaway account. Nothing in the console UI writes a secret yet, so `apps/api/scripts/rehearseDeploymentSecrets.ts` records deployments carrying sealed secrets for that account, stored the way a create stores them but marked closed, so no sweep funds, reconciles or deletes them. A deployment created through `POST /v1/deployments` whose SDL carries env values stores secrets as well, so a real deploy from the account works too. Run the script locally with the environment's configuration, for example through `doppler run`:

```sh
DEPLOYMENT_ENV=staging NETWORK=sandbox doppler run -p console-api -c staging-sandbox -- npm run rehearse:secrets -- seed --email <account email> --count 3 --confirm-database console-users-staging
DEPLOYMENT_ENV=staging NETWORK=sandbox doppler run -p console-api -c staging-sandbox -- npm run rehearse:secrets -- inspect --email <account email>
```

Set both to what the chosen configuration stands for: `staging-sandbox` is `staging` on `sandbox`, and `staging-mainnet` is `staging` on `mainnet`. They are what `@akashnetwork/env-loader` reads to load `env/.env.<DEPLOYMENT_ENV>` and `env/.env.<NETWORK>`, which hold the settings Doppler does not carry, so leaving them out fails the deployment config on a missing value such as `DEPLOY_WEB_BASE_URL`. Doppler's values still win over the files, and these two select files only: the write is gated on `--confirm-database` alone.

When the database answers only through a local proxy, rewrite the host the way the other operator commands do; the database name survives the rewrite, which is what the confirmation compares:

```sh
DEPLOYMENT_ENV=staging NETWORK=sandbox doppler run -p console-api -c staging-sandbox -- sh -c '
  export POSTGRES_DB_URI="$(printf "%s" "${POSTGRES_DB_URI%%\?*}" | sed -E "s#@[^@/]+/#@localhost:6543/#")?sslmode=disable"
  npm run rehearse:secrets -- seed --email <account email> --count 3 --confirm-database console-users-staging
'
```

`seed` logs the account's user id for the commands below and creates the account's data key if it has none. `inspect` lists the account's data keys and, for every deployment holding a secret, which key seals it and whether it opens; run it between the steps below to watch the tokens move and the retired key disappear. Run `seed` again between the two real runs to see a value written under the new key open beside the ones it re-sealed. `cleanup` deletes what `seed` recorded and nothing else. Every command opens by logging `REHEARSAL_TARGET`, naming the database and host it reached. `seed` and `cleanup` refuse to write unless `--confirm-database` matches the database that environment's connection string actually names, so a configuration picked by mistake refuses rather than writing fixtures into it. The check is on the name because `DEPLOYMENT_ENV` and `NETWORK` are set by the chart at deploy time rather than by Doppler: a command run from a laptop reads them as `production` and `mainnet` whichever environment its configuration belongs to.

1. Rehearse:

   ```sh
   node --require ./dist/instrumentation.js ./dist/console.js rekey-user-data-key --user-id <uuid> --dry-run
   ```

   `deploymentsResealed` and `secretsResealed` are what a real run would re-seal. The rehearsal opens every one of those values, so one that would not open fails here rather than during the real run. Nothing is retired or written.

2. Run it:

   ```sh
   node --require ./dist/instrumentation.js ./dist/console.js rekey-user-data-key --user-id <uuid>
   ```

   The run retires the user's active key and inserts its replacement in one transaction, then re-seals each of the user's tokens under the new key. Both keys stay openable throughout and the user keeps deploying. The report states `deploymentsResealed`, `secretsResealed`, `deploymentsAlreadyUnderActiveKey`, `deploymentsMovedByAnotherWriter`, `deploymentsSealedForOrganization`, `deploymentsUnderUnknownKey`, `retiredDataKeyDeleted` and `retiredDataKeyDeletableAfter`. `deploymentsSealedForOrganization` counts the user's team deployments whose token is sealed under the team's own data key; the user's key never sealed them, so the re-key leaves them where they are and they do not hold back the retired key's deletion.

3. The first run always keeps the retired key and reports `retiredDataKeyDeleted: false`, because a request that read the old key just before it was retired may still be writing a value under it. Run the command again at or after `retiredDataKeyDeletableAfter`, a minute after the retirement. That run re-seals any straggler, checks that nothing is still sealed under the retired key, and deletes it. Only then is the leaked key useless.

4. On a rehearsal, delete the fixtures once the second run reports the retired key gone:

   ```sh
   DEPLOYMENT_ENV=staging NETWORK=sandbox doppler run -p console-api -c staging-sandbox -- npm run rehearse:secrets -- cleanup --email <account email> --confirm-database console-users-staging
   ```

   It removes only the closed, definition-less rows the script recorded under its own name, and leaves the account's data key in place. Nothing to do after a real re-key, which writes no fixtures.

5. While the retired key exists, a request that opens an old token and seals a new one unwraps two keys for that user. The histogram `user_data_key_unwraps_per_request` reads 2 for that user during the window. That is the re-key, not the regression it otherwise flags.

## 4. Interrupted runs, mismatches and states that need a hand

**An interrupted `rewrap-data-keys` run is harmless.** Every enabled version still opens what it produced. Re-run it; rows still wrapped under the old version are selected again and the run continues from where it stopped. The census at destroy time is the completeness check.

**An interrupted `rekey-user-data-key` run is harmless.** Both keys stay openable and every secret opens under one of them. Re-run it; it finds the retired key and resumes, re-sealing whatever is still under it.

**`DATA_KEY_REWRAP_FINGERPRINT_MISMATCH`, or `secretsDrift.corruptedIds` not empty in a rewrap report: stop, page someone, do not re-run.** The rewrap never writes to `deployment_settings`, and every legitimate write to a stored token moves the row's `updated_at`. A token that changed while its timestamp stood still was written by something other than the console. Preserve the database as it is, snapshot it, and hand the listed ids to whoever investigates database access. Do not rewrite the rows to make the fingerprint pass.

**`DATA_KEY_REKEY_SEVERAL_RETIRED_KEYS`**: two re-keys of the same user were each interrupted. Finish by hand: find which retired key the user's tokens still name (their header `kid`), keep that one, re-seal what names any other, then delete the others. Do not delete a key that any token still names.

**`DATA_KEY_REKEY_NO_ACTIVE_KEY` with a retired key present**: something deleted the active row outside the command. Restore the row from a backup taken while it existed; without it the values sealed under it are gone.

**`deploymentsUnderUnknownKey` in a re-key report**: a token names a key that is neither the user's active nor retired one. The command does not touch it and keeps the retired key. Find out how that token was written before anything else.

## 5. Alerts

Both alerts read the console's own structured events in Loki. They exist because the key-service audit trail cannot see either signal: opening a stored token is a local decryption that reaches no key service, and no audit entry names a user.

Every Loki query below uses the same pipeline, because the API's log lines are double-wrapped JSON:

```logql
{namespace="prod", service_name=~"console-api-mainnet.*"} | json log=`log` | line_format "{{.log}}" | json
```

### 5.1 A stored secret failed to open

```logql
sum(count_over_time({namespace="prod", service_name=~"console-api-mainnet.*"} | json log=`log` | line_format "{{.log}}" | json | event="SECRET_DECRYPT_FAILED" [5m])) > 0
```

There is no threshold to tune: a healthy system produces none. The event is written only for a permanent failure; a key service that is merely unreachable answers 503 and is not counted.

What it means: a token's ciphertext or header was altered, or it names a data key the user does not hold. Both are wrong in a way a bug is not.

What to look at first: the event carries `userId`, `dseq` and the token's header `claims`. A token sealed under a team's data key has an `org` claim instead of `sub`: compare its `claims.kid` with that organization's `data_keys` rows (`organization_id = claims.org`), not the user's. A re-key only ever moves a user's own tokens, so a team token whose kid the team does not hold is tampering. For a user's token, compare `claims.kid` with that user's `data_keys` rows. If a `DATA_KEY_REKEY_*` run for that user is in progress or just finished, and the kid is the key it retired, a request opened a token during the window; re-run the re-key. Otherwise treat it as tampering: snapshot the database, page security, and do not repair the row.

### 5.2 Many distinct users unwrapped in a short window

```logql
count(count by (userId, organizationId) (count_over_time({namespace="prod", service_name=~"console-api-mainnet.*"} | json log=`log` | line_format "{{.log}}" | json | event="USER_DATA_KEY_UNWRAPPED" [5m]))) > 40
```

What it means: a normal deploy unwraps one user's key. Something opening many users' secrets inside minutes looks like nothing a user does. An unwrap of a team's key names the team in `organizationId`. During a request the line also carries the requesting member's `userId`, while a background job's carries none, so the query counts each user and each pair of member and team. Grouping by `userId` alone would fold every team key a background job opens into a single series.

How the threshold was set, so the next person can tighten it rather than guess. It began at 75, estimated from Amplitude deploy counts while none of this was live yet. Production traffic has since made the real population measurable, by running the query above without its threshold:

| Measure, prod Loki                                | Value | When       |
| ------------------------------------------------- | ----- | ---------- |
| Distinct users unwrapping per 5 min, 7-day median | 2     | 2026-09-17 |
| Distinct users unwrapping per 5 min, 7-day p95    | 4     | 2026-09-17 |
| Distinct users unwrapping per 5 min, 7-day p99    | 6     | 2026-09-17 |
| Distinct users unwrapping per 5 min, 7-day max    | 21    | 2026-09-12 |
| Unwraps per 5 min, 24-hour max                    | 186   | 2026-09-16 |
| `SDL_SECRETS_STORED_OPENED`, busiest hour         | 1877  | 2026-09-16 |
| `SECRET_DECRYPT_FAILED`, 30 days, every service   | 0     | 2026-09-17 |

The distinct-user rows come from 3,544 evaluations over seven days rather than a spot check, and not one of them reached 40. They predate team keys, so every unwrap then carried a `userId` and no `organizationId`, and the query above returns the same counts on that data. Team keys add one series per member for each team whose key they open, plus one per team for background jobs, so re-measure once team keys have run in production for a month.

Counting deployers ran about four times high, so 75 would have let a sweep of sixty accounts pass in silence. The threshold is 40, twice the observed peak, which still clears every normal day by a wide margin while a sweep across hundreds of users crosses it in seconds. Repeat the measurement every few months, in Grafana Explore over the last 30 days, and move the threshold back to about twice the maximum. Tighten it when the measured peak stays well under for a month; raise it only after a legitimate spike, such as a hackathon, and record the date and reason in the table above.

What to look at first: the `userId` and `organizationId` values behind the count, and whether they correspond to deploy traffic in Amplitude for the same minutes. Legitimate spikes come with `create_deployment` events from the web app; a sweep comes from an API consumer (`userAgent: "node"`, `referrer: "about:client"`) or from nothing at all. For a sweep: revoke the API keys involved, then re-key every user on the list (section 3), since their data keys were unwrapped by something that should not have.

### 5.3 Wiring them

Grafana is the alerting engine, and both rules are live in the production Grafana as of 2026-09-16:

| Rule title                                               | UID              | Fires when                              |
| -------------------------------------------------------- | ---------------- | --------------------------------------- |
| Deployment secret failed to decrypt                      | `efyg0cuoyiy9se` | 5.1 sees anything at all                |
| Many distinct users' data keys unwrapped in five minutes | `afyg0cw74to8we` | 5.2 counts more than 40 users and teams |

Both live in the same folder and the same `1m` rule group as every other console alert. They evaluate every 60 seconds over the last five minutes, fire on the first evaluation that crosses (`for: 0s`), treat an empty result as OK rather than as a failure, and notify `Slack Console Alerts (mention here)`. They were created through `POST /api/v1/provisioning/alert-rules` with the header `X-Disable-Provenance: true`, which leaves them editable in the UI; recreating them elsewhere means the same call with `notification_settings.receiver` set to that environment's contact point.

That receiver is a clone of `Slack Console Alerts` carrying `mentionChannel: here`, so these two alerts mention the channel and Slack pushes them to whoever is active. The other console rules keep the plain receiver and stay quiet. Delivery was proven on 2026-09-16 with the contact point's Test button: the message arrived and the mention rendered as a mention rather than as literal text.

It is still a channel and not a pager. Nothing here wakes a sleeping person, and giving these alerts a real paging destination is a team decision this runbook cannot settle on its own.

Both signals were proven end to end on 2026-09-17, using temporary clones of these rules pointed at `namespace="staging", service_name=~"console-api-sandbox.*"` and notifying the same receiver, with the 5.2 clone's threshold dropped to 0 so ordinary staging traffic would trip it:

| Signal              | Event in Loki                                              | Reached Slack |
| ------------------- | ---------------------------------------------------------- | ------------- |
| 5.2 unwrap sweep    | two ordinary staging unwraps, 19:48:08Z and 19:48:21Z      | 19:49:27Z     |
| 5.1 decrypt failure | `SECRET_DECRYPT_FAILED` at 20:39:12Z, header claims intact | 20:40:23Z     |

Just over a minute from event to a mention in the channel, in both cases. Both had to be triggered through the deployed API, since Loki only sees the cluster and an operator script logs to its own terminal. Delete the clones once they have fired.

Provoking 5.1 is the part that costs an evening if you guess at it. The event is written only by `SdlSecretsService#decryptStored`, reached only from `openStored`, which reads a row that is already stored. Exactly one action in the web app gets there: **creating a lease**, which re-derives the manifest from the stored token. So corrupt the token while sitting on the bid selection screen, which is a pause of arbitrary length between the seal and that read, then accept a bid.

Three plausible-looking alternatives do not work, each for its own reason:

- **Update** calls the deprecated `PUT /v1/deployments/{dseq}`, which resubmits the whole SDL and reseals the definition wholesale without ever reading what is stored. It repairs the corruption on its way past, about half a second before the lease creation reads it.
- **Redeploy** re-sends the values from the browser and seals a fresh token for the new deployment. The API can inherit a previous deployment's secrets through `inheritSecretsFrom`, which does open the source token, but the web app never sets that field.
- **Rename** is the only `PATCH` the web app issues, and a name-only patch returns before the stored secrets are opened.

Corrupt the authentication tag, meaning the last character of the compact JWE, rather than anything earlier in it. The protected header is validated before the data key is looked up, so a damaged header throws early, records empty `claims` and never reaches the key service. A damaged tag gives the faithful signature instead: the data key is unwrapped, the tag check fails, and the event carries the `sub`, `dseq` and `kid` that section 5.1 tells you to compare against `data_keys`. Note the original character before you change it. The tag is 22 base64url characters encoding 128 bits, so its last character carries only two bits and is always one of `A`, `Q`, `g` or `w`.

### 5.4 What these alerts cannot catch

An attacker with code execution inside the API controls the logger both alerts depend on and can suppress the events. The alerts that survive that case read the key service's own audit trail instead: decrypt rate, sustained decrypt failures and an unexpected principal calling `asymmetricDecrypt`. They are deferred until production unwrap volume has been measured for a few weeks, and they depend on the audit trail in section 6 being written now.

## 6. KMS Data Access audit logging

The key service records administrative activity on a key by itself. The decrypt calls that constitute actual secret access are Data Access logs, off by default, and cannot be enabled retroactively. Do this in every project that holds real user secrets, and verify rather than assume.

1. Enable `DATA_READ` for Cloud KMS with no exempted members. An exemption for the console's service account would exclude exactly the caller this trail exists to watch.

   ```sh
   gcloud projects get-iam-policy "$PROJECT" --format=json > policy.json
   ```

   Add to `auditConfigs` in `policy.json`:

   ```json
   { "service": "cloudkms.googleapis.com", "auditLogConfigs": [{ "logType": "ADMIN_READ" }, { "logType": "DATA_READ" }, { "logType": "DATA_WRITE" }] }
   ```

   Then `gcloud projects set-iam-policy "$PROJECT" policy.json`, and confirm:

   ```sh
   gcloud projects get-iam-policy "$PROJECT" --format=json | jq '.auditConfigs[] | select(.service=="cloudkms.googleapis.com")'
   ```

   The output must list `DATA_READ` and no `exemptedMembers`.

2. Choose retention deliberately and write the number down here. Data Access logs land in the `_Default` bucket, which keeps them 30 days unless that project has raised it. An investigation that starts from a user report can begin months after the access, so route these entries to a bucket of their own with a locked retention of 400 days.

   Done in production on 2026-09-16: bucket `kms-audit` and sink `kms-audit-sink` exist in `console-441017` at 400 days, and entries were confirmed arriving. Locked on 2026-11-16, after two months of the sink landing every Cloud KMS call since the bucket was created. Its 400-day retention can no longer be changed, and the bucket can only be deleted by Cloud Customer Care, on request, once every entry has aged past 400 days. Staging needs no separate bucket: its `_Default` already retains 400 days.

   The commands, for a project that does not have this yet:

   ```sh
   gcloud logging buckets create kms-audit --location=global --retention-days=400 --project "$PROJECT"
   gcloud logging sinks create kms-audit-sink logging.googleapis.com/projects/$PROJECT/locations/global/buckets/kms-audit \
     --log-filter='protoPayload.serviceName="cloudkms.googleapis.com"' --project "$PROJECT"
   ```

   Then, and only after a month of watching the sink land what it should, lock the bucket:

   ```sh
   gcloud logging buckets update kms-audit --location=global --locked --project "$PROJECT"
   ```

   Run that last command on its own, never in the same paste as the two above. Locking is irreversible and is the point: while the bucket holds entries within retention, nobody, including a compromised console, can shorten the retention or delete the bucket. A wrong sink filter locked in on day one is a wrong trail nobody can fix for 400 days. Once every entry has aged past retention, Cloud Customer Care can delete the bucket on request, which is why the retention below is long.

   Retention chosen: 400 days. Rationale: a year of trail plus the slack to notice a problem at the end of it. Change the number here if it changes there.

3. Confirm the console's runtime identity can neither delete entries, reconfigure logging, nor rewrite the project policy that holds the audit configuration. It needs only KMS roles: `roles/cloudkms.publicKeyViewer` to fetch the public half, `roles/cloudkms.cryptoKeyDecrypter` to unwrap, and `roles/cloudkms.viewer` to read a version's state.

   ```sh
   gcloud projects get-iam-policy "$PROJECT" --flatten="bindings[].members" --format="table(bindings.role)" --filter="bindings.members:serviceAccount:<console service account>"
   ```

   No `roles/logging.*` role, no `roles/owner`, no `roles/editor` may appear.

   That reads the project policy alone. A binding inherited from the folder or the organization grants the same access without appearing there, so also ask for the effective answer on the permissions that matter, which walks the whole hierarchy:

   ```sh
   for permission in logging.buckets.update logging.buckets.delete logging.sinks.update logging.sinks.delete logging.logs.delete resourcemanager.projects.setIamPolicy; do
     gcloud policy-troubleshoot iam "//cloudresourcemanager.googleapis.com/projects/$PROJECT" --principal-email="<console service account>" --permission="$permission"
   done
   ```

   Every answer must be that access is not granted. The last permission is the one that matters most: whoever holds it can edit `auditConfigs` and switch the trail off, whatever the logging permissions say.

4. Verify a successful decrypt appears with its caller, key version, operation and outcome. Deploy once with a secret on that environment, then:

   ```sh
   gcloud logging read 'protoPayload.serviceName="cloudkms.googleapis.com" AND protoPayload.methodName="AsymmetricDecrypt"' --limit 5 --project "$PROJECT" --format=json \
     | jq '.[] | {caller: .protoPayload.authenticationInfo.principalEmail, version: .protoPayload.resourceName, method: .protoPayload.methodName, status: .protoPayload.status}'
   ```

5. Verify a failed decrypt appears with its error outcome, since the deferred alerts depend on failures being visible. Ask the key service to decrypt something the version cannot open, then read the trail again and confirm an entry with a non-empty `status`:

   ```sh
   head -c 384 /dev/urandom > garbage.bin
   gcloud kms asymmetric-decrypt --location "$GCP_KMS_LOCATION" --keyring "$GCP_KMS_KEY_RING" --key "$GCP_KMS_KEY" --version <version> --ciphertext-file garbage.bin --plaintext-file /dev/null
   ```

If the trail looks empty, check that you can read it before concluding anything. Data Access entries are visible only to a caller holding `logging.privateLogEntries.list`, granted by `roles/logging.privateLogViewer` or by ownership, and a caller without it gets an empty result rather than a permission error. An unreadable trail is indistinguishable from a key nobody is using, and on 2026-09-16 that cost an afternoon and produced a confident wrong conclusion about which project staging encrypts against. Confirm with `projects:testIamPermissions` before believing the silence.

What the trail cannot answer, so nobody builds an alert on data that is not there:

- It cannot say whose data key was unwrapped. `asymmetricDecrypt` carries no authenticated data, so every unwrap looks identical: same principal, same key version, same operation. Attribution comes only from the console's own `USER_DATA_KEY_UNWRAPPED` events.
- It never sees a stored secret being opened. Tokens are decrypted locally under the data key with no key-service call, so token opens, including the failed ones that signal tampering, produce no entry, ever. The only signal for a tampered token is `SECRET_DECRYPT_FAILED` in section 5.1.
- Routine wrapping makes no decrypt call. Signups and the sealing context appear as `GetPublicKey`, and one deploy is one `AsymmetricDecrypt` however many secrets it carries.

## 7. Deleting a data key deletes the secrets

No copy of a stored token is readable without the data key row it names, and no data key is readable without the KMS version that wrapped it. Deleting a user therefore makes their secrets unreadable in the live database at once, without touching a token, and reaches the backups on a delay:

- A backup taken while the `data_keys` row existed still holds the wrapped key, so restoring that backup restores readability for as long as the KMS version that wrapped it is enabled. For backups the shred completes only once they age out of retention or that version is destroyed, so backup retention is part of how long a deleted user's secrets survive.
- Any feature that copies, exports or escrows a data key, or logs it, silently removes the property. There is deliberately no such feature.

The same property is what makes section 2 step 5 load-bearing: destroying a KMS version with rows still under it deletes those users' secrets.

## 8. Events and metrics

| Name                                              | Kind         | Meaning                                                                                                                                                         |
| ------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USER_DATA_KEY_UNWRAPPED`                         | event, info  | A request unwrapped a data key. Carries `userId`, or `organizationId` for a team's key, plus `dataKeyId` and `kid`. The only per-owner record of secret access. |
| `USER_DATA_KEY_WRAPPED_UNDER_UNKNOWN_KID`         | event, error | A data key names a KMS version the console cannot resolve or the service refuses (disabled, destroyed, unknown). The user gets a 503.                           |
| `USER_DATA_KEY_UNWRAP_FAILED`                     | event, error | The key service was unreachable, answered with an error, or answered nonsense; `failure` says which. The user gets a 503.                                       |
| `USER_DATA_KEY_UNREADABLE`                        | event, error | The wrapped key itself is corrupt. Permanent.                                                                                                                   |
| `SECRET_DECRYPT_FAILED`                           | event, error | A stored token would not open. Section 5.1.                                                                                                                     |
| `SDL_SECRETS_SEALED`, `SDL_SECRETS_STORED_OPENED` | event, info  | A token was written or read for a deployment.                                                                                                                   |
| `DATA_KEY_REWRAP_*`                               | events       | The scheduled rotation's start, batches, refusals, failures and end report.                                                                                     |
| `DATA_KEY_REKEY_*`                                | events       | The per-user re-key's start, retirement, batches, kept or deleted retired key, and end report.                                                                  |
| `kms_key_service_calls_total{status,failure}`     | counter      | Key-service unwraps by outcome.                                                                                                                                 |
| `kms_key_service_call_duration_ms`                | histogram    | Key-service latency.                                                                                                                                            |
| `user_data_key_unwraps_per_request`               | histogram    | Unwraps a request spent on one user's key. Expected 1; 2 during that user's re-key window.                                                                      |
