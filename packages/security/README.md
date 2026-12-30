# @shepherdjerred/security

Attack surface mapping, security verification coverage, findings (`SEC-<number>`),
scan history, and security learnings for first-party repositories.

The package is a Hub module: Hub mounts its server half at `/api/security` and
its browser pages at `/security`. It owns its own PostgreSQL database, so it
lives as a standalone workspace package rather than inside `alert-dashboard`.

## Exports

| Subpath        | Contents                                                                      | Consumers                              |
| -------------- | ----------------------------------------------------------------------------- | -------------------------------------- |
| `./contract`   | Zod wire schemas, enums, `SEC-N` identifier helpers, and tRPC input contracts | `toolkit security`, Hub UI, Hub server |
| `./router`     | `SecurityRouter`, the tRPC router type (type-only)                            | Typed tRPC clients                     |
| `./hub-server` | `createSecurityHubServer(options)` and `createSecurityFixtureHubServer()`     | Hub's `src/modules/security/` adapter  |
| `./hub-client` | `securityHubClient` (Hub `ClientModule`) and `SecurityPages`                  | Hub's `src/modules/security/` adapter  |
| `./hub-search` | URL search param schemas for Security pages                                   | Hub's route tree                       |

## Architecture

Layer boundaries are enforced by `architecture.config.ts` and verified by
`src/architecture-boundaries.test.ts`:

- `shared/`: Wire contracts, enums, and tRPC envelopes (no domain/persistence/HTTP/browser imports).
- `domain/`: Pure functions for key derivation, tile tone & coverage computation, and staleness matching.
- `infrastructure/`: `SecurityRepository` interface, Prisma 7 (`PrismaPg`) implementation, and in-memory repository.
- `server/`: Service orchestration, tRPC router, Hono SSE stream (`/events/stream`), Tailscale viewer attribution, and fixture seeding.
- `client/`: Browser UI and search param parsers (imports `#shared/contract.ts` only).

## Retention

Old completed scans and old resolved/dismissed unlinked findings can be pruned
via either the `runRetention` tRPC mutation or the REST endpoint
`POST /api/security/admin/retention`.

### Operator workflow

1. **Dry-run first (default):** `dryRun` defaults to `true`. Preview eligible
   counts, `hasMore`, and up to `20` `sampleIds` per category without deleting
   any rows:

   ```json
   {
     "retentionDays": 90,
     "batchSize": 100
   }
   ```

2. **Explicit deletion:** pass `"dryRun": false` only after reviewing the
   dry-run output. On HTTP, either an `actor` object or the Tailscale ingress
   `Tailscale-User-Login` header is required (`401` otherwise).
3. **Bounded batch draining:** `batchSize` defaults to `100` (max `500`), and
   `sampleIds` is capped at `20` per category. Repeat the call while `hasMore`
   is `true` until both `scans.hasMore` and `findings.hasMore` are `false`.
4. **Per-call `excludeIds`:** UUIDs passed in `excludeIds` (max `500`) are
   skipped for that invocation only and are not persisted across calls.
   Optional `projectSlug` limits pruning to a single project.

### Protected records and concurrency safety

- **Never deleted:** projects, submodules, security points, point connections,
  learnings, and actors.
- **Findings protected:** `open`, `in_progress`, and `accepted_risk` findings,
  any finding linked to a Tracker issue (`trackerIssueKey` set), and any
  finding with `updatedAt >= cutoff`. Only unlinked `fixed` and
  `false_positive` findings older than `retentionDays` are eligible.
- **Scans protected:** unfinished scans (`finishedAt IS NULL`), the latest scan
  per `(project, kind)` active baseline, any scan referenced by a protected
  finding (`open`, `in_progress`, `accepted_risk`, or Tracker-linked), and any
  scan with `finishedAt >= cutoff`.
- **PostgreSQL locking:** live deletes run inside a single `prisma.$transaction`
  using `FOR UPDATE SKIP LOCKED` and re-verify every eligibility predicate
  under the row lock before deleting.

## Database and Checks

Set `SECURITY_DATABASE_URL` (defaults to `postgres://postgres@127.0.0.1:5471/security`).

```bash
bunx turbo run generate build typecheck lint test --filter=@shepherdjerred/security
bun run verify:extended -- --filter=@shepherdjerred/security
```
