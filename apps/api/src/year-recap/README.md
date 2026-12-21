# Yearly recap email

Every December, each Console builder who created at least one deployment between January 1 and November 30 gets an email recapping their year on Akash. The design lives in the "Akash Console 2026 recap email" Claude Design artifact; this module rebuilds it as email-safe HTML (tables and inline styles, dark by default with light and narrow-screen overrides).

## What it shows and where it comes from

| Block                                                   | Source                                                                                                                 |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Deployments, months chart, busiest month, days deployed | `deployment.createdHeight` on the chain indexer, joined to `block.datetime`                                            |
| Rank ("Top 15%")                                        | Position among everyone who deployed in the window, rounded up to 1/5/10/15/20/25/30/40/50%; hidden for the lower half |
| Bids from providers                                     | `bid` rows for the owner in the window                                                                                 |
| Compute hours, longest-running deployment               | Leases, clipped to the window; an open lease runs to the window end                                                    |
| Where it ran                                            | Distinct lease providers and `provider.ipCountry`, countries ordered by hours                                          |
| Your GPUs                                               | `deploymentGroupResource.gpuModel` of GPU leases, ranked by GPU-hours; most GPUs held at once                          |
| Biggest deployment (non-GPU users)                      | The lease with the most CPU, tie broken on memory                                                                      |
| Builders this year                                      | Count of accounts in the audience                                                                                      |

Rules from the design notes, enforced in `lib/year-recap-view`:

- No block ever shows a zero: absent data drops the block.
- "Days you deployed" needs 3 days or more; below it, "Member since" takes the slot.
- Someone who deployed but never leased gets no cards, compute hours or longest-running deployment.
- The audience is personal wallets of active accounts, minus abuse-locked wallets. Only accounts with an email are sent to, and opted-out accounts (`productUpdatesUnsubscribedAt`) are skipped.

## Running it

From a console-api pod, with `year-recap-preview` (writes HTML files, sends nothing) and `year-recap-send` (queues one job per person). The step-by-step for previewing, testing on yourself and sending to everyone is in `docs/runbooks/year-recap.md`.

Each person gets one recap per year: the job claims a `year_recap_sends` row for the person and year before it sends, keeps it once the email is out, and gives it back when the person was skipped (unsubscribed, no email) or the send failed. A staged rollout (yourself, then `--top 200`, then everyone), or queuing again days later, does not resend a recap that was already delivered. Two rare edges remain: if the email was accepted but the call to the notifications service then failed, a retry can send it again; and if a worker dies between the claim and the send, that person is skipped until their row is deleted (the runbook shows how).

Someone who deployed but never leased gets a recap that ends with a nudge to accept a bid and a "Deploy now" button, in place of the community line.

## Next year

Nothing to change for 2027: pass `--year 2027`. To change the window, edit `lib/year-recap-window`. To change the layout, edit `lib/year-recap-email` and preview before sending.

## How the email is delivered

The recap is pre-rendered in the API and sent as `payload.html` through the notifications service, which accepts it only with `unsubscribe` links and fills in `{{unsubscribeUrl}}` and `{{postalAddress}}`, the CAN-SPAM parts it owns. It also adds the one-click unsubscribe headers. `payload.description` carries a plain-text summary for the activity feed.
