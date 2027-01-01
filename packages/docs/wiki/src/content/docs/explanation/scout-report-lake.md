---
title: Scout's report lake
description: Why Scout keeps raw match JSON in S3 as the record, treats its DuckDB Parquet lake as disposable, and runs bounded Dare SQL over normalized relations.
sidebar:
  order: 5
---

Scout has two stores with opposite guarantees: S3 holds the canonical raw
match JSON and must never lose a write, while the report lake is a local
Parquet directory that can be deleted and rebuilt from S3 at any time.

The lake is what the fact-style analytics surfaces query — ScoutQL's match,
prematch, and player-group sources, the Explore chat, the web data explorer —
through an embedded in-process DuckDB. Nothing on those paths reads S3, and
nothing treats the lake as durable.

Competition analysis is the exception. Match-counting competition standings now
query the lake through DuckDB
([`leaderboard-match.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/league/competition/leaderboard-match.ts)),
while competition analysis still loads published official leaderboard snapshots
from S3
([`s3-leaderboard.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/storage/s3-leaderboard.ts))
and merges them over the lake's rank history. A published standing is a record,
not something to re-derive. Because snapshot reads bypass the lake and inherit
S3's latency and availability, check S3 first when competition analysis is slow
or failing.

```mermaid
flowchart LR
  accTitle: Scout report lake read and write flow
  accDescr: Live ingest crons write raw JSON to S3 and stage match and supported timeline rows as best effort. A quiet first-run import snapshots twenty Match-V5 IDs and requires both match writes before checkpointing. A fold compaction every fifteen minutes and a nightly rebuild from already-retained S3 objects both publish immutable Parquet builds behind a CURRENT pointer. Readers union the published Parquet with the staging files, so DuckDB queries see evidence seconds after ingest. Competition analysis bypasses the lake to load published leaderboard snapshots from S3 directly.

  I[Ingest crons] -->|must succeed| S3[(S3 durable objects)]
  I -->|best effort| ST[NDJSON staging]
  H[Quiet first-run import] -->|must succeed| S3
  H -->|must succeed before checkpoint| ST
  O[Explore on-demand ranked history] -->|must succeed| S3
  O -->|must succeed before fold| ST
  ST --> F[Fold, every 15 min]
  S3 --> R[Rebuild, nightly]
  F --> B[Immutable Parquet build]
  R --> B
  B --> C[CURRENT pointer]
  C --> D[DuckDB query]
  ST --> D
  S3 -.->|leaderboard snapshots| CS[Competition analysis]
```

## The record and the cache

Raw match, timeline, prematch, and leaderboard JSON lands in S3
(in-cluster SeaweedFS) under date-partitioned keys, defined in
[s3-raw-source.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-store/s3-raw-source.ts).
That store is append-only and authoritative.

The lake is a directory on the pod's own volume: Hive-partitioned Parquet
(`month=YYYY-MM/`) for match participants, match teams, team bans, prematch,
accounts, competition rank history, timeline events, timeline event
participants, timeline participant frames, and timeline coverage — laid out per
[paths.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/paths.ts).
It is derived data, so losing the volume loses no history. The normal way back
is to restore the volume's backup. An empty volume also works: Scout starts
without a lake and rebuilds it from object storage. The first build can take an
hour or more, and older crawl days arrive later. Until the first build is
published, match processing is down, and in production the Discord bot too.
Reports and champion statistics say their data is being rebuilt. An alert fires,
because an empty volume can also mean a wrong mount. Finished matches are mostly
fetched afterwards, the older ones without a Discord post, but live-game
notifications and snapshots from the outage are lost. A release started
meanwhile will probably time out waiting for the pods that read the lake.

A finished build without a `CURRENT` pointer is not an empty lake: Scout refuses
to start until an operator restores the pointer or removes the builds. The
[backend README](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/README.md)
has the steps.

This split makes schema changes reconstructible rather than permanent database
migrations. Rebuilds derive columns from the retained JSON into an unpublished
immutable build. A schema change still needs compatible readers and writers:
publication switches the `CURRENT` pointer only after the candidate is ready,
while readers continue to union the published build with committed staging.

