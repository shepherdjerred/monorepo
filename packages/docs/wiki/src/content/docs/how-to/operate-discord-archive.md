---
title: Operate the Discord archive
description: Approve a guild's channel inventory, run a backfill, and let the daily capture take over.
sidebar:
  order: 6
---

A guild's Discord archive is operator-gated on purpose. A full backfill costs
real Discord rate-limit budget, so nothing backfills until you approve the exact
scope. Every action names its guild with `--guild=<key>`, the key of a profile
in [`guild-profiles.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/shared/discord-archive/guild-profiles.ts).
Today the profiles are `glitter-boys` and `tsmc` (The Storm's Discord).

Run every action from `packages/temporal`. Set `TEMPORAL_ADDRESS` to the
operator-reachable TLS endpoint from private configuration; do not publish that
hostname. External connections also require `TEMPORAL_TLS=true`.

## 1. Take an inventory

Run the inventory action. It lists channels and scope decisions and writes them
as an immutable object. It also checks that the bot token belongs to the
profile's Discord application and fails if it does not.

```bash
cd packages/temporal
TEMPORAL_ADDRESS=<private-temporal-host>:443 TEMPORAL_TLS=true TEMPORAL_NAMESPACE=prod \
  bun run discord-archive:operate inventory --guild=glitter-boys
```

Read it. This is the moment to decide what is in and out of the archive — after
backfill it is captured.

## 2. Approve it by key and checksum

Approve the inventory by its key **and** checksum. The checksum is the point: it
guarantees you approved the scope you actually read, not whatever the inventory
says now.

Only after approval may the full backfill run.

To prove one channel first, use the canary action with the approved channel
identifier:

```bash
cd packages/temporal
TEMPORAL_ADDRESS=<private-temporal-host>:443 TEMPORAL_TLS=true TEMPORAL_NAMESPACE=prod \
  bun run discord-archive:operate canary \
  --guild=glitter-boys \
  --channel-id=<channel-id>
```

## 3. Backfill

Run the backfill action. Each channel is traversed backward and forward
independently, and the two traversals are checked against each other for
completeness.

Use the exact key and SHA-256 printed by the inventory action:

```bash
cd packages/temporal
TEMPORAL_ADDRESS=<private-temporal-host>:443 TEMPORAL_TLS=true TEMPORAL_NAMESPACE=prod \
  bun run discord-archive:operate backfill \
  --guild=glitter-boys \
  --inventory-key=<inventory-key> \
  --inventory-sha=<inventory-sha256> \
  --wait=true
```

Everything is written content-addressed under its sha256, once. Retries re-read
rather than corrupt, and nothing is ever overwritten.

Discord access is serialized to one request per second per Discord application
by a compare-and-swap lease object in the shared `discord-archive` bucket, so a
backfill will not starve other workflows and guilds served by different
applications do not queue behind each other.

## 4. Let the daily capture take over

Each profile has its own daily schedule, `discord-archive-daily-<key>`. A profile
with `firstSnapshotApproved: false` registers its schedule **paused** until you
approve the first complete snapshot. After you verify it, unpause the schedule
and set `firstSnapshotApproved: true` in the profile so a later schedule
recreation never pauses an approved capture.

Daily capture re-fetches only the last 7 days and merges onto the prior
snapshot. That is cheap and tolerant of edits and late-arriving messages.

After 6 consecutive overlap runs a channel is due for a full re-backfill, which
bounds how far accumulated drift can go. A re-backfill is spawned as a child of
the daily capture; you do not trigger it. The profile's
`fullRefreshBudgetPerRun` caps how many channels re-backfill in one run: a
channel with no baseline always backfills and uses budget first, then due
channels follow deepest lineage first. Due channels over budget keep running
overlap and move up the queue the next day.

### Deleted messages

The archive keeps a message after it is deleted in Discord and marks it with a
`deletion` tombstone (`detectedAt` and the snapshot that detected it) instead of
removing it. A daily overlap marks a stored message deleted when Discord no
longer returns it and its ID is newer than the oldest message the overlap
walked past (an overlap that reaches an empty page covers the whole channel). A
full re-backfill marks every stored message the complete traversal did not
return, so deletions older than 7 days surface within one re-backfill cycle.
Tombstones are permanent: later captures never clear them, and a run fails
loudly if Discord returns a tombstoned message again. Tombstoned rows still count
toward a snapshot's `uniqueMessageCount`, but the Glitter context refresh and
audit skip them. The `discord_archive_deleted_messages_detected_total{guild}`
counter records new detections.

## Structure snapshots

A profile with `captureStructure: true` also records the guild's structure in
every snapshot, before any channel is read: the guild (with member counts),
roles, channels, emojis, stickers and the full member list. The capture lives
under `guilds/<guild-id>/structure/<snapshot-id>/` as `guild.json`,
`roles.json`, `channels.json`, `emojis.json`, `stickers.json` and
`members.ndjson` (verbatim Discord payloads, one member per line), plus a
`manifest.json` holding the counts and SHA-256 of each object. The snapshot
points at the manifest and finalization verifies it, so a snapshot never
references a partial capture.

Reading the member list needs the bot application's **Server Members**
privileged intent, in addition to Message Content. A missing intent or a 401/403
from Discord fails the run loudly instead of producing a partial snapshot; the
inventory action reports the missing intent first. The per-guild gauges
`discord_archive_structure_members`, `_roles` and `_channels` and the
`discord_archive_structure_captures_total` counter track each capture.

## Publish stats to Analytics

A profile with `publishAnalytics: true` (`tsmc`) posts statistics to Analytics
as the last step of each daily run, after the snapshot is finalized.
`publishDiscordArchiveStats` recomputes the whole history from the verified
snapshot (channel projections and structure), so any run repairs earlier ones.
It sends daily guild, channel and author rows in consecutive chunks of at most
31 days (fewer if a chunk would pass the row limits), then the member list in
chunks of 1,000, with `final: true` only on the last. Every request is
idempotent. Deleted messages are left out of every count and show up as
`deletedMessages` on the UTC day their deletion was detected. A channel that is
in no inventory (a deleted channel) is named by its channel ID.

Discord only shows who is in the guild now, so joins, leaves and the member
count come from a **member ledger** at
`guilds/<guild-id>/derived/analytics/member-ledger.json`. It keeps each
member's join and leave intervals plus the member count by UTC day, and is
updated from the snapshot's `members.ndjson` with a compare-and-swap write. It
never moves backward: publishing an older snapshot than the ledger's fails
loudly. Members who left before the first ledger snapshot are invisible, so
early history shows only the joins of members still present, and member counts
are `null` on days with no snapshot.

A publish failure fails that day's run after the snapshot is already
finalized and valid. After a guild's first backfill, or to repair a failed run,
republish the snapshot (the snapshot ID is in the backfill result):

```bash
TEMPORAL_NAMESPACE=prod bun run discord-archive:operate publish-stats --guild=tsmc --snapshot-id=<id> --wait=true
```

The worker needs `ANALYTICS_URL` and `ANALYTICS_INTERNAL_TOKEN`; the schedule
lists them as required environment for profiles that publish.

## Add The Storm (`tsmc`)

The `tsmc` profile reads The Storm's guild with its existing Server Bridge bot
(token `STORM_DISCORD_BOT_TOKEN`, mounted on the archive worker from the
`storm-discord-bot` secret). Its schedule `discord-archive-daily-tsmc` runs at
05:15 Pacific and registers paused. To bring it live:

1. Take an inventory (`inventory --guild=tsmc`). Confirm the Discord channel
   types are all known: the inventory fails on a channel type the archive does
   not model, and a new type must be added explicitly after review.
2. Read the included and excluded channels. Add any channel you do not want
   archived to `denylistChannelIds` in the profile and re-run the inventory.
3. Back up with the exact inventory key and checksum
   (`backfill --guild=tsmc ...`). The backfill captures structure too.
4. Run `discord-archive:verify --guild=tsmc`, then unpause the schedule and set
   `firstSnapshotApproved: true`. Size `fullRefreshBudgetPerRun` from the
   inventory if eight channels a night is too few or too many.
5. Publish the first snapshot's stats with `publish-stats` (see above) so
   Analytics has the full history before the first daily run.

## 5. Verify the latest snapshot

```bash
cd packages/temporal
bun run discord-archive:verify --guild=glitter-boys
```

This reads S3 directly, so it needs the `DISCORD_ARCHIVE_S3_*` credentials and
the profile's bucket variable (`GLITTER_CORPUS_S3_BUCKET` for Glitter). When the
snapshot has a structure capture, it also re-checks every structure object's
checksum and count and prints the counts.

## Note on the context refresh

`glitter-context-refresh` is a separate Glitter-only scheduled workflow rather than
one of the archive actions above. Its operator commands (`context-refresh`,
`context-audit`) stay on `glitter:operate`. It reads the current friend-group
context from private SeaweedFS S3 (`s3://glitter-discord-corpus/context/current/`),
distills the verified Discord archive into updated style cards and relationship
events, validates the full bundle against `@shepherdjerred/glitter-context`, and
publishes the refreshed JSON plus an immutable snapshot (`context/snapshots/<runId>/`)
and SHA-256 `manifest.json` back to private S3 without committing private dossiers
to the public repository.

One person's evidence failing no longer fails the run. A card the model cannot
produce is listed as skipped in the result, and the other people are still
refreshed; only a run where nobody was refreshed fails.

To reproduce a refresh locally — against the real corpus and the real generation
cache, without a Temporal server or a worker deploy — run the diagnostic harness.
It stops before writing to private S3 unless you pass `--dry-run=false`:

```bash
cd packages/temporal
bun run glitter:refresh-local \
  --dry-run=true \
  --max-cost-usd=50 \
  --snapshot-id=<snapshot-id> \
  --snapshot-sha256=<snapshot-sha256>
```

It needs the shared Discord Archive storage credentials, the Glitter bucket
variable from the Glitter profile's `bucketEnv`, and `LLM_GATEWAY_URL` with
`LLM_GATEWAY_API_KEY` (it ignores direct provider keys). Cached generation
artifacts are keyed by request digest rather than by run, so a local run reuses
everything a production run already paid for. Pin `--snapshot-id`/`--snapshot-sha256`
to reuse the most cache; omit both to read the latest verified snapshot.

The weekly schedule passes a $10 uncached-cost kill switch. Extraction and
synthesis use Luna so bounded generation reservations can fit under that
cap while retaining the existing semantic retries and completion-token
headroom. Budget exhaustion is expected bounded progress: exact current v3
request artifacts remain available to later weekly runs, and nothing is
published to `context/current/` until a run completes. Older or legacy-key
artifacts are not reused unless their current request hash is an exact match.

Each synthesis request is also capped at 600,000 serialized UTF-8 bytes, whose
full three-attempt Luna reservation remains below $1. If all monthly summaries
do not fit, generation deterministically omits the oldest summaries until the
request fits, then omits the oldest direct messages while retaining at least the
newest 30 required by the response contract. An oversized invalid repair output
may be omitted while its validation error remains. Cards record the bounded
strategy, actual evidence date range, and omitted chunk/message counts. If the
reviewed card plus that minimum evidence still cannot fit, that person is
reported as a non-retryable evidence failure instead of retrying the activity.

Operator invocations that omit `maxEstimatedCostUsd` still default to $10. A
preflight estimate, per-call authorization, and post-call ceiling enforce
the cap. A completion that returns without usage data fails non-retryably
rather than risk re-charging.

### Audit the generation cache without inference

Run the audit against a pinned snapshot before deciding whether to start a
manual refresh. It computes the same request hashes as production, validates
every current v3 hit, and reports misses plus synthesis stages blocked by
missing upstream outputs. It does not call a model provider and does not write
generation artifacts or spend receipts.

```bash
cd packages/temporal
TEMPORAL_ADDRESS=<private-temporal-host>:443 TEMPORAL_TLS=true \
  bun run glitter:operate context-audit \
  --snapshot-id=<snapshot-id> \
  --snapshot-sha256=<snapshot-sha256> \
  --wait=true
```

Confirm the result names the intended snapshot, eligible people, exact hit and
miss counts, blocked stages, artifact keys, and worst-case uncached cost.

### Accept the corpus memory change after deployment

Trigger one daily archive run (`discord-archive:operate daily --guild=glitter-boys`) and inspect the fresh discord-archive worker container.
Acceptance requires completion on attempt 1, no pod restart or probe failure,
zero integrity failures, and `memory.peak` at or below 3 GiB. If peak memory is
higher, split graph verification into per-channel activities; do not raise the
4 GiB limit again.

Then run the pinned cache audit and confirm there are no new `gen_ai.*` spans or
cost metrics and no artifact or spend-receipt writes. On the next weekly
refresh, confirm actual uncached spend is at most $10. Budget exhaustion is an
acceptable bounded-progress result; a completed run must publish a valid
`context/current/manifest.json` and snapshot prefix in private S3 with a valid
generation summary.

## Related

- [Temporal workflow inventory](/reference/temporal-workflows/) — the Discord archive and Glitter workflows
