# Experiments

Experiments stores the hypothesis, evidence, and decision for a trial. The
primary browser surface is **Hub → Experiments**. The standalone tailnet
service serves the same pages and hosts the API used by Hub and Toolkit.

Use a draft to describe the change, affected scope, how it will be measured,
and what would count as success. Start saves the original plan. Record
observations and amendments while the trial runs. When the review is due — or
as soon as a short-window trial's measurement window completes — record the
reasoning and decide whether to keep, revert, extend, or mark the result
inconclusive. Due dates are Pacific calendar dates. Decisions and
amendments retain their revision, timestamp, and actor in the audit history.

Tracker, Flags, and external evidence are references. Apply any resulting flag
change or follow-up through the owning service. See the [Toolkit commands](../toolkit/README.md#experiments)
for action examples and JSON payloads.

## Service boundaries

- PostgreSQL stores records, history, and request receipts. Record changes and
  their audit events commit together. Writes to existing records check the
  expected revision. Retrying with the same request ID and payload returns the
  recorded response.
- `@shepherdjerred/experiments/contract` exports the schemas and paths for the
  JSON API rooted at `/api/v1/experiments`. Responses include the revision
  clients need before making a subsequent write.
- Both listeners run on the [console server kit](../console-server/): health,
  `/readyz`, `/metrics` (`experiments_*` on the public listener,
  `experiments_internal_*` on the private one), request logs and identity. The
  standalone API accepts verified tailnet operators and the brokered Toolkit
  credential. The private listener accepts Hub calls with a dedicated service
  credential and provides a read-only due count for Ops Snapshot.
- The API is tRPC first: `@shepherdjerred/experiments/trpc-contract` exports the
  router type, served at `/api/v1/experiments/trpc` on both listeners (Hub
  forwards `/api/experiments/trpc` to the private one). The browser pages use
  it through TanStack Query (`browser/client.ts`) and Toolkit through a typed
  client. The REST routes beside it are unchanged.

## REST callers

Serve both, move callers, then delete: a REST route goes only when
`experiments_http_request_duration_seconds_count{route="/api/v1/experiments…"}`
(and the `experiments_internal_` series) has stayed at zero across a full
release of every caller below.

| Caller                                         | REST routes                                                                                   |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Temporal Ops Snapshot collector, Hub readiness | `GET /internal/v1/review-summary` (a fixed endpoint, stays REST)                              |
| Hub's REST proxy (`/api/experiments`)          | the collection and item routes, kept until Hub's deployed browser bundle no longer calls them |
| Anything outside this repository               | the same routes; none known                                                                   |

## Retention

Old terminal experiments can be pruned in bounded batches through tRPC
(`experiments.retention`) or REST (`POST /api/v1/experiments/retention`). Both
require an authenticated operator, Hub service credential with verified
operator header, or Toolkit machine token.

- **Dry-run by default:** `dryRun` defaults to `true`. Calling with `{}`
  reports eligible candidates without deleting any rows. Pass `"dryRun": false`
  explicitly to delete.
- **Bounded batch draining:** `batchSize` defaults to `100` (max `500`),
  oldest-updated first. Responses return `candidateCount`, `deletedCount`,
  `hasMore`, and up to 20 `sampleIds`. When `hasMore` is `true`, repeat the
  call until `hasMore` becomes `false`.
- **Protected records:** Only `decided` and `discarded` experiments whose
  `updatedAt` is strictly older than `retentionDays` (default `90`, range
  `1`–`3650`) are eligible. `draft` and `running` experiments are never
  deleted. Experiments with any `link` event (Tracker issue, feature flag, or
  URL/PR) or any `evidence` event carrying a `link` or `flagChange` are also
  protected.
- **Per-call exclusions:** `excludeIds` accepts up to `500` UUIDs or `EXP-N`
  identifiers to skip for that invocation only; exclusions are not persisted
  across calls.
- **Concurrency safety:** On PostgreSQL, live deletes lock candidate rows with
  `FOR UPDATE SKIP LOCKED` inside a transaction, re-verify eligibility and link
  protections under the lock, and delete each experiment's mutation history
  before removing the experiment row.

## Development

```bash
bun run generate
bun run dev -- --fixture
bun run typecheck
bun run lint
bun run test
bun run test:extended
```

Fixture mode serves the browser against disposable data. For database-backed
development, provide a dedicated `DATABASE_URL` and the local service
credentials through the configured broker, run `bun run migrate:deploy`, and
start `bun run dev`. Use the hosted-service release path for live changes.

## Activation

1. Publish the prepared private image and chart through Delivery. Provision
   `experiments-auth` with `EXPERIMENTS_MACHINE_TOKEN` and `experiments-hub-auth`
   with `EXPERIMENTS_HUB_TOKEN` in the Homelab vault, then refresh the structural
   vault snapshot.
2. Activate the private tailnet host and register `experiments/prod` through the
   hosted-service release path. Confirm Argo CD health, the standalone
   `/readyz` response, and an authenticated `toolkit experiments list`.
3. Confirm that live Hub accepts the Experiments Ops Snapshot source, then
   enable `experimentsHubConfig.active` in the next release. Check Hub module
   readiness and sign in through Tailscale. Verify the due count and decision
   flow with a disposable experiment.