### Client evidence and published results

Riot and the desktop client contribute independent evidence. Riot owns
overlapping facts; the client can supply unavailable games and enrich missing
artifacts. A Riot result does not require a Riot timeline. Timeline selection
checks participant identity before combining sources
([canonical-match.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/scout-client/canonical-match.ts)).

Local evidence often contains a useful scoreboard without every field required
by Match-V5. Scout retains that result with explicit unknown statistics and
identity namespaces. It does not invent raw Riot fields to satisfy an existing
consumer. Full Match-V5 processing and normalized scoreboards therefore have
separate completeness requirements
([backend README](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/README.md)).

Published processing inputs stay stable across retries. Raw archive receipts
pin the result and timeline bytes used by effects. Late client evidence can
enrich retained history without changing a completed settlement
([receipted-archive.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/receipted-archive.ts)).

Clash entities remain separate from Riot's periodically replaced registration
tables. Platform, tournament and bracket identity determine joins, while
entity projections preserve each cup and point to retained observations
([client-clash.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/league/clash/client-clash.ts)).

### Why the record was rewritten rather than translated

Riot encrypts PUUIDs per API-key holder, so the same player has a different
PUUID under each key. Moving Scout to the production key left every identifier
already written into S3 in the old domain.

A read-time map only covers identities resolved before a query. An untracked
player's older appearances can therefore remain invisible after they subscribe.
Rewriting the canonical corpus and database together gives historical and new
facts the same identity domain without carrying translation into every reader.
Riot IDs are useful cross-checks, not durable identity authorities: a name can
change owners after a game was captured.

### Canonical identity is a storage contract

Canonical S3 payloads and database player references use the current PUUID
domain. Rebuilds, competition standings, and pairing stats read those identities directly. Raw-document analysis preserves the
canonical JSON rather than applying a second map. Its contract contains source
key, digest, and capture time, but no identity-map metadata.

