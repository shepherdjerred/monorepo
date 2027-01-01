# Support (`@shepherdjerred/support`)

Support stores product cases, private notes, agent drafts, approved replies and their delivery records in PostgreSQL. The operator console listens on port 7486 behind Tailscale. Its tRPC API serves the console, Toolkit and authenticated product adapters.

The API schemas and wire types live in `@shepherdjerred/ops-model/support/contract.ts` so callers can validate requests independently of the service runtime. Toolkit uses the typed client in `@shepherdjerred/ops-clients/support/client.ts`.

## Work a case

Open the queue by product or by the next action. An agent can claim, classify and draft from Toolkit. Inspect the source revision and edit the reply before approving it. A Support case ID can link to an existing Tracker issue. Agent suggestions wait for an operator to confirm the link.

Operators can search AI issues by ID or title while linking a case. To create
an issue, enter a separate title and sanitized engineering summary, review the
preview, then choose **Create and link**. This sends those fields to Tracker
through Support's scoped first-party credential. Keep requester names,
transcripts, and attachments in Support. If a write times out, retry the
approved summary. Tracker returns the original issue and Support saves its
link against the current case revision.

Choose **Review linked cases** on a case with a confirmed Tracker link to see
the other cases that share the issue, their follow-up times and the latest
reply delivery. Verify the release and open each case to review its reply.
Tracker completion and cancellation add a review cue to cases without a later
recorded reply. Failed and unknown deliveries keep the cue visible.

Open **Tracker follow-ups** from the sidebar to find unresolved cases across
Tracker issues. The queue checks one group of linked cases at a time. Use
**Check more cases** whenever another group is available, including after an
empty page. An unavailable status identifies cases the queue could not check.
Open the case to verify the release and decide whether to approve a reply.

When code drafting is configured, an operator can choose **Draft from code**
in the reply composer and write a general product question in their own words.
Leave customer names, messages, links, and attachments out of the question.
Support sends the question and excerpts from committed product source to the
first-party LLM Gateway. The draft lists the source paths and commit for the
operator to inspect. It uses the same edit and approval flow as other drafts.

Case links use `/?case=SUP-N`. Hub reads only operator-authorized queue counts and links to filters such as `/?view=drafts`.

## Access and delivery

The operator login comes from the verified Tailscale ingress proxy. Browser writes also check the origin. Agent grants expose case metadata and hide requester names, message bodies, private notes and diagnostics. Native agent headers record attribution. The agent credential grants no operator role.

Product adapters use credentials scoped to a product, environment and channel. They submit authenticated requester IDs and source event IDs. Matching replays return the stored receipt. On the GitHub channel, the signed webhook bridge forwards labeled public Scout issues opened by external users. Support can queue a human-approved comment for the original issue. GitHub issue creation is outside its API.

Product web replies appear in requester history. Discord and GitHub use the approved delivery queue. A claim that loses contact settles as unknown when it expires. Delivery workers should reconcile a possible send before trying another. A new inbound message invalidates a pending draft and unsent delivery.

The dedicated Better Skill Capped host accepts anonymous reports and returns a case receipt. Cloudflare routes it to a separate form-only listener and rate limits the submission path. For local development, set `SUPPORT_BSK_PUBLIC_ORIGIN` to the form origin and use `SUPPORT_BSK_PORT` if you need to override its default port (7491).

### Scout on GitHub

The signed repository webhook accepts `issues` and `issue_comment` for public issues in `shepherdjerred/monorepo` with the exact `scout-support` label. Issue authors and comment authors must be external human users. The bridge uses `SUPPORT_GITHUB_INGEST_TOKEN` to submit events only. The dedicated Temporal Activity worker uses `SUPPORT_GITHUB_DELIVERY_TOKEN` to claim and settle approved public comments.

The `support-github-replies` Schedule dispatches on the isolated `support-github` queue. The worker checks the repository visibility, current label and original reporter again before posting the approved text. It records a GitHub comment URL on success. Review the original issue for a matching comment before manually recovering an unknown attempt.

Provision `support-github-ingest` and `support-github-delivery` in the homelab vault with distinct `password` fields. The `support-github-app` item supplies `app-id`, `installation-id` and `private-key` for a dedicated GitHub App installed on the monorepo with Issues write permission. The chart's `SUPPORT_GITHUB_ACTIVE` switch projects only the field each workload needs. The Worker and Schedule need a verified connection to Support before unpausing delivery.

Once the gateway and Support answer the signed ingress check, subscribe the existing repository webhook to `issues` and `issue_comment` alongside `pull_request` and `push`. Send an event-list-only update. The OpenTofu import freezes webhook attributes because its provider can resend GitHub's masked secret when updating a subscription. Use GitHub's delivery history to inspect and redeliver failed deliveries.

## Local setup

Use a disposable PostgreSQL database. `DATABASE_URL` points to it and `FEATURE_FLAGS_MODE=disabled` selects code defaults for local work. Generate the Prisma client and migrate the database before starting the service.

```sh
bun run --cwd packages/support generate
bun run --cwd packages/support migrate:deploy
bun run --cwd packages/support build
bun run --cwd packages/support start
```

The service accepts `SUPPORT_AGENT_TOKEN` for Toolkit and `SUPPORT_HUB_TOKEN` for counts. The Media and Streambot adapter credentials each authorize only the matching production intake channel. Homelab projects them individually from 1Password. Extra adapter grants can come from `SUPPORT_ADAPTER_CREDENTIALS`, a credential-only JSON array with an `id`, a `token` and a `grants` list of product, environment and channel triples per entry. Never put credential values in fixture files or version control. `SUPPORT_INGRESS_IDENTITY_DIR` locates the projected identity for verifying the Tailscale proxy. `SUPPORT_BSK_PUBLIC_ORIGIN` selects the separate public form host.

