# Scout Backend

The Scout for LoL backend service. One Bun image that runs:

- The Discord bot (Discord.js): slash commands, match notifications, report delivery
- Temporal Workflows and Schedules for recurring ingestion and maintenance, with raw match JSON archived to S3
- The tRPC/HTTP server that the web app SPA (`@scout-for-lol/app`) calls
- The DuckDB "report lake" (Parquet, derived from S3) that executes ScoutQL report queries
- Server-side product analytics (analytics) and metrics (Prometheus) / error tracking (Errors)

One image, but not necessarily one process: see [Runtime roles](#runtime-roles).

Scheduled report Activities use a dedicated `scout-{stage}-reports` queue and
worker slot, independent of serialized ingestion reconciliation. The legacy
background queue retains report registration for open Workflow histories.

The store of people's own saved games has its own `scout-{stage}-personal-store`
queue with one place, in the process that serves `lake`. Both stores are built
under one lock that works inside a process, and the personal build gives way to
the main one. No Schedule starts its jobs yet (`report-lake/personal/`). Its
worker is optional: if it can't start or stops, that is reported and the other
workers keep running. The release canary doesn't check this queue.

Report-lake Activities pass Temporal cancellation into S3 reads, row writers,
and DuckDB compaction. The rebuild also keeps its 75-minute deadline. Row
buffers yield to the event loop so heartbeat and cancellation timers can run
even when file sinks complete synchronously. Publication checks cancellation
before replacing `CURRENT`; an abandoned rebuild closes its writers and
removes its unpublished build. Timeline reads use four concurrent objects to
bound retained documents while flattening.

Application state (subscriptions, competitions, guilds) is PostgreSQL 18
managed by Prisma (`@prisma/adapter-pg`). Report images are rendered by
`@scout-for-lol/report`.

The hosted application, gateway, and activity worker use PostgreSQL TLS with
hostname and certificate verification against the mounted homelab CA bundle.
Prisma Migrate uses its native PostgreSQL engine. Its Linux process loads the
same bundle through OpenSSL and enables strict certificate verification.

Product announcements commit their intent and recoverable Workflow start in
PostgreSQL. Announcements freeze their content and chart artifacts in S3 before
delivery. Ambiguous external effects require operator reconciliation.

## Verified League accounts and match notifications

Discord remains the web login. Any signed-in user can open `/app/settings`,
without guild membership or manager permissions, and link multiple League
accounts through Riot Sign On. Each PUUID has one verified Discord owner.
An ownership conflict requires support; linking never transfers ownership.
There is no self-service unlink operation.

`RiotAccountPreference` stores the owner, PUUID, verified Riot ID, verification
time, and global match-notification preference. New links default to enabled;
re-verification preserves the preference. Deleting a Discord user clears the
owner but preserves the PUUID preference. A future verified owner inherits it.

`RiotAccountTracking` is for "Save your games", which nothing uses yet: whether
the owner asked Scout to keep this account's games, and which ones it kept
(`PersonalMatch`). A future owner never inherits these. A database trigger
deletes them when the link loses its owner, so it also covers SQL run by hand
and an older release. A second trigger refuses to track a link with no owner.
Moving a link straight from one owner to another keeps the games. Only combining
two accounts, its clean-up and its undo, and linking Discord may do that, never
someone proving an account that has another owner. Files for these games live
under `personal/v1/`, never `games/`, which the main store's rebuild reads.

Disabled accounts cannot trigger automatic prematch or postmatch notifications
in any server, including future subscriptions. Channel resolution, readiness,
attempt creation, and final pre-send checks read current preferences. A shared
match can still notify through another eligible account. Report contents,
names, mentions, tracking, profiles, statistics, and history stay intact.
Suppression uses the existing `recipient-preference` reason and is terminal;
re-enabling does not backfill missed notifications. An already dispatched
Discord request can complete.

The code flow uses Client Secret Basic, S256 PKCE, `openid`, signed ID-token
issuer/audience/expiry/nonce validation, and `/accounts/me`. The same Riot ID
must resolve to the same PUUID through Scout's API key before it can be linked.
Tokens exist only during verification and are never persisted. A five-minute
encrypted HttpOnly Lax cookie carries the nonce, verifier, and state. The
callback records temporary proof; a CSRF-protected same-origin mutation must
consume it under the original Strict Discord session. OAuth state and session
identifiers are hashed. Expired attempts are removed on the next link start;
the dev database pull excludes all `RiotOAuthLinkAttempt` rows.

`riot_account_linking_enabled` gates new links only. It defaults on globally in
beta and production. Existing account controls and enforcement are always
available. `RIOT_RSO_CLIENT_ID` and `RIOT_RSO_CLIENT_SECRET` are credential
bootstrap, separate from the Discord application ID and Riot API key. See
[provision Riot account linking](../../../docs/wiki/src/content/docs/how-to/provision-scout-riot-account-linking.md).

## Support messages

`SupportConversation` joins web feedback, private Discord forms, and bot DMs by
Discord identity within each environment. `Feedback` holds inbound and human
outbound messages. Bot DMs do not require a web account; signing in later with
the same Discord identity exposes that history. The gateway subscribes only to
direct-message events, with partial channels enabled, not guild message content.
Gateway message/interaction IDs and web UUIDs deduplicate retries. Intake uses
a per-sender transaction lock, ten-message-per-minute limit, and five-upload-
per-minute limit backed by minimal sender throttle and alert-grouping state that
survives conversation deletion, plus operator mute. Discord DM and web screenshot
uploads share the same sender quota. A database trigger adopts feedback inserted
by older pods during a rolling deployment, so the one-time data migration does
not leave late legacy submissions detached from the inbox.

`/app/feedback` is the permanent composer and reply history. Operations' inbox
uses the structural operator allowlist independently of the pipeline console
flag; ordinary server admins cannot read it. Read, waiting-on-user, and resolved
are separate states; an inbound follow-up reopens the conversation. Replies are
committed to web history before notification work, so blocked Discord DMs never
hide an answer. Notification delivery, mute changes, and deletion serialize on
the same sender lock, so no notification can arrive after deletion commits.
Reply request IDs prevent duplicate replies.

`SupportJob` is the durable outbox. Intake groups operator alerts and DM receipts
in five-minute windows. A prompt Temporal start drains work; the one-minute
`support-inbox` Schedule recovers missed starts and stale claims. Discord sends
are at-most-once attempts: interrupted/ambiguous outcomes become `UNKNOWN`, never
automatic resends. Storage work uses deterministic keys and bounded retries.
Operations shows delivery failures and detached file-deletion failures, with
retry controls only for repeatable storage work. DM audit content is redacted.

Explore attachment deletion uses its own outbox in the Scout database. Deleting
an attachment records its object key in the same transaction, including when a
conversation deletion cascades. The existing recovery Schedule drains that
outbox with durable retry times. A PostgreSQL function transfers pending
Explore deletions from `SupportJob` while recording their acknowledgement on
the old rows. Keep the bridge while rollback can restore an old producer. The
same activity call can continue after a later schema release retires the old
table and replaces the transfer function.

After Scout's case cutover, the Activity worker can claim approved private
replies from first-party Support using a stage-specific
`SCOUT_SUPPORT_DELIVERY_TOKEN`. Each claim verifies the requester and
conversation resolve to the same Discord account. Before sending, the worker
checks the current delivery lease and requester mute in Support. A muted
reply settles as failed without a Discord send. The existing Scout bot
posts the reply through the redacted DM audit path, and Support records the
Discord message link or an unknown outcome. The worker retries a lost
settlement without sending the DM again. Enable the stage credential only
after the Support history, restriction and deletion paths are serving that
stage and the legacy reply queue has been reconciled.

`src/database/support-inbox-schema.json` records the inbox schema epoch this
backend supports. The Scout site publisher reads it from the selected image's
exact source revision before producing a retirement archive. Delivery checks
the archive's backend digest and forward-only configuration before admitting
the release.

Screenshots accept PNG/JPEG/WebP up to 10 MiB, five per message. Web uploads
reserve a private object key before I/O; bot attachments archive only allowlisted
Discord CDN URLs, with no redirects and bounded byte counts. Successful copies
clear the expiring source URL. Private `scout-support-beta`/`scout-support-prod`
buckets are backed up separately from disposable report images. The bootstrap
`SUPPORT_BUCKET_NAME` selects the bucket; image reads authenticate ownership or
the operator allowlist, validate stored bytes, and return private/no-store headers.
Accepted content remains until confirmed manual deletion. Deletion fences
archive work, removes active records, and durably queues file cleanup. Unsubmitted
uploads expire after 24 hours. Backups follow existing rotation; conversation
deletion removes message and attachment content but retains the sender ID,
recent inbound/upload timestamps, and five-minute alert/receipt grouping
timestamps needed to preserve abuse controls. Failure notices to a sender are
coalesced to one per minute, with only the latest notice timestamp retained.
Muted senders also retain their minimal restriction state.

`scout_support_conversations_enabled` gates new Discord controls, screenshots,
operator alerts, and reply DMs; stored web messages remain readable and bot DM
intake still gets receipts. Match reports do not offer a support action; `/help`
and the web feedback form are the support entrypoints. These controls create no
additional outreach messages and do not change existing outreach budgets.
Fourteen-day Operations measurements exclude operator conversations and retain
legacy report-action delivered/opened/submitted counts; delivery is not an
impression. Analytics never carry support text, attachment URLs, or screenshot
bytes.

`scout_support_central_intake_enabled` enables signed-in web submissions,
private modals, and bot DMs through first-party Support. Turning it off pauses
hosted intake. Requester history and erasure remain on Support once the legacy
database fence is frozen. Central intake requires that fence, the workload's
stage-scoped `SCOUT_SUPPORT_INTAKE_TOKEN`, and an available Support intake
status. The standalone development runtime still supports the local inbox.
Scout sends the client's stable submission ID and the
verified Discord requester to Support. Support owns replay, mute and sender
limits. It also owns screenshot drafts and authorizes private image reads.
Scout keeps the bytes in its existing stage-specific bucket. Its activity worker
uses its stage delivery token's attachment grant to archive Discord files and
delete erased objects. The activity drain continues when new central intake is
paused so it can complete already queued storage work.

The Discord gateway reports a typed rejection to Support when it knows a DM was
rejected. Support also queues a receipt when intake accepts a DM. Scout's activity
worker sends both through the existing bot identity with mentions suppressed and
records delivery without replaying an uncertain send.

Feedback links derive from the application origin. `/help`, website support,
the permanent form, and existing occasional outreach route to this conversation;
GitHub issues and personal developer DMs are not support entrypoints. The
community Discord is optional and is not mirrored into private support.

During the transfer to first-party Support, the database write fence keeps the
legacy inbox closed. The existing feedback page reads private history and
screenshots through Support while the fence is held, including when intake is
paused. Hosted Scout does not register the old inbox procedures. Its old
bookmark directs operators to Support, while standalone development keeps the
local inbox.

### Freeze legacy support writes for an export

Verify that every Scout support worker runs the release with the database write
guards and that older support activities have exited. Let legacy notification,
archive, and deletion jobs finish before switching writers. A successful freeze
waits for legacy writes already in progress to commit and leaves reads and
Explore image cleanup available.

From an authenticated SQL session in the intended Scout database, run:

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '5s';
SELECT scout_set_legacy_support_write_freeze(TRUE);
COMMIT;
```

The freeze reports counts and aborts if it finds pending jobs, replies, or
screenshots. Resolve those items before retrying. Export the legacy data only
after the freeze commits. Before hosted retirement, resume legacy writes only
after restoring legacy routing and reconciling cases accepted by the central writer. Then run
`SELECT scout_set_legacy_support_write_freeze(FALSE);`.

## Operations console

The operations console (`/app/operations`) operates the durable pipeline:
it lists stalled match processing, stalled and `unknown-delivery`
notification intents, unprojected matches, live recovery batches, unaccepted
Workflow starts and unresolved report chunks, and answers them with
`ops_*` confirmation intents (`OperationsIntentPayloadSchema` in
`@scout-for-lol/data`). Access is decided in one order on every path: the
Git-managed allowlist in `src/operations/operator-allowlist.ts` (anyone else
is refused), then the `scout_operations_console_enabled` flag for that
operator (off hides the surface, and can never grant it).

Every action is a single-use confirmation intent attributed to the control
guild. `src/operations/operations-commands.ts` holds the one prepare, claim,
execute, audit and post-commit dispatch sequence that both transports call,
so an action has the same effect and the same `OPS_*` audit row however it
arrives. A claimed intent stores its outcome; confirming it again replays that
outcome without acting.

### Machine API

Agents use `/api/operations/v1` instead of a browser session, normally through
`toolkit scout ops` (see the toolkit README):

| Method and path     | Answer                                                   |
| ------------------- | -------------------------------------------------------- |
| `GET /queues`       | The console's queues; `?limit=` and `?cursor.<queue>=`   |
| `GET /intents/<id>` | One intent this credential's operator minted             |
| `POST /intents`     | `{ payload, idempotencyKey, note }`: prepare and confirm |

Requests carry `Authorization: Bearer sop_…`. The token is the
`SCOUT_OPERATIONS_TOKEN` field of the stage's Scout 1Password item; the
backend keeps only its SHA-256 digest and compares in constant time. The
operator it acts as is declared in `src/operations/machine-credential.ts`, not
in the secret, and every request re-checks the allowlist (403) and the flag
(404); an unknown token is 401. Request and response shapes are
`operations-machine-api.ts` in `@scout-for-lol/data`, and validation failures
are 400s with issue paths.

`POST /intents` mints the intent for the credential's operator under the
caller's `idempotencyKey` and claims it in the same request. A retry with the
same key and payload returns `already_consumed` with the stored result and
acts on nothing; the same key with a different payload is a 409. The audit row
is the console's, with `provenance: { via: "machine-token", credential, note }`
added to its payload so machine actions are distinguishable and carry the
caller's justification.

## Commands

```bash
bun run dev              # Start with hot reload
bun run start            # Start once (the `combined` role)
bun run start:application    # Web surface, interactive + lake workers, report lake
bun run start:gateway        # Discord gateway, commands, voice
bun run start:activity-worker  # Realtime + background activity workers
bun run build            # Bundle to dist/

bun run test             # bun test; each test clones a hash-scoped template database
bun run typecheck        # tsc --noEmit
bun run lint             # ESLint
bun run format           # Prettier check

bun run db:generate      # Generate the Prisma client (+ branded types)
bun run db:push          # Push schema to the shared local dev Postgres (development)
bun run db:migrate       # Create/apply migrations (prisma migrate dev)
bun run db:studio        # Open Prisma Studio

bun run docker:build     # Build the backend Docker image (repo-root context)
bun run smoke            # Smoke-test the built image
bun run compact:report-lake  # Manually fold/rebuild the DuckDB report lake
```

Test databases live on the machine-wide dev Postgres that every checkout and
session shares, so each one the harness creates (the template, its clones,
migration replays) records its owner — host, PID and that process's start time —
in its `COMMENT ON DATABASE`. A suite drops its own databases at teardown. The
start-of-run sweep (`src/testing/test-template.ts`) drops a leaked
`scout_test_*` database only when its owner record names this host, the owner
process has exited or its PID was reused, it is past a five-minute grace
period, and it has no connections; it never forces a drop. Databases without an
owner record, including those created before owner records existed, are logged
and kept; remove them by hand once nothing uses them.

### Explore recovery evaluation

Explore's per-call output allowance includes hidden reasoning as well as the
visible structured answer. It is 8,000 tokens so high-reasoning models can
finish the answer; the spend ledger still reserves every call against the
configured per-question and monthly limits. Replays must check the final answer,
not merely successful provider calls.

Match-summary pages include the roster and game/player facts at offset zero.
Continuation pages return new events and coverage without duplicating those
facts in the model context; `matchFactsIncluded` identifies the first page.

Replay pins and bundles use schema version 3. Older pins and bundles are rejected;
pull a fresh stage dataset and capture a new pin and baseline rather than adapting
retired PUUID-map metadata. Capture records the resolved model
and analysis capability as well as guild policies. `test:explore:replay` uses
those values by default; `--analysis on|off` and `--model <id>` explicitly select
a candidate and are recorded in its manifest. Capture and replay reject a lake
whose schema fingerprint differs from the checkout before model calls. A
provider capture requires a reachable Flags provider.

Bundles retain full tool inputs, outputs, and materialized datasets in private
case files. `explore:judge` reads the captured analysis outputs alongside the
bounded trace. The local judge and eval scripts (`explore:judge`,
`test:explore:capability-eval`, `test:explore:scenarios`) call models
through `llm-gateway` when started under
`toolkit run --env LLM_GATEWAY_URL,LLM_GATEWAY_API_KEY,LLM_GATEWAY_HOST --`. Harness integrity, model grading, and independent factual checks
are separate results. From this package, check the curated streak and Ezreal
regressions against independent SQL over the pinned lake with:

```bash
bun scripts/explore-replay/check-recovery.ts <dataset.json> <streak-bundle> <ezreal-bundle>
```

Load the usual `dev-web.env.tpl` with the existing 1Password wrapper, then apply
the pin's loopback `DATABASE_URL`, `REPORT_LAKE_DIR`, and disabled feature flag
provider after `op run` so the template's database default cannot replace them.
The check writes private `recovery-checks.json` reports and exits
nonzero on missing evidence, numerical disagreement, an incorrect named-death
timestamp, or a friendly champion
misidentified as a killer. Unrecognised numerical wording requires review.
Restore the same complete redacted database dump between sweeps: spend rows,
sandbox leases, drafts, and confirmation intents can change during a replay.

On-demand history remains a separate integration acceptance path because frozen
replays disable live Riot acquisition. `acquire_match_history` accepts ranked or
normal history, reuses available matches, and waits at most two minutes before
returning `pending` with its durable workflow ID and no completion counts. An
aborted turn leaves that workflow running. The legacy ranked tool and older
workflow inputs retain ranked behavior and their original workflow identity.

### Report-lake resources

Hosted application and activity-worker pods reserve the report-lake baseline.
Activity workers reserve 2 GiB; the gateway reserves 3 GiB because it also owns
the voice runtime. Each role has an 8 GiB process limit and its own DuckDB
scratch space.

Report-lake rebuilds buffer at most 1 MiB of NDJSON per writer, except for a
single oversized document, which is drained immediately. Every producer awaits
disk backpressure before writing more rows, including the raw source documents
needed to rebuild the lake.
Rebuilds and incremental folds feed Parquet COPY at most 32 MiB of encoded
NDJSON per batch, except for a single oversized record. Input batches preserve
record boundaries, UTF-8, and numeric precision. COPY appends unique Parquet
files and sizes DuckDB's JSON reader buffers from the largest encoded record in
each batch, including records above the reader's default 16 MiB limit. It
flushes partition buffers every 2,048 rows, keeps at most four output
writers open, and targets 8 MB row groups. Bounding both the input reader and
output writers keeps wide documents within the existing DuckDB budget.

Lake writes — folds, rebuilds and crawl-day compaction — run on a separate
`maintenance` DuckDB instance: one connection at a time, 2 threads, a 2 GB
memory limit, spilling to `<REPORT_DUCKDB_TEMP_DIR>/maintenance`. Report
queries keep their own instance and both slots, so a long fold or nightly
rebuild no longer halves interactive query capacity. Both instances spill to
the same scratch volume, so `REPORT_DUCKDB_MAX_TEMP_SIZE` (7 GiB as
deployed; the volume is 40 GiB on the application pod and 8 GiB on the others)
is split between them, never added to: maintenance gets at most 1 GiB, since
none of its work should spill, and report queries keep the rest
(`duckDbSpillBudgets` in `reports/duckdb/instance.ts`). DuckDB 1.5.4 does not
enforce either cap yet, so only the volume's limit stops a query (AI-2339). The instance
is created on first use, so only the pod that publishes the lake pays for it.

The GitOps child sync wait covers the same 40-minute cold-start budget as the
startup probe, plus five minutes for readiness and subsequent sync waves.

### Durable Temporal work

Detached champion-mastery refresh work is inserted once before its Temporal
workflow starts. Reconciliation starts only never-accepted `queued` rows.
After Temporal exhausts the activity's four-attempt budget, the row remains
terminal `failed`; normal producers cannot restart the same work ID. The
champion-mastery refresh producer is the sole exception: a later champion-page
visit atomically requeues the same failed refresh with its newly validated
payload, then requests a new start. This lets an expected Riot outage recover
without an operator action while preserving the durable work identity.

An operator may explicitly requeue one reviewed failed row. The command is a
dry run unless `--confirm` is supplied, requires a reason, and atomically
records the reason and increments the row's requeue count:

```bash
bun run temporal:requeue-work -- \
  --work-id <champion-mastery-work-id> \
  --reason "Provider capacity restored and this match was reviewed"
```

`db:generate` must run after schema changes and before typecheck/test; from the
Scout root, `mise run generate` does the same thing.

Turbo caches this generation from the Prisma schema/configuration, branding
script and logger, package/TypeScript configuration, and global toolchain inputs.
Application source edits do not require regenerating the client. Branding writes
type imports without loading application packages; consuming builds still build
their dependencies. Generated files are uncommitted machine output and are not
passed through Prettier; the branded type checks remain required.

## Explore agent skills

The Explore agent's system prompt is a lean core — corpus honesty, answer
shape, limits — plus an index of skills. Everything domain-specific (ScoutQL
itself, visualization kinds, match cards, League references, Riot acquisition,
game review, player tendencies, patch impact, champion pools, voice response,
dares, challenges, creation) is a Markdown file under
`src/explore/skills/content/` that the model
loads on demand with the `load_skill` tool, mirroring the Agent Skills
pattern. Adding a skill is adding one `.md` file: the loader discovers files
by directory listing, and frontmatter (`name`, `description`, `capability`,
`surfaces`, `tripwires`) controls when it appears in the index.

Two invariants worth knowing before editing a skill:

- `{{placeholder}}` tokens keep generated content unforked. The ScoutQL field
  guide and language reference render from the same catalogs the report
  editor and docs read (`skills/registry.ts` owns the provider map), and
  `{{currentTime}}` injects the turn timestamp — which is also why the system
  prompt itself stays byte-stable for provider prompt caching.
- Tripwires are the rules that must hold even when a body is never loaded
  ("a prepared confirmation is a proposal, not an entity"); they render in
  the core prompt for every turn where the skill is enabled. Exact loaded
  bodies and tool inputs/outputs are persisted in `ExploreToolPayload`.
  Stream previews remain bounded; owners can fetch complete payloads on demand.
  Shared reads check the current token and frozen branch on every request,
  project public analytical evidence, and redact private tool contracts.

### Complete datasets and isolated analysis

`scout-explore-analysis-enabled` gates the data-analysis skill and tools.
`materialize_query_dataset` retains every selected row (up to 50,000), with
canonical grouping keys and separate `__group_labels` display names;
`materialize_raw_documents` reads captured match, prematch and timeline JSON
for those match IDs. Raw documents preserve unknown fields, nested arrays,
nulls and canonical identities without a runtime PUUID translation. Spectator credentials
are excluded. Source key, digest and capture time identify each capture;
missing documents are reported explicitly, without acquiring new Riot data.

Datasets belong to one run, have immutable names, and share a 64 MiB turn
limit. Their generation identifies both the published build and committed
staging snapshot; a change requires repeating the selection. Schema discovery
and validated JSON paths expose nested fields without evaluating expressions.
Schema discovery returns 25 paths per page. Model-facing analysis replies are
limited to 8 KiB; larger computed results remain in a named dataset for selective
retrieval. Value pages advance by their actual returned count and reject an
individual value above 8 KiB with an instruction to select child fields.
Full results remain in private inspection payloads.
For a routine game review, `summarize_match_timeline` joins raw match participants
to named death and objective events without model-written JavaScript. Pages hold
at most ten events within 8 KiB and provide formatted game times and bounty
fields. Missing documents have null coverage counts; short frame ranges, missing
frames or participants, or a mismatch with postmatch deaths report partial coverage.
Gold context uses a preceding frame and does not establish causation. A gold lead
alone does not establish a shutdown. Raw documents remain available for deeper analysis.
The JavaScript tool runs QuickJS in WebAssembly inside a terminated Bun worker:
10 seconds, 256 MiB, a 64 KiB sandbox output ceiling, four executions per turn, and two global
leases in PostgreSQL. It exposes datasets and synchronous JSON results; no
host functions, imports, filesystem, network or credentials are installed.

The lake fingerprint includes `raw_documents`. Rebuild the lake from canonical
storage before enabling analysis against an older build. Rebuild and compaction
publish raw documents together with the existing projections. Version 2 staging
receipts attest this larger projection; existing version 1 receipts keep their
original meaning.

Readers, staging writers, folds, and rebuilds use one current physical schema.
Raw documents contain canonical identities directly, without migration maps or
wire-only compatibility fields. Folds and rebuilds reject an incompatible
published fingerprint before creating a candidate build; schema changes require
an explicit migration rather than mixing old and new Parquet columns.

A migration is one declared predecessor, never a bridge. No migration is in
flight: the build accepts only its own fingerprint. A migration declares the
one older fingerprint it accepts, and while it is in flight:

- A fold that finds that schema published runs a full rebuild instead, so no
  fold mixes layouts. The rebuild accepts the predecessor as the build it
  replaces, and any other fingerprint still throws.
- Only the scheduled lake job runs that rebuild, under its heartbeats. The
  boot fold and initial-history publishing skip their inline fold while the
  migration is pending. Otherwise the single application pod, which uses a
  Recreate rollout, would stay unready for the whole rebuild.
- No read names the new table or columns, so readers keep reading the
  predecessor build and staging while the rebuild runs, and the lake stays
  available.
- After Beta and Prod each publish a build at the current fingerprint, one
  follow-up deletes the predecessor and the gate together. The table or
  columns then become ordinary reads.

`lane_results` holds one row per laner per tracked match that
`buildRoleMatchups` can pair: the laner and same-role opponent (PUUID,
participant id, champion), team, role, win, queue and game time, whether the
lake holds the match's timeline, and the gold, creep score and experience
difference against the opponent at the 15:00 checkpoint. The checkpoint is the
first frame stamped at or after 15:00 and before 16:00; with none (a shorter
game, a missing frame, no timeline) the differences are `NULL` and
`checkpoint_complete` is `NULL`. A checkpoint frame that omits a participant
(Riot's `participantFrames` is an open record) gives `checkpoint_complete =
false` and `NULL` differences for the whole match; `buildRoleMatchups`
(`reports/lanes/role-matchups.ts`) states the same `incomplete` checkpoint to
the match page instead of failing. "Ahead at 15" means a gold difference
strictly greater than zero. Nothing is staged for it: a fold re-derives the
matches its staged match or timeline rows name (`report-lake/lane-results/`), a
rebuild derives all of them, and reads keep the newest derivation per laner.
Each build manifest records `laneResultRows` and
`laneResultIncompleteCheckpoints`, and
`report_lake_lane_checkpoint_incomplete_total` counts incomplete checkpoints.

Home, server, match and player pages and match reports state the LP an account
gained or lost with each ranked game, derived from `MatchRankHistory` in
PostgreSQL by `league/model/lp-changes.ts`, so a game that just ended is in
them. The report lake keeps no copy: a copy would be a fold behind, and nothing
read the one it had.

Four app reads state lane figures from the table, each on its page's one lake
slot: `consumerPlayer.profileSummary.lane`, `consumerPlayer.compare.lane`
(each person's ahead-at-15 over the games their recent form covers),
`consumerChampion.matchup` (`you`, `friends` and `standings`, which splits
everyone's wins by where they stood at 15:00) and `consumerChampion.compare`
(`ahead15` per player over the games their record counts). While the build is
gated the answer is `unavailable` (`null` on a comparison row) and the page
leaves the figure out without a note; the figures appear by themselves after
the rebuild. The Matchup page's public win rate is not from the lake:
`consumerChampion.publicMatchup` reads the published meta serving files the
`/api/meta/v1/matchups/:champion/:opponent` route serves (patch, queue and
bracket at the build's defaults) and answers `unavailable` for a pair the build
does not list, so the browser never makes a request that fails.

Every participant has a `matches` row. `puuid` is non-null exactly when the row
names a player; a bot or an unresolved player has a `NULL` `puuid` and its
`participant_kind`, and no League-client UUID ever reaches the lake. Prematch
writes bot rows (`bot = true`, `NULL` `puuid`) and still writes no row for a
hidden player. Unknown values are `NULL`, never zero: `participant_id`,
`game_creation_at`, `game_version`, and the team first-objective flags and
Rift Herald count are nullable for the end-of-game record. Readers handle a
`NULL` `puuid` as follows:

- Tracked scopes join `accounts` on `puuid`, which drops non-players.
- Global ScoutQL aggregates leave out bots unless the query names the column
  that tells them apart (`participant_kind`, or `bot` on prematch). An
  unresolved player still counts.
- Participant and prematch dedupe keys add the slot, team and champion, and
  timeline frames join their participant by `puuid`, else slot. A bot's gold
  still counts toward its team.

Publication atomically switches `CURRENT`. Writes committed during a rebuild
remain in the staging read view until a later fold; a failed candidate leaves
the published build and staging untouched. Rollback images must support the
published current schema, not an older physical layout.

### Model choice and spending

`scout-explore-model-picker-enabled` offers GPT-6 Luna and GPT-6.1 Sol with
high reasoning. The conversation remembers the choice; each answer records
its model and reasoning setting. Legacy clients retain their strict SSE and
REST contracts; version 3 transcript reads include the new metadata.

The typed `scout-explore-spend-policy` defaults to $40 shared per UTC month,
$15 per user per month and $10 per turn. PostgreSQL reservations in integer
microdollars precede every provider step and repair, with retries disabled.
Actual usage includes cached input and hidden reasoning output. Missing usage
or an uncertain response keeps its maximum hold; stopping or restarting a run
does not refund that hold. Quotas and active-run admission are durable: one
active turn per user, five globally, and the same policy supplies the UI counts.
Each call has a conservative 256,000-token input bound computed from UTF-8
bytes of the complete prompt and tool schemas plus framing overhead; available
spending can impose a smaller limit. Dataset contents stay outside the prompt
unless a tool explicitly selects or summarizes them.

People who share no server with Scout draw from a pool of their own:
`scout-explore-solo-spend-policy` ($10 shared, $2 per person, $0.50 per turn)
and `scout-explore-solo-quota-limits`, always on GPT-6 Luna and with two active
turns apart from the servers' five. Every spend and run row records its `pool`,
set when the turn is admitted. A person's own cap counts what they spent in
both pools, so joining or leaving a server never gives them a second allowance.

## Durable match facts

`src/durable/match/` holds the typed services the per-match pipeline shares:
the receipt evidence vocabulary (`receipt-evidence.ts`), the notification
intent keys (`delivery-intents.ts`), intent expiry
and audience retirement, and the tracked-account association builder
(`archive-facts.ts`). The durable tables they write are `MatchObservation`,
`MatchTrackedAccount`, `MatchProcessingReceipt`, `MatchNotificationIntent` and
`ScoutWorkflowStart`.

Writes that RECORD an effect decided elsewhere go through the fail-open
boundary in `durable-facts.ts` (`raw-archive` and `lake-staging` receipted
projection). A recorder outage
can never throw into the effect it describes. Writes the pipeline decides from
are strict instead; see [The per-match core](#the-per-match-core).
An effect's at-most-once guard is its own durable record: a guarded match
effect's evidence-bearing receipt, a send's notification intent, a report
chunk's delivery row. There is no separate claim table beside them; see
[The per-match core](#the-per-match-core) for how the effect fence reads the
receipt under an advisory lock.

Receipt evidence names things by durable identity — Discord message ids, Dare
ids, object key plus content digest — so a reader can find what the receipt
attests to. The `raw-archive` and `lake-staging` receipt kinds
belong to the receipted lake projection in `report-lake/`, which records them
from the writer that knows the artifact's key and digest; the two vocabularies
are disjoint, so no receipt identity carries two evidence shapes.

Raw-archive evidence is at version 2 and names the artifact by identity alone:
kind, key, digest, byte count and content type. The capture instant is
observational and travels as the receipt's own `recordedAt`, so two
attestations of the same bytes agree however far apart they were stamped.
Version-1 rows — beta and production hold them — carried the whole descriptor,
and `rawArchiveDescriptorOf` reads each row's capture instant the way its own
version wrote it rather than re-dating old artifacts from a column that meant
something slightly different at the time.

`MatchObservation`'s artifact columns are stamped from that same archive.
`commitMatchObservation` reads the standing `raw-archive-match` receipt
(`readArchivedMatchArtifact`), so the stored key and digest are what the put
actually wrote rather than a key rebuilt from the layout convention. They stay
NULL when no object was written (no bucket configured), which is exactly what
NULL means there.

Two metrics count the recording writes, both defined once in
`src/metrics/durable.ts` — prom-client throws at import time on a duplicate
metric name, so a second definition site takes the process down on boot rather
than at the first `inc()`:

- `scout_durable_dualwrite_records_total{write_kind, outcome}` — facts
  recorded, by repository answer (`applied`, `already-applied`, `adopted`,
  `conflict`).
- `scout_durable_dualwrite_failures_total{write_kind}` — writes that failed and
  were swallowed. Non-zero means the durable record is behind what the system
  actually did. The `dualwrite` word is the name the metrics were introduced
  under, kept so dashboards and alerts keep reading them. These failures deliberately do not reach Errors: an outage
  would raise one event per write per channel per match and bury the errors
  that actually stop work.

Both are per-write counters incremented by whichever runtime role executed the
write, so a parity dashboard joins across roles rather than reading one
process. Neither is derived from a database sweep, so neither belongs in
`getMetrics()`'s `databaseMetricSweepsEnabled()` block.

`write_kind` comes from the single closed set in
`src/durable/match/durable-facts.ts`, which covers the receipted lake
projection's kinds as well as the per-match services'; a new recording site
adds a member there rather than passing a free-form string. `outcome` is parsed
from the repository's own answer before it becomes a label. The fail-open
receipt writer, `recordReceiptFailOpen`, counts each completed write once.

## Durable pipeline observability

The recording counters above say what the pipeline _did_. Seven more families
in `src/metrics/durable-pipeline.ts` — likewise a single definition site — say
what it is still _holding_:

- `scout_durable_notification_intents{state}` — intents per state of the domain
  machine, zero-filled across all nine. `state="unknown-delivery"` is the
  operator dead end and the unknown-delivery count in its own right.
- `scout_durable_recovery_batches{state}` — batches per state, zero-filled
  across all six.
- `scout_durable_backlog_oldest_age_seconds{family}` — age of the oldest row in
  `stalled-match-processing`, `live-recovery-batches`,
  `unaccepted-workflow-starts`, and `ready-notification-intents`. Only backlogs
  whose ordering column is a true age are here; stalled notifications sort by
  freshness deadline, so their head is the intent closest to expiring rather
  than the one waiting longest, and their depth lives on the intent gauge
  instead. The ready family is one state read by `createdAt`, excluding intents
  a recovery batch policy holds, so its head is the longest-waiting send.
- `scout_durable_observation_lag_seconds{statistic}` — `p90` and `max` of
  observation time minus game START for live FULL matches observed in the last
  two hours where at least one participating `Account` already existed at game
  start (`Account.createdTime <= MatchObservation.gameCreatedAt`). Pre-onboarding
  matches seeded on a newly added account's first poll are excluded so historic
  games from before Scout watched the account do not read as discovery lag. The
  observation row stores no game end, so this includes the game's own length
  (healthy p90 is about 40–45 minutes). An empty window reads 0, so it does not
  detect discovery that has stopped outright.
- `scout_durable_postmatch_poll_age_seconds` — seconds since post-match
  discovery last closed a poll with complete evidence (`BotState`'s
  `lastSuccessfulPollAt`). It grows while discovery is stopped for any reason
  — a wedged run, a Schedule that is not starting runs, or runs that keep
  failing — which is the case the observation lag cannot see.
  `ScoutDurablePostmatchDiscoveryStalled` fires past 30 minutes; a planned
  discovery pause fires it too and is silenced for the window.
- `scout_durable_postmatch_mint_gaps` — live matches observed in the last six
  hours whose cursors all advanced at least 15 minutes ago, with an unmuted,
  unfiltered subscription owed a report, but no postmatch intent and no
  postmatch render receipt. It under-counts on purpose: queue-filtered
  subscriptions need the match's queue type, which only the raw match JSON
  holds. The silent post-match backfill's suppression receipts clear it.
- `scout_durable_lake_staging_lag_seconds{artifact_kind}` — how long the
  longest-unprojected archived artifact has waited for its staging receipt, per
  artifact kind because the three fail independently.
- `scout_durable_receipts_recorded_total{receipt_kind, outcome}` — incremented
  in `recordReceipt`, the one funnel every receipt write passes through, so a
  receipt kind added by a later wave is observable the day it is written.

Every label draws from a closed vocabulary — the two state sets come from the
exhaustive classification tables in `database/durable/pipeline-scan.ts`, so a
state added to a domain union fails to compile until the sweep covers it. No
match id, guild id, or intent key is ever a label.

The gauges are swept from the database at scrape time and so belong to the one
role with `databaseMetricSweeps` (see the runtime roles section). The lake lag
is swept by `report-lake/`, and the mint gap by
`temporal/notification/postmatch-mint-gap.ts`, because their receipt-kind
vocabularies live there and `architecture.config.ts` forbids `metrics/` from
importing those layers; each registers through `metrics/sweep-registry.ts`,
which exists for exactly that inversion. `metrics/sweeps.ts` is the list of everything a
sweep-owning scrape runs. Swept values may be up to a minute old: the first
scrape waits for a sweep, and later scrapes serve the last result while a stale
one refreshes in the background, so a slow sweep never times a scrape out.

Every metric also carries a `role` default label, from the runtime-role enum.
That is what lets an alert say which pods it is asking about — most sharply for
`discord_connection_status`, which a gateway-less pod reports as a truthful 0,
so an unscoped `min by (environment)` reads a correct deployment as an outage.

## The per-match core

`src/temporal/` holds the Activities `scoutMatchProcessingWorkflow` calls. They
are thin orchestration over shared services — the receipted archive door, the
Dare settlement service, the challenge advisory lock, the durable repositories —
and their durable writes are strict, not fail-open.

The durable record IS the pipeline's memory: a resumed Workflow decides which
phases already happened by reading it back. A write that quietly failed there
would send the next run to re-apply an effect it cannot see. So the Activities
go to the repositories directly and report the repository's own answer, and an
unwritable record fails the Activity for Temporal to retry.

Two vocabularies live alongside each other for the same reason. The
evidence-bearing receipts (`settlement`, `progression`, `raw-archive-match`)
say WHAT happened and are written by the phase that has the evidence. The
stage receipts (`v2-match-*`, declared in `@scout-for-lol/temporal`'s
`match-receipts.ts`) say WHICH PHASE this owner completed, carry evidence
derived from the match reference alone, and are what the resume point reads.
A resumed run cannot reconstruct settled bet ids, so it could never re-assert
an evidence-bearing receipt without either inventing evidence or recording a
conflict against the first writer's.

A contested stage receipt is made durable before it fails anything. The
Workflow fails the run that meets one, but a failed execution is not durable:
under `ALLOW_DUPLICATE_FAILED_ONLY` the next discovery starts a fresh execution
whose resume read sees the standing kind without the outcome that contested
it, and would skip the phase and advance the cursor over the same drift one
poll later. So `recordMatchReceipts` records `v2-match-stage-conflict` — the
same shape as the recovery tail's `v2-recovery-conflict`, evidence naming the
match alone — and every later execution refuses at its resume point until an
operator has looked and removed the marker. The reconciliation sweep leaves
such a match alone (it would start a failing child per tick); the operator
listing and the backlog gauge still show it, because it is exactly what a
person needs to see.

A match the retired v1 pipeline observed keeps its `legacy-v1` owner and
`LEGACY_V1` row. `commitMatchObservation` claims `temporal-v2` for every new
match; a match another owner holds answers `ownership-held-by-another-owner`,
and the Workflow reports the stored owner and stops before settlement rather
than re-applying that owner's effects. Those rows are never rewritten to
`TEMPORAL_V2`: the stalled-match scan would sweep thousands of historical
matches into processing children and redeliver them. The client-match
dispatcher answers `already-complete` for them and late binding treats their
stages as complete, without asking the closed v1 execution. Nothing will
process those matches again, so a v1 run that FAILED or was TERMINATED
mid-stage is accepted data loss; waiting on it would wedge the serialized
client-match dispatcher, and the binding projectors late binding runs instead
are idempotent.

The core refuses a match whose discovering account is no longer tracked:
discovery carries the source account into the per-match input, and
`commitMatchObservation` fails non-retryably before any effect unless it is
still tracked and in the match. A run started without a source, which is what
a reconciliation restart is, resumes an observation that already passed it.
The account cursor is the last Activity, after the stage receipts, and outside
the progression lock; `match.ts` records the three facts behind that ruling.

### How many accounts a finished-games pass checks

Each minute `selectMatchPollAccounts` takes the accounts due by
`Account.lastCheckedAt`, longest unchecked first. The live setting
`scout-finished-games-checks-per-minute` (default 50, 10 to 200) says how many,
and is read at the start of every pass, so a change needs no release. An active
Dare's accounts are always included and count against it. The reads run one
after another at about 0.2 seconds each inside a 90-second activity, which is
what sets the upper bound; after 45 seconds of them the pass goes on with what
it has and the rest stay first in line. Live-game checks have their own limit
and their own time.

### The post-match poll is owned for a whole run

`BotState.pollStatus` says whether a post-match poll is in flight. A poll spans
a WORKFLOW: discovery, every match child it awaits in turn, and the maintenance
that closes the poll at the end. A worker-local flag cannot span that, because
it is released the moment the discovery Activity returns. A second discovery
starting in that window — an operator's, against a scheduled run still working
through its children — would otherwise open a poll of its own, and the first
run's maintenance would then mark that NEWER poll complete underneath it.

So discovery takes a DURABLE claim (`claimPostMatchPoll`), and the claim's
identity — the instant it was claimed at — rides the scan result through the
Workflow to the maintenance call, which closes only the poll that identity
names. An overlapping discovery is told the poll is held and reports `skipped`,
which the Workflow already treats as "opened nothing, so close nothing".
Maintenance requires that identity: there is no unowned close. A run
whose claim was taken over closes nothing and fails the Activity
non-retryably, because the poll it meant to close is someone else's and the
identity cannot come back. Takeover needs the claim to have stood past a
30-minute bound, which only a TERMINATED run can do: a worker that dies is
replaced from history, its children keep running, and its maintenance still
releases the claim. `post-match-poll-ownership.integration.test.ts` proves the
claim and the guarded close against a real Postgres; `match.test.ts` proves
the overlap end to end, with the second discovery starting while the first is
awaiting a child.

### Retired Workflow patches

Scout keeps a `patched` gate only while an open execution can still take its
old branch. Once every such execution has closed and the open executions
replay against the candidate, the gate becomes `deprecatePatch` at the same
call site and only the new branch remains. There is no waiting period. The
deprecated marker still records where the gate stood, so a rollback to the
previous bundle replays histories the new one records. A later release removes
the `deprecatePatch` call once every open execution, in both namespaces and by
run ID, replays against that candidate: replay skips a deprecated marker that
no command claims.

`match-replay.test.ts`, `evidence-recovery.test.ts` and the dispatcher tests
record and replay active histories.

### The effect fence

Settlement, progression, prematch markets and the notification render run
behind `runGuardedEffect` (`src/temporal/effect-fence.ts`). Under a Postgres
advisory transaction lock keyed by the effect, it first reads the effect's own
evidence-bearing receipt through a caller-supplied probe: a standing receipt
means an earlier attempt applied the effect, and the run reports
`guard: already-applied` with that fact instead of re-running a state-gated
effect into a receipt conflict. No receipt means the effect is owed; the lock
keeps a start-to-close retry out while the original attempt still runs, and
`fence.assertHeld()` refuses the receipt write once the lock may have lapsed.
A conflicting receipt fails the Activity non-retryably and increments
`scout_durable_receipts_recorded_total{outcome="conflict"}`, which raises
`ScoutDurableReceiptConflicts`. The retired `ScoutEffectClaim` table once
recorded the same thing as the receipt and has been dropped; lock keys keep
its strings, so attempts from any build serialize on one lock.

Two analytics events are fenced by a durable transition rather than a claim,
and both are at-most-once: a post-match report's per-guild core output by the
guild-scoped `postmatch-core-output` receipt, and a scheduled or manual
report's by the run's single `PENDING | UNKNOWN → DELIVERED` update.

### Renamed pipeline types

The pipeline's Workflow and Activity functions lost their `V2` suffix
(`scoutMatchProcessingWorkflow`, `commitMatchObservation`). A type name is
identity in Temporal: replay checks every recorded command by type, and a
worker resolves a Workflow or Activity by its name. The workers that can run
Scout Workflows deploy independently — beta's routed Worker Deployment build,
prod's embedded poller, the central worker that owns the Schedules — so the
rename landed in steps: register both names, issue the new ones, then drop
the old ones once nothing running used them.

Registration removal requires zero running old-type executions, no open
execution requiring pre-rename commands, and no unaccepted old-type start
requests in either stage. Closed old-type runs are outside the new bundle's
query and replay support; their histories remain stored under the namespace's
normal retention policy. Shared namespace retention expiry is not a live
cutover prerequisite. Passing source tests alone does not prove the live
drain.

Only the renamed types are registered now. The Workflow bundle exports no
`*V2Workflow` alias, the Activity workers register each Activity once
(`src/temporal/connected-runtime.ts`), and the `ScoutWorkflowStart` scans —
the reconciliation sweep, the operator listing, the backlog gauge and the
notification acceptance check — read `SCOUT_PIPELINE_WORKFLOW_NAMES` alone.
An execution still running under a pre-rename type, or one whose history
predates the rename, can no longer make progress: its type, or the Activity
and child types it schedules, resolve on no worker.

Two things outlive the rename:

- `SCOUT_PRE_RENAME_WORKFLOW_TYPES` and `scoutRenamedWorkflowType`.
  `ScoutWorkflowStart` rows keep the type they were written with, and a new
  request is compared with a recorded one under the renamed name, so
  re-requesting a Workflow id first requested before the rename follows that
  request rather than conflicting.
- Workflow IDs, signal names, codec kinds and Schedule IDs that contain `v2`
  are identities and stay as they are.

Closed histories recorded under a pre-rename type, or before the rename, no
longer replay against this bundle. Choose `TEMPORAL_REPLAY_WORKFLOW_IDS` for a
promotion from executions started under the renamed types.

## Scout Client player identity

### Evidence service contracts

`src/evidence/` owns prematch, complete-match, result, timeline and Clash
resolution. Riot and client adapters publish independent evidence. Consumers
request resolved artifacts and coverage; they do not choose a source. The
domain `ArtifactResolution<T>` distinguishes available, pending, unavailable
and conflicting evidence. Architecture rules prohibit source adapter imports
from the processing consumers and effect imports from the evidence service.

`MatchEvidenceAdmission` commits eligibility before source delays. Explicit
history scans and first discoveries more than 15 minutes after game completion
receive permanent `HISTORY_ONLY` policy, from either source. Previously accepted
live work retains `FULL` eligibility across retries. Legacy silent FULL rows
retain their old policy/promotion in the admission audit and stop new effects;
existing receipts, balances and progression are preserved.

History recovery runs in bounded pages through Temporal reconciliation. It
archives complete games, commits observations and renders missing historical
reports without rewards, progression, settlement, notifications or operational
custom/duel finalization. Raw-archive receipts feed the existing lake projection
reconciler. Historical work does not enter the ordered live dispatcher or move
Riot's polling cursor. Effect readers filter history before limits and
aggregation; analytical history remains queryable. `HISTORY_ONLY` has no
promotion path.

The evidence-recovery contract for Riot match processing is one rollout
boundary: `evidenceRecoveryEnabled()` in `src/evidence/recovery-gate.ts`, backed
by the managed Flags boolean `scout-evidence-recovery-enabled`. It gates
admission, history recovery, the timeline deadline, raw Riot payload capture,
Riot 403 absence handling, lake eligibility and report scoreboards. The backend
resolves it once when dynamic config initializes and pins that decision for the
life of the process, so a Flags change takes effect on the next restart and one
worker never mixes two processing contracts. The managed default is on in beta
and off in production; a process that never initializes dynamic config, such
as a script, uses the same default for its `ENVIRONMENT`. Where this README
says evidence behaviour is beta-only or that production retains its existing
contract, it means this gate is off there. The gate is independent of
`scout_client_ingestion`, so rolling the Scout Client out does not change
production's Riot processing, and promoting the gate does not open client
ingress.

Flags alone decides where the Scout Client runs; there is no code-level
production denial. `scout_client_ingestion` and `scout_client_result_recovery`
default on in beta and off in production, where the managed declarations carry
a default-off exception (AI-553) until the owner-first rollout passes its
gates. `src/scout-client/access/policy.ts` is the only reader, and it asks two
questions:

- Is the flag live here at all? It evaluates the rollout's first audience,
  `{ user: ME, server: MY_SERVER }` (the owner's account and the owner's
  server), with no database access. The device routes answer this before
  pairing, authentication or reading a body, and every read of stored client
  evidence (prematch, canonical match, timeline, mastery, teammates, Clash,
  bot rosters, alias learning, archive and recovery queues) uses it as its
  gate. A Flags `false` therefore closes every path without touching the
  database, and accepted historical observations supply no enrichment.
- Is it on for this device owner? A user-targeted rule decides first, as
  before. Otherwise the flag is evaluated with `{ server }` for each guild
  where the owner has a `Player`, so a rule on the owner's server segment
  reaches every member's devices there. The guild lookup runs only once the
  flag is live.

Every rollout step keeps the owner and the owner's server, so the first
question stays true once any step is taken. The steps themselves are operator
changes in Flags, made on evidence: owner, then the owner's server, then
everyone. Existing immutable archives stay readable, and devices can still
revoke their own credentials while the client is off. Riot evidence recovery
follows its own gate above.

Check-in and observation batch also refuse a build older than
`scout-client-minimum-version` (typed config, default `0.1.0`, so every
released build is accepted). The refusal is HTTP 426 with
`{ "error": "client_upgrade_required", "minimumVersion": "…" }`, defined in
`data/src/scout-client/protocol.contract.json`. Released clients treat 426 as
an ordinary failed request and keep their outbox; current clients show the
minimum version in their status. Check-in is refused before the device records
the build, and a batch is judged by the build the device last checked in with.

### Device scopes and the desktop Explore API

A device credential holds the scopes its pairing asked for and its owner
approved: `ingest` for every capture route, and `explore` to read Explore as
the owner. `POST /api/scout-client/v1/pairings` still asks for `ingest` only
and keeps its original response body. `POST /api/scout-client/v1/pairings/v2`
asks for both and returns a match code derived from the pairing id; the
approval page shows the same code beside the requested scopes, so an approver
can tell a link someone else sent them from a request their own computer made.
Devices paired before scopes existed hold `ingest` and pair again for Explore.

`scout-client/desktop/` serves Explore to Scout Desktop as plain REST under
`/api/scout-client/v1/explore/`: `status`, `conversations/list` and
`conversations/get`, all `POST`. Each calls the function its tRPC procedure
calls. These routes accept only a `Bearer sct_…` device token, never a cookie,
and never pass through tRPC's `createContext`: a bearer path there would reach
every `protectedProcedure`, including mutations that rely on the cookie
session being the only credential. A request is checked in this order: the
`X-Scout-Desktop-Contract` version (426 below the minimum), the device token
(401), a per-device read limit (429), the `explore` scope (403
`scope_required`), then `assertExploreAccess` for the owning user, where a
failed Discord token refresh is 401 `reauthorize_required` and an outage is 503. Explore is not capture, so the `scout_client_ingestion` policy and its
production hard-disable do not gate these routes.

Runs use `runs/start`, `runs/stop`, `runs/active`, `runs/outcome` and
`runs/stream` (`explore-run-routes.ts`). `runs/start` calls
`exploreRunManager.start` with the owner's `{ userId }` and the `desktop`
surface, so a desktop turn shares the per-user Explore quota and the
one-active-run limit with the web, Discord and Voice. Start refusals come from
`classifyExploreStartError` (`explore/runs/start-refusal.ts`), which
`explore.start` maps to tRPC codes and the desktop maps to `conversation_busy`,
`quota_exceeded` (with `Retry-After`), `unavailable`, `not_found` and
`invalid_turn`. `runs/stream` answers through `observeExploreRun`, the same
observer as `/api/explore/stream`: a snapshot on attach, then live events, then
`done`, and the server lifts its idle timeout for both paths. Each device holds
at most `DESKTOP_STREAMS_PER_DEVICE` open streams in a process; one more is 429
`stream_limit`.

Answers' visuals use `assets` and `visualization` (`explore-routes.ts`).
`assets` names the Data Dragon version the server's asset bundle was built
from (`latestVersion`), which the desktop fetches card art at. `visualization`
takes `{ conversationId, messageId }`, reads that answer's stored chart through
`loadExploreVisualization` (owner-scoped: another user's answer, a question or
an answer without a chart is 404 `not_found`) and answers the PNG
`visualizationSnapshotToImage` draws, the same image Discord posts, as
`image/png`. Drawing is CPU-bound on the request path, so each device gets
`DESKTOP_RENDER_LIMIT_PER_MINUTE` (20) renders a minute on top of the read
limit; past it the route is 429 `rate_limited` before anything is read. The
contract's `nativeVisualizationKinds` names the chart kinds Discord and the
desktop draw as text instead.

The chat actions (`explore-action-routes.ts`, contract version 5) are
`explore/models`, `conversations/set-leaf`, `conversations/share`,
`conversations/revoke-share`, `attachments/upload` and `attachments/discard`.
Each calls what its tRPC procedure calls (`setExploreLeaf`,
`shareExploreConversation`, `revokeExploreShare`, `uploadExploreAttachment`,
`discardExploreAttachment`), and a conversation, message or image that is not
the owner's is a 404 `not_found`. Editing and regenerating are not routes of
their own: they are `runs/start` with an `attach` point, as on the web, so they
spend the same quota and active-run slot. Writes are also limited per device
per minute, on top of the read limit (`rate-limit.ts`): share and revoke 10,
edit, regenerate and version switching 30, image upload and discard 20, each
refused with 429 `rate_limited`. Uploads take the web's limits (PNG, JPEG or
WebP, 10 MiB, and the store's unsent and hourly caps, answered as
`quota_exceeded`); `explore/models` lists nothing while the model picker flag is
off.

`scout_desktop_explore_enabled` gates every desktop Explore route. It defaults
on in beta and production (a player opts in by pairing), so it is a kill
switch: after authentication and Explore access, it is evaluated for the
owner's user and then each eligible server, and `false` for all of them is a
503 `feature_disabled` before the body is read. Only `desktop/auth.ts` reads it.

`data/src/scout-client/desktop-api.contract.json` is the language-neutral
contract: versions, routes, stream event types, scopes and error codes. Golden
bodies in `desktop-fixtures/` are parsed by the Zod schemas and by the strict
serde types in `scout-client-core/src/desktop_api.rs`, and both suites require
a fixture for every route, error code and stream event type. Bodies are strict
in both directions, so a change adds a route rather than a field on an existing
one. The one exception is `runs/start`'s optional `gameContext` (contract 6):
a request field a client that predates it never sends, refused with a code only
a client that sent one can receive. An enum gains a member only behind a
contract version: a client declaring contract 1 reads a `desktop` conversation
origin as `web`, as a browser bundle below `explore.get` version 5 does.

#### Coach game context

A desktop turn may carry the game the player is in as `gameContext`, held to
`data/src/scout-client/coach-context.schema.json` (sections `champSelect`,
`pregame`, `live` and `postgame`). The schema is the content limit: nothing the
player cannot see in their own client, so no Riot ID or summoner name, skin,
enemy ward score, cooldown or summoner timer, or map position has a field, and
every object refuses unknown keys. Zod and the serde types in
`scout-client-core/src/coach_context.rs` both run the shared accept and reject
fixtures, and the Zod schema's JSON Schema export must equal the file.

`coach/context-policy.ts` (`projectGameContext`) is the server's gate. A
context that breaks the contract is a 400 `invalid_game_context` before any
run starts. A valid one is projected section by section: every section needs
`scout_desktop_coach`, and `live` additionally needs a player-initiated turn and
`scout_coach_live_answers`. A withheld section is dropped and the turn runs
without it. Riot's published policy does not cover answering a question the
player asked from live state, so `scout_coach_live_answers` is its kill switch.
Both flags default on in beta and production, are read for the owner and then
each eligible server, and are evaluated only for a turn that carries a context.

Player initiation is proven per route. A typed turn (`player_typed`) carries a
context only on a question the player typed (`runs/start` with a non-null
`question`); a regenerate that carries one is a 400 `invalid_turn`. A spoken
turn (`player_voice`, below) proves it from audio. Follow-up chips still need
their own proof. Every turn that carries a context, and every spoken turn,
writes a `ScoutCoachTurn` row (owner, device, conversation, run and question
ids; the initiation; a spoken turn's trigger and wake verification; the
sections sent and accepted; both flags as evaluated) and never the context or
the transcript. The row is written in the transaction that reserves the run,
so no coach turn starts without it, and the table's checks refuse a
`player_voice` row without its proof or a wake-word row the server did not
verify.

The projected context (only the sections the policy let through) is stored on
the durable run as `coach` and reaches the agent for that turn alone: a
digest rides just ahead of the question, quoting every device string as game
data, and `read_game_state(section)` returns one projected section whole. It
is never replayed with history.

#### Coach skills, options and app-started turns

Four skills ride on the context. `champ-select-coach`, `pre-game-plan` and
`in-game-coach` sit under the `live-game` capability, which is enabled only for
a turn whose projected context is non-null; `game-review` also covers a
`postgame` section. Each states the content limit: nothing the player cannot
see in their own client, so no enemy cooldown or summoner timers, no fog
inference and no hidden champion-select identities. Champion-select advice is
two to four `coachOptions` (a label and a one-line rationale each), a nullable
field of the answer that every surface renders: web option cards, desktop chips
and a compact Discord list. Desktop contract 7 adds it to `conversations/get`;
the server leaves the key out for an older client, and the terminal stream
event never carries it.

`runs/start-app` is the one route on which Scout starts a turn itself, for
champion-select advice when a pick or ban changes and for the plan at the first
`InProgress`. It takes an initiation (`app_champ_select` or `app_pregame`), the
client's `gameKey` and exactly the section that initiation names, never
`live`, and the server words the question. It allows 4 champion-select turns and
1 pre-game turn per game key, counted from `ScoutCoachTurn`. These are
public-tier features behind `scout_desktop_coach`; they do not read
`scout_coach_proactive`.

#### The in-game profile

Every coach surface shares one execution profile (`coach/execution-profile.ts`).
A turn whose projected context is champion select or a live game, typed,
spoken or app-started, runs it: `gpt-6-luna` at low reasoning effort, six
steps and 1,200 output tokens; a pre-game plan or a post-game review runs the
Explore settings. `gpt-6-luna` is the catalog's cheapest tool-calling,
structured-output model, described as the fast GPT-6 tier for bounded
companion conversations, and Explore's own default. Effort is the
`reasoningEffort` parameter of `withExploreSpend`. An in-game run is reserved
`quotaExempt` and admitted by its own allowance instead of Explore's question
windows (`IN_GAME_COACH_QUOTA_RULES` in `temporal/durable-quota.ts`, counted
from audit rows whose champion-select or live section was accepted), sized for
abuse protection so a long game is never cut off; the active-run limits and the
spend ledger apply as for any turn. An answer records its model and effort as
`generation` (`low` in game). A reader that predates `low` (an `explore.get`
bundle below version 6, a desktop client below contract 8) is sent such an
answer without its provenance (`withoutUnknownEffort`) rather than a value it
would refuse.

#### Spoken coach turns

`POST /api/scout-client/v1/coach/voice/turns`
(`scout-client/desktop/coach-voice-routes.ts`, desktop contract 8) answers one
spoken question. The body is the trigger (`wake_word` or `push_to_talk`), the
conversation, an optional `gameContext`, and one finished utterance as a
base64 16 kHz mono 16-bit PCM WAV of 200 ms to 15 s; there is no text field.
The answer is an event stream of the contract's `voiceTurn` events:
`transcript`, `run`, `answer`, `audio` (24 kHz PCM chunks), `error` and a final
`done`.

The server proves the player asked: it transcribes the audio itself
(`transcribeVoiceQuestion`), and a `wake_word` turn must open with the wake
phrase in that transcript (`verifyWakeTranscript` with `VOICE_WAKE_PREFIXES`,
the gate Discord voice uses), which is stripped before the question starts a
durable Explore turn on the `voice` surface, so the agent also writes a spoken
summary. The coach policy treats `player_voice` as it treats `player_typed`.

Before the stream opens the route refuses, as typed errors: no device or
`explore` scope, `scout_desktop_voice` or `scout_desktop_coach` off
(`feature_disabled`; both default on), more than ten voice turns a minute from
one device (`rate_limited`), a body or utterance outside the contract
(`invalid_request`), a context that breaks it (`invalid_game_context`), and a
deployment with no voice credential (`unavailable`). The credential is the
one Discord voice uses: the pod's LLM gateway virtual key
(`LLM_GATEWAY_URL`, `LLM_GATEWAY_API_KEY`), with speech-to-text and
text-to-speech sent to the gateway's OpenAI route and tagged
`X-LLM-Caller: <LLM_GATEWAY_CALLER>-voice`. Without a gateway it falls back to
`VOICE_OPENAI_API_KEY` or `VOICE_OPENAI_API_KEY_FILE`. After
the stream opens, a wake phrase the server did not hear, a spent allowance or
quota, and a failed answer are `error` events. Transcription and speech are held in the Explore spend ledger before the
provider call and settled or released afterward (`reserveExploreAudio`,
`settleExploreAudio`, `releaseExploreAudio`); a provider budget refusal is a
`budget_exhausted` event.

The post-game review is the one coach turn no client can start.
`scoutCoachReviewWorkflow` (`packages/temporal`, started idempotently as
`scout-<stage>-coach-review-<owner>-<matchId>`) runs once a game's
`live_game_recording` upload, its resolved match evidence and its archived
canonical match document all exist, and whichever arrives second starts it:
`consumeLiveGameRecording` on ingress and `projectResultEvidence` for the
result, with the one-minute ingestion reconciliation
(`reconcileCoachReviewStarts`) starting any the triggers missed. The archived
document may be complete or a frozen end-of-game record
(`coach/review-match.ts`); an end-of-game record is archived only after its
deadline froze it, so the review never pre-empts a history bundle that arrives
in that window. `coach/review.ts` re-checks both, the
owner's `scout_desktop_coach` flag and Explore access, and only then starts one
durable Explore turn under the existing quota and spend ledger. A recording
counts as the owner's only when one of the owner's devices uploaded it, from a
League client signed in to a Riot account the owner verified, and that account
played the resolved match; a game the owner did not record never gets a review.
The turn runs the Explore settings, the `game-review` skill and the
`app_postgame` initiation (`COACH_SERVER_INITIATIONS`, deliberately outside
`COACH_APP_INITIATIONS`, so `runs/start-app` and the desktop client do not know
it). It carries only the `postgame` section, never `live`: the recording is
post-game data, not fed through the live gate. The result is a
`ScoutCoachArtifact` row (kind `review`: `pending`, `ready`, `declined` for an
Explore quota or spend refusal, or `failed`) naming the Explore conversation,
and the desktop reads it with `POST coach/reviews/get` (desktop contract 9),
by `matchId`. Since contract 12 it may send `gameId` instead, for a game the
client's match history never lists (an end-of-game-only game): the route names
the match from the caller's own accepted observation of that game
(`readCoachReviewByGame`), never another owner's, so a game id this owner did
not capture answers `not_found` like a game with no review.

#### Proactive coach triggers (beta only)

`coach/triggers` is the one route on which Scout starts a turn from live
state. Riot's published policy prohibits unprompted alerts from live game
state, so production refuses it with `feature_disabled` before reading the body
or any flag (`coach/proactive-policy.ts`), and `scout_coach_proactive` is also
on the production hard-disable list in `configuration/flags.ts`. Elsewhere the
turn needs `scout_desktop_coach`, `scout_coach_live_answers` and
`scout_coach_proactive` for the owner; the flag is on in beta and recorded as
a production default-off exception (AI-558).

The body is a trigger kind (`enemy_item_spike`, `enemy_fed`,
`damage_profile_shift`, `healing_threat`, `death_streak`), the detector's
scoreboard evidence, and the live snapshot it fired on
(`data/src/scout-client/coach-trigger.schema.ts`); there is no free text. The
server checks the evidence against the snapshot, words the question itself
(it begins "Scout noticed", which is how the agent offers the
`coach-proactive` skill), and projects the snapshot through the coach policy
as initiation `app_proactive`, which carries `live` and nothing else. The turn
runs the in-game profile and spends the in-game allowance, not Explore's
question windows: its projected `live` section selects both
(`coachRunSettings`), and its audit row counts toward
`IN_GAME_COACH_QUOTA_RULES`. It writes its `ScoutCoachTurn` row like any coach
turn. In the same transaction it writes a `ScoutCoachTriggerReceipt` under a
per-owner advisory lock (`coach/proactive-triggers.ts`): the same event (kind
plus a server-derived window, unique per owner and game) is admitted once and a
retry answers `duplicate`; admitted triggers are at least 90 seconds apart per
owner and at most 10 per game, answered `rate_limited` otherwise.

`coach/triggers/speech` (desktop contract 11) speaks a proactive answer for a
beta build whose player has voice conversation mode on and not muted. It is
held the same way: production refuses it before reading anything, and
elsewhere it needs the three proactive flags and `scout_desktop_voice`. It
also counts against the device's voice write limit. The body is a run id
alone. The run must be a succeeded `app_proactive` turn that the calling
device started for its own owner (its `ScoutCoachTurn` row says so). The
server speaks that turn's saved answer, its spoken summary if it has one,
otherwise the answer with Markdown marks removed, and refuses one longer than
600 characters. Speech goes through `scout-client/desktop/coach-speech.ts`,
shared with spoken turns: the owner's audio allowance is held before the
provider is called and settled at the speech's real length. The answer is PCM
chunks in the voice turn's speech format.

### Raw observation archive

Every persisted Scout Client observation is a durable S3 archive job, including
quarantined observations, partial results, Clash entities and evidence superseded
by Riot. Admission commits the credential-scrubbed payload and original envelope
to Postgres before acknowledging it. The existing Temporal ingestion
reconciliation activity drains bounded pages of 100 archive jobs with four
concurrent uploads. Archival is independent of result normalization, per-user
enrichment flags, and canonical match selection. While `scout_client_ingestion`
is off in Flags, this worker neither reads nor writes the client archive queue.

Objects use `scout-client/observations/YYYY/MM/DD/<device>/<observation>/<sha256>.json`
in the configured private bucket. Each versioned document contains the payload,
received envelope, device ID, receipt time and ingress body digest. The object
digest describes the scrubbed archive bytes; the ingress digest describes the
original submitted observation. Unknown payload fields remain intact. Existing
rows without an original envelope are labelled `legacy_record`; their stored
metadata is frozen when first claimed, rather than presented as received fields.

The observation row itself is the transactional outbox, so every older row
without `rawArchivedAt` is also eligible for backfill. Conditional puts cannot
overwrite an object; a retry verifies an existing object's bytes before
checkpointing its key, SHA-256, size and completion time in Postgres. A failed
upload or crashed worker leaves retryable work. Deadlines order retries fairly
alongside new arrivals, with no attempt cutoff. Archive failures remain visible
and do not prevent evidence recovery or ordinary Riot downtime reconciliation.
Postgres retains payload copies for current readers and projections. The raw
observation archive is evidence, separate from canonical match/timeline/prematch
objects and their derived report-lake relations.

The application Riot SDK also commits every successful JSON response to
`RiotPayloadCapture` before endpoint validation, including unknown or invalid
payload shapes. Its injected capture hook leaves the SDK independent of Scout
persistence. Credential-scrubbed, versioned documents retain endpoint metadata
and raw JSON; request headers and API keys are excluded. Non-success responses
and responses that cannot parse as JSON are not captured by this hook.
The durable archive worker uses the same immutable-object primitive as client
archival, under `riot/observations/YYYY/MM/DD/<capture>/<sha256>.json`.
Valid match captures publish normalized result and Clash evidence independently
of canonical selection. Both capture and draining follow the evidence-recovery
gate, so they stay off in production.

The League client names every player by a 36-character UUID — in the
current-summoner profile, lobbies, match history, end-of-game blocks, and
replay files alike. Riot's API names them by a 78-character PUUID encrypted
per API key, which is what every `Account` row and every Riot-sourced record
holds. The two never compare equal, so client data joins to nothing until it
is translated.

`LeagueIdentityAlias` is that translation (`scout-client/identity-alias.ts`).
An alias is learned by resolving the Riot ID a payload states beside a UUID
(`gameName#tagLine`, present in the profile and in match-history identities)
through account-v1, once per player, and cached for good. Ingress learns
every alias a batch can teach before checking it, then:

- translates the observer before the ownership check, and stores the PUUID in
  `localPuuid` with the UUID beside it in `localLcuUuid`;
- leaves the stored payload as sent — it is the evidence — except for
  credential-named keys (`withoutScoutClientCredentials`, driven by the shared
  contract's `credentialKeyFragments`), which an older client still sends and
  which are never stored or read; the idempotency digest covers the observation
  exactly as sent, so a retry still matches its first copy;
- hands a translated copy of that payload to the quarantine checks, lobby
  binding, and match dispatch.

Every later reader of a stored payload translates its own copy the same way
(`withRiotIdentities`): canonical match selection, replay provenance and the
replay container check, and local mastery. A UUID with no alias is left as it
is, so an unresolved player fails to join rather than joining wrongly.

A canonical match or timeline the client built states who each participant
row names (`participantKind`, `data/src/league/participant-identity.ts`):

- `player`: a Riot PUUID in `puuid`, the only kind that carries one;
- `bot`: `puuid` is `null`. Every bot shares the zero UUID, so the bundle
  converter pairs a bot with its end-of-game row by team and champion, and
  refuses a game where that is ambiguous;
- `unresolved`: a player whose UUID has no alias yet. `puuid` is `null` and the
  UUID is kept in `leagueClientUuid`, so a rebuild after the alias lands
  resolves the player.

`metadata.participants` lists the players' PUUIDs only, so competitions,
Dares, Hall of Fame and challenges skip the rest without change. Riot
documents never state a kind, and a Riot participant without a 78-character
PUUID fails validation as a broken contract: Scout does not guess how
Match-V5 encodes a bot. The observer must still be a resolved player. The
report lake stores every participant, with its kind in
`matches.participant_kind` and a `NULL` `puuid` for anyone but a player.

A client can claim any Riot ID for a UUID; ownership is still checked against
the device owner's accounts. An alias whose PUUID is the reporting owner's
own is `ownerVerified` and replaces an unverified one, so a player's own
client corrects anything another client's payload taught. Outcomes are counted
in `scout_client_identity_aliases_total{outcome}`.

### Client-sourced matches and their timelines

#### Scoreboard-backed reports

A terminal end-of-game scoreboard can be sufficient for a report without
being a complete Match-V5 payload. The client result adapter joins accepted
gameflow metadata from the same device, platform and game, validates outcomes
and observer membership, and publishes into the shared result registry.
Unknown lobby creation and participant numbers remain null. Original receipt
time decides admission before reconciliation delays; observed completion time
is used when lobby creation is unavailable.

Converter upgrades advance the recovery version so previously completed
observations are revisited through the same validation and admission gates,
preserving their raw payloads and permanent discovery decisions. Every selected
observation runs its applicable projections before match-level completion is
rechecked; a standing sibling result cannot skip the new projection pass.

Ingestion reconciliation resolves report-ready evidence through the same
Riot-priority result policy. With evidence recovery enabled (beta), a Riot 403
for a match or timeline is Riot's definitive answer, not a bug: the evidence
readers tell the Riot caller to expect it, so it is logged and counted in
`riotApiErrorsTotal` but never sent to Errors, and it does not block
independent client evidence. Contract failures still throw; production retains
its existing forbidden-read reporting. When Riot answers 403, every client
source read empty, and the admission is older than the two-minute timeline
recovery window, history recovery stamps `recoveryAbandonedAt` and
`recoveryAbandonedReason` and stops selecting the row. A 404 can mean Match-V5
has not published the game yet, so it retries, unreported, and is abandoned the
same way only seven days after admission. A timeline is abandoned only once it
is the row's sole open work. Outages, timeouts and skipped reads carry no
definitive answer and stay retryable. An accepted post-game
observation for that match received or revalidated after the decision makes
the row due again; an attempt that still cannot complete it abandons it again
past that evidence, and one that resolves clears the stamp. Errors groups
every kept `RiotHttpError` by status and endpoint template rather than by
match or player id. API-supported games retain the same two-minute
source grace as complete client matches, measured from original discovery;
games known to withhold results do not wait. Freshly resolved full evidence
participates immediately, before its independent archive projection completes.
`MatchReportSnapshot` freezes the normalized result and registered audience
before recovery reconciles notification intents. Delivery renders the Discord
attachment from prepared report data. The scoreboard renderer requires the facts displayed
by the existing Classic report, including loadout and both sides' statistics.
It never manufactures objective, rune or Match-V5 fields to satisfy another
consumer's schema.

A snapshot does not create a full processing observation, advance a Riot
cursor, settle markets, award progression or finalize a custom game. Those
operations retain their complete-match requirements. Live report intents also
require permanent FULL admission. Historical scoreboards keep the frozen
result and produce no images or settlement announcements. Failed intent
reconciliation retries from the frozen snapshot even if source lookup rows
later disappear. This path is off in
production twice over: client scoreboards need `scout_client_ingestion`, and
freezing or reading a report scoreboard needs the evidence-recovery gate.

#### Complete client matches

A post-game bundle carries the League client's full `games/{id}` — every
participant — beside the end-of-game block, and its `game-timelines/{id}`.
`canonical/lcu-match.ts` converts the first two into a Match-V5 match and
`canonical/lcu-timeline.ts` the timeline into a Match-V5 timeline, both tagged
`dataVersion: "local-1"`. What the League client doesn't report stays absent
rather than appearing as a zero: `gameName`; rune stat shards (`perks.statPerks`,
so the Explore loadout shows no shard list); item, skill and ward events;
per-frame champion and damage stats; gold per second; and crowd-control time.
`championName` is the champion key for the stated ID (`MonkeyKing`), since the
end-of-game block's own value is the display name (`Wukong`). The League
client stamps every timeline event with every field, so each event type keeps
only the fields Match-V5 gives it. A "first" objective the payload doesn't state
is derived only when provable — from kill counts, or the timeline's first kill
when both teams took one — and a match whose required "first" can't be proven
is refused.

#### End-of-game records

A client that serves no match history for a game (common for League Classic)
uploads only the end-of-game block. `canonical/eog-match.ts`
(`convertEndOfGameMatch`) builds an `EndOfGameMatch` from it and the same
device's latest earlier gameflow session, tagged `dataVersion: "local-eog-1"`.
It is not a Match-V5 document: `CanonicalMatch = RawMatch | EndOfGameMatch`,
and a consumer opts in to the union. `matchCoverageOf` reads `complete |
end_of_game` from the version, as `matchDataSourceOf` reads the source.

- Stated: every participant stat, item, spell, rune and detected position; the
  win; queue and map (from gameflow); platform; duration, end, and start (end
  minus duration).
- Derived from player stats: champion, baron and dragon kills are team sums,
  and tower and inhibitor kills are the other side's stated losses, since a
  player's own count misses minion kills. First blood and first tower come
  from player flags. Other firsts are set only when one side took any.
- `null`, never zero: `participantId`, `gameCreation`, `gameVersion`, bans
  (unless gameflow states them, which no beta capture does), Rift Herald,
  Voidgrub and Atakhan objectives, feats, any undecided "first", and the
  timeline.

`resolveCanonicalMatch` (`evidence/matches.ts`) prefers a complete match,
Riot's or a bundle's. It falls back to an end-of-game record only after its
deadline, `scout-client-end-of-game-deadline-seconds` (default 360, sized
from beta's bundle lag), and only once Riot definitively lacks the game or
never publishes its queue. Disagreeing records are a conflict and produce no
record. The pick is frozen in the same `ScoutClientCanonicalMatch` row as a
bundle, and never upgraded. Stored-match readers (the archive, competitions'
S3 query, lake rebuild, Explore review, showcase, scripts) parse
`CanonicalMatchSchema`, and the lake writes the record's rows with
`coverage = 'end_of_game'`.

The producer is the ordinary client dispatch (`scout-client/end-of-game/dispatch.ts`,
merged into ingress's selection). An accepted end-of-game-only upload that
converts with its device's earlier gameflow session becomes a dispatch item
whose `readyAt` is the upload time plus the deadline (never
before Riot's first refusal); `endOfGameEvidenceReadyAt` decides both that
and the resolver's eligibility, so the match starts when it can freeze. A
bundle for the same game merges onto the same item with its earlier `readyAt`,
and intents are keyed by match and channel, so the game posts once whichever
record, or the scoreboard report, came first. The per-match Activities resolve
`resolveCanonicalMatch` through `match-context.ts`; a `pending` answer retries
the Activity and a `conflict` fails the match for review. Evidence preparation
pins the record's timeline missing instead of waiting, a managed custom game
with only a record goes to review (its result needs the complete match), and
history recovery abandons the record's timeline at once. No Workflow command
changed. The dispatch runs only behind `scout_client_ingestion`, which is off
in production until its owner-first Flags rollout.

Effect consumers either work on the record or refuse it with a typed outcome,
never a failure:

- Competition criteria, Hall of Fame records, and the Classic, standard and
  ARAM report builders read participant stats, queue and win, so they run. The
  reports render without timeline charts; rank history dates the game by
  `canonicalMatchCreatedAt`.
- A challenge rule flagged `timelineRequired` skips the game when its revision
  is prepared; the other rules run.
- A Dare is judged on the game only if its contract reads no column the record
  leaves `NULL` (`END_OF_GAME_NULLABLE_LAKE_COLUMNS`) and no timeline or ban
  relation (`dareEndOfGameEligibility`). Otherwise the game is ineligible: no
  evidence is captured for it, and the lake relations leave it out.
- A duel game bound to the record goes to review ("no timeline to judge a duel
  objective"). Effects that need Riot's whole document take `completeMatchOf`,
  which is `null` for the record.
- Explore's `review_match` gives the record its own scoped review
  (`explore/analysis/end-of-game-review.ts`): the asker's end-of-game stats,
  the roster's totals, each team's stated objectives, and checkpoints of the
  asker's own level, KDA and CS from their `live_game_recording` when their
  device uploaded one. It is labelled `coverage.record: "end_of_game"` and
  `riotTimeline: false`, marks every null fact `unknown` instead of zero, and
  is only for a player in the game: when none of the asker's verified or
  tracked accounts played, it refuses. The `game-review` skill forbids
  timeline claims (laning-phase gold diffs, objective timing, death positions)
  on such a game. The match card applies; the loadout card does not, since it
  keys its build path on participant numbers.

#### History records

A game the client did not witness end — an ARAM: Mayhem game played before
the app was installed, or while it was closed — reaches the server only as the
history bundle the client's history sweep uploads (`matchHistory` plus, when
served, its `timeline`; no end-of-game block, replay or witnessed timing).
`canonical/history-match.ts` (`convertHistoryMatch`) builds a `HistoryMatch`
from it, tagged `dataVersion: "local-history-1"`, and `matchCoverageOf`
reads `history`. `CanonicalMatch` is `RawMatch | EndOfGameMatch |
HistoryMatch`.

- Stated: the row's completion marker (`endOfGameResult: "GameComplete"`,
  required), creation time, duration, version, queue, map, teams with their
  bans and objective totals (derived as in the bundle converter), and each
  player's stats, items, spells and runes.
- Derived: the start is the stated creation and the end is creation plus
  duration, since the row states neither.
- `null`, never zero: `HISTORY_UNSTATED_PARTICIPANT_FIELDS` (pings, casts,
  time played and dead, a player's own baron and dragon kills and the other
  Match-V5 fields the row lacks). Their lake columns are
  `HISTORY_NULLABLE_LAKE_COLUMNS`; readers that need a per-minute
  denominator read `PLAYED_SECONDS_SQL`.
- Arena is refused, since Riot publishes it, and so is a one-player list row.

`resolveCanonicalMatch` reaches a history record last: only when there is no
complete match and no end-of-game record, only for a game admitted
`HISTORY_ONLY`, only when Riot refused it (403) or never publishes its queue,
and only after the same deadline as an end-of-game record, so a witnessed
record for the game, from any device, takes precedence. Copies carrying a
timeline are preferred; disagreeing copies are a conflict. The pick is frozen
in `ScoutClientCanonicalMatch` like any client record (device and owner follow
from its observation) and never upgraded.

A history record is history-only and drives no effects: history recovery
archives it, commits a `HISTORY_ONLY`/`silent-backfill` observation and stages
its lake rows, renders no report and mints no intent, and abandons it as
`history_record`. It is never effect-eligible, so Dares, progression and the
Hall of Fame never read it (the Hall throws on an unstated record statistic as
a broken contract), and no coach review starts. Explore's `review_match`
refuses it by name; its scoreboard is queryable like any other game, and it
appears in web match history. Competitions' S3 scan counts it, as it counts
every silent backfill, since its criteria read only the win and the champion.
Migration `20261122020000_scout_client_history_record_reopen` reopened
history-only admissions abandoned as `riot_match_*` before the record existed.
Migration `20261122030000_scout_client_witnessed_unrecorded_history_only`
re-admitted witnessed games live processing could not record (Mayhem bundles
refused before lane `NONE` read as "no position") as history-only
`late-discovery`, only where no live effect had run, so they are recorded
silently rather than posted weeks late.

Timeline selection is independent of result selection. Riot supplies its
timeline when available; accepted client timeline observations can fill a
missing timeline even for a Riot result. Participant IDs must identify the
same players in both artifacts. In beta, live processing persists a two-minute
timeline deadline and waits with Temporal timers. Expiry pins explicit missing
coverage and lets processing continue. Storage failures retry instead of
becoming missing data. Late timelines enrich historical coverage but cannot
change completed effect calculations. Once a timeline has been archived,
processing retries use those pinned bytes. Production retains its existing
required-timeline retry contract.

### Partial local results

`canonical/local-result.ts` maps complete terminal history rosters into the
domain `GameResult` contract without requiring EOG, timing or aliases for
every opponent. Riot PUUIDs, local UUIDs, bots and unresolved identities remain
distinct. Missing statistics are null; explicit zeroes remain zeroes. A list
row, inconsistent game identity or conflicting team outcome is not a result.

`game-results.ts` keeps the owner index in `ScoutClientGameResult`; both adapters
publish normalized results into `MatchResultEvidence` with foreign keys to the
original observation or raw capture. The shared result resolver
exposes owner-scoped scoreboards through `scoutClient.results`, and supplies
tracked-player Clash sightings without dispatching financial or progression
effects. The query pages games and loads all their evidence, returning resolved
results and explicit conflict identities. The paired-client history page renders
these scoreboards even when a full graphic report lacks inputs. Disagreeing
client outcomes remain unresolved; Riot can resolve them. An already-archived
match pins the published scoreboard; late observations remain evidence. These
partial results do not masquerade as Match-V5 inputs to the graphic report pipeline.

The existing Temporal ingestion-reconciliation activity also reprojects one
bounded page of client evidence. Quarantined evidence is rechecked against the
same ownership, authenticated-version, observer and timestamp gates. Successful
acceptance records the previous reason in an audit row; new aliases can make
old evidence attributable without replacing its body. Per-observation version,
attempt time and completion checkpoints survive worker restarts. Failed rows retain a retry
deadline and do not starve the page. Missing routing metadata is derived only
from the verified observer's registered accounts. Raw payloads and their
idempotency digests remain unchanged.

### Replay files

`scout-client/replay-upload.ts` accepts a `.rofl` only after the container
check (`replay/container.ts`) ties it to evidence: its SHA-256 matches the
declared digest, its player is the uploader's (through the alias table), and
its build is the observed match's. Builds are compared part by part as numbers,
because a replay header zero-pads the revision (`16.19.823.0722`) where the match
states it bare (`16.19.823.722`).

The chunk table is read as each chunk's 17-byte header (id, next id, kind,
uncompressed and compressed sizes) followed by its body. From patch 16.21 a
one-byte tag, always `4` so far, sits between the two; the header's own game
version decides which layout applies. A player who left carries the result
`LeaverFail`, which matches evidence as a loss. `replay/container.test.ts`
checks both against `patch-16.23-remake.fixture.json`, a minimized and
redacted real replay. A container rejection is `REJECTED` and final; when the
validator itself was wrong, a data migration returns those rows to `FAILED`
so the next offer asks for the file and checks it again.

The verified file is then streamed to object storage. The shared S3 client
(`storage/s3-client.ts`) checksums only when an operation requires it; the
SDK's default per-request checksum cannot hash a streamed body and failed every
replay upload. A failure that isn't a typed rejection is recorded on the
artifact's `lastError` with its own message, and the upload is `FAILED`, which
the device retries; a `REJECTED` upload is final.

Replay evidence is joined by platform and game ID. Client and archived evidence
are consulted independently, with the archive pinning an existing fingerprint.
A bare ID that resolves to multiple platforms remains deferred. New artifacts
retain the verified platform and use it in their object-store key; legacy
artifacts retain their original keys and unqualified metadata.

### When a client payload becomes the match

Native observations and Riot discovery share one post-game dispatcher. New
Riot discoveries signal at most 100 matches at a time in game-end order and
wait for every match's acknowledgement before closing the poll. The internal
signal validates each item independently of the native HTTP batch limit, so
older recorded discovery signals containing more than 100 matches can replay
and drain. A replay patch preserves the original single signal for discovery
histories recorded before chunking.

Riot gets two minutes of first refusal: ingress dispatches a client post-game
with `readyAt` two minutes out, and `readLocalCanonicalCandidates` marks each
observation eligible only from then. A game Riot will not publish under its
live id — a user-created custom lobby, live Clash (published later under a
different Match-V5 id, see below), or a queue `queue-post-match.ts` marks
`never` — skips the wait (`queueResultSource`, `riotWithholdsMatchResult`). Tournament
games are published under their own id, so they wait. Both sources are read
independently and Riot wins when it does publish under the same id. A payload must field at least two sides, so an old client's
one-player history row is never published as the match.

In beta, `advanceMatchCursor` requires live eligibility and actual listing by
Riot, independently of the selected result source or queue. A client result
alone cannot establish a polling anchor. A subsequent Riot discovery records
that listing and can advance the anchor even after client processing completed.

A gameflow session that names the game's teams is checked for its observer like
a lobby, since it binds customs and duels just as surely. A bare phase and a
live game frame are exempt; the Live Client API names players by Riot ID only.

### Clash brackets from the client

Riot's Clash-V1 API publishes schedules, teams and registrations but never a
bracket or a result. The `clash-snapshot` schedule owns `ClashTournament`,
`ClashTeam` and `ClashRegistration`, and replaces them wholesale on each run,
so client data is never projected into them. `league/clash/client-clash.ts`
reads independently addressed roster and bracket entities instead. Current
views use a freshness window; history reads retained entity projections per
tournament, each pointing to its accepted observation. Joins require the
same platform and compatible tournament/bracket identity. Opponent rosters
enrich names without replacing the player's roster. A bye requires explicit
evidence, and an unknown winner does not become a loss.

An explicit single-game bracket link can acquire its outcome from a completed
tracked-member game. Riot takes precedence over client results; contradictory
client outcomes remain unresolved. Multiple linked games do not imply a series
winner. Unknown tournament IDs stay unknown; observation-week buckets retain
their evidence across weekends without assigning a cup identity.

The projection fills two gaps:

- the Clash page's bracket section (`clash.roster` returns `brackets`);
- the prematch banner, for a side Riot has no registration for. Its team comes
  from the client's roster, and the opposing team from the roster's undecided
  bracket match.

The LCU shapes (`data/src/scout-client/lcu-clash.schema.ts`) were written
before a Clash window could confirm them. Every field is optional, and an
unrecognised payload projects to nothing rather than failing. Beta has
captured Clash summary, player, tournament and history resources, but no
roster or bracket payload yet, so those two shapes stay unconfirmed.

### One identity per Clash game

Spectator and the client share a live Clash game id; Match-V5 never serves
it and later publishes the finished game under a different id.
`ClashGameIdentity` records the live id as canonical when a queue 700/720
prematch is archived or a client post-game arrives, with a fingerprint of
platform, queue and the ten sorted `team:champion` pairs
(`league/clash/identity.ts`).

When Riot discovery lists an unadmitted Clash match, `league/clash/alias.ts`
looks up that fingerprint within 30 minutes of its `gameStartTimestamp`
(the measured Spectator-start and prematch-archive gaps; see
`CLASH_ALIAS_WINDOW_MS`) and records the Riot id as the identity's alias.

Exactly one id per game is processed. `processingMatchId` is set once, by a
conditional write on the identity row that both ingress paths make: a client
post-game (dispatch or result projection) claims the live id, and Riot
discovery claims its own id in the statement that records the alias. The row
lock orders concurrent claims; an unowned game with client evidence or a
pipeline run from before the claim existed goes to the live id.

- the live id owns the game: Riot's id is admitted `HISTORY_ONLY` with reason
  `clash-alias` and dropped from discovery, so it has no pipeline run, report
  or lake row. Its captured payload stays as evidence;
- Riot's id owns the game: Riot's match is processed normally, and a later
  client post-game starts no run and takes no admission;
- no identity matches: Riot's match is processed normally.

Sightings, history and bracket results resolve through the alias, so one game
is one history row; rows written under an alias before it was known are merged
into the live game's row by the `clash-snapshot` backfill. `clash.history` and
bracket rounds link whichever id has a processed match page, and nothing when
neither does.

### Prematch coverage

`evidence/prematch.ts` reads Riot Spectator and fresh accepted gameflow
evidence independently. Riot owns its reported game facts. A unique matching
team/champion/spell slot of a bot can gain its display data from the client.
A null-PUUID slot is never unmasked, except the paired observer's own account:
Riot forbids identifying players the game deliberately hides, so every other
hidden slot stays anonymous even when the client roster names it. A complete
started client roster can still supply a game Spectator did not return.
The adapter joins separate champion selections to roster players only by a
unique internal name and matching champion; stated roster fields take precedence.
Missing required display fields, stale observations, terminal sessions and
champion select cannot create a prematch. Discovery and capture use the same
resolver and existing game-scoped workflow, so this creates no second
notification path.

`scout-client/prematch-coverage.ts` measures misses: over the last day (less a
15-minute grace), `scout_client_observed_games{game_kind}` counts games a client
reported in progress and `scout_client_games_without_prematch{game_kind}` those
with no `raw-archive-prematch` receipt. `game_kind` is the shared classifier's
queue type, or `unknown`; a failed sweep publishes -1 under `sweep_failed`.

### Provenance

A client-sourced match is read like a Riot one everywhere; where it came from
travels with the bytes. Every match and timeline built from client data has
`metadata.dataVersion` `SCOUT_CLIENT_DATA_VERSION` (`local-1`; Riot's is `2`),
stamped by the converters and by `parseLocalCanonicalMatch` whatever a payload
claimed. `matchDataSourceOf` (data package) derives `RIOT | SCOUT_CLIENT` from
it, so the S3 object metadata (`source`) and the lake's `matches.data_source`
column agree with the stored match and rebuild from it. In the database,
`MatchObservation.matchDataSource` records the same source, set from the
selection row (`ScoutClientCanonicalMatch`) when the observation commits.

The client bundle a match was converted from is archived beside it as
`client-bundle.json` (artifact kind `client_bundle`, receipt
`raw-archive-client-bundle`) by the match pipeline's archive step, gated by its
own receipt so a retry still archives it. It is evidence, not lake input:
`LakeArtifactKind` excludes it, so it has no staging receipt and is never
reported as lake backlog.

`scripts/s3/scout-client-fixtures.ts` turns an archived bundle into a redacted
fixture, `testdata/lcu/lcu-postgame-<name>.json`, shaped like
`lcu-postgame-ranked.json`. It strips credentials with
`withoutScoutClientCredentials`, then maps every player to a stable fake UUID,
`PlayerN` and `TEST`, and refuses to write if a real identity survives. Run it
through the service-account wrapper:

```bash
scripts/onepassword/with-service-account.sh bun run \
  packages/scout-for-lol/packages/backend/scripts/s3/scout-client-fixtures.ts \
  --bucket scout-beta --aws-profile seaweedfs \
  --match-id NA1_5663121007 --date 2026-10-18 --name classic
```

`--date` is the `games/YYYY/MM/DD/` partition of the match. Pass
`--observation-key` to read the raw archived observation instead of the bundle.

## The prematch path

The `prematch-*` modules serve `scoutPrematchDiscoveryWorkflow` and
`scoutPrematchGameWorkflow`, and they are shaped differently from the
per-match core on purpose.

There is no resume-point read, because there is nothing for one to answer: the
pipeline-state aggregate hangs off `MatchObservation`, and a live game has not
been observed yet by definition. The per-game Workflow has one phase instead of
four, so its replay gate is the receipts themselves — the archive's inside the
door (below), the lake projection's inside `archivePrematchSnapshot`. There
are also no stage receipts here: those exist so a resumed run can gate a phase
whose evidence it cannot reconstruct, and the two evidence-bearing receipts
this path writes already answer exactly the question it asks.

### Prematch detection and maintenance

The `prematch-poll` Schedule starts `scoutPrematchDiscoveryWorkflow` every
30 seconds in every stage, with a `SKIP` overlap policy and a one-minute
catch-up window: a poll that outlives its interval drops the tick behind it,
and a tick the server missed by more than a minute is not replayed. Each poll
detects live games, starts one `scoutPrematchGameWorkflow` per game, and
then runs `runPrematchMaintenance`
(`src/temporal/prematch/prematch-maintenance.ts`): Dare accept-window expiry
and callout refresh, and live roster retention. Discovery records one
`prematch_detections_total{status}` sample per probed account (`game`,
`idle`, `filling` while a new game may still gain players, `unreadable`). A scan asks
about at most 50 accounts, longest unchecked first, and marks them in
`Account.lastLiveCheckedAt`. That time is the live scan's own:
`lastCheckedAt` belongs to the finished-games pass, and sharing it let a pass
that kept up mark quiet players as checked before the scan reached them. The maintenance tail's retired
`scout-v2-prematch-maintenance` gate is deprecated.

Notification intents are keyed `prematch-discord:<matchId>:<channelId>`, a
delivered or `unknown-delivery` intent is never redriven.

The consumer live view reads `listLivePrematchGames`
(`src/temporal/prematch/prematch-reads.ts`): `raw-archive-prematch` receipts
younger than `LIVE_GAME_TTL_MS` (three hours,
`src/temporal/prematch/prematch-intents.ts`), minus games the report lake
already holds, with each roster read from the archived spectator snapshot.

### The live roster

`archivePrematchSnapshot` also writes one `LiveGameRoster` row per captured
game (`src/live-roster/`), after the notification intents so a roster fault
(reported to Errors, never thrown) cannot hold back the announcement. It holds
the ten participants as the spectator payload named them: Riot ID, champion,
summoner spells, keystone and trees, an inferred lane (null when the lobby is
not unambiguous), the Solo/Duo rank Scout already held (never fetched at
detection; null when none), and `isTracked`. First capture wins; a replay
changes nothing. Arena lobbies are not recorded.

The game Workflow then runs `recordLiveRosterRecentForm` on the `background`
queue behind the `scout-v2-prematch-live-roster` patch. For each untracked
participant with an identity it reads their last five ranked games and their
Solo/Duo rank at `backfill` priority, through a client with no payload capture,
and stores a summary on the row (games and wins, current streak, games on the
champion they are playing, rank). Matches themselves are never stored. A 429,
a refused ledger admission (the pass is bounded to four minutes) or an
upstream outage fails the Activity retryably after the finished players are
saved, and the retry does only the rest. A failure after the retries leaves the
capture standing.

`consumerLive.list` and `consumerLive.game` read the table and nothing else: no
Riot call, no S3 object, no lake query. A roster is visible when a tracked
account in one of the viewer's servers is in it, and strangers' PUUIDs are not
returned.

Retention: `expiresAt` is set at detection to the three-hour live window plus
one hour, and is a hard cap. A game whose match the post-match core recorded
is removed an hour after that record. `prematchMaintenanceSteps` runs
`purgeExpiredLiveRosters` on every `prematch-poll`, so a roster outlives its
window by at most one poll.

### Games against bots

Prematch detection waits out a spectator roster shorter than ten, because that
is nearly always a lobby still loading in. A game against bots looks the same and
never fills: Riot omits bots from the spectator roster entirely, so a custom
against nine of them reports one participant for its whole length. Only the
local Scout Client sees the rest, in the LCU lobby's `customTeam100` and
`customTeam200`.

`clientRosterCompletion` (`league/tasks/prematch/client-bot-roster.ts`) is the
one rule discovery and capture both ask through `isPrematchRosterReady`, and
they must agree for the reason given above. It answers only once the game has started (`gameLength >= 0`), so a
loading lobby still waits, and only when the client's bots leave somebody on
both sides. The bots come from the tracked player's own accepted observations
in two hops, because LCU never names the lobby and the game in one payload: the
client stamps the lobby it saw onto its in-game observation, and the roster is
read from that lobby as it stood when the game began. The desktop README
documents the client half.

Bots then render as ordinary participants with no PUUID, no summoner spells, a
hidden rank, and the lane the client assigned them. The lane-prior model reads
spells, so it does not infer lanes on a side bots share, and the full-side lane
rule in `LoadingScreenDataSchema` exempts that side for the same reason. A
completed roster is counted as
`prematch_detections_total{status="client_completed_roster"}`.

### Prematch delivery

After capture and planning, the workflow starts one notification child per
drivable prematch intent. Each child freezes the game-start message, image,
Clash decision, and feature tip before delivery. Confirmed delivery records the
guild's core output.

Prematch and postmatch delivery freeze message content, embeds, buttons and
feature-tip selection in `NotificationPresentation` before sending. A guild
advisory lock serializes tip selection and claiming. Delivery confirms the
claim; a definitive terminal non-send releases it. Ambiguous delivery keeps it.
Retries reuse the saved presentation and never select another tip.

New prematch and postmatch presentations record the target guild in
`NotificationPresentation` so each server prepares its own guild-scoped
notification receipt (`scope: guild`) using a branded `GuildTrackedRoster`
containing only the tracked accounts and aliases registered in that Discord
server. Unresolved or deleted channels never fall back to writing global
receipts. Prematch also freezes the guild's Clash decision so mixed-guild
targeting cannot share the wrong chrome. Older global render and preparation
receipts retain their original scope and remain readable only for pre-deploy
in-flight deliveries.

The release procedure is maintained in the
[Scout Temporal rollout guide](https://wiki.sjer.red/how-to/roll-out-scout-temporal/).

### Durable state before live state

The capture consults its own archive BEFORE it asks Riot anything, and that
order is the correctness of every resumed run. The Activity has three durable
effects — the object, the lake projection, the notification intents — and a run
can die between any two. A live-first capture that died after archiving would,
once the game ended, be told "no such game", report an empty result and
complete; the projection would never be staged, the intents never minted, and
the completed game-scoped Workflow ID would seal all of it.

So a standing `raw-archive-prematch` receipt means this run resumes from the
ARCHIVED payload — read back by the receipt's key and verified against the
digest the receipt attested — and finishes the remaining phases from it without
Riot being involved. Those bytes are canonical by definition: S3 is the raw
store the report lake rebuilds from. A live absence is believed only when
nothing was ever archived, which is the one state in which it is informative.

The same principle shapes the spectator boundary itself. `getActiveGame` now
reports three outcomes rather than two: a confirmed `not-in-game` (Riot
answered 404), an `in-game` payload, and `unavailable` — a timeout, a 401, a
429, an upstream 5xx, or a payload that failed its schema. Those used to
collapse into one "no game" value, which is safe for a caller that re-polls on
a timer and fatal for one whose conclusion is durable. The capture throws on
`unavailable` and lets the Activity retry be its wait loop; discovery counts it
as an `unreadable` probe and the Explore current-opponent tool answers
`unavailable`, each stated explicitly at its call site rather than inherited
from a value that could not tell the difference.

It shapes the STORAGE boundary the resume path reads through too, where the
same collapse is available and just as costly. `ArchivedObjectUnusableError`
names the three ways an archived object cannot serve as the snapshot its
receipt attests — gone, digest-mismatched, or unparseable — each a fact about
what is stored that no retry changes, so each terminates the run. Every other
read failure is transport: a SeaweedFS timeout, a 5xx, a dropped connection,
none of which establish anything about whether the object is there. Those
propagate untouched and stay retryable, because terminating on one would
permanently strand an archived snapshot without its projection or its
notifications — once the game has ended, discovery cannot start another
execution to try again. The classification lives in `s3-raw-source.ts`, the
only layer that sees the SDK's error taxonomy, and the Activity translates it
into Temporal's retry vocabulary.

The capture stages the lake rows inline rather than deferring to
`stageLakeProjection`, which is the one place this path diverges from the
per-match core's separation of archive from projection. It has nowhere to defer
to: `scoutLakeProjectionWorkflow` is keyed by a match id and projects the
MatchV5 payload, which does not exist while the game is still being played.

### The archive door is fenced, for every artifact family

All three archive doors — match, timeline and prematch — take an advisory lock,
because all three share one hazard. Each family's S3 key is deterministic, one
per (match, kind), but the BYTES under it are not guaranteed identical across
two fetches. A prematch payload varies by construction, since `gameLength`
advances between polls. A MatchV5 response is semantically stable once the game
is over, but stability of meaning is not identity of bytes: serialization order
and late corrections both produce a different body for the same match, and a
retried or re-driven run can archive one match from two independent fetches.

An earlier revision of this section claimed match and timeline payloads were
immutable and left those doors unfenced. That was wrong, and the failure it
allowed is the one below.

Unfenced, the race is not merely a duplicated put. The second attempt
overwrites the object and only THEN discovers the receipt mismatch, so S3 ends
up holding the second capture's bytes under the first's attested digest — the
object and its attestation permanently disagree, which is precisely what the
receipt table exists to rule out. What differs between the families is only how
OFTEN the bytes vary; the fence costs one advisory lock around an infrequent
write either way, so there is nothing to trade.

The lock is keyed by (match, artifact kind), not by match alone: a match and
its timeline are separate objects under separate keys with separate receipts,
and making them wait for each other would buy nothing.

The prematch S3 key is keyed by the same identity as its lock and receipt: the
platform-qualified game id, `{platformId}_{gameId}`. A numeric game id is only
unique per platform, so a key built from the number alone let two platforms'
captures of one number on one day resolve to one object — the later put
overwrote the earlier platform's canonical bytes while the fence and the
receipt, keyed by the qualified id, saw two artifacts and let both through.
Objects written before the qualification sit under the bare number;
`report-store/s3-raw-source.ts` and the lake rebuild read both spellings and
take a prematch object's identity from its payload, never from its key.

Serializing alone would not fix that: an attempt that waited its turn and then
put anyway would still overwrite, just in an orderly fashion. So the lock wraps
the read-gate, the put and the attestation as one critical section, and an
artifact already archived is answered from its standing receipt with no put at
all. The fence lives in the DOOR rather than in any caller because several
callers enter through it — the per-match archive, the prematch capture, and the
report-store ingest the history imports use — and a fence at one call site would
serialize that caller against itself while leaving the race between callers
open.

The attestation is written through the fencing transaction so the arrangement
fails closed: an advisory xact lock dies with its transaction, and Prisma ends
one on its own timer as well as on its callback, so a put that outran the lock
lifetime would be running unfenced — and an aborted transaction cannot record a
receipt. No attestation is ever written for a put the fence could not vouch
for. `archive-fence.integration.test.ts` proves the serialization
against a real Postgres rather than a double, since a double would serialize by
construction and prove nothing.

The put — and the canonical read-back an `already_archived` answer needs — is
also bounded strictly INSIDE the lock's lifetime. The margin is not decoration:
an S3 put is not one request, and the SDK's request timeout multiplied by the
retry budget plus backoff can outlast the transaction on its own. Prisma
releases the lock on rollback without cancelling anything in flight, so an
unbounded put becomes a zombie — a rival takes the freed lock, writes and
attests its own bytes, and the zombie then lands the older body over them. The
deadline therefore both RACES the put (so the caller always settles inside the
lifetime) and ABORTS it through an `AbortSignal` the SDK honours (so the
request actually stops rather than being abandoned). A race alone would leave
the zombie running.

The deadline is derived, not fixed, and it is derived at the moment the
external work STARTS. The transaction's timer starts when it opens, before the
advisory-lock wait, so a follower that queued behind a holder has less lifetime
left than it started with — a fresh 25 seconds on 20 remaining is the zombie
again. Nor is the lock acquisition the last thing that spends lifetime before
the put: the read gate's receipt lookup sits between them, and it is a query on
a database that may be slow or contended, so a deadline captured when the lock
was acquired would hand the put a budget the lock can no longer cover. The door
starts a clock before the transaction opens, and each external operation takes
the smaller of the external deadline and the lifetime remaining WHEN IT BEGINS,
minus a settle margin reserved for the receipt insert and the commit; a caller
whose remainder fits no put fails closed before putting. Deriving inside the
call makes an early capture unrepresentable rather than merely avoided. The
wait itself is bounded by a `SET LOCAL lock_timeout` on the lock statement, so
a starved follower fails at the lock rather than spending its lifetime waiting.
All three are proved in `archive-fence.integration.test.ts` — a holder that
leaves without a receipt for the wait, an injected slow receipt lookup for the
derivation point. This mirrors the 600/900 split `temporal/effect-fence.ts`
documents for the same hazard.

Two contracts the fence must not change. The RECEIPT is fail-open and the put's
exclusivity is not: a receipt write that aborts the fencing transaction after
the canonical put landed is reported as `archived` with `receipt: "failed"` —
the object is in S3, the record of it is not, which is what that answer has
always meant — so a bookkeeping outage cannot turn a live ingest into a
failure, while a failure before the put still propagates. And with no bucket
configured the door answers `skipped_no_bucket` before any transaction opens,
so the documented dev/test no-op stays a storage no-op that needs no database.

Because the door gates its put, it also hands back the CANONICAL payload with
`already_archived`, not just a descriptor. A caller holding its own fetch of the
same artifact — two runs can fetch independently, and a payload can differ
between fetches — would otherwise stage lake rows derived from its own bytes
while the staging receipt named the archived object they did not come from,
leaving the lake disagreeing with both its receipt and canonical S3. Returning
the verified archived contents makes staging the wrong bytes unrepresentable
rather than merely discouraged, and every caller stages what it is given.

A receipt conflict is still never returned as a commit, and the fence does not
make that redundant: it serializes captures that go through the door, so the
throw remains the answer for any disagreement the lock does not cover.
Reporting a conflict as a commit
would put that receipt's kind in the Workflow's `receiptKinds`, so the run
would claim an attestation it does not hold and then complete, leaving the
drift inside one Activity result no later poll re-examines. It throws
non-retryably instead, because a retry would read the standing receipt and
converge quietly on the other writer's descriptor, burying exactly the signal
worth seeing. A receipt that could not be written at all is the opposite case
and throws retryably.

The capture also mints the prematch delivery intents, and that is likewise
forced rather than chosen. `planPrematchFanOut` READS intents — the frozen
contract's discipline — and receives only a match reference, while the channels
owed an announcement are derived from the tracked accounts in the game, which
only the spectator roster names. The capture is the one Activity holding that
roster. It mints them `pending`; `markNotificationReady` is the notification
Workflow's own phase.

The prematch intent key format lives in `durable/match/delivery-intents.ts`
(`prematchDeliveryKeyPrefix` + `deliveryIntentKey`), so every caller builds it
the same way. Two spellings would mean two rows and one channel told twice. The
write is strict, for the reason the per-match core gives, and it reads before
it writes: `upsertIntent` compares the whole stored row, so a retry on a later
clock would otherwise be answered `intent-differs`.

An `intent-differs` conflict that survives that read is reported rather than
thrown — the opposite call from the receipt conflict above, because the two
mean different things. A receipt mismatch is two producers disagreeing about a
fact, where only one answer can be true. `intent-differs` is two producers
minting the same INSTRUCTION, differing only in the clock each stamped it with;
the stored row is a valid, drivable instruction whoever wrote it. Failing would
turn a benign race into a flapping child. It stays a distinct outcome rather
than folding into "already existed", so a rate that climbs — when the race
should be rare — is visible.

Dedup is the per-game Workflow ID.
`scoutPrematchGameWorkflowId` drops the puuid, so one game surfaced through
every tracked account in it computes one ID, and
`ALLOW_DUPLICATE_FAILED_ONLY` replaces a run that failed while refusing one
that is running or done. Unlike post-match discovery, the poller does not wait
for its children and does not stop at a taken ID: live games have no chronology
to protect, and the Schedule's `SKIP` overlap policy allows one poll at a time,
so waiting would put the next poll behind the slowest game.

## The notification lane

`scoutNotificationWorkflow` drives one `MatchNotificationIntent` through the
frozen domain machine. The Activities live in `src/temporal/notification-lane/`
and `src/temporal/notification/`, and three facts about the lane are
load-bearing for anyone extending it.

The row's `subjectKind` and `subjectId` name the event being announced.
Existing match intents use `match` and the Riot match id; `riotMatchId` remains
indexed for match fan-out. Duel status uses `duel` and the series id, while
Dare notifications use `dare` and the numeric Dare id. Neither has a Riot
match id. During
the schema rollout, a match row with a NULL `subjectId` is read from its
required `riotMatchId` because older application pods still write that shape.
New writers populate both match columns, and the database rejects a mismatch.

Duel challenge, lobby-ready, and overdue transitions mint `duel-status` intents
and request a notification Workflow in the same database transaction as the
series change. Reconciliation starts a requested Workflow after a producer
crash. Its first read Activity records Temporal's run id as acceptance of that
request, so later sweeps stop treating it as an unaccepted start. Repeated
producer transitions reuse the standing intent without opening a new request.
The invite expires at the series deadline; lobby-ready and overdue
messages expire after two hours and seven days respectively. The intent stores the
guild, series, and mention list in a versioned announcement and verifies the
series and target channel before sending. It does not create a match render
receipt for a Duel subject.

Dare lifecycle and progress transitions mint one `dare-status` intent and
Workflow start request per frozen recipient in the same transaction. The
versioned announcement keeps the event category, summary, and guild used by
the legacy DM. Delivery checks the current guild flag and recipient preference
before sending through the audited DM path with mentions suppressed.

A resolved Dare also mints one channel-targeted `dare-status` intent for its
own channel, keyed `dare-result:<dareId>:revision:<revision>`, in the settling
transaction. Its announcement freezes the result, proof summary, and winners.
Delivery allowlists only participant mentions and checks
`dare_notifications_enabled`; DM preferences do not apply to channel results.
After delivery, the follow-up refreshes the Dare callout to its final state.
The settling transaction stamps `settledMatchId` so a resumed settlement
receipt still names Dares resolved by an earlier attempt. The intent expires
thirty days after the event; an ambiguous send stays `unknown-delivery` for
operator resolution.

The offline recovery notice is a `product-announcement` intent with the
`offline-recovery` effect, one per subscribed channel and outage, minted with
its Workflow start request by ingestion reconciliation. It expires an hour
after the outage is detected.

Scheduled and manual report runs are also `product-announcement` intents with
the `report-run` effect, minted atomically with their `ReportRun` `SUCCESS`
commit and Workflow start request. Multi-chunk reports store chunk 0 in
`messageJson` (with any frozen chart attachment) and follow-up chunks in
`additionalMessages`, delivered strictly sequentially with deterministic
per-chunk nonces (`${nonce}` for chunk 0 and `${nonce}:${idx}` for subsequent
chunks). Ambiguous deliveries land in `unknown-delivery` and are resolved
through the standard `ops_resolve_unknown_delivery` queue; terminal refusals,
suppressions, and expiries move `ReportRun.deliveryState` to `FAILED`.

A product announcement's channel is not a subscription. When Discord answers
its channel lookup with Missing Access, delivery takes the guild from the
frozen announcement, so `send` meets the refusal and the intent ends
`permission-denied` instead of retrying a pre-send failure.

### An intent says what it announces and where it came from

Every intent carries a `kind` (`postmatch` | `prematch` | `settlement` |
`dare-status` | `hall-record-break` | `duel-status`) and an `origin`
(`live`, or `recovery` naming the batch that minted it). Both are fixed at
mint, mirrored into columns, and versioned in the payload envelope
(`notificationIntentCodec` version 3; a version-1 payload derives its kind from
the key prefix the two producers of that version used, and refuses any other
prefix). The kind selects the renderer and the message builder: a `prematch`
intent is rendered from the archived spectator snapshot and delivered as the
game-start message, and nothing on that arm reads a MatchV5 payload — so a
prematch intent re-driven after its game ended can never deliver a post-match
report. Prematch messages carry the game-start report and guild-specific Clash context.

### The announcement kinds carry their message on the intent

Retained `settlement` intents are suppressed as `feature-disabled`; they never
produce a new Discord send. New Dare results freeze the verified outcome and
winners on a `dare-status` intent for the Dare’s own channel.

A `hall-record-break` intent is one guild's Hall of Fame announcement for one
match, keyed `hall-record-break:<riotMatchId>:<guildId>` — by guild, not
channel, so a Hall channel change never mints a second one. Its envelope is
`{guildId, riotMatchId, records}`, and the arm
(`notification/hall-record-break-notification.ts`) renders one embed for the
records. An envelope whose every record id was since
retired, or that does not parse, is terminal `content-unavailable` rather than
an empty embed. The per-server `hall_of_fame_enabled` policy is re-read before
delivery by `notification/kind-policy.ts`, in `markNotificationReady` and
again in `beginNotificationSend` (after the recovery gate, before the
audience check): a guild that turned the Hall off gets the intent suppressed
`feature-disabled` through the domain's `suppress`, and no attempt is minted.
The delivery Activity checks the flag again immediately before the Discord
request. If it changed after the attempt began, the Activity confirms that no
request left and `confirmUnsentSuppression` records the same terminal reason
against that attempt's nonce. Channel lookup stays with audience retirement
before the attempt; the delivery Activity also verifies that Discord resolved
the target in the envelope's guild and parks a mismatch as terminal
`content-unavailable` without sending.
The delivery counter increments only when the durable `delivered` transition
applies, so retrying its Activity does not count a second send. The best-effort
post-delivery follow-up captures `hall_record_broken` with a stable event ID
derived from the intent key, so retrying that Activity keeps one event identity.

### Discord attachments are rendered at delivery

`renderNotificationArtifact` runs on `background` under the effect fence and
prepares the structured inputs for the Discord attachment per target guild.
Post-match preparation captures rank history once per match (reusing recorded
`MatchRankHistory` rows across guilds so later renders do not overwrite match
LP) and freezes the guild-scoped report model, content and components.
Pre-match preparation freezes the guild-scoped loading screen inputs (or
fallback embed for queues without a loading screen).

`deliverNotification` reads that JSON and uses the render worker to produce an
in-memory attachment within the pre-send budget. Retries reuse the prepared
inputs and preserve the rank history. Raw match, timeline and pre-match
snapshots are archived independently, and historical recovery completes without
rendering PNGs or SVGs.

In-flight notifications with older `v2-notification-render` receipts can still
verify and attach the stored image. Missing objects, digest mismatches and
invalid legacy evidence are terminal `content-unavailable` failures. Existing
stored images keep their current retention and showcase exceptions.

### Only the Discord request may be ambiguous

`deliverNotification` runs with `maximumAttempts: 1`, because a retry can
post a second message, so any failure the Workflow cannot attribute is recorded
as `unknown-delivery` — a dead end only an operator leaves. That is the right
answer for the Discord request and the wrong answer for everything around it,
so two boundaries keep the rest out of it.

Before the send, the Activity works under a pre-send budget
(`notification/pre-send-budget.ts`) that is strictly shorter than its own
heartbeat and start-to-close timeouts, which are stated once in
`activity-contracts.ts` so the two cannot drift. Receipt reads, attachment
rendering, policy checks and guild lookup cannot send a Discord message. Whatever has
not finished by then is answered by the Activity as a definite, retryable
non-send while it is still alive to answer — rather than by the server's clock,
which reaches the Workflow as a bare timeout indistinguishable from an
unanswered send. Attachment rendering and legacy object reads accept the
budget's `AbortSignal`.

After the send, nothing runs in that Activity at all. The Dare callout refresh
is `afterNotificationDelivered`, its own Activity, called by the Workflow
only once the outcome is durably recorded: a best-effort Discord edit that
outlived the heartbeat timeout used to kill the delivery Activity before its
decided `delivered` result could be returned, turning a message Discord had
accepted into an ambiguous send.

Deterministic content violations are terminal rather than retryable, because
the row parses the same way on every read and reconciliation would otherwise
re-drive it every sweep forever. `UndeliverableContentError` is the shared type
the send narrows on: a receipt attesting a shape its kind cannot deliver, a
receipt whose digest and size contradict each other, or an announcement payload
that cannot produce a message. Evidence that is merely unreachable — a timed-out
object store, a database that did not answer — stays retryable, because the next
attempt genuinely may succeed.

### The silent post-match backfill leaves missed notifications unsent

`scoutSilentPostmatchBackfillWorkflow` is an operator tool with no Schedule.
It records a `v2-notification-silent-postmatch` receipt for each eligible
match whose core finished without minting a post-match notification intent.
The receipt closes that mint gap without creating an attachment or sending a
message.

It cannot announce anything. The Workflow proxies one Activity,
`backfillSilentPostmatchArtifact`, and starts no child. The backend Activity
(`notification/silent-postmatch-backfill.ts`) imports neither the minter nor
the delivery code. It reads the pipeline state first and skips the match
when any of these conditions apply.

- a suppression receipt or an older render receipt already stands;
- the match is not `temporal-v2`-owned;
- the match is `ARCHIVE_ONLY` or was observed `silent-backfill`;
- the core has not attested every phase and advanced every cursor;
- a postmatch intent already stands, so the live lane owns the render;
- no channel is deliverable, so the match has no mint gap.

The Activity leaves the archived match data and recorded rank history as-is.
A standing receipt makes a rerun skip that match. The Workflow retains the
original outcome names for compatibility with already recorded histories.

```bash
toolkit temporal workflow start --namespace <stage> \
  --task-queue scout-<stage> --type scoutSilentPostmatchBackfillWorkflow \
  --workflow-id scout-<stage>-silent-postmatch-backfill-v2-<label> \
  --input-file <envelope.json>
```

The input is the `scout-silent-postmatch-backfill-v2-input` envelope:
`{"kind":…,"version":1,"data":{"stage":…,"riotMatchIds":[…]}}`, with at most
500 unique ids.

### The recovery policy gates delivery

A recovery batch's `RecoveryPolicy` means something here and nowhere else. The
policy is read off the BATCH row every time an intent is judged — never copied
onto the intent — so `operatorReleasePolicy` on the batch reaches every intent
born of it at their next read. `notificationDeliveryDecision`
(`@scout-for-lol/domain/recovery/delivery-policy.ts`) is the rule: `normal`
permits everything, `stale-private-only` permits DMs only (through `sendDM`'s
own budget), `no-external` permits nothing. A held intent is neither failed nor
suppressed: the Workflow's opening read returns `held` and the run ends `no-op`
with a `disposition` naming the policy and target; `beginNotificationSend`
refuses it with `policy-held` before any nonce is minted; the send itself
refuses too; and the reconciliation sweep's stalled-intent read excludes it in
SQL so it is not re-driven every minute until the batch is released. Nothing
mints recovery-born intents yet — recovery commits `ARCHIVE_ONLY`
observations — so the gate is the contract a later recovery lane delivers into.

### Overdue intents are expired, not left drivable

`beginSend` refuses any start strictly after an intent's `freshnessDeadline`,
so a `pending` or `ready` intent past it can never be sent, and nothing in the
send path moves it. The `notification-intent-expiry` background job — a Scout
Schedule every five minutes on both stages — selects those intents, the most
overdue first and at most 200 a run (`durable/match/intent-expiry.ts`), and
applies the domain's `expire` to each through `transitionIntent`. It never
selects `sending` or `unknown-delivery`: both name an attempt whose outcome is
unknown, and only the unobserved-send recovery or an operator may settle them.
A `beginSend` that commits between the sweep's read and its write makes the
repository's state guard miss, and the re-read answers `send-in-flight`, so the
attempt wins. Each run logs its counts; the result is visible on
`scout_durable_notification_intents{state="expired"}`.

### Intents whose audience was deleted are retired, not re-targeted

An intent names one audience, and when that audience is deleted before
delivery the intent is retired into `suppressed` with a
`NotificationRetirementReason` — `subscription-deleted`, `channel-deleted` or
`guild-left` — through the domain's `retireOrphaned`. It is never re-targeted:
nothing re-derives a channel or subscription for it. `retireOrphaned` moves
only `pending` and `ready`; `sending` and `unknown-delivery` conflict, so a
retirement always loses to a send in flight.

The send path discovers it. `beginNotificationSend`, for an unattempted
intent and before any nonce is minted, first checks a Hall intent against its
guild's installation lifecycle. A removal stamp or an `installedAt` later than
the intent's creation retires it as `guild-left`, including when the bot was
reinstalled and the same channel still exists. A missing lifecycle row alone
is no evidence of removal. The send path then asks Discord for the target channel
(Unknown Channel is `channel-deleted`; a channel whose guild Scout is confirmed
not to be in is `guild-left`) and then, for the subscription-backed kinds
(`postmatch`, `prematch`), whether any subscription in the channel still
follows a tracked account in the match — or, before the match has tracked
accounts, any subscription at all (`subscription-deleted`). In this audience
check an unreachable or refusing Discord is no evidence, and the send proceeds
to its final guard. A guild removal
usually arrives as `subscription-deleted`, because the removal cleanup deletes
the guild's subscriptions and Discord then refuses the channel read. The
retired intent answers the Workflow with its `suppressed` state, which it
already treats as the end of the run, so no Workflow command changed.

A Hall attempt has one more check immediately before the Discord send. The
delivery Activity rereads the lifecycle row and fetches Scout's own guild
membership without the REST member cache. Discord's `joined_at` must be no
later than the intent's creation; a later join suppresses the old installation's
announcement even if the gateway's best-effort lifecycle write failed. If the
join time cannot be confirmed, the Activity returns a retryable pre-send
failure. No Discord message is sent on that attempt.

The `notification-intent-expiry` job also retires, from the database alone,
the fresh `pending`/`ready` subscription-backed intents whose subscriptions are
gone (`durable/match/intent-retirement.ts`), after expiry and at the same
instant, so the two never select one row. Both paths count each applied
retirement on `scout_durable_notification_intents_retired_total{reason,source}`
and log it; the ready-backlog family reads `state = 'ready'` only, so a retired
intent leaves it.

### Hall record breaks are intents

`evaluateHallMatch` scores the canonical match during progression with the same
participant conversion as report-lake staging. It maintains the three highest
distinct scores for each guild, queue family, and record. Baseline builds and
roster recomputations calculate those standings from report-lake history.
Existing Hall cells initialize their standings from eligible earlier matches
and the stored record on first evaluation.

A live match must beat an existing #1 to announce a break. First scores, ties,
lower placements, and silent backfill update standings without an alert. The
Hall transaction commits the updated cells and one pending
`hall-record-break` intent per guild and match together. The intent captures
each broken record's previous #1 and resulting standings so that every attempt
renders the same values and holders. Its freshness deadline is 24 hours after
creation.

Progression runs before the match core's post-commit fan-out, and
`planMatchFanOut` starts a notification child for every drivable non-prematch
intent of the match, so a minted hall intent is driven by the same run with no
extra wiring. An intent the fan-out misses stays `pending` until a
`scoutPipelineReconciliationWorkflow` run drives it.

## Beta Customs history

Customs no longer has a live surface. The Discord Activity, its
`/api/customs` auth and socket routes, night lifecycle, recruitment, voice
operations, and the `custom-nights-expiry` schedule are retired. No code path
creates a night or moves voice members.

The retained `CustomNight`, `CustomGame`, and `CustomAuditEvent` rows stay
readable. `trpc/router/customs-history.router.ts` serves the read-only
`/app/g/<guild-id>/customs` page, and the server navigation shows it only for
guilds that have retained nights. Match finalization and Scout Client lobby
binding still project a result onto a custom game that was already bound, but
no snapshot is broadcast anywhere.

The `scoutCustomOperationWorkflow` and `scoutCustomPublicationWorkflow` types
and their reconciliation loops have been removed.

The scoped privacy command refuses an active night or pending voice work:

```bash
bun run customs:anonymize -- \
  --guild-id <guild-id> \
  --discord-id <participant-id> \
  --operator-id <operator-id> \
  --confirm yes
```

## Hey Scout voice assistant (beta)

`src/voice-assistant/` binds the shared `@shepherdjerred/voice-assistant`
wake-word pipeline to durable Explore. It transcribes accepted audio, starts a
Voice-surface Explore turn, and synthesizes the saved answer. Explore owns the
League reference, ScoutQL, and on-demand Riot-history tools; Voice owns only
speech transport and session policy. Each speaker gets one private saved
Explore conversation per `/scout join` session. Audio is not persisted.
Sessions end on `/scout leave`, after 45 minutes without an accepted wake,
when the channel holds no non-bot members, or on connection loss.

A turn that takes more than two seconds receives a spoken acknowledgement and
continues durably. Disconnecting stops later speech without cancelling the
saved Explore run. A completed answer permits two same-speaker, wake-free
follow-ups within 15 seconds.

`explore_on_demand_riot_enabled` separately gates the acquisition tool on
every Explore surface. It defaults off; the managed beta rollout enables it
only for the configured Scout test guild while Riot cost and rate impact are
measured.

**Activation is one flag: `voice_assistant_enabled`.** It decides where the
`/scout join`/`leave` subcommands register, whether a join may open a session,
and — rechecked mid-join and swept periodically — whether a live session keeps
running. Production is hard-disabled in code
(`PRODUCTION_HARD_DISABLED_FLAGS`), which Flags cannot
override.

There is deliberately no second `VOICE_ASSISTANT_ENABLED` env gate. It used to
exist because SHA-pinned model verification was fatal at boot, which a flag
cannot express; the models now load lazily on first `/scout join`
(`voice-assistant/runtime.ts`) and the asset set is proven by the image's
`voice-smoke` build stage instead. A boot-time gate would also have been a poor
flag — it only takes effect on the next restart.

The remaining environment surface is credentials and bootstrap only: the LLM
gateway pair (`LLM_GATEWAY_URL`, `LLM_GATEWAY_API_KEY`), falling back to
`VOICE_OPENAI_API_KEY` (direct/local) or `VOICE_OPENAI_API_KEY_FILE` (mounted
Secret) without a gateway,
`VOICE_ASSETS_DIR` (default `/opt/scout/voice`), and `VOICE_KWS_RUNTIME`
(`auto`/`native`/`wasm`). Asset filenames are the manifest
in `src/voice-assistant/constants.ts`.

Loading is reported, never fatal: a missing credential answers "not configured
in this deployment", and a failed model load answers "could not start" and is
logged — the two are distinct so a broken asset set is never reported as a
benign one. A pod that cannot load voice still serves everything else.

The models are baked into every image at `/opt/scout/voice` by the Dockerfile's
`voice-models` stage, whose downloads are SHA-256 pinned, and a `voice-smoke`
stage loads them as the deploy uid under both keyword runtimes before the image
can be published. Baking unconditionally keeps the published digest identical
in every environment, so enabling voice is a flag flip rather than a redeploy.

The guild `/scout` command is a per-guild merge: `ask` follows the Explore
allowlist, `join`/`leave` follow the voice flag
(`discord/commands/definitions.ts`). `VoiceManager` manages undeafened
voice-assistant connections directly per guild.

Manual end-to-end probe (macOS, trained assets and gateway credentials required,
no Discord; prefix with
`toolkit run --env LLM_GATEWAY_URL,LLM_GATEWAY_API_KEY,LLM_GATEWAY_HOST --`):
`bun scripts/smoke/voice-probe.ts --list-devices`, then
`bun scripts/smoke/voice-probe.ts --device <index> --assets-dir <path>`.

## How web requests read Discord

No HTTP or tRPC request reads the gateway client's guild cache. That cache cannot answer honestly on a request path — an unconnected or
still-backfilling client looks exactly like "Scout is not installed there" —
so web-serving code goes through two application ports instead, and a pod that
never connects a gateway serves the same answers as one that did:

- `lib/discord/installed-guilds.ts` answers "is Scout installed here?" from
  `GuildInstall` rows with `removedAt: null`. This makes `GuildInstall` an
  authorization source, not just an analytics table: its writers
  (`discord/events/guild-create.ts`, `guild-delete.ts`,
  `analytics/guild-lifecycle.ts`) are load-bearing for access control. Because a
  missing row is not proof of absence, a negative from the table is confirmed
  against Discord before it is believed.
- `lib/discord/bot-rest.ts` performs the authoritative bot-token REST reads the
  web needs — guild channels, roles, a single member, member search, user
  profiles — behind bounded per-guild TTL caches. Channel permission filtering
  is recomputed from roles and overwrites in `lib/discord/channel-permissions.ts`
  rather than read from a cached `GuildMember`.

Three outcomes stay distinct on every path: Discord unreachable
(`SERVICE_UNAVAILABLE`), Scout not installed (`NOT_FOUND` / 403), and the
caller not authorized (`FORBIDDEN`). Failing to reach Discord must never be
reported as either of the other two; `trpc/discord-upstream.ts` enforces that.

Parallel web procedures share one in-flight guild membership read per user
before its five-minute success cache is populated. Failures remain errors and
are not cached as empty guild lists. Re-authentication invalidates both the
cached result and the old in-flight read's ability to repopulate it.

Gateway events still _write_ installation state. Background paths that used
to _read_ the gateway cache now use the same install port, including the
notification lane's audience retirement check and the consumer / Explore
eligibility check (`consumer/access.ts`).

One gateway-cache read is deliberately left: `discord/utils/guild-membership.ts`
`getActiveServerIds()`, which narrows player polling to live guilds. It fails
open (an absent cache means "no filter", so polling widens rather than skipping
work), and the `GuildInstall` table cannot safely replace it — that table is
documented as possibly missing rows for Scout's earliest guilds, and filtering
by an incomplete set would stop polling those guilds entirely.

## How Scout posts to Discord

Delivering is REST — `POST`/`PATCH`/`DELETE` on a channel id — but _resolving_
the channel is where the gateway sneaks back in. `client.channels.fetch(id)`
makes the REST call either way and then builds the channel by looking its guild
up in the gateway's guild cache, and at the default `allowUnknownGuild: false`
it returns `null` when the guild is not cached. On a role with no shard that
cache is permanently empty, so every live channel would come back
indistinguishable from a deleted one: scheduled reports and the weekly
leaderboard would deliver nothing and report success, and the owner would be
DMed that a channel they still have was deleted.

So every delivery resolves its channel through
`discord/utils/channel.ts#fetchChannelForDelivery`, never `client.channels.fetch`
directly. Two rules come with it:

- The channel it returns on a gatewayless role has **no `guild`**, and discord.js
  permission helpers (`permissionsFor`, `ThreadChannel.parent`) throw on it
  rather than denying. Ask `permissions.ts#hasResolvedGuild` first.
  `checkSendMessagePermission` reports `unknown` there, which is deliberately
  not `denied`: a denial is escalated to the guild owner as a permission they
  revoked. Real revocations still escalate — Discord labels them 50013/50001 on
  the send itself, which is classified without any local permission state.
- The exception is voice. `voice/voice-manager.ts` needs
  `channel.guild.voiceAdapterCreator`, so it keeps the guild-bound fetch; the
  capability table already restricts voice to roles that own a shard.

### Persisted feature-tip history

`tips/tip-catalog.ts` separates active `FeatureTipKey` values from
`PersistedFeatureTipKey`, which also recognizes explicitly retired keys.
Impression reads use `parsePersistedTipKey`: a retired `tournament-lobbies` or
`custom-nights` impression keeps its original key, audience, and timestamp and
still contributes to cooldown. Retired keys are never selection candidates. New presentations and claims
remain active-only; unknown persisted keys still fail loudly.

When removing a tip from the active catalog, retain its key in the explicit
retired-key list while its impressions can exist. Do not erase historical
impressions or broaden the parser to arbitrary strings.

## Runtime roles

The image boots into one of four shapes, selected by `SCOUT_RUNTIME_ROLE`. The
vocabulary and the exact subsystem set per role are one table in
`configuration/runtime-role.ts`; `runtime/plan.ts` derives the boot and
shutdown order from it, and `runtime/subsystems.ts` performs the steps. Unset
means `combined` in development and is refused in beta and production;
`combined` itself is refused outside development, and an unrecognised value
always throws at startup rather than falling back.

| Subsystem                           | `combined`                                                 | `application`               | `gateway`                       | `activity-worker`    |
| ----------------------------------- | ---------------------------------------------------------- | --------------------------- | ------------------------------- | -------------------- |
| Champion assets                     | yes                                                        | yes                         | yes                             | yes                  |
| Voice assistant and Discord gateway | yes                                                        | —                           | yes                             | —                    |
| Report-lake access                  | read + write                                               | read + write                | read-only                       | read + staging write |
| Report-lake fold / publish          | yes                                                        | yes                         | —                               | —                    |
| Temporal workers                    | workflow, interactive, lake, realtime, background, gateway | workflow, interactive, lake | gateway after Discord readiness | realtime, background |
| Discord REST                        | yes                                                        | yes                         | yes                             | yes                  |
| HTTP surface                        | full                                                       | full                        | health + metrics                | health + metrics     |
| Competition activity worker         | yes                                                        | —                           | —                               | yes                  |
| Database metric sweeps and seeding  | yes                                                        | yes                         | —                               | —                    |

Notes that are easy to get wrong:

- **`combined` is the development role.** It is everything in one process:
  local development runs it whenever it owns the Discord gateway, and runs
  `application` otherwise. Hosted stages always run the three split roles.
- **Voice is gateway-coupled by design.** It reads an active voice connection's
  audio, so it cannot be moved off the shard. That makes `gateway` an explicitly
  stateful role.
- **Discord authoring uses persisted Explore runs.** `/scout ask` and Dare
  authoring reserve the shared durable quota and hand off to the interactive
  Activity queue through `explore/runs/discord/turn.ts`. The gateway waits for
  the exact saved result; an ambiguous start remains pending for reconciliation.
  Beta gateway declares no lake access. Dev and production retain their
  compatibility capability until their topology migration. Every lake reader
  asserts its capability in `reports/duckdb/lake.ts`.
- **`application` publishes the report lake**, and owns the collectors that
  sweep the database on every `/metrics` scrape. Every role serves `/metrics`,
  but running those four collectors on all of them would turn one Prometheus
  scrape interval into N full sweeps of the same tables.
- **Reading the lake is wider than publishing it.** Every embedded Temporal activity
  queue reads the lake somewhere: `realtime` settles SQL dares and evaluates
  hall progression, `interactive` answers Explore queries, `background` runs
  reports and the summoner-index
  backfill, and `lake` is the compactor. Several of them also write its staging
  directories. `activity-worker` mounts the same ZFS claim as the application
  with write access, on the same node and SELinux level. The volume must have
  `ZFSVolume.spec.shared=yes`; generation bundles keep independent staging
  writes separate from the application's fold and publish operation.
- **Hosted activity ownership is fixed.** Both stages run `application`, a
  separate gateway, and an activity worker. The worker owns realtime,
  background, and competition Activities. The application owns interactive and
  lake Activities; production retains its embedded Workflow poller. Beta's
  dedicated Workflow Deployment owns Workflow routing. Rollback uses an
  accepted image with the same split roles.
- **The release canary never borrows a work slot.** Each `realtime`,
  `interactive`, `background` and `lake` worker has a sibling on
  `scout-{stage}-{class}-probe` in the same process. The sibling has its own
  two slots and registers only `probeQueue`. Its probe reports the work queue
  only while that queue's worker is `RUNNING`. Real work can hold the single
  `background` slot for minutes, and a probe queued behind it timed out prod
  promotes (AI-544). `temporal/activity-worker-plan.ts` owns the layout and
  the slot budgets.
- **A lake-reading role that does not publish verifies instead.** An empty or
  unmounted lake is not an error for DuckDB — it scans zero parquet files and
  returns zero rows — so a worker would record every report run and dare
  settlement as a _successful_ run that found nothing. Roles with
  `reportLakeAccess` and no fold assert a published build at boot and refuse to
  start without one.
- **A hosted `application` starts on an empty lake volume.** A full rebuild
  takes longer than the 40-minute startup probe allows, so rebuilding at boot
  would restart the pod forever. It logs an error and starts
  (`startWithoutReportLake`); the `report-lake-fold` Schedule then rebuilds the
  lake in the same pod. Its Workflow runs on either Workflow poller, embedded or
  versioned, and neither needs the lake. The first build holds the newest crawl
  days and can take an hour or more. Older days arrive later: all 42 are
  estimated to take 100 minutes or more, and any left over wait for the next
  rebuild. Only a lake that never finished a build counts as empty: a damaged or
  unreadable one still fails the boot. Development still rebuilds at boot, since
  it may have no Schedule.
- **Until that first build is published, Scout is partly down.**
  `report_lake_published{role="application"}` is 0 and
  `ScoutReportLakeNotPublished` fires. Pods that read the lake keep restarting:
  `activity-worker` in both stages, which stops match processing, and
  `gateway` in prod, which stops the Discord bot. Beta's gateway does not read
  the lake. The website works, but reports, Explore and the champion meta API
  answer that report data is being rebuilt. Finished matches are mostly fetched
  afterwards; those found more than 15 minutes after they ended are saved
  without a Discord post. Live-game notifications and snapshots from the outage
  are lost. A release started meanwhile will probably time out, because those
  pods cannot become ready within its 45-minute limit.
- **After losing the production volume, restore its Velero backup.** That is
  the normal way back. Leaving the new volume empty is the fallback: the
  rebuild above needs no operator action, only the raw objects in S3 and the
  database.
- **Report lake without a CURRENT file.** When a finished build exists but
  `CURRENT` is missing, the `application` refuses to start and names the newest
  finished build. Either the pointer was lost, or the first rebuild was killed
  just before writing it. A build is finished only if its `manifest.json` parses
  and its `buildId` is the directory's name: an interrupted fold can leave a
  partial build holding a copy of the previous build's manifest. With only
  unfinished builds, the lake counts as empty and is rebuilt.

  Follow these steps only while the `application` fails with this exact error.
  If it is running, leave the lake alone: the next scheduled fold rebuilds and
  publishes it.
  1. [Check `spec.shared` on the volume](../../../docs/wiki/src/content/docs/how-to/share-a-zfs-volume-between-pods.md)
     and set it if it is missing. The prod volume may lack it.
  2. Start a temporary pod in the stage's namespace, on the same node, with the
     `application` container's user and the stage's SELinux level
     ([`selinux.ts`](../../../homelab/src/cdk8s/src/misc/selinux.ts)). Mount
     `scout-storage-claim` read-write at `/data`, and run
     `cd /data/report-lake`.
  3. To keep the lake, run `echo <build id> > CURRENT` with the id from the
     error. To rebuild it from S3 instead, check with `df -h .` and
     `du -sh builds` that a second lake fits (beta's volume is only 48 GB), then
     run `mv builds builds.old`.
  4. The next restart of the `application` picks up either change. After a
     rebuild, run `rm -rf builds.old` only once the new build is published.

  Tested: the file commands in steps 3 and 4 except the space checks, on a local
  folder with a one-match lake, in `report-lake-recovery.integration.test.ts`.
  Not tested: the pod, the volume steps, or a production-sized lake.

- **`application` does not wait for a shard.** The old Discord-before-HTTP
  ordering existed because web code read the guild cache; it goes through the
  ports above now, and this role has no gateway to wait for.
- **A gatewayless role marks its gateway `disabled` at boot.** The health
  singleton starts at `connecting`, and `/livez` fails a pod whose shard never
  acknowledged a heartbeat once the five-minute startup grace period ends — so
  skipping the login without saying so is a crash loop, not a missing feature.
- **`gateway` owns the gateway Activity queue.** Its Temporal client connects
  before Discord; the worker starts after shard readiness and answers queue
  probes. Adding that worker wakes and rebuilds the initial client-only
  runtime. Commands start Workflows on their existing queues.
- **Recovered Explore activities register with the application run manager.**
  A voice or Discord turn starts on the gateway but executes on the
  `interactive` worker; rehydrating it there holds the same per-conversation
  lock used by web starts, so the two surfaces cannot advance one transcript
  concurrently. Once the durable row becomes terminal, the gateway releases
  its non-executing copy and local rate-limit ticket.
- **The embedded Workers export the Temporal SDK's own metrics** when
  `TEMPORAL_METRICS_ADDRESS` is set, as it is on the hosted `application` and
  `activity-worker` roles (port 9464, the same exporter shape as the
  stable/candidate Workflow Workers). These Workers run every unversioned
  Workflow, and the SDK counters count every failed Workflow Task attempt,
  where the server's `failed_workflow_tasks` records a Task that keeps failing
  only once; `TemporalWorkflowTaskFailing` reads them. Unset, as in local
  processes, runs no exporter.
- **`scout_temporal_workers`** reports the embedded queue classes, including
  zero for classes a role does not run. `ScoutTemporalWorkerMissing` compares
  fresh same-pod scrapes against declared hosted owners. Beta Workflow health
  instead matches fresh normal SDK pollers to the current and nonzero ramp
  Worker Deployment builds. The application reads routing at metrics scrape
  time through a bounded Temporal call; unavailable evidence raises
  `ScoutTemporalWorkflowRoutingUnknown`.
- **Every metric carries a `role` label**, set as a registry default from this
  role's name. An alert reading a gauge only some roles produce must scope to
  those roles or it fires on a correct deployment; `ScoutDiscordDisconnected` is
  the worked example, and it scopes per stage because the gateway owner differs
  by stage.
- The externally deployed stable/candidate Workflow Workers
  (`temporal/workflow-worker.ts`) are unaffected by any of this.

## Database preparation and startup

Ordinary image startup applies Prisma migrations, then boots the selected
runtime role. A fresh or restored database needs no economy readiness check.

### Local PostgreSQL

Development and tests use the PostgreSQL 18 binaries selected by the root Mise
configuration. The harness initializes a checksummed cluster under
`$XDG_DATA_HOME/scout-for-lol/postgres/18/pgdata`, or
`$HOME/.local/share/scout-for-lol/postgres/18/pgdata` when XDG is unset.
Root-hosted CI uses `$TMPDIR/scout-for-lol/postgres/18/pgdata` (the OS
temporary directory; Woodpecker points `TMPDIR` at the workflow's volume).

The harness reuses a server only when its major version and data directory
match. An older server on port 5471 causes an explicit error; its files and
process remain untouched. Choose an unused port while keeping that server:

```bash
SCOUT_PG_PORT=5483 bun run test
```

Turbo passes and hashes `SCOUT_PG_PORT` for `test`. The CI-tier group tasks
(`test:ci:db`, `test:ci:free-1`, `test:ci:free-2`) and `test:extended:db` pass
`SCOUT_PG_PORT` and `DATABASE_URL` through without hashing them: they only say
where the shared server listens and which URL the unbound singleton stub
carries, and the suites clone their own databases. Moving existing development
data to a new major requires an explicit dump/restore; starting the harness
does not migrate a previous cluster.

### CI test groups

`ci-tests.json` splits the CI tier into three Turbo tasks that `test:ci` fans
out to in parallel: `test:ci:db` runs the suites that reach the PostgreSQL
harness (`src/testing/test-database.ts` and friends), and `test:ci:free-1` and
`test:ci:free-2` are the two Vitest shards of every other suite. Each task's
`inputs` drop the test files it never runs, so editing a PostgreSQL suite keeps
both free shards cached and editing a free suite keeps `test:ci:db` cached.
Source files are inputs of every group because the groups import the same
modules. A new suite that starts PostgreSQL goes in the `db` list in
`ci-tests.json` and in the free tasks' `inputs` in `turbo.json`;
`scripts/ci-test-groups.test.ts` fails with the file to move when the lists and
the import graph disagree. Vitest runs each suite in its own isolated module
graph: `--no-isolate` fails 63 of the free suites because they share module
singletons and `vi.mock` state, so it is not an option here.

## Riot request priorities

Every Riot request goes through one in-process limiter
(`src/league/api/client/rate-limiter.ts`, five slots). Each call site passes a
`priority`: `realtime` (tracked players' spectator, match, timeline, match-list
and rank reads), `interactive` (Explore, Riot ID lookups, teammate
suggestions), `backfill` (initial history, recovery, mastery, Clash
snapshots and the daily rank refresh) or `crawl`. An untagged call is `realtime`, so nothing is demoted by
omission. A freed slot goes to the highest class waiting, and one slot only
ever serves `realtime`.

Retry-After cooldowns cover what Riot limited: the routing host for an
application 429, the host and endpoint for a method 429. A service 429 is Riot
shedding load, so only that request backs off, exponentially.

Each attempt also asks `RiotBudgetLedger` (`rate-budget.ts`) whether its class
is under its limits in every key-wide window. `scout-riot-budget-mode` decides
what that answer does for tracked classes: `observe` (the default everywhere)
records it in `riot_api_limiter_decisions_total` as `admitted` or
`would_defer` and sends regardless; `enforce` holds refused requests
(`deferred`). Switch to `enforce` only once realtime has shown zero
`would_defer` across 50k realtime requests. The crawl and `personal` are always
enforced (see below). `riot_api_limiter_wait_seconds{priority}` shows time spent
queued, and `riot_api_request_duration_seconds{priority,method}` how long Riot
took to answer; its `_count` is calls per class and endpoint.

Each process has one ledger (`league/api/riot-budget-ledger.ts`), shared by the
tracked client and the crawl's client. A tracked class has two limits per
window: a share ceiling on tracked usage (realtime 0.95, interactive 0.85,
backfill 0.6) and a total cap on everything, crawl included (realtime 0.95,
interactive and backfill 0.90). The crawl has one: its utilisation target
against the total, clamped to at most 0.85. The order crawl maximum (0.85) <
non-realtime total cap (0.90) < realtime total cap (0.95) is the invariant
(`assertCapOrdering`, pinned by `rate-budget.test.ts`): with the crawl
saturated, interactive and backfill always have 5% of every window and
realtime a further 5% no other class can take.

`personal` is the class for players' own saved games, below every server class
and above the crawl. `league/personal/personal-riot-client.ts` is its client;
nothing uses it yet. It may fill 15% of each window, and only while the total is
under 0.85, so with the crawl it still can't reach the servers' caps. A 429 on
`personal` or the crawl cools that class alone, and tracked traffic never waits
for their probes. What they use does take room: with its 15% used, `personal`
leaves all tracked classes together 80% of a window, so near a full window
servers do wait for it. A 429 on tracked traffic cools every class. The client never
retries, a refused call is not sent, and every failure is a
`PersonalRiotError` with a short code (`riot_404`, `riot_budget`), because the
shared client's errors hold the URL and so the player's PUUID.

Riot's count header is key-wide, so tracked usage is the total minus the
crawl's share. In the `activity-worker` pod, where the crawl runs, the shared
ledger counts the crawl's responses, so the share is exact. The `application`
and `gateway` pods cannot see it, so while `scout-participant-crawl-enabled` is
on they assume the crawl's upper bound (target x limit). That bound overshoots
while the crawl is idle: an application-pod backfill burst can then pass its
0.6 share, up to the 0.90 total cap, never into realtime's band. `personal`
runs in the same pod as the crawl and is treated the same way, with 15% as its
bound; `riot_api_app_window_personal_share_ratio` is its exact share.

With several requests in flight, Riot's answers overtake each other, so a lower
count is not always a new window. An answer sent before the last count was
learned is checked (`rate-budget-window.ts`): just below the known count it is
late, and the higher count and every class's share stand; below half of it, it
opens a new window. An old window's last answer arriving in the new one is
ignored.

After a restart no ledger knows the windows yet. Tracked classes probe with one
request each and never wait on a crawl probe; the crawl probes with one request
only while nothing else is in flight, so the first responses are a tracked
probe and at most one crawl probe.

### Participant crawl

`src/league/crawl/` crawls players near tracked matches on spare Riot rate and
keeps what it fetches as raw segments.
`scout-participant-crawl-enabled` is on in beta and production; the flag alone
decides in every environment, and with it off the Activity returns a `disabled`
tick without touching PostgreSQL, S3 or Riot (the code default is off, so a
Flags outage stops the crawl).
`scout-participant-crawl-utilisation-target` (default 0.25, the first ramp
step) is how much of each Riot window the crawl may fill, tracked traffic
included, and `scout-participant-crawl-daily-match-budget` is the storage
safety cap on matches stored per UTC day: 1000 in beta (the code default) and
20000 in production, a per-environment inventory override. Both are read per
tick, the target also on every Riot admission.

- **Schedule and queue.** `scoutParticipantCrawlWorkflow` runs every minute
  (overlap SKIP; both Schedules are created paused and reconciliation clears
  that pause in both stages, since both worker bundles export the Workflow)
  and calls one Activity on `scout-{stage}-crawl`, polled by the
  `activity-worker` pod. Each tick seeds from the players (never the `BOT`
  rows of a co-op vs AI game) of tracked
  `MatchObservation` rows, then claims eligible players four at a time (7-day
  cooldown, depth at most 2, both CHECKed in PostgreSQL), looks up their rank bracket
  once, lists ranked solo, ranked flex and normal draft matches from the last
  28 days, and stores unseen Summoner's Rift games. A deterministic 20% of
  matches also get a timeline, reduced to item and skill events plus each
  participant's gold, XP and minions (`minionsKilled + jungleMinionsKilled`) at
  10 and 15 minutes. A checkpoint at T is the first frame stamped at or after T
  and before T + 60 seconds (Riot stamps the frame for 10:00 at about 600249
  ms), and there is none when no frame falls in that window: a game that ended
  first, or a missing frame, has no row and no neighbouring frame stands in.
  This differs from today's `fetchTimelineFramesAtTime`, which takes the latest
  frame at or before T. A segment written before the crawl kept checkpoints has
  none, and lane data cannot be backfilled from raw segments.
- **Frontier.** `CrawlFrontier` is the work queue, not a record: it holds only
  what scheduling reads (`puuid`, route, `depth`, `nextEligibleAt`,
  `lastVisitedAt` and the bracket), claimed in `(depth, nextEligibleAt)` order
  from an index of that shape. The crawl adds about nine rows per stored match
  and visits a few hundred players a day, so nearly every row waits;
  `crawl-frontier-prune.ts` bounds the table. `scoutCrawlFrontierPruneWorkflow`
  (Schedule `scout-{stage}-crawl-frontier-prune`, every 15 minutes, overlap
  SKIP, created paused like the crawl and cleared by reconciliation in both
  stages) calls `pruneCrawlFrontier` on the crawl
  queue in batches of 2,000 deletes, at most 50 a run, each locking only the
  rows it removes and skipping rows a crawl commit holds. Two rules:
  a row unclaimed 28 days after it became eligible goes (visited or not), and
  each depth keeps its newest `3 ×` daily-match-budget unvisited rows (at
  least 20,000), dropping the oldest, so the crawl keeps visiting the players
  surfaced most recently. A pruned player is admitted again when a later
  crawled match names them; a commit for a player pruned mid-tick is a no-op.
  Crawled matches and raw segments are never pruned. Erasure does not need the
  row: it finds a player's matches through the segments and `ErasedPuuid`
  (and counts them through `CrawlMatch_visitedPuuid_idx`, so the lookup does
  not scan the permanent match table), and admission refuses an erased PUUID however often a match names them.
  `scout_crawl_frontier_pruned_total{reason}` counts deletions.
  - **Cost per match.** The frontier plateaus (about 55 MB, 125,000 rows, at
    20,000 matches a day) and only `CrawlMatch` and `CrawlSegment` keep growing:
    about 450 bytes per crawled match, so about 9 MB a day at 20,000 matches a
    day and about 25 MB a day at 55,000. Without the pruner the frontier added
    about 2.4 to 2.9 KB per match (beta measured 2.9 KB in total), about 50 to
    60 MB a day at 20,000. Measured on a generated 30-day run against local
    PostgreSQL (`CrawlFrontier` 55 MB against 1.35 GB, 538 against 2,700 bytes
    per crawled match in total after the month).
- **Riot client.** `crawl-riot-client.ts` is a dedicated `RiotClient` with no
  retries, no payload capture and eight requests in flight at once, on the
  process's shared ledger; every call is the `crawl` priority class. A call the
  ledger refuses is never sent, in any budget mode: it throws
  `RiotBudgetRefusedError` back to the tick.
- **Utilisation target.** The crawl may bring each window's total, tracked
  traffic included, up to the target, so it takes only what tracked traffic
  leaves; while tracked traffic uses the whole target the crawl gets nothing.
  It is paced through the window: by elapsed fraction f it may have brought the
  total to f of the target, so tracked traffic arriving late in a window still
  finds room. `rate-budget.target.simulation.test.ts` runs the real ledger
  against the production key's windows (500/10 s, 30,000/600 s) with a 10%
  realtime baseline: the total holds at the target with no 429 and no
  realtime deferral the crawl caused.
- **Tick sizing.** A tick does as much as the ledger admits before its
  4-minute deadline. It claims players in batches and commits each batch on
  its own once it holds about 100 matches, fetching a player's unseen matches
  eight at a time. A refusal that ends within 15 s and before the deadline is
  waited out (a full short window); a longer one ends the tick cleanly as
  `completed`, keeping what it committed. The daily cap is paced, not spent
  at midnight: a tick may store at most what is left of the day's budget
  divided by the ticks left in the UTC day.
- **429s.** A 429 on crawl traffic ends the tick and cools the crawl alone for
  `Retry-After` (1 s without it), then the crawl re-probes with one request.
  Tracked traffic is neither cooled nor made to wait on that probe. A 429 on
  tracked traffic cools every class, the crawl included.
- **Metrics.** `riot_api_app_window_utilisation_ratio{route,window_seconds}`
  is each app window's key-wide usage over its limit (every pod);
  `riot_api_app_window_crawl_share_ratio{route,window_seconds}` is the
  crawl's share, reported only by the pod the crawl runs in. Tracked usage is
  their difference. `scout_crawl_utilisation_target_ratio` is the target in
  force, `scout_crawl_tick_match_allowance` the latest tick's paced allowance,
  and `scout_crawl_budget_refusals_total{reason}` counts refusals.
  `ScoutRiotApiAppRateLimitHigh` alerts on tracked usage above 0.7;
  `ScoutRiotApiAppRateLimitCritical` on total usage above 0.92, which only
  realtime can reach (pods racing on lagging counts read up to about 0.91
  without it).
- **Ramp.** Step the target 0.25, 0.5, 0.85 in the Flags deployment. Take the
  next step as soon as the current one shows, over at least one nightly
  rebuild: no realtime `deferred` or `would_defer` in
  `riot_api_limiter_decisions_total`, no `riot_api_429_total`, the nightly
  rebuild and partial folds finishing inside their timeouts, and storage
  growth (the daily cap times the per-match cost) that fits the stores' free
  capacity. Raise the daily cap with the target, since a cap that binds makes
  a higher target useless. There is no fixed soak period: the evidence decides.
- **Storage.** Segments are minified NDJSON compressed with zstd at
  `crawl/v1/route=…/dt=…/seg-{sha256}.ndjson.zst`. The crawl writes no receipt
  and no `MatchObservation`, and nothing under `crawl/` is under a prefix the
  competition scan, the nightly rebuild's `games/` read or `recovery-scan.ts`
  lists; `crawl-storage-isolation.test.ts` pins that. `ErasedPuuid` (hashes
  only) is checked at admission, at claim, before a match is stored, and
  again inside the commit: the tick reads the erasure count when it starts,
  and the commit locks `ErasedPuuid` in `SHARE` mode and refuses
  (`CrawlErasureFenceError`) if the count moved, queueing the segments it
  already wrote in `CrawlObjectDeletion`.
- **Report lake.** After each commit the Activity drops the same segment bytes
  into `<lakeDir>/crawl-inbox/<day>_<sha256>.ndjson.zst` (a temporary file
  renamed into place, so the folding pod never reads half a segment). The lake
  fold (`src/report-lake/crawl/`) turns the inbox into sibling Parquet tables
  in the same build and `CURRENT`: `matches_crawl/`, `match_teams_crawl/`,
  `match_team_bans_crawl/`, `timeline_events_crawl/`,
  `timeline_event_participants_crawl/` and `timeline_checkpoints_crawl/`, each
  partitioned by `ingest_day`. The
  participant, team and ban tables carry every tracked column plus the crawl's
  own (`ingest_day`, `crawled_at`, `crawl_depth`, `bracket_tier`,
  `bracket_division`); the timeline event tables hold only item and skill
  events, `timeline_checkpoints_crawl` one row per participant per checkpoint
  (`match_id`, `checkpoint_ms`, `frame_timestamp_ms`, `participant_id`, `puuid`,
  `total_gold`, `xp`, `minions`), and there is no `timeline_coverage` for a
  reduced timeline. The tables have
  their own `crawlSchemaFingerprint`, recorded with the folded segment ledger
  in each build's `crawl-manifest.json`; the tracked lake fingerprint never
  covers them, so a crawl column change costs no tracked migration.
  - The ledger makes the fold idempotent: a segment already listed is never
    folded twice, and inbox files are deleted only after the build publishes.
  - The nightly rebuild hardlinks the previous build's crawl tables, then
    re-derives (`rebuildCrawlDay`) any retained day whose ledger lacks a
    `CrawlSegment` row — an inbox write that failed, or every day after a
    crawl schema change — drops days older than 42 (`applyCrawlRetention`),
    and merges each completed day's fold fragments into one file per table
    (`compactCrawlDay`).
  - A rebuild that finds many days missing (an empty lake, or a crawl schema
    change) re-derives them newest first for at most 15 minutes, then
    publishes. `runReportLakeJob` follows it with catch-up passes
    (`crawl/crawl-catch-up.ts`): each hardlinks the published build, adds more
    missing days for up to 15 minutes and publishes again, until no day is
    missing or 105 minutes after the job started. The budget is checked
    between days, so a started day is always finished. The limits
    (`CRAWL_CATCH_UP_LIMITS`) sit inside the lake Activity's 2-hour timeout.
    The published ledger is the only progress record: a failed or interrupted
    pass loses that pass alone, and the next rebuild continues from it. A
    normal night has nothing left over and runs no pass.
  - While days are missing, champion meta files the previous build summed over
    more days stay in place (`rollUpOrKeepMeta`), unless an erasure finished
    after they were made or is still open. A fold that finishes an erasure
    always sums them again, since kept files can count matches from days the
    build lacks. `report_lake_crawl_days{status}` counts complete and missing
    days after each rebuild and pass; it has no series after a restart until
    the next one.
  - Every publish checks that the build it was made from is still live
    (`replaceBuild`) and fails otherwise, so a job cannot overwrite a build
    that another process, such as `compact-report-lake.ts`, published meanwhile.
    In a live pod, a rebuild by hand with `compact:report-lake` takes 40 minutes
    or more while folds publish every 15, so it is almost always refused at the
    end: pause the `report-lake-fold` Schedule first, or start
    `scoutReportLakeWorkflow` with `kind: "rebuild"` through Temporal instead. A
    fold by hand during the nightly rebuild makes that rebuild start over.
  - The job holds the only `lake` slot for up to 115 minutes. Queued lake
    Activities start late afterwards, so
    `ScoutTemporalBackgroundScheduleToStartHigh` (p95 wait over 60 seconds for
    10 minutes) can warn while that backlog drains. It stays silent during the
    job, because the wait is only recorded when an Activity starts.
  - `ErasedPuuid` is checked again when a segment is read, at fold, at day
    rebuild and at compaction: a match naming an erased player is dropped.
- **Erasure.** `scripts/repair/erase-crawled-player.ts` (dry run by default)
  calls `league/crawl/crawl-erasure.ts`: one transaction records the PUUID's
  SHA-256 in `ErasedPuuid` and deletes its `CrawlFrontier` row, then
  `explore/inspection/erasure-redaction.ts` redacts stored Explore tool
  payloads, assistant turns (what share links render) and run progress that
  name the PUUID or Riot ID. The operator how-to is the wiki page "Erase a
  crawled player".
  - **Tombstone.** Until `lakeErasedAt` is set, the hash is in
    `LakeFiles.crawlTombstones` (read from PostgreSQL for any build with crawl
    files, before CURRENT is re-checked), and every crawl branch is
    anti-joined on the crawled matches naming it. The erased player is gone
    from global reads before any file changes; tracked reads never read
    tombstones.
  - **Durable rewrite.** Every lake fold and nightly rebuild runs
    `runCrawlErasureStep` (`report-lake/crawl/crawl-erasure-step.ts`) in its
    unpublished build: it drains `CrawlObjectDeletion`, sweeps raw segments for
    unfinished erasures (`crawl-raw-erasure.ts`; 500 segments a fold, 10,000 a
    rebuild, cursor per erasure on `ErasedPuuid`), rewrites each `*_crawl`
    file holding an erased match (`crawl-lake-erasure.ts`) and points the
    ledger at the rewritten segments. After publish it sets `lakeErasedAt`.
    A rewritten segment keeps every other line byte for byte, so the rewrite
    is deterministic and a second run is a no-op.
  - Backups are not rewritten. Raw segments: the Backblaze
    `seaweedfs-backups` bucket keeps a deleted object 30 days. Lake and
    PostgreSQL volumes: Velero snapshots live up to 90 days (monthly TTL),
    and `sjerred-velero` keeps hidden versions 30 more. PostgreSQL has no WAL
    archive. Tracked-corpus erasure is not covered.
  - Crawl files are listed in `LakeFiles.crawl` (with ingest day and size)
    only when the build's crawl schema is current. Every tracked read is
    byte-identical with or without them (`crawl-lake-isolation.test.ts`).
- **Champion meta.** Builds, matchups and tier lists are computed from the
  crawl, never from a live query.
  - **Daily partials.** `compactCrawlDay` also writes
    `meta_partials_crawl/ingest_day=…/partials-v<N>-<build>.parquet`
    (`report-lake/crawl/meta-partials.ts`): additive `games`/`wins` counts per
    patch, queue, rank tier and role for champion, ban, core item, starting
    items, build path, rune, spell, skill order, matchup and item-versus-enemy
    damage-profile, plus the public champion-page figures: `duration` (win
    rate under 25, 25 to 35 and over 35 minutes), `boots` (final-inventory
    boots), `keystone`, `spell_single` (each summoner spell on its own) and
    `matchup_spell` (the player's spell pair against one same-role opponent).
    It is a sibling of the crawl tables, not one of them, so
    retention, hardlink carry-over and erasure treat it as part of its day and
    it is outside the crawl schema fingerprint; the version in the file name
    (`META_PARTIALS_VERSION`, 2) makes a day at an older definition count as
    missing: the nightly rebuild carries the previous build's files by
    hardlink, finds no file at the current version, re-derives every completed
    retained day from its crawl files (`compactCrawlDay`) and unlinks the old
    file in the new build only. The roll-up reads only current-version files,
    so a day is never summed at a mixed definition. Only Summoner's Rift
    ranked solo, flex and normal draft count: Arena, Brawl, League Classic,
    ARAM Mayhem and any augment game are excluded by the queue allowlist and
    again by the augment columns. The rank is the visited player's.
  - **Erasure.** A day whose files are rewritten re-derives its partials in
    the same build (`runCrawlErasureStep`, `compactCrawlDay`), so a count never
    outlives its match.
  - **Roll-up.** `meta/meta-rollup.ts` sums the partials of a build's retained
    days into `<build>/meta/v1/` — `manifest.json`, `tiers/<patch>/<queue>/<bracket>.json`,
    `champions/<id>.json`, `matchups/<id>.json` (schema in `@scout-for-lol/data` `meta/meta-serving.ts`).
    It runs inside the nightly rebuild after the erasure step, in each crawl
    catch-up pass, and again in a fold build whose erasure rewrote a day, so the JSON is published by the
    same `CURRENT` flip as the partials it was summed from. It replaces
    `meta/v1` wholesale: a second run over the same partials writes identical
    files. It adds no schedule; it rides the existing lake Workflows.
    The manifest, the tier files and the champion names come from the few
    `matches`, `champion` and `ban` rows, read first. The champion and matchup
    files are then summed, assembled and written one group of champions at a
    time, about two million partial rows each (`meta/meta-rollup-query.ts`);
    a champion with more than that is summed in slices. More days mean more
    groups, not larger ones, so DuckDB doesn't spill to the scratch volume and
    the process holds only one group's rows. The set is renamed into place once
    every file is written.
    Rates are Wilson 95% intervals; a (champion, role) slice needs 100 games,
    a build, rune, boots, keystone, spell, game-length or item entry 20, a
    matchup 30. A spell pair inside a matchup follows the matchup floor (30)
    and is listed only under a matchup that is itself listed.
  - **Lane rates (partials v3).** `lane` and `lane_matchup` partials
    (`report-lake/crawl/meta-partials-lane.ts`) count the games with a 15:00
    checkpoint in `timeline_checkpoints_crawl` and, in `wins`, the games the
    champion had strictly more gold than its same-role opponent: the rule of
    the app's `buildRoleMatchups`. A game without a checkpoint (under 15
    minutes, timeline not sampled, crawled before checkpoints existed) is a
    game in every other figure and absent from the lane figure. A slice's
    `lane` follows the entry floor (20) and a matchup opponent's `lane` the
    matchup floor (30), and each carries its own game count, the ahead count,
    the Wilson interval and its share of the slice's or matchup's games. Lane
    data cannot be backfilled, so the manifest's `lane` names the first and
    last ingest day that has any; the retained window is longer until it
    rolls past the day checkpoints began.
    The `meta/v1` schemas gained optional, additive fields, so files written
    before them still parse: per slice `durations`, `boots`, `keystones`,
    `singleSpells` and `itemsAfterCore`, per matchup opponent `spells`. Each
    entry carries games, wins, the win-rate interval and its share with the
    denominator named. `itemsAfterCore` is derived in `meta-assemble.ts`
    from the core-item entries minus the items of the most-played build path
    and the boots; a slice with no build path above the floor serves none. Tier grades use the win-rate
    interval's lower bound, and every slice states its patch, queue, bracket
    and sample.
  - **Serving.** `GET /api/meta/v1/{manifest,tiers,champions/:id,matchups/:id,matchups/:a/:b}`
    (`http/meta-routes.ts`) and the Explore tools `lookup_champion_meta` and
    `list_champion_tiers` read the serving JSON of `CURRENT` through
    `meta/meta-reader.ts`, never the lake. The API is public and read-only,
    answers with `ETag` and `Cache-Control: public, max-age=300`, returns
    typed 404s, and allows 120 requests a minute per IP.
- **Populations.** Lake source builders take `population: "tracked" | "all"`,
  default `tracked`. `all` unions the crawl branch by name: no dedupe window
  (the crawl stores a match once), anti-joined on every tracked match id so a
  tracked copy always wins, with a `provenance` column (`'tracked'` or
  `'crawl'`, also a ScoutQL column). The `all` value is branded and minted only
  by `reports/duckdb/lake/all-population.ts`; `all-population.test.ts`
  allow-lists its importers: global Explore turns (`server-scope.ts`, so
  `run_report_query`, `materialize_query_dataset` and `resolve_player` with
  `servers: null`), `riot-player-tools.ts`, the on-demand import's known-id
  check, the Explore match router and match cards, and `review_match`'s
  crawled-game answer. Dares, progression, community, consumer and
  server-scope reads stay tracked; a server scope refuses `all`.
- **Global cost guards.** A global plan opens only the crawl ingest days that
  can hold a game in its window (`[start, end + 28 days]`), then
  `enforceCrawlScanBudget` (beside `enforcePlanNodeBudget`) refuses a plan
  whose remaining crawl Parquet exceeds 3 GiB, telling the asker to narrow the
  window. Identity resolution reads the narrow identity dimension
  (`buildIdentityDimensionSource`: Riot ID, match time and dedupe key) instead
  of whole participant rows. Timeline event plans read crawled timelines only
  when a top-level filter restricts `event_type` to item and skill events;
  frames never come from the crawl, and crawled games write no
  `timeline_coverage`. `review_match` on a crawled game answers that Scout has
  no stored match document for it.
- **Metrics.** `scout_crawl_matches_crawled_total`, `scout_crawl_frontier_size`,
  `scout_crawl_budget_refusals_total{reason}`, `scout_crawl_riot_429_total` and
  `scout_crawl_ticks_total`.

## Rank refresh

`src/league/rank-refresh/` keeps `CurrentRankSnapshot` fresh for tracked
players who have not played ranked lately, so the Players, Home and Server
pages (which read ranks through `latestRanksByPuuid`) are not blank or stale.

- **Who is due.** A tracked player is an `Account` row (a PUUID tracked by
  several servers is one player). Rank evidence is a ranked game's `rankAfter`
  captured in the last 7 days, or a snapshot fetched in the last 7 days. A
  snapshot of an unranked player counts, so an unranked player is asked once a
  window and a player refreshed today is never fetched again. Never-asked
  players come first, then the longest unrefreshed.
- **Schedule and queue.** `scoutRankRefreshWorkflow` (Schedule
  `scout-{stage}-rank-refresh`, daily at 05:00 UTC, overlap SKIP, created
  paused like the crawl and cleared by reconciliation in both stages)
  repeats the `refreshStaleRanks` Activity on the `background` queue, which
  other backfills (initial history, silent post-match backfill) use, at most 20
  times per run. Each call handles up to 50 players, heartbeats between them,
  and a retried call re-selects only the players it did not reach.
- **Riot.** The existing `fetchCurrentRanks` league-entry call at `backfill`
  priority: below `realtime` and `interactive`, above `crawl`. A Riot 404 is
  recorded as unranked. A transient failure (429, 408, 5xx, transport, a
  deferred budget) fails the Activity at once and uses the background retry
  policy. A permanent per-player rejection (any other 4xx, such as 400, 401 or 403) is reported and the batch continues; the Workflow excludes that player
  for the rest of the run, so one bad player cannot block the others, and fails
  the run at the end with one error naming the count and the first 8 characters
  of each PUUID.
- **Kill switch.** `scout-rank-refresh-enabled`, read per batch: on in beta
  and production. The code default is the managed inventory's for the
  environment, so a Flags outage keeps it on.

## Configuration

Environment variables are validated with `env-var`/Zod at startup. Discord and
Riot API tokens are required; in test mode (`NODE_ENV=test`) placeholder values
are used automatically. For a full local backend + web app, use
`bun run dev:web` from the Scout package root (secrets via 1Password). Local
`dev:web` does not own the BETA Discord gateway unless you pass
`--discord-gateway`: without it the backend runs the `application` role.
`--no-background-jobs` now sets only `SCOUT_DEV_SKIP_REPORT_LAKE_FOLD`, a
dev-only switch for the one boot step a laptop with no published lake build and
no S3 bucket cannot complete; it is rejected outside `ENVIRONMENT=dev`.
`SCOUT_OPERATIONS_TOKEN` is optional: unset, the operations machine API
authenticates nobody; set to anything but a `sop_` token, startup fails.

That flag skips the fold and nothing else. The separate check that the lake
holds a published build still runs while it is set, downgraded from a refusal
to a warning: a lake-reading pod pointed at an empty directory does not fail —
DuckDB scans zero files and the run is recorded as a success — so the one thing
this check must never be is silent. Outside dev it always refuses. See
`src/runtime/report-lake-gate.ts`.

See the [report-lake explanation](../../../docs/wiki/src/content/docs/explanation/scout-report-lake.md)
and the parent [README](../../README.md) for architecture. The parent
[AGENTS.md](../../AGENTS.md) contains only always-on product and delivery
constraints.