The archived [database migration](https://github.com/shepherdjerred/monorepo/pull/2860)
and [S3 corpus rewrite](https://github.com/shepherdjerred/monorepo/pull/2868)
record the identity-domain cutover. Current direct-read paths include
[`rebuild-sources.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/rebuild-sources.ts),
[`leaderboard.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/league/competition/leaderboard.ts).

The completed cutover's mapping tables, receipts, and approved unresolved
exceptions are archival evidence, not runtime dependencies. Removing translation
does not invent identities for unresolved records. A backup from before the
cutover is not automatically safe to restore into this runtime: it must first
be reconciled to the canonical storage contract.

Physical schema fingerprints bind readers and replay datasets to their lake
layout. No migration is in flight: folds and rebuilds accept only the current
fingerprint and throw on any other. A schema change is migrated by naming
exactly one predecessor fingerprint. A fold that finds the predecessor
published runs a full rebuild, because folding would mix two physical layouts.
Reads of the new table or columns stay gated until Beta and Prod have both
published a rebuild. Readers therefore keep using the predecessor build and
staging while the rebuild runs, and no deployment has to cold-rebuild the lake.
Writes arriving during the rebuild stay queryable in staging and are consumed
by a later fold; cleanup only removes captured generations covered by the exact
rebuilt source. A follow-up then deletes the predecessor and the gate together,
so the allowance never becomes a bridge
([schema.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/schema.ts)).

## Writes: live ingest can recover staging; initial import cannot

Ingest makes two writes with deliberately different contracts, spelled out in
[store.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-store/store.ts).
The S3 put throws on failure, because raw data is unrecoverable. Match and
timeline lake staging writes never throw at the ingest caller, because a lost
staging row is re-derived from S3 that night anyway. Both steps run through the
receipted doors described below, and `store.ts` is where the receipted contract
is translated back into the boolean one ingest has always had.

The quiet first-run import tightens that contract. It snapshots exactly 20
Match-V5 IDs once, imports newest first, and checkpoints a match only when the
S3 put and immediate staging write both succeed. A failed staging write retries
the same idempotent S3 key. This lets Explore and global ScoutQL read partial
history immediately without making guild reports claim readiness too early.
After match and current-rank enrichment, one coalesced fold refreshes
`accounts.parquet` and publishes all staged matches before the first-run import
completes. Guild-scoped lookbacks therefore see the account identities and
facts together.

The import never enters the normal post-match processor. Historical matches do
not send Discord messages, generate reports or AI recaps, settle Dares or fabricate per-match rank deltas.
The live poller resumes only after the fixed snapshot is stored and its newest
ID becomes the cursor, so a game completed during import is notified once.

Explore also has user-requested acquisition paths. Ranked-history acquisition
checks the lake first, then fetches only the missing games among the newest 100
matches Riot classifies as ranked for a resolved account. Each new match uses
the same permanent S3 and staging path, then one durable Workflow folds the
batch before the tool returns. A separate Workflow can acquire complete
timelines for at most ten match IDs selected from the latest ScoutQL result,
with no more than three Riot reads in parallel.
Unlike initial history, this path does not update a tracked account's polling
cursor or readiness. The acquired public match evidence becomes globally
queryable through ScoutQL.

### Every archived capture is content-addressed

Each raw match, timeline, and prematch payload is hashed with SHA-256 before it
is uploaded, in
[object-integrity.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/storage/object-integrity.ts). The digest is stored on the object as user metadata and returned to
the caller as an artifact descriptor: the key that was written, the digest, the
byte count, the content type, and the capture instant. Because a descriptor
carries the key the put actually used rather than one recomputed afterwards, it
cannot describe an object that is not there.

The write path verifies less than it may appear to. The AWS SDK sends a request
checksum the server recomputes and rejects on mismatch, so transit corruption
fails the put itself; Scout additionally compares the returned ETag against its
own MD5 of the body, which independently confirms that the bytes the server
acknowledged are the bytes it sent (`assertPutIntegrity`, same module). Nothing re-reads the object. Durable
replication, later overwrites, and read-time integrity are all outside what a
write can establish — the recorded digest is what makes them checkable later,
which is the reason for recording it.

### The timeline partition cutover

Every asset for a game belongs under one `games/yyyy/MM/dd/{matchId}/` prefix,
and since 2026-09-12 timelines are keyed by the match's `gameCreation` so they
land beside the match payload, per
[archiveTimelineToS3](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/storage/s3.ts). Before that they were keyed by the moment they
were uploaded, which was usually — but not reliably — the day the game was
played, so a game's own assets could end up split across two prefixes.

Nothing rewrites the objects already filed under the old layout, and nothing
needs to. Both the fold and the rebuild enumerate the whole `games/` prefix and
take a match's identity from the parsed payload, never from its key, so a reader
cannot tell which layout it is looking at. What it does need is deduplication —
a match retried across the cutover has a surviving object in each layout, and
[rebuild-sources.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/rebuild-sources.ts) keeps the newest so the
rebuild is reproducible.

### Receipted ingest is a second door, not a replacement

The durable architecture adds a receipted entry point over the same staging and
archival primitives, with the opposite failure contract on top. A caller that
asks for a receipted write is asking for a
durable claim that the projection happened, so a staging failure throws and
records nothing rather than returning `false`
([receipted-staging.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/receipted-staging.ts),
[receipted-archive.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/receipted-archive.ts)). A receipt that might not
correspond to a real staging file would be worse than no receipt, because the
value of the table is that a row in it can be trusted without re-deriving the
fact it attests to.

Live ingest goes through this door, which is how a raw archive and a lake
projection become facts anyone can check rather than events only the logs
remember.

On the archival side there is no longer a second door at all. Two status-only
wrappers used to sit over the archive functions and returned `"saved"` instead
of the descriptor; every caller that went through them threw the artifact's
identity away, which is precisely why the observation's artifact columns were
NULL for every live match. They are gone, and a caller that wants only the
status reads it off the result.

The boolean STAGING door does remain, with two callers: competition rank-history
staging, which has no receipted counterpart, and the dev/test path where no
bucket is configured — there nothing was archived, so there is no source object
a staging receipt could name and no archive to attest to.

The translation between the two contracts lives in one place, `store.ts`, and
only one failure crosses it: a staging failure becomes the `false` that has
always blocked cursor advancement. A source descriptor that does not describe
what was staged is a broken internal contract rather than a failed projection,
and stays fatal.

The receipt write itself is the one fail-open step. Refusing an archive because
its bookkeeping row could not be inserted would trade a bookkeeping problem for a
data-loss one, so a broken receipt write is logged and metered while the archive
write stands.

Two counters record that, and keeping them apart is what makes either usable
(defined in [metrics/durable.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/metrics/durable.ts), applied in
[durable-receipts.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/durable-receipts.ts)).
`scout_durable_dualwrite_failures_total` counts only writes that THREW: the
recorder is broken and the stored state is unknown, which is worth paging on.
`scout_durable_dualwrite_records_total` counts every write that completed,
labelled by the repository's answer, so a conflict — a definite result where the
row exists, the first writer's evidence was kept, and two producers disagree — is
visible as drift without contaminating the alert. Collapsing a conflict into the
failures counter would make it fire on benign retries and stop meaning "the
recorder is broken". Both are recorded inline by whichever role performed the
write, so they arrive from the ingest worker roles rather than from
`application`; neither is one of the database-sweeping collectors only
`application` serves ([sweep-policy.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/metrics/sweep-policy.ts)), so a
dashboard over the pair joins across roles.

Both producers count through the same place, and that is what keeps the pair
readable. The `write_kind` label comes from one closed set shared with the
per-match durable services
([durable-facts.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/durable/match/durable-facts.ts)),
so neither producer can grow the label on its own, and the repository's answer is
parsed before it becomes an `outcome`, so a repository that learns a new answer
surfaces as a loud failure rather than a quietly widened axis. The two fail-open
wrappers also refuse to nest: both count a completed write, so recording a
receipt from inside a durable write would report one fact as two.

### A receipt identifies content, never a location

Receipt evidence names artifacts by content digest and by the S3 object they
derive from, shaped by
[durable-receipts.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/durable-receipts.ts). It never names a local path or a build id, and that rule is what
lets any role read a receipt another role wrote.

The reason is the split topology. Staging files live on one role's
read-write-once volume, so a receipt naming `matches-recent/NA1_1.jsonl` would be
a claim no other role could evaluate, and it would quietly become false the day
the lake moved to a shared store. A lake-staging receipt therefore records the
source object key, the digest of the bytes the rows were derived from, and how
many staging relations the capture writes. All three are true from anywhere, and
together they let a reader re-derive the projection and check it rather than take
the receipt's word for it. A staging run cannot be receipted at all without
knowing the object it projected, which is why the source descriptor is a required
argument rather than an optional one. Each artifact kind also gets its own
receipt kind, because all three share one match id and a receipt's identity is
`(kind, version, scope)` within a match — one kind per family would make a
game's match and timeline the same receipt.

```mermaid
sequenceDiagram
  accTitle: Ingest write contract
  accDescr: The post-match cron writes raw JSON to S3 first, and that write throws on failure because raw data is unrecoverable. It then writes every match relation into a new staging directory and commits the directory with one rename. A failed staging write is reported to the ingest caller, while the nightly rebuild can re-derive the rows from S3.

  participant C as Post-match cron
  participant S as S3 raw store
  participant L as Lake staging

  C->>S: put games/.../match.json
  Note over C,S: must succeed — throws on failure
  C->>L: commit one match generation with every relation
  Note over C,L: best effort — never throws
```

Staging commits an immutable generation for each match, timeline, prematch, or
daily rank projection. The writer fills a private directory, then makes every
relation visible with one rename
([staging.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/staging.ts)).
Concurrent retries keep separate generations. Readers select one complete
generation per natural key, so they cannot combine rows from different captures.
The manifest records the exact source object and digest when S3 supplied the
projection. Older flat staging files remain readable while their writers drain.

Supported timelines are normalized into four relations. `timeline_events` gives
each event a stable ID; `timeline_event_participants` records semantic roles;
`timeline_participant_frames` records participant snapshots; and
`timeline_coverage` marks a retained, supported timeline as completely
normalized. Absence of that marker is missing evidence, while unsupported queue
choices are rejected before a timeline contract can be funded. That last
relation is essential for contracts: no event in a complete timeline is false
evidence, while a timeline Scout never retained must remain unknown.

Live ingest stages all four relations next to the match. Rebuild enumerates only
timeline objects already retained in S3; it does not call Riot or expand the raw
history solely to backfill a dare. Event and frame IDs are derived from match,
frame, event, participant, and role coordinates so replaying the same raw object
is idempotent.

All row shapes come from one place:
[flatten.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/flatten.ts)
produces every lake row, and the Zod schemas plus DuckDB column types in
[schema.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/schema.ts)
are imported by both the writer and the reader. The two sides cannot drift,
and DuckDB never infers types from a sparse first line.

## Match relations and the Dare boundary

The match payload becomes several relations rather than one target-player row.
`match_participants` contains all ten participants. `matches` projects the
match-level columns once per match. `match_teams` contains one row for each team,
including its win state, objective counts, and first-objective flags, while
`match_team_bans` contains one row per normalized ban. That shape makes a
team-relative statistic ordinary SQL: a target row joins its team row on
`match_id` and `team_id`, and an opponent comparison joins the other team.

A participant row also carries its loadout: the final inventory as seven
slot columns (`item0` through `item6`), both summoner spells, and the rune
page. A match read selects those columns only when a query names one, and the
Dare catalog leaves them out
([dare-sql-catalog.ts](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol/packages/backend/src)).
That is deliberate. Reads name their columns, so
a build published before a column existed fails any read that names it until
the schema fingerprint's rebuild publishes. Leaving the loadout out of ordinary
reads keeps reports working through that window
([reports/duckdb/lake](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol/packages/backend/src/reports/duckdb/lake)).

### Bots and unidentified players

Every game mode is data, including bot games and client-captured games with
players Scout has not identified yet. Every participant therefore gets a row,
and `participant_kind` says who it is: `player`, `bot`, or `unresolved`.
Only a player has a `puuid`. The others keep their statistics with a `NULL`
`puuid`, and a League-client UUID is never written, so a later alias can
resolve the player on rebuild without the lake ever holding a non-Riot
identity. A hidden player in pre-match data still has no row at all.

A `NULL` `puuid` is what keeps these rows out of player-centred answers by
default. Tracked scopes join the server's accounts on `puuid` and never see
them. Global aggregates describe players, so they leave bots out unless the
query names the column that tells them apart; an unidentified player still
counts. The rows stay in the match
for anything about the game itself: a bot's gold counts toward its team, and
row identity uses the participant's slot, team and champion when there is no
`puuid` to key on.

`coverage` records how complete the record is: `complete` for a Match-V5
document, or `end_of_game` for a game known only from the League client's
end-of-game screen. That record states no timeline, bans or slots, and those
values are `NULL`, never zero.

Dares expose those relations, the four timeline
relations, and `T1` through `T5`. Each target relation is an ordinary filtered
view of `match_participants`, bound to the contract's frozen Riot accounts and
tracking dates. The canonical SQL is the contract; generated prose only explains
it. Both historical preview and live settlement deserialize the same immutable
AST, verify its hash, and execute it over the same bounded catalog. The profile
permits one deterministic read-only `SELECT` with standard joins, CTEs,
aggregates, arithmetic, `CASE`, and Boolean expressions. It rejects mutation,
external table functions, wall-clock values, recursion, unbound targets,
nondeterministic limits, and timeline reads without a coverage relation.

Timeline absence and a complete timeline with no matching events are distinct.
Likewise, a zero denominator stays `NULL` through `NULLIF`; it is never silently
turned into zero or false. Evidence retains game-set results and numeric
projections, target dependencies, coverage, ordered source match IDs, and the
contract hash. Only a structurally proven monotone count can settle before the
deadline or game cap. Dares have one contract dialect: the earlier
typed-plan contracts were retired with full refunds rather than reinterpreted
under SQL meaning, and `compilerVersion` on a revision is stored metadata.

### Why rank and improvement Dares activate in two phases

Rank and personal-improvement conditions need a fact that ordinary match
conditions do not: an immutable starting point. Final acceptance therefore
moves these contracts into `activating`, not directly into `active`. A durable
activation row retries Riot rank reads or report-lake baseline reads, freezes
the selected account, queue, value, sample count, date span, and source match
IDs, then binds the contract's eligibility start and deadline to that instant.
Pre-activation matches cannot leak into the result. An unranked target or an
insufficient complete baseline voids the whole contract; transient source
coverage remains visible and retries, with a full-refund timeout after 24 hours.

For ranked matches, post-match rank capture runs after the authoritative raw
match write but before Dare evidence and the match cursor. A rank lookup needed
by an active contract must succeed before either can advance. The same captured
player and before/after rank values are then reused by the ordinary report
renderer, keeping the report and settlement on one observation rather than two
Riot reads that could disagree.

## Two compaction tiers, one publish protocol

```mermaid
flowchart TB
  accTitle: Two compaction tiers, one publish protocol
  accDescr: The fold tier hardlinks the previous build's files and converts staged match and timeline NDJSON into small per-month Parquet files. The nightly rebuild flattens every retained raw match and timeline object in S3 into a fresh build. Both tiers produce an immutable build directory, atomically swap the CURRENT pointer to it, and then garbage collection keeps only the two newest builds.

  subgraph fold ["Fold — every 15 minutes"]
    PB[Previous build] -->|hardlink files| NB[New build]
    ST[Staging NDJSON] -->|small per-month Parquet| NB
  end
  subgraph rebuild ["Rebuild — nightly"]
    S3[(S3 raw JSON)] -->|flatten every object| NB2[New build]
  end
  NB --> SW["Atomic CURRENT swap"]
  NB2 --> SW
  SW --> GC[GC keeps 2 newest builds]
```

A fold runs every fifteen minutes
([compactor.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/compactor.ts)).
It hardlinks the previous build's files into a new build directory, converts
the staged NDJSON into small per-month Parquet files, and deletes only the
generations captured before the fold. A generation committed during the fold
survives for the next build. Hardlinking makes fold cost proportional to the
backlog, not to the size of the lake.

A rebuild runs nightly. It enumerates the supported raw prefixes in S3, streams
every retained match and timeline through the same flatteners, and writes each
table fresh. The rebuild is
simultaneously the defragmenter (folds leave one small file per touched
month), the backfill mechanism, and the recovery path.
After publication, it retires a captured generation only when it read the
same S3 object key and byte digest. This keeps a newer or locally sourced
projection visible if it was absent from the rebuild.

Rescanning everything nightly sounds expensive, but the Parquet side is not
the cost: DuckDB converts 100k flattened rows into partitioned Parquet in
well under a second, even capped at two threads and 512 MB. Rebuild time is
dominated by fetching each raw JSON object from S3 (16 concurrent GETs —
minutes at current scale), and a slow rebuild is invisible to readers because
queries keep serving the previous build until the pointer swap below.

### Why a full rebuild publishes before it is complete

A nightly rebuild carries the participant crawl's days over from the previous
build. A rebuild of an empty lake, or one after a crawl schema change, has to
read up to 42 days of crawl segments again, which takes longer than everything
else together. If one deadline covered all of it, a slow or interrupted run
would lose every finished day and start over.

So a rebuild spends a short budget on missing crawl days, newest first, and
publishes what it has. The same job then adds the remaining days in passes and
publishes after each one
([report-lake/crawl](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol/packages/backend/src/report-lake/crawl)).
Each build already records which segments it holds, so publishing is also how
progress is saved: an interrupted job, or one that runs out of time, continues
from the last published build at the next rebuild. Champion pages keep the
previous build's figures until every day is back, because figures over fewer
days would look like a real change.

The price is that no fold runs until the job ends, because the lake has one
writer. New matches wait in object storage and are folded afterwards.

A committed generation with an invalid relation is skipped as a whole and left
for rebuild. Legacy flat files are still validated individually. Skips count in
`report_lake_compaction_skipped_total`
([report-lake.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/metrics/reports/report-lake.ts)).
Growth in that counter is the early warning that Riot's payloads drifted from
the Zod schemas.

### Derived tables: lane results

Most lake tables flatten one raw document. `lane_results` is derived instead:
one row per laner per tracked match, pairing each laner with the same-role
opponent and stating the gold, creep score and experience difference at 15:00
([report-lake](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol/packages/backend/src/report-lake)).
A lane rate across a friend group would otherwise read every frame of every
game on each request, and consumer reads share two DuckDB slots per process.

The table reuses the match page's own pairing, `buildRoleMatchups`, over the
same checkpoint: the first frame stamped at or after 15:00 and before 16:00.
Riot stamps each minute's frame just past the minute (about 900303 ms for
15:00), so "the last frame at or before 15:00" would read the 14:00 frame. A
game shorter than fifteen minutes, or one missing that frame, has no
checkpoint, and its rows carry `NULL` differences rather than a nearby frame.
A match with no timeline keeps its rows too, with `has_timeline` false, so a
lane figure can state how many of its games could be measured.

A checkpoint frame can also omit a participant: Riot's timeline states frames
as an open record, and nothing between Riot and the lake guarantees ten
entries. That is boundary data, not a broken internal contract, so it is a
stated state rather than an error. The match's rows carry
`checkpoint_complete` false with `NULL` differences, the match page shows no
lane result for it, and a metric counts such matches. Failing instead would
let one Riot timeline stop every fold and rebuild in a stage.

Nothing is staged for the table. A fold re-derives every match that its staged
match or timeline rows name, and a rebuild derives every match. Timelines
arrive separately from matches, so a match is often derived first without its
timeline and again once it lands. Readers keep the newest derivation per laner
(`derived_at`), which makes a lake built by many folds read the same rows as
one rebuild
([compactor.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/compactor.ts)).

Adding the table changed the schema fingerprint, and Beta and Prod have both
published the rebuild that derived it, so readers query `lane_results`
directly. A published lake with no lane result files (no build yet, or no
tracked lane games) reads as "lane data not available yet" on a page, never as
no lane games
([reports/duckdb/lake](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol/packages/backend/src/reports/duckdb/lake)).

### Not in the lake: LP changes

How much LP each ranked game gained or lost an account is derived when it is
asked for, from the rank Scout records after each game in PostgreSQL
([lp-changes.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/league/model/lp-changes.ts)).
The lake once held a copy. It was a fold behind the games beside it and nothing
read it, so it was removed.

A change runs from the account's last known rank in game order. The record also
stores a rank before the game, but that is fixed when the record is inserted. If
games are recorded out of order, those stored pairs overlap, and adding them up
counts the same LP twice. Taking the last known rank instead means the changes
over a period within a season add up to the rank at its end minus the rank at its
start.
It also means a change can include games Scout never saw, and rank decay.

A record can also be captured too late: after a crash or a retry, Scout may ask
Riot for the rank once a later game has ended. That rank belongs to the later
game, so the record is passed over, like one with no rank at all, and its LP
lands on the next game. If the later game has no known rank, the late record is
kept and its change covers both games.

LP is measured on one continuous ladder. Master, Grandmaster and Challenger
share a single LP scale, so moving between them is only the LP difference. The
first game after Riot resets ranks has no change. Riot resets everyone once a
year, and
[seasons.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/data/src/seasons.ts)
marks which season starts do, with Riot's announcement for each. Servers change
over at their own local time, so a reset is a window from the first server to
the last, and a change whose two ranks were captured on either side of it, or
inside it, is left out. That loses a few real changes on a reset day but never
invents a loss. The account's season game total going down backs the window up. It cannot replace it: someone
who played six games last year and six this year shows no drop. A game with no
known change has none, so "unknown" is never read as zero.

### Publishing

A query reads the changes as the `lp_change` column. Rank records have no
staging copy, so the table can be one fold behind the games beside it. A report
scoped to a server, or to one person's own accounts, therefore derives the
changes from PostgreSQL when it runs, with the same function the fold uses, and
counts a game that ended a minute ago. It reads only the accounts in its scope.
A global query is refused, because it covers players that only other servers
follow. Too many rank records is an error too, since an empty column would read
as nobody gaining LP. No query reads the table itself
(`lookups/` in
[reports/duckdb](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol/packages/backend/src/reports/duckdb)).

Two more columns compare a game with the player's earlier ones: `win_streak` and
`is_personal_best_kills`. Both need games from before the query's window, so the
query also reads the whole recorded history of the accounts in its scope, from
the lake, whatever it filters by. A player's accounts share one history, remakes
are skipped, and crawled games never count. A streak runs across every queue,
but a personal best is among games of one `mode`, because an ARAM or Arena game
has far more kills than one on Summoner's Rift. A global query is refused, because it
would have to read every player's history.

Both tiers publish the same way: builds are immutable, and a `CURRENT` file
is atomically renamed to point at the new build
([paths.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/report-lake/paths.ts)).
Directory renames were rejected because `rename(2)` cannot replace a
non-empty directory. Garbage collection keeps the two newest builds, and an
in-flight query holding file descriptors into a collected build finishes
normally on the unlinked files.

## Reads: fresh before compacted

Readers never wait for compaction. Every query unions the published Parquet
with the raw staging NDJSON, then deduplicates with a window function in
[lake.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/reports/duckdb/lake.ts).
A match is therefore queryable seconds after ingest, up to fifteen minutes
before any Parquet exists for it. Each query captures one staging selection and
one published build. If cleanup removes a captured path before execution, the
whole query resolves a fresh snapshot and retries within a fixed bound.
The retry boundary starts at
[lake.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/reports/duckdb/lake.ts).

```mermaid
flowchart LR
  accTitle: Query-time union of Parquet and staging
  accDescr: Every query filters the published Parquet build and the staging NDJSON separately, unions the two branches, and deduplicates with a window function. Parquet wins for immutable match facts, while staging wins for replaceable daily rank snapshots.

  PQ["read_parquet — published build"] --> F1[Filter]
  SJ["read_json — staging NDJSON"] --> F2[Filter]
  F1 --> U[UNION ALL BY NAME]
  F2 --> U
  U --> Q["Dedupe: QUALIFY row_number = 1"]
  Q --> R[Rows]
```

The dedupe direction encodes the data's nature. For match facts, Parquet wins
over staging, because a fact never changes. For daily rank snapshots, staging
wins, because today's snapshot legitimately replaces itself.

Two invariants govern every relation the engine builds. Filters are pushed
into both union branches before the dedupe window function, which avoided
scanning the whole lake per query. And every runtime value is a bound
parameter — only closed enums and internal column names are ever spliced into
SQL text.

Queries run on a single in-process DuckDB with capped threads and memory, one
connection per query so a timeout can interrupt exactly that query
([instance.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/reports/duckdb/instance.ts)).
The cap exists so an expensive report cannot starve the Discord bot sharing
the process.

## Scope is a type, not a parameter

Queries carry a `LakeQueryScope` that is either guild-scoped or explicitly
global — a discriminated union, not an optional server id
([scope.ts](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/src/reports/duckdb/scope.ts)).
Guild scope joins the accounts table filtered by server. Global scope drops
the accounts join entirely, because accounts rows exist per server and an
unfiltered join would double-count players registered in several servers.

Making global a distinct variant means forgetting to scope is a type error,
not a silently inflated statistic.

## Participant crawl metrics

The Participant crawl row on the Scout for LoL dashboard shows the durable
match count for the current UTC day alongside its daily cap. The count comes
from PostgreSQL and can decrease after erasure. Each finished tick records
its allowance and one stop reason alongside the existing status. A tick that
stops at its deadline or yields to Scout's local Riot budget can still have
committed matches and report `completed`.

Admission waits count each local deferral, including retries of the same
request. The Riot 429 panel counts responses from Riot instead. Compare crawl
throughput and frontier age by depth with real-time 429s, post-match polling,
notification backlog, and lake fold freshness before tuning the crawl. The
storage panel sums compressed bytes for the crawl segments currently in the
PostgreSQL ledger. Use
`toolkit temporal schedule describe --namespace prod --schedule-id scout-prod-participant-crawl`
to distinguish missed or skipped schedule slots from ticks that finished
without storing matches.

## Related

- [Scout's time model](/explanation/scout-temporal-analysis/) — how windows
  and competition periods query this lake without rewriting official results
