# Importing the legacy daily provider history

`provider_daily_stats` and `provider_gpu_daily_stats` only fill up from the day the daily stats recorder is deployed. The `import-legacy-history` CLI copies the days before that from the legacy indexer database, so the provider graphs keep their past once they read from provider inventory. Run it once, after the recorder is live.

## What it writes

For each UTC day in the range, each provider's last successful snapshot of the day (`providerSnapshot.isLastSuccessOfDay`) becomes one `provider_daily_stats` row, and its GPU nodes become `provider_gpu_daily_stats` rows:

- `last_seen_at` is the snapshot's `checkDate`, and `host_uri` is the legacy `provider.hostUri` at import time, which is also what the legacy graphs join on.
- Active, pending and available resources and the lease and deployment counts are the snapshot's own totals, the values the legacy graphs plot.
- GPU rows go through the same code as the recorder: nodes with `gpuAllocatable > 0`, allocated GPUs shared out over the node's GPU entries, and nodes without entries filed under `Unknown`/`Unknown`.
- A provider day whose values do not fit the columns (negative or too large) is skipped and logged as `LEGACY_HISTORY_OUT_OF_RANGE`, as the recorder does.

A provider day that provider inventory already holds is never overwritten (`ON CONFLICT DO NOTHING`). Rows written by the recorder always win, and running the import again changes nothing. To import a range again, first delete the rows of those provider days from both `provider_daily_stats` and `provider_gpu_daily_stats`: no foreign key links them, and GPU rows left behind would keep their old counts.

The import reads the legacy database over a connection whose transactions are all read-only, so it cannot write there.

## Running it

| Variable | Value |
| --- | --- |
| `LEGACY_POSTGRES_DB_URI` | Legacy indexer database, a read-only user is enough. |
| `PROVIDER_INVENTORY_POSTGRES_URL` and the rest of the app's env | Same ConfigMap and Secret as the provider-inventory deployment. |

| Option | Default |
| --- | --- |
| `--from YYYY-MM-DD` | The legacy history's first day |
| `--to YYYY-MM-DD` | Yesterday (UTC). Today is refused, it belongs to the recorder. |
| `--dry-run` | Off. Logs the counts it would import and writes nothing. |
| `--batch-size N` | 500 providers per page, at most 1000 |

It works one day at a time, in pages of providers ordered by owner, and each page commits in its own transaction. If it stops, run it again: days it already imported are kept and counted as `keptCount`.

As a one-off Kubernetes Job with the provider-inventory image:

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: provider-inventory-import-legacy-history
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: import-legacy-history
          image: <provider-inventory image of the deployed release>
          command: ["npm", "run", "import-legacy-history", "--", "--dry-run"]
          envFrom:
            - configMapRef:
                name: <provider-inventory configmap>
            - secretRef:
                name: <provider-inventory secret>
          env:
            - name: LEGACY_POSTGRES_DB_URI
              valueFrom:
                secretKeyRef:
                  name: <secret holding the legacy database uri>
                  key: <key>
```

Run it with `--dry-run` first and check the `LEGACY_HISTORY_IMPORT_COMPLETED` log line, then run it again without the flag. A finished or failed Job keeps its name, so delete it before each new run, retries included: `kubectl delete job provider-inventory-import-legacy-history`. Each day logs a `LEGACY_HISTORY_DAY_IMPORTED` event with `foundCount`, `importedCount`, `keptCount` and `outOfRangeCount`. The process exits with code 1 and logs `LEGACY_HISTORY_IMPORT_FAILED` on any error.