`SUPPORT_CODE_CHECKOUT_DIR` points at a read-only Git checkout of the monorepo.
The process needs Git on its path and a dedicated LLM Gateway credential.
Support searches the selected product at the checkout's current commit and
uses that commit in every citation.

The production image packages the build commit at `/opt/support-code` from
the public monorepo. The image build verifies the Git objects against the
product source allowlist. Support reads the image's checkout through its
read-only root filesystem.

Declare and provision the `support-drafting` virtual key before releasing the
chart that projects it. After verifying the image and the projected Gateway
credential, enable `support-code-drafts-enabled` in `support/prod` to expose
the composer action.

## Verification

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/support
bun run --cwd packages/support test:extended
```

## Rehearse a Scout history import

Use a Scout fixture database as the source and a migrated, disposable database
named `scout_support_rehearsal` as the destination. Supply their loopback
PostgreSQL connections through `SCOUT_DATABASE_URL` and `DATABASE_URL`.

```sh
bun run --cwd packages/support migrate:scout inspect beta
bun run --cwd packages/support migrate:scout rehearse beta <inspected-digest>
```

The command prints row counts and the digest of a consistent read-only source
snapshot. The rehearsal confirms that the digest matches before applying one
transaction. Repeating the same import replays its receipt. The import links each
historical screenshot to its message in Support and keeps the bytes in Scout's
private bucket. Imported replies
appear in history without creating delivery jobs. Historical cases require
current replies through Scout while the legacy writer remains active.

For a live transfer, connect the selected stage's frozen Scout database
(`scout`) and the migrated Support database (`support_db`) over private loopback
tunnels. Run `inspect` again after the Scout write fence commits, then apply that
stage and digest. The importer holds the source fence across the Support commit.

```sh
bun run --cwd packages/support migrate:scout apply-frozen beta <inspected-digest>
```

Compare the returned counts and digest with the inspection. A repeat of the
same digest returns the existing receipt. Keep the source frozen while you
verify the imported conversations and finish switching callers.

Scout requester erasure makes the case history and attachment access disappear
in one transaction. The stored receipt tombstones remain to stop replay from
recreating erased messages. A storage worker receives durable private object
deletion jobs for attached and unsubmitted files. Before resuming the legacy
writer after any central erasure, apply the requester erasure checkpoints to
the frozen legacy inbox so an old copy cannot reappear.

The native Scout adapter uses the verified Discord account as the shared web and
Discord conversation identity. `adapters.scoutIngest` checks the source channel,
deduplicates the submitted event, and applies one sender budget across both
channels. `adapters.scoutConversation` and `adapters.scoutMarkRead` require a
Scout web grant for the same environment. `adapters.scoutIntakeStatus` reports
whether that stage's frozen history import has committed. Verify the stage's
Scout application, Discord gateway, and activity worker before switching writers.

Scout's stage web grant reserves and finalizes screenshot drafts. A separate
`scout-attachments` grant on the same stage activity worker leases Discord
archive and object deletion jobs. Both tasks use Scout's existing private bucket.
When a case or draft is erased, its files stop resolving immediately and
the same database transaction queues idempotent byte deletion. Run the
attachment migration before importing history so the stored object keys are
registered for subsequent downloads and erasure.

Support queues one automatic DM receipt per Scout requester in five minutes and
one rejection notice per minute. Importing legacy history carries over both
cooldowns without queuing a notice. Only Scout's stage activity worker can claim
automatic notifications. A claimed notification stays out of the delivery queue
if the worker loses confirmation.

## Rehearse a TSMC history import

Run `bun run --cwd packages/support migrate:tsmc inspect <environment> <server> <sqlite-file>`
to read counts and the digest from a private SQLite snapshot. The `import` subcommand
uses that reviewed digest, the scoped operator credential, and a private receipt file.
For a writer handoff, pass the same final fence run UUID to `inspect` and `import`.
Support checks the run in the source snapshot and records it on the receipt used by Paper.

The extended suite includes a TSMC migration rehearsal. It reads a synthetic SQLite fixture built from The Storm's existing schemas and imports one server's history into disposable PostgreSQL. The importer requires an exact environment and server grant plus the digest reviewed before writing. It preserves public history and staff notes with their original timestamps, stores triage and agent records in private evidence that follows case deletion, and creates zero outbound deliveries.

The TSMC erasure rehearsal uses a separate grant for the same environment and server. It removes the player's imported cases and agent decisions that name the player as the subject or a reviewer. Other requesters' public history and unrelated decisions remain available.

A TSMC credential grants one of `intake`, `import`, `staff` or `erase` for
`product: "tsmc"`, `channel: "minecraft"` and one environment and server.
Intake uses requester and source IDs scoped to that server. The staff credential
can work its queue, post staff notes and authorized replies, and file Agent cases.
Paper receives intake, staff and erase credentials. The operator holds the import
credential and gives Paper the receipt for the exact legacy ticket IDs and creation times.

## Content moderation

Support accepts the case before moderation. The `support-content-moderation`
Temporal Schedule claims outstanding text and linked Scout screenshots in
small batches. Verdicts are bound to the source fingerprint and cascade with
case deletion. The Gateway uses the dedicated `support-moderation` workload
and records request metadata without either payload. The Activity receives
only counts. Screenshot reads use the application's credential for the exact
Scout environment and recheck the case and requester.

Before enabling `support-content-moderation-enabled` in `support/prod`, verify
the requester notices, exact Gateway privacy behavior, scoped Scout image
reads and the deployed Temporal credential. Unpause the schedule once those
checks pass. Operator responses suppress pending and flagged content. Each
reveal checks the authenticated operator and same-origin request again.

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics
