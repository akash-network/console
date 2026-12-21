# Year recap email: preview, test, send

An operator document for the yearly recap email. What the email shows, and why, lives in `src/year-recap/README.md`.

Both commands run from a console-api pod, like every `./dist/console.js` command: the CLI starts the app's initializers, which reach the job queue and feature flags inside the cluster. Neither command sends anything itself. `year-recap-preview` only writes files. `year-recap-send` only queues one `SendYearRecap` job per person, and the deployed API's job worker builds each email and hands it to the notifications service.

```sh
API="kubectl -n prod exec deploy/console-api-mainnet --"
CLI="node --require ./dist/instrumentation.js ./dist/console.js"
```

## 0. Before the first send

1. The release carrying the recap is live on **both** `notifications` and `console-api`, notifications first. An older notifications service drops the pre-rendered email and sends a plain text one instead.
2. `EMAIL_UNSUBSCRIBE_SECRET` is set on console-api and `PROMOTIONAL_EMAIL_POSTAL_ADDRESS` on notifications. The affiliate invitations need the same two, so they are usually already there. Without the secret every job fails and retries, and nothing is sent.
3. It is December or later: the recap covers January 1 to November 30.

## 1. Preview

Writes one HTML file per person plus an `index.html`, then copies them to your laptop. Run both steps in one exec, since two execs can land on different pods. Logs go to stderr so they don't corrupt the archive.

```sh
# Yourself
$API sh -c "$CLI year-recap-preview --year 2026 --email you@example.com --out /tmp/recap-preview >&2 && tar cf - -C /tmp recap-preview" | tar xf -

# The 20 most active builders
$API sh -c "$CLI year-recap-preview --year 2026 --top 20 --out /tmp/recap-preview >&2 && tar cf - -C /tmp recap-preview" | tar xf -

open recap-preview/index.html
```

The unsubscribe link reads `#` and the postal address is blank in a preview: the notifications service fills both in when it sends.

Things worth checking on the top users: very large counts fit, the GPU model names read well, and the countries look right.

## 2. Send to yourself

```sh
$API $CLI year-recap-send --year 2026 --email you@example.com 2>&1 | tee year-recap-self.log
```

The log ends with `YEAR_RECAP_CAMPAIGN` and `enqueued: 1`. Within a minute or two you get the email. Check it in Gmail, Apple Mail and on your phone, in dark and light mode. Hover Unsubscribe to check it points at the Console unsubscribe page, without clicking it: that would unsubscribe your account from product updates.

Sending to yourself again sends nothing: each person's recap is recorded in `year_recap_sends` once it is out, and a person with a row for the year is skipped (`YEAR_RECAP_SKIPPED`, `reason: already_sent`). To see a change after a fix, use preview, not send. To get the email again, delete your row: `DELETE FROM year_recap_sends WHERE user_id = '<your user id>' AND year = 2026;`

## 3. Send to everyone

Dry run first. It reports `builders` (everyone who deployed this year) and `recipients` (who would be queued):

```sh
$API $CLI year-recap-send --year 2026 --dry-run 2>&1 | tee year-recap-dry-run.log
```

Then a first batch, then the rest. The second step queues the first batch again, but nobody gets a second email:

```sh
$API $CLI year-recap-send --year 2026 --top 200 2>&1 | tee year-recap-top-200.log
# Wait an hour or so and look at bounces, spam reports and replies in SendGrid (category yearRecap).
$API $CLI year-recap-send --year 2026 2>&1 | tee year-recap-all.log
```

`recipients` counts everyone who deployed this year, whether or not they can be emailed. Each job then decides. It skips accounts that unsubscribed from product updates or have no email, and logs `YEAR_RECAP_HANDLED` with the outcome, or `YEAR_RECAP_SKIPPED` with a reason.

## Watching it

Loki, on console-api: `YEAR_RECAP_HANDLED` by `outcome` (`sent`, `unsubscribed`, `no_email`) and `YEAR_RECAP_SKIPPED` by `reason`. On notifications: `EMAIL_SENT` with `category: yearRecap`.

How many have gone out, on the console database:

```sql
SELECT count(*) FROM year_recap_sends WHERE year = 2026;
```

Job states (the schema is `POSTGRES_BACKGROUND_JOBS_SCHEMA`):

```sql
SELECT state, count(*) FROM <schema>.job WHERE name = 'SendYearRecap' GROUP BY state;
```

Failed jobs retry on their own. One still `failed` at the end has its error in the job row's `output`.

## Stopping it

To stop sending, delete the jobs still waiting. Those already sent are sent:

```sql
DELETE FROM <schema>.job WHERE name = 'SendYearRecap' AND state IN ('created', 'retry');
```

Queuing again later picks up exactly those people: the ones already sent have a `year_recap_sends` row and are skipped.
